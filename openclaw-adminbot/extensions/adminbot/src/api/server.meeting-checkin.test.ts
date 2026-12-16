// The meeting check-in link over real HTTP: the public page and its states, sign-in, email and
// remembered check-ins, the window, the rate limit, and the admin side that reads check-ins and maps unmatched names.
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckinCalendarReader } from "../connectors/calendar-checkin.js";
import {
  ADMINBOT_CHECKIN_DAILY_CAP,
  ADMINBOT_CHECKIN_PAGE_MARK,
  type AdminBotMeetingCheckinLink,
} from "../contracts/meeting-checkins.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import type { AdminBotMeetingCheckinOverview } from "../kernel/service.meeting-checkins.js";
import type { CalendarEventsReader } from "../workflows/calendar/events.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const PASSWORD = "correcthorse";
const ZOOM = "https://utoronto.zoom.us/j/1234567890?pwd=abc";
const TOPIC = "Weekly Lab Meeting";
// Members are never told whether they were on time: lateness is the admin views' business only.
const LATENESS = /\blate\b|on time/iu;

// Monday 30 November 2026, 09:30 in Toronto (EST, UTC-5).
const MEETING_START = Date.parse("2026-11-30T14:30:00.000Z");
const minutes = (n: number) => n * 60 * 1000;

const running: { mock: ReturnType<typeof createAdminBotMockService>; cleanup: string }[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (running.length > 0) {
    const entry = running.pop();
    if (!entry) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      entry.mock.server.close((error) => (error ? reject(error) : resolve()));
    });
    entry.mock.close();
    await rm(entry.cleanup, { force: true });
  }
});

type Lab = {
  baseUrl: string;
  mock: ReturnType<typeof createAdminBotMockService>;
  tokens: Record<string, string>;
  clock: { at: number };
};

const MEMBERS = [
  ["ada", "Ada Lovelace", "member"],
  ["zhijing", "Zhijing Jin", "maintainer"],
] as const;

async function startLab(
  options: {
    calendarEventsReader?: CalendarEventsReader;
    readCheckinCalendar?: CheckinCalendarReader;
    trustProxyHeaders?: boolean;
  } = {},
): Promise<Lab> {
  const clock = { at: MEETING_START };
  const sensitiveInfoPath = path.join(
    os.tmpdir(),
    `adminbot-meeting-checkin-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
  );
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    sensitiveInfoPath,
    now: () => new Date(clock.at),
    ...options,
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    dcsRosterRecorder: async () => ({
      username: "stub@cs.toronto.edu",
      password: "stub",
      candidates: ["stub@cs.toronto.edu"],
    }),
  });
  await new Promise<void>((resolve, reject) => {
    mock.server.once("error", reject);
    mock.server.listen(0, "127.0.0.1", () => {
      mock.server.off("error", reject);
      resolve();
    });
  });
  const address = mock.server.address();
  if (!address || typeof address === "string") {
    throw new Error("missing mock service address");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  running.push({ mock, cleanup: sensitiveInfoPath });

  const tokens: Record<string, string> = {};
  for (const [id, name, privilege] of MEMBERS) {
    const seeded = mock.service.upsertLabMember(
      withCompleteProfile({
        id,
        name,
        email: `${id}@cs.toronto.edu`,
        privilege_level: privilege,
        member_type: "full",
      }),
    );
    if (!seeded.ok) {
      throw new Error(seeded.error.message);
    }
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ member_id: id, email: `${id}@cs.toronto.edu`, password: PASSWORD }),
    });
    const pending = await fetch(`${baseUrl}/auth/registrations?status=pending`, {
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    const { registrations } = (await pending.json()) as {
      registrations: { id: string; member_id?: string }[];
    };
    const claim = registrations.find((entry) => entry.member_id === id);
    if (!claim) {
      throw new Error(`no pending claim for ${id}`);
    }
    const approved = await mock.auth.approveRegistration(claim.id, "test-admin");
    if (!approved.ok) {
      throw new Error(approved.error.message);
    }
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ email: `${id}@cs.toronto.edu`, password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    tokens[id] = ((await login.json()) as { session_token: string }).session_token;
  }
  return { baseUrl, mock, tokens, clock };
}

function as(lab: Lab, memberId: string) {
  return { Authorization: `Bearer ${lab.tokens[memberId]}`, "Content-Type": "application/json" };
}

async function createLink(lab: Lab): Promise<AdminBotMeetingCheckinLink> {
  const response = await fetch(`${lab.baseUrl}/meeting-checkins/links`, {
    method: "POST",
    headers: as(lab, "zhijing"),
    body: JSON.stringify({
      topic: TOPIC,
      zoom_join_url: ZOOM,
      weekday: 1,
      time: "09:30",
      timezone: "America/Toronto",
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as AdminBotMeetingCheckinLink;
}

/** A check-in as the page's form sends it, with the browser's own Origin. */
function checkIn(lab: Lab, token: string, name: string, ip?: string) {
  const normalized = name.trim().replace(/\s+/gu, " ").toLowerCase();
  const account =
    normalized === "ada lovelace" || normalized === "ada@cs.toronto.edu"
      ? "ada"
      : normalized === "zhijing jin" || normalized === "zhijing@cs.toronto.edu"
        ? "zhijing"
        : undefined;
  return fetch(`${lab.baseUrl}/m/${token}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: lab.baseUrl,
      ...(account ? { Cookie: `adminbot_session=${lab.tokens[account]}` } : {}),
      ...(ip ? { "X-Forwarded-For": ip } : {}),
    },
    body: new URLSearchParams(account ? { as: "account" } : { name, email: guestEmail(name) }).toString(),
  });
}

/** A guest's email, made from the name so each test guest has their own. */
function guestEmail(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, ".").replace(/^\.|\.$/gu, "");
  return name.includes("@") ? name : `${slug || "guest"}@example.org`;
}

function checkInTyped(lab: Lab, token: string, name: string) {
  return fetch(`${lab.baseUrl}/m/${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name, email: guestEmail(name) }).toString(),
  });
}

async function overview(lab: Lab, date?: string): Promise<AdminBotMeetingCheckinOverview> {
  const query = new URLSearchParams({ series: TOPIC, ...(date ? { date } : {}) });
  const response = await fetch(`${lab.baseUrl}/meeting-checkins?${query}`, {
    headers: as(lab, "zhijing"),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as AdminBotMeetingCheckinOverview;
}

describe("meeting check-in link", () => {
  it("serves a form without the Zoom address, records the check-in, confirms it, then forwards to Zoom", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    expect(link.id).toMatch(/^[A-Za-z0-9]{10}$/u);

    const page = await fetch(`${lab.baseUrl}/m/${link.id}`, { redirect: "manual" });
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    const html = await page.text();
    expect(html).toContain(TOPIC);
    expect(html).not.toContain("zoom.us");
    expect(html).toContain(`href="/m/${link.id}?signin=1"`);
    expect(html).toContain("navigator.geolocation.getCurrentPosition");

    const posted = await checkIn(lab, link.id, "  ada   lovelace ");
    expect(posted.status).toBe(200);
    expect(posted.headers.get("cache-control")).toBe("no-store");
    const confirmed = await posted.text();
    expect(confirmed).toContain("Opening Zoom…</h1>");
    expect(confirmed).not.toMatch(LATENESS);
    expect(confirmed).toContain(`content="3;url=${ZOOM}"`);
    expect(confirmed).toContain(`href="${ZOOM}"`);
    expect(confirmed).not.toContain("couldn't match");

    const day = await overview(lab);
    expect(day.occurrence_date).toBe("2026-11-30");
    expect(day.checkins).toHaveLength(1);
    expect(day.checkins[0]).toMatchObject({
      display_name: "Ada Lovelace",
      member_id: "ada",
      status: "on_time",
    });
    expect(day.unmatched).toEqual([]);

    // A second press, or a reload that re-posts, is the same check-in, and says so.
    lab.clock.at = MEETING_START + minutes(12);
    const again = await checkIn(lab, link.id, "Ada Lovelace");
    expect(again.status).toBe(200);
    const repeat = await again.text();
    expect(repeat).toContain("Opening Zoom…</h1>");
    expect(repeat).not.toMatch(LATENESS);
    expect(repeat).toContain(`url=${ZOOM}`);
    expect((await overview(lab)).checkins).toHaveLength(1);
  });

  it("records on time inside the window and late later that day, telling the member neither, and says when it opens otherwise", async () => {
    const lab = await startLab();
    const link = await createLink(lab);

    lab.clock.at = MEETING_START - minutes(10);
    const onTime = await (await checkIn(lab, link.id, "Ada Lovelace")).text();
    expect(onTime).toContain("Opening Zoom…</h1>");
    expect(onTime).not.toMatch(LATENESS);
    lab.clock.at = MEETING_START + minutes(20);
    const latePage = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(latePage).toContain("<form");
    expect(latePage).not.toMatch(LATENESS);
    expect(latePage).not.toContain("Already started");
    const late = await (await checkIn(lab, link.id, "Zhijing Jin")).text();
    expect(late).toContain("Opening Zoom…</h1>");
    expect(late).not.toMatch(LATENESS);
    expect(late).not.toContain("The meeting started at");
    const monday = await overview(lab);
    expect(monday.checkins.map((row) => [row.member_id, row.status])).toEqual([
      ["ada", "on_time"],
      ["zhijing", "late"],
    ]);

    // Before the window opens the page says when it does, with the Zoom button; on a Tuesday it
    // says there is no meeting and names the next one. Neither records anything.
    lab.clock.at = MEETING_START - minutes(11);
    const early = await fetch(`${lab.baseUrl}/m/${link.id}`, { redirect: "manual" });
    expect(early.status).toBe(200);
    const earlyHtml = await early.text();
    expect(earlyHtml).toContain("Starts at 09:30");
    expect(earlyHtml).not.toMatch(LATENESS);
    expect(earlyHtml).toContain(`href="${ZOOM}"`);
    expect(earlyHtml).toContain('http-equiv="refresh" content="60"');
    expect(earlyHtml).not.toContain("<form");
    const tooEarly = await checkIn(lab, link.id, "Someone Else");
    expect(tooEarly.status).toBe(200);
    expect(await tooEarly.text()).toContain("Starts at 09:30");

    lab.clock.at = MEETING_START + minutes(24 * 60);
    const tuesday = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(tuesday).toContain("No meeting today");
    expect(tuesday).toMatch(
      /Monday 7 Dec, <time datetime="2026-12-07T14:30:00.000Z" data-local>09:30</u,
    );
    expect(tuesday).not.toContain("check-in opens");
    expect((await checkIn(lab, link.id, "Someone Else")).status).toBe(200);
    expect((await overview(lab, "2026-11-30")).checkins).toHaveLength(2);
    expect((await overview(lab, "2026-12-01")).checkins).toHaveLength(0);
  });

  it("lists names it could not match, and an admin mapping one folds it into the roster", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const saved = lab.mock.service.upsertMeeting({
      id: "zoom-monday",
      topic: TOPIC,
      started_at: "2026-11-30T14:31:00.000Z",
      duration_minutes: 60,
      recording: { share_url: "https://utoronto.zoom.us/rec/share/monday" },
      attendees: [],
      source: "manual",
    });
    expect(saved.ok ? "" : saved.error.message).toBe("");
    const listed = lab.mock.service.getListedMeeting("zoom-monday");
    expect(listed.ok ? "" : listed.error.message).toBe("");

    const unknown = await checkIn(lab, link.id, "AL (iPad)");
    expect(unknown.status).toBe(200);
    const unknownPage = await unknown.text();
    expect(unknownPage).toContain("Opening Zoom…</h1>");
    expect(unknownPage).toContain(`content="3;url=${ZOOM}"`);
    const before = await overview(lab);
    expect(before.unmatched.map((row) => row.display_name)).toEqual(["AL (iPad)"]);
    expect(before.unmatched[0]?.location).toBeUndefined();
    const unmatchedRow = lab.mock.service.getListedMeeting("zoom-monday");
    expect(unmatchedRow.ok && unmatchedRow.payload.attendees).toEqual([
      expect.objectContaining({ display_name: "AL (iPad)", source: "checkin", present: true }),
    ]);

    // Only an admin may map a name.
    const refused = await fetch(
      `${lab.baseUrl}/meeting-checkins/${before.unmatched[0]?.id}/member`,
      { method: "PUT", headers: as(lab, "ada"), body: JSON.stringify({ member_id: "ada" }) },
    );
    expect(refused.status).toBe(403);

    const mapped = await fetch(
      `${lab.baseUrl}/meeting-checkins/${before.unmatched[0]?.id}/member`,
      { method: "PUT", headers: as(lab, "zhijing"), body: JSON.stringify({ member_id: "ada" }) },
    );
    expect(mapped.status).toBe(200);
    const after = (await mapped.json()) as AdminBotMeetingCheckinOverview;
    expect(after.unmatched).toEqual([]);
    expect(after.checkins[0]?.member_id).toBe("ada");

    const record = lab.mock.service.getListedMeeting("zoom-monday");
    expect(record.ok && record.payload.attendees).toEqual([
      expect.objectContaining({ member_id: "ada", source: "checkin", present: true }),
    ]);
  });

  it("folds the day's check-ins into a record filed after the meeting, under the stronger sources", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    expect((await checkIn(lab, link.id, "Ada Lovelace")).status).toBe(200);
    expect((await checkIn(lab, link.id, "Zhijing Jin")).status).toBe(200);
    lab.clock.at = MEETING_START + minutes(90);
    const saved = lab.mock.service.upsertMeeting({
      id: "zoom-filed-later",
      topic: TOPIC,
      started_at: "2026-11-30T14:29:00.000Z",
      duration_minutes: 60,
      recording: { share_url: "https://utoronto.zoom.us/rec/share/later" },
      attendees: [
        {
          member_id: "zhijing",
          display_name: "Zhijing Jin",
          source: "video_snapshot",
          present: true,
        },
        { member_id: "ada", display_name: "Ada L", source: "participant_report", present: true },
      ],
      source: "manual",
    });
    expect(saved.ok).toBe(true);
    const record = lab.mock.service.getListedMeeting("zoom-filed-later");
    const attendees = (record.ok && record.payload.attendees) || [];
    // A participant report outranks a check-in; a check-in outranks what the vision model saw.
    expect(attendees.find((line) => line.member_id === "ada")?.source).toBe("participant_report");
    expect(attendees.find((line) => line.member_id === "zhijing")?.source).toBe("checkin");
    expect(attendees).toHaveLength(2);
  });

  it("credits the signed-in member, and a typed address, but never one member twice", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const cookie = `adminbot_session=${lab.tokens.ada}`;

    const page = await (await fetch(`${lab.baseUrl}/m/${link.id}`, { headers: { cookie } })).text();
    expect(page).toContain("Welcome back, Ada Lovelace");
    expect(page).toContain('name="as" value="account"');
    expect(page).not.toContain('id="name"');
    // "Not you?" shows the ordinary field.
    const other = await (
      await fetch(`${lab.baseUrl}/m/${link.id}?as=other`, { headers: { cookie } })
    ).text();
    expect(other).toContain('id="name"');

    // Browsers post the form with "Origin: null" from a no-referrer page, which is refused below.
    const fromBrowser = await fetch(`${lab.baseUrl}/m/${link.id}`, { headers: { cookie } });
    expect(fromBrowser.headers.get("referrer-policy")).toBe("same-origin");
    const opaque = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", cookie, Origin: "null" },
      body: "as=account",
    });
    expect(opaque.status).toBe(403);

    const tapped = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", cookie },
      body: "as=account&latitude=43.6629&longitude=-79.3957&accuracy_m=25",
    });
    expect(tapped.status).toBe(200);
    expect(await tapped.text()).toContain("Opening Zoom…</h1>");
    expect(tapped.headers.get("set-cookie")).toBeNull();
    const crossOrigin = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        cookie,
        Origin: "https://other.example.org",
      },
      body: "as=account",
    });
    expect(crossOrigin.status).toBe(403);

    // Their own repeat says they are already in, and nothing about how they were counted.
    const again = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", cookie },
      body: "as=account",
    });
    const againPage = await again.text();
    expect(againPage).toContain("Opening Zoom…</h1>");
    expect(againPage).not.toMatch(LATENESS);

    // A stale session does not silently check in as nobody.
    const stale = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        cookie: "adminbot_session=expired",
      },
      body: "as=account",
    });
    expect(stale.status).toBe(401);
    expect(await stale.text()).toContain("sign-in has expired");

    // A minute on, so the day's list has one order (ties fall back to random ids).
    lab.clock.at = MEETING_START + minutes(1);
    const byEmail = await checkInTyped(lab, link.id, "Zhijing@CS.Toronto.edu");
    expect(byEmail.status).toBe(200);
    expect(await byEmail.text()).toContain("Opening Zoom…</h1>");
    lab.clock.at = MEETING_START + minutes(2);
    const spoof = await checkInTyped(lab, link.id, "Ada Lovelace");
    expect(spoof.status).toBe(200);
    expect(await spoof.text()).not.toContain("You were on time");
    const bad = await checkIn(lab, link.id, "nobody@");
    expect(bad.status).toBe(400);

    // A typed address credits the member it belongs to; a typed name for a member already counted
    // today credits nobody, and stays for an admin to look at.
    const day = await overview(lab);
    expect(day.checkins.map((row) => [row.member_id, row.via, row.display_name])).toEqual([
      ["ada", "account", "Ada Lovelace"],
      ["zhijing", "email", "zhijing@cs.toronto.edu"],
      [undefined, "name", "Ada Lovelace"],
    ]);
    expect(day.unmatched).toHaveLength(1);
    const audited = lab.mock.store
      .listAuditEvents()
      .filter((event) => event.type === "meeting_checkin.auto_matched");
    expect(audited.map((event) => [event.actor, event.details?.member_id])).toEqual([
      ["adminbot", "zhijing"],
    ]);

    // Signing in after a typed match does not count them twice.
    const signedInLater = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        cookie: `adminbot_session=${lab.tokens.zhijing}`,
      },
      body: "as=account",
    });
    expect(signedInLater.status).toBe(200);
    expect((await overview(lab)).checkins).toHaveLength(3);
    expect(day.checkins[0]?.location).toEqual({
      latitude: 43.6629,
      longitude: -79.3957,
      accuracy_m: 25,
    });
  });

  it("answers a typed member name or email exactly as it answers a stranger's, at any hour", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const checkins = lab.mock.service.meetingCheckins();
    // What the page answers, with what was typed and the per-response nonce taken out.
    const answer = async (typed: string) => {
      const response = await checkInTyped(lab, link.id, typed);
      const body = (await response.text())
        .replaceAll(typed.toLowerCase(), "<typed>")
        .replaceAll(typed, "<typed>")
        .replace(/nonce="[^"]*"/gu, 'nonce=""');
      return { status: response.status, body };
    };
    // And the service's own answer, the same way.
    const serviceAnswer = (typed: string) => {
      const result = checkins.checkIn(link.id, { typed });
      return JSON.parse(
        JSON.stringify(result)
          .replaceAll(typed.toLowerCase(), "<typed>")
          .replaceAll(typed, "<typed>"),
      ) as unknown;
    };
    const pairs = [
      ["Ada Lovelace", "Grace Hopper"],
      ["ada@cs.toronto.edu", "grace@example.org"],
    ] as const;
    const compare = async (label: string) => {
      for (const [member, stranger] of pairs) {
        const forMember = await answer(member);
        const forStranger = await answer(stranger);
        expect(forMember.status, `${label}: ${member}`).toBe(forStranger.status);
        expect(forMember.body, `${label}: ${member}`).toBe(forStranger.body);
        expect(forMember.body).not.toContain("must sign in to AdminBot to check in");
        // A repeat, too.
        const repeatMember = await answer(member);
        const repeatStranger = await answer(stranger);
        expect(repeatMember.status).toBe(repeatStranger.status);
        expect(repeatMember.body).toBe(repeatStranger.body);
      }
      expect(serviceAnswer("Zhijing Jin")).toEqual(serviceAnswer("Alan Turing"));
      expect(serviceAnswer("zhijing@cs.toronto.edu")).toEqual(serviceAnswer("alan@example.org"));
    };

    // Before the window opens, and on a day with no meeting: nothing is recorded either way.
    lab.clock.at = MEETING_START - minutes(30);
    await compare("early");
    lab.clock.at = MEETING_START + minutes(24 * 60);
    await compare("no meeting");
    expect((await overview(lab, "2026-11-30")).checkins).toEqual([]);

    // Inside the window the answers are still the same, though behind them the first check-in
    // naming each member credits that member, and a second one for them stays unmatched.
    lab.clock.at = MEETING_START;
    await compare("open");
    const day = await overview(lab, "2026-11-30");
    expect(
      day.checkins
        .filter((row) => row.member_id)
        .map((row) => [row.member_id, row.display_name])
        .toSorted(),
    ).toEqual([
      ["ada", "Ada Lovelace"],
      ["zhijing", "Zhijing Jin"],
    ]);
    expect(day.unmatched.map((row) => row.display_name).toSorted()).toEqual(
      [
        "Alan Turing",
        "Grace Hopper",
        "ada@cs.toronto.edu",
        "alan@example.org",
        "grace@example.org",
        "zhijing@cs.toronto.edu",
      ].toSorted(),
    );
  });

  it("matches a typed name only to one current member", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    for (const [id, name, status] of [
      ["kay-a", "Kay Doe", "active"],
      ["kay-b", "Kay Doe", "active"],
      ["old", "Olive Former", "alumni"],
      ["ext", "Exa Visitor", "external"],
      ["cal", "Cal Member", "active"],
    ] as const) {
      const seeded = lab.mock.service.upsertLabMember(
        withCompleteProfile({
          id,
          name,
          email: `${id}@cs.toronto.edu`,
          calendar_email: `${id}.personal@example.org`,
          privilege_level: "member",
          member_type: "full",
          status,
        }),
      );
      expect(seeded.ok ? "" : seeded.error.message).toBe("");
    }
    for (const typed of [
      "Kay Doe",
      "Olive Former",
      "Exa Visitor",
      "CAL.personal@example.org",
      "  ADA   lovelace ",
    ]) {
      expect((await checkInTyped(lab, link.id, typed)).status).toBe(200);
    }
    const day = await overview(lab);
    expect(
      day.checkins
        .filter((row) => row.member_id)
        .map((row) => row.member_id)
        .toSorted(),
    ).toEqual(["ada", "cal"]);
    expect(day.unmatched.map((row) => row.display_name).toSorted()).toEqual(
      ["Exa Visitor", "Kay Doe", "Olive Former"].toSorted(),
    );
  });

  it("remembers what was typed on this device, and repeats it back without looking it up", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const posted = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        name: "Visitor",
        email: "Visitor@Example.org",
        remember: "1",
      }).toString(),
    });
    const setCookie = posted.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("adminbot_checkin=Visitor%0Avisitor%40example.org");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/m/");

    const back = await (
      await fetch(`${lab.baseUrl}/m/${link.id}`, {
        headers: { cookie: "adminbot_checkin=Visitor%0Avisitor%40example.org" },
      })
    ).text();
    expect(back).toContain("Welcome back, Visitor");
    expect(back).not.toContain("Ada Lovelace");
    expect(back).toContain('type="hidden" name="name" value="Visitor"');
    expect(back).toContain('type="hidden" name="email" value="visitor@example.org"');

    // Unticked, nothing is stored.
    const forget = await checkIn(lab, link.id, "Zhijing Jin");
    expect(forget.headers.get("set-cookie")).toBeNull();
  });

  it("asks a guest for both name and email, and keeps the email on the attendance line", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const page = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(page).toMatch(/name="name" required/u);
    expect(page).toMatch(/name="email" type="email" required/u);
    const post = (body: Record<string, string>) =>
      fetch(`${lab.baseUrl}/m/${link.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
      });

    const noEmail = await post({ name: "Grace Hopper" });
    expect(noEmail.status).toBe(400);
    expect(await noEmail.text()).toContain("Enter your email.");
    expect((await post({ name: "Grace Hopper", email: "grace@" })).status).toBe(400);
    expect((await overview(lab)).checkins).toHaveLength(0);

    expect((await post({ name: "Grace Hopper", email: " Grace@Navy.MIL " })).status).toBe(200);
    const day = await overview(lab);
    expect(day.checkins).toHaveLength(1);
    expect(day.checkins[0]).toMatchObject({ display_name: "Grace Hopper", email: "grace@navy.mil" });
  });

  it("records no location when the browser does not share one", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const response = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "name=Visitor&email=visitor%40example.org&latitude=&longitude=&accuracy_m=",
    });
    expect(response.status).toBe(200);
    const day = await overview(lab);
    expect(day.unmatched[0]?.display_name).toBe("Visitor");
    expect(day.unmatched[0]?.location).toBeUndefined();
  });

  it("uses the link's own window, and skips a biweekly series' off-weeks", async () => {
    const lab = await startLab();
    const response = await fetch(`${lab.baseUrl}/meeting-checkins/links`, {
      method: "POST",
      headers: as(lab, "zhijing"),
      body: JSON.stringify({
        topic: "Reading Group",
        zoom_join_url: ZOOM,
        weekdays: [1, 4],
        every_weeks: 2,
        anchor_date: "2026-11-30",
        time: "09:30",
        timezone: "America/Toronto",
        window_before_min: 5,
        window_after_min: 2,
      }),
    });
    expect(response.status).toBe(200);
    const link = (await response.json()) as AdminBotMeetingCheckinLink;
    expect(link).toMatchObject({ weekday: 1, weekdays: [1, 4], every_weeks: 2 });

    lab.clock.at = MEETING_START - minutes(6);
    expect(await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text()).toContain(
      "Starts at 09:30",
    );
    lab.clock.at = MEETING_START;
    const open = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(open).toContain("<form");
    expect(open).not.toMatch(LATENESS);
    expect(open).toContain("Every other Monday and Thursday");
    lab.clock.at = MEETING_START + minutes(3);
    expect(await (await checkIn(lab, link.id, "Ada Lovelace")).text()).toContain("Opening Zoom…</h1>");

    // Thursday the same week meets; the next Monday (an off-week) does not.
    lab.clock.at = MEETING_START + minutes(3 * 24 * 60);
    expect(await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text()).toContain("<form");
    lab.clock.at = MEETING_START + minutes(7 * 24 * 60);
    const offWeek = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(offWeek).toContain("No meeting today");
    expect(offWeek).toContain("Monday 14 Dec");
  });

  it("suggests expected members only to a signed-in member while check-in is open", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const anonymous = await fetch(`${lab.baseUrl}/m/${link.id}/names?q=lov`);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({ names: [] });
    const suggest = async (q: string): Promise<string[]> => {
      const response = await fetch(`${lab.baseUrl}/m/${link.id}/names?q=${q}`, {
        headers: { Cookie: `adminbot_session=${lab.tokens.ada}` },
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { names: string[] }).names;
    };
    expect(await suggest("lov")).toEqual(["Ada Lovelace"]);
    expect(await suggest("a")).toEqual([]);
    expect(await suggest("cs.toronto")).toEqual([]);

    lab.clock.at = MEETING_START - minutes(11);
    expect(await suggest("lov")).toEqual([]);
    lab.clock.at = MEETING_START + minutes(24 * 60);
    expect(await suggest("lov")).toEqual([]);

    expect(
      (
        await fetch(`${lab.baseUrl}/m/NoSuchLink/names?q=ada`, {
          headers: { Cookie: `adminbot_session=${lab.tokens.ada}` },
        })
      ).status,
    ).toBe(404);
    expect((await fetch(`${lab.baseUrl}/m/NoSuchLink`)).status).toBe(404);
  });

  it("says a guest check-in was not recorded once the day's guest list is full", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const checkins = lab.mock.service.meetingCheckins();
    for (let n = 0; n < ADMINBOT_CHECKIN_DAILY_CAP; n++) {
      checkins.checkIn(link.id, { typed: `Visitor ${n}`, email: guestEmail(`Visitor ${n}`) });
    }
    const full = await (await checkIn(lab, link.id, "Late Visitor")).text();
    expect(full).toContain("List full. Please sign in.");
    expect(full).toContain(`href="${ZOOM}"`);
    // It has to be read, so it does not forward by itself.
    expect(full).not.toContain('http-equiv="refresh"');
    expect((await overview(lab)).checkins).toHaveLength(ADMINBOT_CHECKIN_DAILY_CAP);
    // Somebody already on the list is still told so.
    expect(await (await checkIn(lab, link.id, "Visitor 3")).text()).toContain("Opening Zoom…</h1>");
  });

  it("never holds a signed-in member back with the guest cap", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const checkins = lab.mock.service.meetingCheckins();
    for (let n = 0; n < ADMINBOT_CHECKIN_DAILY_CAP; n++) {
      checkins.checkIn(link.id, { typed: `Visitor ${n}`, email: guestEmail(`Visitor ${n}`) });
    }
    // Outsiders filled the guest list; members signing in are still recorded.
    const ada = await checkIn(lab, link.id, "Ada Lovelace");
    expect(ada.status).toBe(200);
    expect(await ada.text()).toContain("Opening Zoom…</h1>");
    const zhijing = lab.mock.store.getLabMember("zhijing");
    expect(zhijing).toBeDefined();
    const direct = checkins.checkIn(link.id, { member: zhijing! });
    expect(direct.ok && direct.payload.recorded).toBe(true);
    const day = await overview(lab);
    expect(day.checkins).toHaveLength(ADMINBOT_CHECKIN_DAILY_CAP + 2);
    expect(
      day.checkins.flatMap((row) => (row.member_id ? [row.member_id] : [])).toSorted(),
    ).toEqual(["ada", "zhijing"]);
    // Guests are still turned away.
    const guest = checkins.checkIn(link.id, { typed: "One More Visitor" });
    expect(guest.ok && guest.payload).toMatchObject({ recorded: false, reason: "full" });
  });

  it("lets a maintainer check a member in later, exactly as an on-time check-in", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    await checkIn(lab, link.id, "Zhijing Jin");
    // Three days on, Ada is checked in to Monday's meeting by hand.
    lab.clock.at = MEETING_START + minutes(3 * 24 * 60);
    const add = (member: string, body: Record<string, string>) =>
      fetch(`${lab.baseUrl}/meeting-checkins/manual`, {
        method: "POST",
        headers: as(lab, member),
        body: JSON.stringify({ topic: TOPIC, member_id: "ada", ...body }),
      });

    expect((await add("ada", { occurrence_date: "2026-11-30" })).status).toBe(403);
    expect((await add("zhijing", { occurrence_date: "2026-12-01" })).status).toBe(400);
    expect((await add("zhijing", { occurrence_date: "2026-12-07" })).status).toBe(400);
    expect(
      (await add("zhijing", { occurrence_date: "2026-11-30", member_id: "nobody" })).status,
    ).toBe(400);
    const added = await add("zhijing", { occurrence_date: "2026-11-30" });
    expect(added.status).toBe(200);
    const day = (await added.json()) as AdminBotMeetingCheckinOverview;
    const real = day.checkins.find((row) => row.member_id === "zhijing");
    const marked = day.checkins.find((row) => row.member_id === "ada");
    const shape = (row: typeof real) => {
      const {
        id: _id,
        member_id: _member,
        display_name: _name,
        location: _where,
        ...rest
      } = row ?? ({} as NonNullable<typeof real>);
      return rest;
    };
    expect(marked).toMatchObject({
      display_name: "Ada Lovelace",
      status: "on_time",
      via: "account",
      checked_in_at: new Date(MEETING_START).toISOString(),
    });
    expect(Object.keys(marked ?? {}).toSorted()).toEqual(
      Object.keys(real ?? {})
        .filter((key) => key !== "location")
        .toSorted(),
    );
    expect(shape(marked)).toEqual(shape(real));
    expect(day.unmatched).toEqual([]);
    expect((await add("zhijing", { occurrence_date: "2026-11-30" })).status).toBe(409);

    const audit = lab.mock.service.listAuditEvents();
    expect(JSON.stringify(audit)).not.toContain(marked?.id ?? "missing");
  });

  it("lets an admin remove a check-in, and takes it out of the meeting's record", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const saved = lab.mock.service.upsertMeeting({
      id: "zoom-monday",
      topic: TOPIC,
      started_at: "2026-11-30T14:31:00.000Z",
      duration_minutes: 60,
      recording: { share_url: "https://utoronto.zoom.us/rec/share/monday" },
      attendees: [],
      source: "manual",
    });
    expect(saved.ok ? "" : saved.error.message).toBe("");
    await checkIn(lab, link.id, "Ada Lovelace");
    await checkIn(lab, link.id, "Junk Name");
    const attendees = () => {
      const record = lab.mock.service.getListedMeeting("zoom-monday");
      return record.ok ? record.payload.attendees?.map((entry) => entry.display_name) : [];
    };
    expect(attendees()).toContain("Junk Name");
    const junk = (await overview(lab)).unmatched[0];
    const remove = (id: string | undefined, member: string) =>
      fetch(`${lab.baseUrl}/meeting-checkins/${id}`, {
        method: "DELETE",
        headers: as(lab, member),
      });

    expect((await remove(junk?.id, "ada")).status).toBe(403);
    expect((await remove("no-such-row", "zhijing")).status).toBe(404);
    const removed = await remove(junk?.id, "zhijing");
    expect(removed.status).toBe(200);
    const day = (await removed.json()) as AdminBotMeetingCheckinOverview;
    expect(day.checkins.map((row) => row.member_id)).toEqual(["ada"]);
    expect(attendees()).toHaveLength(1);
    expect(attendees()).not.toContain("Junk Name");
    expect((await remove(junk?.id, "zhijing")).status).toBe(404);
  });

  it("refuses an empty name and rate-limits one address", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const empty = await checkIn(lab, link.id, "   ");
    expect(empty.status).toBe(400);
    expect(await empty.text()).toContain("Enter your name or email");

    // The mock does not trust X-Forwarded-For, so every request here is one address.
    let limited: Response | undefined;
    for (let attempt = 0; attempt < 70 && !limited; attempt++) {
      const response = await checkIn(lab, link.id, `Visitor ${attempt}`);
      if (response.status === 429) {
        limited = response;
      }
    }
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited?.text()).toContain("Too many tries.");
  });

  it("limits each visitor by CF-Connecting-IP behind the tunnel", async () => {
    const lab = await startLab({ trustProxyHeaders: true });
    const link = await createLink(lab);
    const from = (ip: string, name: string) =>
      fetch(`${lab.baseUrl}/m/${link.id}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": ip,
        },
        body: new URLSearchParams({ name, email: guestEmail(name) }).toString(),
      });
    let status = 200;
    for (let attempt = 0; attempt < 70 && status === 200; attempt++) {
      status = (await from("203.0.113.7", `Visitor ${attempt}`)).status;
    }
    expect(status).toBe(429);
    expect((await from("203.0.113.8", "Another Visitor")).status).toBe(200);
  });

  it("signs in and checks in through the HTTPS tunnel host", async () => {
    const lab = await startLab({ trustProxyHeaders: true });
    const link = await createLink(lab);
    const tunnelHeaders = {
      // Node fetch fixes Host to the URL authority, so emulate the public host with the
      // forwarded header. The origin helper also accepts the Host cloudflared preserves.
      "X-Forwarded-Host": "admin.example.org",
      "X-Forwarded-Proto": "https",
      "CF-Connecting-IP": "203.0.113.7",
      Origin: "https://admin.example.org",
    };
    const login = await fetch(`${lab.baseUrl}/auth/login`, {
      method: "POST",
      headers: { ...tunnelHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ada@cs.toronto.edu", password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie");
    expect(cookie).toContain("; Secure");
    expect(cookie).toContain("HttpOnly; SameSite=Lax");

    const response = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: {
        ...tunnelHeaders,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookie!.split(";")[0]!,
      },
      body: "as=account",
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Opening Zoom…</h1>");
    expect((await overview(lab)).checkins[0]?.member_id).toBe("ada");
  });

  it("drafts a link for every series, creates them in one go, and summarizes attendance", async () => {
    const lab = await startLab();
    const record = (id: string, topic: string, startedAt: string) => {
      const filed = lab.mock.service.upsertMeeting({
        id,
        topic,
        started_at: startedAt,
        duration_minutes: 60,
        recording: { share_url: "https://utoronto.zoom.us/rec/share/x" },
        attendees: [],
        source: "manual",
      });
      expect(filed.ok).toBe(true);
    };
    record("zoom-81234567890-2026-11-23", "Weekly Jinesis Meeting", "2026-11-23T14:31:00.000Z");
    // Every other Wednesday at 14:00 Toronto.
    for (const date of ["2026-10-28", "2026-11-11", "2026-11-25"]) {
      record(`zoom-99887766554-${date}`, "Reading Group", `${date}T19:00:00.000Z`);
    }
    record("manual-office-hours", "Office Hours", "2026-11-27T16:00:00.000Z");

    const forbidden = await fetch(`${lab.baseUrl}/meeting-checkins/series`, {
      headers: as(lab, "ada"),
    });
    expect(forbidden.status).toBe(403);
    const setup = await fetch(`${lab.baseUrl}/meeting-checkins/series`, {
      headers: as(lab, "zhijing"),
    });
    expect(setup.status).toBe(200);
    const { series } = (await setup.json()) as {
      series: { topic: string; link: unknown; draft: Record<string, unknown> }[];
    };
    const byTopic = new Map(series.map((row) => [row.topic, row]));
    expect(byTopic.get("Weekly Jinesis Meeting")).toMatchObject({
      link: null,
      draft: { from_group_meeting: true, zoom_join_url: "https://zoom.us/j/81234567890" },
    });
    expect(byTopic.get("Reading Group")?.draft).toMatchObject({
      weekdays: [3],
      time: "14:00",
      every_weeks: 2,
      anchor_date: "2026-11-25",
      zoom_join_url: "https://zoom.us/j/99887766554",
      zoom_from_recording: true,
    });
    expect(byTopic.get("Office Hours")?.draft.zoom_join_url).toBeUndefined();

    expect(
      (
        await fetch(`${lab.baseUrl}/meeting-checkins/links/all`, {
          method: "POST",
          headers: as(lab, "ada"),
          body: "{}",
        })
      ).status,
    ).toBe(403);
    const all = await fetch(`${lab.baseUrl}/meeting-checkins/links/all`, {
      method: "POST",
      headers: as(lab, "zhijing"),
      body: "{}",
    });
    expect(all.status).toBe(200);
    const made = (await all.json()) as {
      created: AdminBotMeetingCheckinLink[];
      skipped: { topic: string; reason: string }[];
    };
    expect(made.created.map((link) => link.topic).toSorted()).toEqual([
      "Reading Group",
      "Weekly Jinesis Meeting",
    ]);
    expect(made.skipped).toEqual([
      { topic: "Office Hours", reason: expect.stringContaining("No Zoom address") },
    ]);
    // A second run has nothing left to create.
    const again = await fetch(`${lab.baseUrl}/meeting-checkins/links/all`, {
      method: "POST",
      headers: as(lab, "zhijing"),
      body: "{}",
    });
    expect(((await again.json()) as { created: unknown[] }).created).toEqual([]);

    // Pin the group meeting to Monday 09:30 so the test clock is inside its window.
    const group = await fetch(`${lab.baseUrl}/meeting-checkins/links`, {
      method: "POST",
      headers: as(lab, "zhijing"),
      body: JSON.stringify({
        topic: "Weekly Jinesis Meeting",
        zoom_join_url: ZOOM,
        weekdays: [1],
        time: "09:30",
        timezone: "America/Toronto",
      }),
    });
    const groupLink = (await group.json()) as AdminBotMeetingCheckinLink;
    expect((await checkIn(lab, groupLink.id, "Ada Lovelace")).status).toBe(200);

    expect(
      (
        await fetch(`${lab.baseUrl}/meeting-checkins/attendance?weeks=0`, {
          headers: as(lab, "zhijing"),
        })
      ).status,
    ).toBe(400);
    const summary = await fetch(`${lab.baseUrl}/meeting-checkins/attendance?weeks=4`, {
      headers: as(lab, "zhijing"),
    });
    expect(summary.status).toBe(200);
    const attendance = (await summary.json()) as {
      weeks: number;
      series: { topic: string; meeting_dates: string[]; checkins: number }[];
      members: { member_id: string; expected: number; attended: number; rate: number | null }[];
    };
    expect(attendance.weeks).toBe(4);
    expect(attendance.series.find((row) => row.topic === "Weekly Jinesis Meeting")).toMatchObject({
      meeting_dates: ["2026-11-30"],
      checkins: 1,
    });
    // A held Reading Group nobody checked in to is not a meeting anyone missed.
    expect(attendance.series.find((row) => row.topic === "Reading Group")?.meeting_dates).toEqual(
      [],
    );
    const member = (id: string) => attendance.members.find((row) => row.member_id === id);
    expect(member("ada")).toMatchObject({ expected: 1, attended: 1, rate: 1 });
    expect(member("zhijing")).toMatchObject({ expected: 1, attended: 0, rate: 0 });
  });

  it("keeps the admin routes behind an admin session", async () => {
    const lab = await startLab();
    await createLink(lab);
    expect((await fetch(`${lab.baseUrl}/meeting-checkins?series=${TOPIC}`)).status).toBe(401);
    const member = await fetch(`${lab.baseUrl}/meeting-checkins?series=${TOPIC}`, {
      headers: as(lab, "ada"),
    });
    expect(member.status).toBe(403);
    const create = await fetch(`${lab.baseUrl}/meeting-checkins/links`, {
      method: "POST",
      headers: as(lab, "ada"),
      body: JSON.stringify({ topic: TOPIC, zoom_join_url: ZOOM }),
    });
    expect(create.status).toBe(403);
    const notZoom = await fetch(`${lab.baseUrl}/meeting-checkins/links`, {
      method: "POST",
      headers: as(lab, "zhijing"),
      body: JSON.stringify({ topic: TOPIC, zoom_join_url: "https://evil.example/j/1" }),
    });
    expect(notZoom.status).toBe(400);
  });

  it("moves one week to Tuesday, changes another's time, and cancels a third", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const exception = (body: Record<string, unknown>, member = "zhijing") =>
      fetch(`${lab.baseUrl}/meeting-checkins/exceptions`, {
        method: "PUT",
        headers: as(lab, member),
        body: JSON.stringify({ topic: TOPIC, ...body }),
      });
    const move = {
      occurrence_date: "2026-12-07",
      kind: "moved",
      date: "2026-12-08",
      time: "11:00",
      zoom_join_url: "https://utoronto.zoom.us/j/5555555555",
    };
    expect((await exception(move, "ada")).status).toBe(403);
    // Only a scheduled meeting can move, and only by a week.
    expect((await exception({ ...move, occurrence_date: "2026-12-08" })).status).toBe(400);
    expect((await exception({ ...move, date: "2026-12-21" })).status).toBe(400);
    expect((await exception({ ...move, zoom_join_url: "https://evil.example/j/1" })).status).toBe(
      400,
    );
    const moved = await exception(move);
    expect(moved.status).toBe(200);
    const board = (await moved.json()) as AdminBotMeetingCheckinOverview;
    expect(board.exception).toMatchObject({ kind: "moved", date: "2026-12-08", source: "admin" });
    expect(board.upcoming.find((entry) => entry.occurrence_date === "2026-12-07")).toMatchObject({
      state: "moved",
      date: "2026-12-08",
      time: "11:00",
    });

    // Monday at the old time: the page says where it went and records nothing.
    lab.clock.at = Date.parse("2026-12-07T14:30:00.000Z");
    const old = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(old).toContain("This week's meeting moved to Tue 11:00");
    expect(old).toContain("https://utoronto.zoom.us/j/5555555555");
    const refused = await (await checkIn(lab, link.id, "Ada Lovelace")).text();
    expect(refused).toContain("nothing was recorded");

    // Tuesday 11:01: the same link records against Monday's meeting, and opens the moved room.
    lab.clock.at = Date.parse("2026-12-08T16:01:00.000Z");
    const page = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(page).toContain("This week only: moved from Monday 7 Dec, 09:30");
    const confirmed = await (await checkIn(lab, link.id, "Ada Lovelace")).text();
    expect(confirmed).toContain("Opening Zoom…</h1>");
    expect(confirmed).toContain("url=https://utoronto.zoom.us/j/5555555555");
    const day = (await (
      await fetch(
        `${lab.baseUrl}/meeting-checkins?series=${encodeURIComponent(TOPIC)}&date=2026-12-07`,
        { headers: as(lab, "zhijing") },
      )
    ).json()) as AdminBotMeetingCheckinOverview;
    expect(day.checkins.map((row) => row.member_id)).toEqual(["ada"]);

    // A time change: 09:30 becomes 10:30 on 14 December. At 09:30 the page says so.
    expect(
      (await exception({ occurrence_date: "2026-12-14", kind: "moved", time: "10:30" })).status,
    ).toBe(200);
    lab.clock.at = Date.parse("2026-12-14T14:30:00.000Z");
    const early = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(early).toContain("This week's meeting moved to 10:30");

    // A cancelled week: no Zoom button, nothing recorded, nobody missing.
    expect((await exception({ occurrence_date: "2026-12-21", kind: "cancelled" })).status).toBe(
      200,
    );
    lab.clock.at = Date.parse("2026-12-21T14:30:00.000Z");
    const cancelled = await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text();
    expect(cancelled).toContain("No meeting this week");
    expect(cancelled).not.toContain("Join Zoom");
    expect(await (await checkIn(lab, link.id, "Ada Lovelace")).text()).toContain(
      "nothing was recorded",
    );

    // Undo puts the week back.
    const undone = await fetch(
      `${lab.baseUrl}/meeting-checkins/exceptions?series=${encodeURIComponent(TOPIC)}&date=2026-12-21`,
      { method: "DELETE", headers: as(lab, "zhijing") },
    );
    expect(undone.status).toBe(200);
    expect(((await undone.json()) as AdminBotMeetingCheckinOverview).exception).toBeUndefined();
    expect(await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text()).toContain("<form");
  });

  it("changes the weekday from a given day, keeping earlier meetings where they were", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    expect((await checkIn(lab, link.id, "Ada Lovelace")).status).toBe(200);
    const change = (body: Record<string, unknown>) =>
      fetch(`${lab.baseUrl}/meeting-checkins/links`, {
        method: "POST",
        headers: as(lab, "zhijing"),
        body: JSON.stringify({
          topic: TOPIC,
          zoom_join_url: ZOOM,
          timezone: "America/Toronto",
          ...body,
        }),
      });
    const saved = await change({ weekday: 3, time: "14:00", effective_from: "2026-12-09" });
    expect(saved.status).toBe(200);
    const updated = (await saved.json()) as AdminBotMeetingCheckinLink;
    expect(updated.history).toEqual([
      expect.objectContaining({ until: "2026-12-09", weekday: 1, time: "09:30" }),
    ]);
    // Not before the last change.
    expect((await change({ weekday: 4, time: "14:00", effective_from: "2026-12-01" })).status).toBe(
      400,
    );
    // Last Monday's check-in is still there under Monday.
    const past = (await (
      await fetch(
        `${lab.baseUrl}/meeting-checkins?series=${encodeURIComponent(TOPIC)}&date=2026-11-30`,
        { headers: as(lab, "zhijing") },
      )
    ).json()) as AdminBotMeetingCheckinOverview;
    expect(past.checkins).toHaveLength(1);
    // 7 December is still a Monday meeting; 14 December is not; Wednesday 16th is.
    lab.clock.at = Date.parse("2026-12-07T14:30:00.000Z");
    expect(await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text()).toContain("<form");
    lab.clock.at = Date.parse("2026-12-14T14:30:00.000Z");
    expect(await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text()).toContain("No meeting today");
    lab.clock.at = Date.parse("2026-12-16T19:00:00.000Z");
    expect(await (await fetch(`${lab.baseUrl}/m/${link.id}`)).text()).toContain("<form");
  });

  it("applies a moved occurrence from the lab calendar, and flags what it cannot trust", async () => {
    const event = (id: string, start: string, summary = TOPIC) => ({
      id,
      summary,
      start,
      location: "https://utoronto.zoom.us/j/1234567890",
    });
    const lab = await startLab({
      calendarEventsReader: async () => [
        // Monday 7 Dec's occurrence, dragged to Tuesday 11:00 in Google Calendar.
        event("series1_20261207T143000Z", "2026-12-08T16:00:00.000Z"),
        // 14 Dec as scheduled.
        event("series1_20261214T143000Z", "2026-12-14T14:30:00.000Z"),
        // 21 Dec has no event (cancelled in Google?), and a one-off on Thursday 17 Dec.
        event("oneoff", "2026-12-17T15:00:00.000Z"),
        // Something else entirely.
        event("other_20261208T150000Z", "2026-12-08T15:00:00.000Z", "Reading Group"),
      ],
    });
    lab.clock.at = Date.parse("2026-12-01T12:00:00.000Z");
    const link = await createLink(lab);
    const sync = await fetch(`${lab.baseUrl}/meeting-checkins/sync`, {
      method: "POST",
      headers: as(lab, "zhijing"),
    });
    expect(sync.status).toBe(200);
    const result = (await sync.json()) as {
      applied: { occurrence_date: string; action: string; date: string; time: string }[];
      flags: { kind: string; occurrence_date?: string; date: string }[];
      calendar: string;
    };
    expect(result.calendar).toBe("read");
    expect(result.applied).toEqual([
      expect.objectContaining({
        occurrence_date: "2026-12-07",
        action: "moved",
        date: "2026-12-08",
        time: "11:00",
      }),
    ]);
    expect(result.flags.map((flag) => [flag.kind, flag.date])).toEqual(
      expect.arrayContaining([
        ["unscheduled_event", "2026-12-17"],
        ["missing_event", "2026-12-21"],
      ]),
    );
    expect(result.flags.some((flag) => flag.date === "2026-12-14")).toBe(false);
    // Notes name days the way the admin page does, not as ISO dates.
    expect(result.flags.find((flag) => flag.kind === "missing_event")).toMatchObject({
      message: expect.stringContaining("on Mon 21 Dec."),
    });
    expect(result.flags.find((flag) => flag.kind === "unscheduled_event")).toMatchObject({
      message: expect.stringContaining("on Thu 17 Dec at"),
    });
    // The one-off Thursday is offered as the move for the week with no event.
    expect(result.flags.find((flag) => flag.kind === "unscheduled_event")?.occurrence_date).toBe(
      "2026-12-21",
    );
    const stored = lab.mock.service.meetingCheckins().linkForToken(link.id);
    expect(stored?.exceptions).toEqual([
      expect.objectContaining({ occurrence_date: "2026-12-07", source: "calendar" }),
    ]);

    // An admin's own decision is never overwritten by a later sync.
    await fetch(`${lab.baseUrl}/meeting-checkins/exceptions`, {
      method: "PUT",
      headers: as(lab, "zhijing"),
      body: JSON.stringify({ topic: TOPIC, occurrence_date: "2026-12-07", kind: "cancelled" }),
    });
    const again = (await (
      await fetch(`${lab.baseUrl}/meeting-checkins/sync`, {
        method: "POST",
        headers: as(lab, "zhijing"),
      })
    ).json()) as typeof result;
    expect(again.applied).toEqual([]);
    expect(lab.mock.service.meetingCheckins().linkForToken(link.id)?.exceptions).toEqual([
      expect.objectContaining({
        occurrence_date: "2026-12-07",
        kind: "cancelled",
        source: "admin",
      }),
    ]);
  });

  it("follows the lab calendar, and refuses a schedule edit the calendar would undo", async () => {
    const readCheckinCalendar: CheckinCalendarReader = async () => [
      {
        id: "wedmeet",
        status: "confirmed",
        summary: "Wednesday Seminar",
        location: ZOOM,
        organized_here: true,
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
        start: "2026-11-04T14:00:00-05:00",
        timezone: "America/Toronto",
        conference_urls: [],
      },
    ];
    const lab = await startLab({ readCheckinCalendar });
    const sync = (member: string) =>
      fetch(`${lab.baseUrl}/meeting-checkins/sync`, { method: "POST", headers: as(lab, member) });
    expect((await sync("ada")).status).toBe(403);
    const synced = (await (await sync("zhijing")).json()) as { followed: unknown };
    expect(synced.followed).toMatchObject({
      calendar: "read",
      created: 1,
      invites: { state: "off", written: 0 },
    });

    const series = `${lab.baseUrl}/meeting-checkins/series`;
    expect((await fetch(series, { headers: as(lab, "ada") })).status).toBe(403);
    const board = (await (await fetch(series, { headers: as(lab, "zhijing") })).json()) as {
      series: { topic: string; link: AdminBotMeetingCheckinLink | null }[];
      calendar: unknown;
    };
    expect(board.calendar).toEqual(synced.followed);
    const link = board.series.find((row) => row.topic === "Wednesday Seminar")?.link;
    expect(link).toMatchObject({ weekdays: [3], time: "14:00", calendar: { following: true } });

    // What the public check asks for before any invite is written.
    const page = await fetch(`${lab.baseUrl}/m/${link?.id}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(ADMINBOT_CHECKIN_PAGE_MARK);

    const save = (change: Record<string, unknown>) =>
      fetch(`${lab.baseUrl}/meeting-checkins/links`, {
        method: "POST",
        headers: as(lab, "zhijing"),
        body: JSON.stringify({
          topic: "Wednesday Seminar",
          zoom_join_url: ZOOM,
          weekday: 3,
          time: "14:00",
          timezone: "America/Toronto",
          ...change,
        }),
      });
    expect((await save({ time: "15:00" })).status).toBe(409);
    expect((await save({ zoom_join_url: "https://utoronto.zoom.us/j/9999999999" })).status).toBe(
      409,
    );
    const widened = await save({ window_before_min: 20 });
    expect(widened.status).toBe(200);
    expect(await widened.json()).toMatchObject({
      id: link?.id,
      window_before_min: 20,
      calendar: { following: true },
    });
  });
});

// The Control UI is another site, so its sign-in reaches the check-in page through a one-time code.
describe("signing in to a meeting through the Control UI", () => {
  const PORTAL = "https://portal.example.test";

  /** A browser's cookies for the check-in page, kept from one response to the next. */
  function browser(lab: Lab) {
    const jar = new Map<string, string>();
    return {
      jar,
      async get(pathAndQuery: string) {
        const response = await fetch(`${lab.baseUrl}${pathAndQuery}`, {
          redirect: "manual",
          headers: { Cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") },
        });
        for (const cookie of response.headers.getSetCookie()) {
          const [, name, value] = /^([^=]+)=([^;]*)/u.exec(cookie) ?? [];
          if (value) {
            jar.set(name, value);
          } else {
            jar.delete(name);
          }
        }
        return response;
      },
      cookies: () => [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    };
  }

  function askForCode(lab: Lab, meeting: string, state: string, token = lab.tokens.ada) {
    return fetch(`${lab.baseUrl}/auth/checkin-code`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ meeting, state }),
    });
  }

  async function begin(lab: Lab, visitor: ReturnType<typeof browser>, meeting: string) {
    const left = await visitor.get(`/m/${meeting}?signin=1`);
    expect(left.status).toBe(302);
    const portal = new URL(left.headers.get("location") ?? "");
    expect(portal.origin).toBe(PORTAL);
    expect(portal.searchParams.get("checkin")).toBe(meeting);
    return portal.searchParams.get("checkinState") ?? "";
  }

  async function codePath(lab: Lab, meeting: string, state: string): Promise<string> {
    const response = await askForCode(lab, meeting, state);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return ((await response.json()) as { path: string }).path;
  }

  async function start() {
    vi.stubEnv("ADMINBOT_CONTROL_UI_URL", PORTAL);
    const lab = await startLab();
    return { lab, link: await createLink(lab), visitor: browser(lab) };
  }

  it("comes back signed in, checks in with one tap, and ends with the portal's session", async () => {
    const { lab, link, visitor } = await start();
    const state = await begin(lab, visitor, link.id);
    const back = await visitor.get(await codePath(lab, link.id, state));
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe(`/m/${link.id}`);
    expect(back.headers.get("referrer-policy")).toBe("no-referrer");
    const session = back.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("adminbot_checkin_session="));
    expect(session).toContain("HttpOnly");
    expect(session).toContain("SameSite=Lax");
    expect(session).toMatch(/Path=\/m\/(?:;|$)/u);

    expect(await (await visitor.get(`/m/${link.id}`)).text()).toContain("Ada Lovelace");
    const posted = await fetch(`${lab.baseUrl}/m/${link.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: lab.baseUrl,
        Cookie: visitor.cookies(),
      },
      body: "as=account",
    });
    expect(await posted.text()).toContain("Opening Zoom…</h1>");
    expect((await overview(lab)).checkins[0]).toMatchObject({ member_id: "ada" });

    // The cookie is for check-in pages: nothing else on the service accepts it.
    const elsewhere = await fetch(`${lab.baseUrl}/auth/session`, {
      headers: { Cookie: visitor.cookies() },
    });
    expect(elsewhere.status).toBe(401);

    await fetch(`${lab.baseUrl}/auth/logout`, { method: "POST", headers: as(lab, "ada") });
    expect(await (await visitor.get(`/m/${link.id}`)).text()).not.toContain("Ada Lovelace");
  });

  it("uses a code once, and only in the browser and for the meeting that asked", async () => {
    const { lab, link, visitor } = await start();
    const failed = `/m/${link.id}?signin=failed`;

    const replayed = await codePath(lab, link.id, await begin(lab, visitor, link.id));
    expect((await visitor.get(replayed)).headers.get("location")).toBe(`/m/${link.id}`);
    expect((await visitor.get(replayed)).headers.get("location")).toBe(failed);

    // Somebody else's link, opened by a visitor who never pressed Sign in or pressed it themselves.
    const stranger = browser(lab);
    const planted = await codePath(lab, link.id, await begin(lab, visitor, link.id));
    expect((await stranger.get(planted)).headers.get("location")).toBe(failed);
    expect(stranger.jar.size).toBe(0);
    const plantedAgain = await codePath(lab, link.id, await begin(lab, visitor, link.id));
    await begin(lab, stranger, link.id);
    expect((await stranger.get(plantedAgain)).headers.get("location")).toBe(failed);

    const late = await codePath(lab, link.id, await begin(lab, visitor, link.id));
    lab.clock.at += 61 * 1000;
    expect((await visitor.get(late)).headers.get("location")).toBe(failed);
    visitor.jar.clear();
    expect(await (await visitor.get(failed)).text()).toContain("bring your AdminBot sign-in here");
  });

  it("gives a code only to a member's own session, for a real meeting", async () => {
    const { lab, link, visitor } = await start();
    const state = await begin(lab, visitor, link.id);
    expect((await askForCode(lab, link.id, state, "nonsense")).status).toBe(401);
    expect((await askForCode(lab, link.id, state, SERVICE_TOKEN)).status).toBe(401);
    expect((await askForCode(lab, "zzzzzzzzzz", state)).status).toBe(404);
    expect((await askForCode(lab, link.id, "short")).status).toBe(400);

    const viewing = await fetch(`${lab.baseUrl}/auth/impersonate`, {
      method: "POST",
      headers: as(lab, "zhijing"),
      body: JSON.stringify({ member_id: "ada" }),
    });
    expect(viewing.status).toBe(200);
    const { session_token } = (await viewing.json()) as { session_token: string };
    expect((await askForCode(lab, link.id, state, session_token)).status).toBe(403);
  });

  it("signs in on this host when there is no separate Control UI", async () => {
    const { lab, link, visitor } = await start();
    vi.stubEnv("ADMINBOT_CONTROL_UI_URL", lab.baseUrl);
    const left = await visitor.get(`/m/${link.id}?signin=1`);
    expect(left.headers.get("location")).toBe(
      `/adminbot?next=${encodeURIComponent(`/m/${link.id}`)}`,
    );
    expect((await visitor.get(left.headers.get("location") ?? "")).status).toBe(200);
  });
});
