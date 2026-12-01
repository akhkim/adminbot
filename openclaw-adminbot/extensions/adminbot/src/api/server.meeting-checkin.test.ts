// The meeting check-in link over real HTTP: the public page, the redirect to Zoom, the window, the
// rate limit, and the admin side that reads check-ins and maps unmatched names.
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdminBotMeetingCheckinLink } from "../contracts/meeting-checkins.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import type { AdminBotMeetingCheckinOverview } from "../kernel/service.meeting-checkins.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const PASSWORD = "correcthorse";
const ZOOM = "https://utoronto.zoom.us/j/1234567890?pwd=abc";
const TOPIC = "Weekly Lab Meeting";

// Monday 30 November 2026, 09:30 in Toronto (EST, UTC-5).
const MEETING_START = Date.parse("2026-11-30T14:30:00.000Z");
const minutes = (n: number) => n * 60 * 1000;

const running: { mock: ReturnType<typeof createAdminBotMockService>; cleanup: string }[] = [];

afterEach(async () => {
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
  ["zhijing", "Zhijing Jin", "admin"],
] as const;

async function startLab(): Promise<Lab> {
  const clock = { at: MEETING_START };
  const sensitiveInfoPath = path.join(
    os.tmpdir(),
    `adminbot-meeting-checkin-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
  );
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    sensitiveInfoPath,
    now: () => new Date(clock.at),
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
      withCompleteProfile({ id, name, email: `${id}@cs.toronto.edu`, privilege_level: privilege }),
    );
    if (!seeded.ok) {
      throw new Error(seeded.error.message);
    }
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `${id}@cs.toronto.edu`, password: PASSWORD }),
    });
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
  return fetch(`${lab.baseUrl}/m/${token}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: lab.baseUrl,
      ...(ip ? { "X-Forwarded-For": ip } : {}),
    },
    body: new URLSearchParams({ name }).toString(),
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

    const posted = await checkIn(lab, link.id, "  ada   lovelace ");
    expect(posted.status).toBe(200);
    expect(posted.headers.get("cache-control")).toBe("no-store");
    const confirmed = await posted.text();
    expect(confirmed).toContain("Checked in on time at 09:30");
    expect(confirmed).toContain(`content="2;url=${ZOOM}"`);
    expect(confirmed).toContain(`href="${ZOOM}"`);
    expect(confirmed).not.toContain("couldn't match");

    const day = await overview(lab);
    expect(day.occurrence_date).toBe("2026-11-30");
    expect(day.checkins).toHaveLength(1);
    expect(day.checkins[0]).toMatchObject({
      display_name: "ada lovelace",
      member_id: "ada",
      status: "on_time",
    });
    expect(day.unmatched).toEqual([]);

    // A second press, or a reload that re-posts, is the same check-in, and says so.
    lab.clock.at = MEETING_START + minutes(12);
    const again = await checkIn(lab, link.id, "Ada Lovelace");
    expect(again.status).toBe(200);
    const repeat = await again.text();
    expect(repeat).toContain("You&#39;re already checked in (on time at 09:30)");
    expect(repeat).toContain(`url=${ZOOM}`);
    expect((await overview(lab)).checkins).toHaveLength(1);
  });

  it("is on time inside the window, late later that day, and only a redirect on other days", async () => {
    const lab = await startLab();
    const link = await createLink(lab);

    lab.clock.at = MEETING_START - minutes(10);
    expect(await (await checkIn(lab, link.id, "Ada Lovelace")).text()).toContain(
      "Checked in on time at 09:20",
    );
    lab.clock.at = MEETING_START + minutes(20);
    const late = await (await checkIn(lab, link.id, "Zhijing Jin")).text();
    expect(late).toContain("Checked in late at 09:50");
    expect(late).toContain("The meeting started at 09:30");
    const monday = await overview(lab);
    expect(monday.checkins.map((row) => [row.member_id, row.status])).toEqual([
      ["ada", "on_time"],
      ["zhijing", "late"],
    ]);

    // Before the window opens, and on a Tuesday, the link is just the Zoom link.
    for (const at of [MEETING_START - minutes(11), MEETING_START + minutes(24 * 60)]) {
      lab.clock.at = at;
      const page = await fetch(`${lab.baseUrl}/m/${link.id}`, { redirect: "manual" });
      expect(page.status).toBe(302);
      expect(page.headers.get("location")).toBe(ZOOM);
      const posted = await checkIn(lab, link.id, "Someone Else");
      expect(posted.status).toBe(303);
    }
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
    expect(unknownPage).toContain("Checked in on time at 09:30");
    expect(unknownPage).toContain("couldn&#39;t match that name to a lab member");
    expect(unknownPage).toContain(`content="6;url=${ZOOM}"`);
    const before = await overview(lab);
    expect(before.unmatched.map((row) => row.display_name)).toEqual(["AL (iPad)"]);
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
    const attendees = record.ok ? record.payload.attendees : [];
    // A participant report outranks a check-in; a check-in outranks what the vision model saw.
    expect(attendees.find((line) => line.member_id === "ada")?.source).toBe("participant_report");
    expect(attendees.find((line) => line.member_id === "zhijing")?.source).toBe("checkin");
    expect(attendees).toHaveLength(2);
  });

  it("suggests lab members' names only, and only for a known link", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const names = await fetch(`${lab.baseUrl}/m/${link.id}/names?q=lov`);
    expect(names.status).toBe(200);
    const body = (await names.json()) as { names: string[] };
    expect(body).toEqual({ names: ["Ada Lovelace"] });
    expect(JSON.stringify(body)).not.toContain("@");
    expect(await (await fetch(`${lab.baseUrl}/m/${link.id}/names?q=a`)).json()).toEqual({
      names: [],
    });
    expect((await fetch(`${lab.baseUrl}/m/NoSuchLink/names?q=ada`)).status).toBe(404);
    expect((await fetch(`${lab.baseUrl}/m/NoSuchLink`)).status).toBe(404);
  });

  it("refuses an empty name and rate-limits one address", async () => {
    const lab = await startLab();
    const link = await createLink(lab);
    const empty = await checkIn(lab, link.id, "   ");
    expect(empty.status).toBe(400);
    expect(await empty.text()).toContain("Enter your name");

    // The mock does not trust X-Forwarded-For, so every request here is one address.
    let limited: Response | undefined;
    for (let attempt = 0; attempt < 25 && !limited; attempt++) {
      const response = await checkIn(lab, link.id, `Visitor ${attempt}`);
      if (response.status === 429) {
        limited = response;
      }
    }
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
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
});
