import { afterEach, describe, expect, it, vi } from "vitest";
import { calendarMembershipReader } from "../connectors/calendar-membership.js";
import { createGogAdminBotExecutor } from "../connectors/gog.js";
import { resolveGroupMeetingEventId } from "../contracts/group-meeting.js";
import {
  hasLabCalendarAccess,
  ineligibleCalendarEmails,
  isRestrictedCalendarEvent,
} from "./service.calendar-membership.js";
import { AdminBotMemoryStore, AdminBotService } from "./service.js";

const CALENDAR = "lab@example.org";
// The one eligible member with a Google account already holds the share, so these event tests see
// no grant writes.
const SHARED = async () => [
  { id: "full", role: "reader", scope: { type: "user", value: "full-calendar@example.org" } },
];
afterEach(() => vi.unstubAllEnvs());
function lab() {
  vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
  const events = [
    {
      id: resolveGroupMeetingEventId(),
      organizer: { email: CALENDAR },
      attendees: [
        { email: CALENDAR, organizer: true },
        { email: "full-calendar@example.org", responseStatus: "accepted", optional: true },
        { email: "major@example.org" },
        { email: "alumni@example.org" },
        { email: "minor@example.org" },
        { email: "unknown@example.org" },
        { email: "room@example.org", resource: true },
      ],
    },
  ];
  const capture = vi.fn(async (args: string[]) => {
    const method = args.find((arg) => arg.startsWith("calendar.events."));
    return JSON.stringify(
      method === "calendar.events.list" ? { kind: "calendar#events", items: events } : events[0],
    );
  });
  const run = vi.fn(async (args: string[]) => {
    events[0].attendees = JSON.parse(args[args.indexOf("--body") + 1]).attendees;
  });
  const store = new AdminBotMemoryStore();
  const service = new AdminBotService(store, {
    executor: createGogAdminBotExecutor({ capture, run }),
  });
  for (const [id, member_type] of [
    ["full", "full"],
    ["major", "coauthor-major"],
    ["alumni", "full, alumni"],
    ["minor", "coauthor-minor"],
  ]) {
    const result = service.upsertLabMember({
      id,
      name: id,
      email: `${id}@example.org`,
      member_type,
      privilege_level: "member",
      ...(id === "full" ? { calendar_email: "full-calendar@example.org" } : {}),
    });
    if (!result.ok) {
      throw new Error(result.error.message);
    }
  }
  return { events, capture, run, store, service, read: calendarMembershipReader(capture) };
}
describe("Sunday lab calendar membership", () => {
  it("removes only known ineligible guests, preserving external speakers, eligible alumni, organizer, rooms and RSVPs", async () => {
    const { service, read, run, events, store } = lab();
    const result = await service.syncLabCalendarMembership(CALENDAR, read, SHARED);
    expect(result.failed).toEqual([]);
    expect(result.removed[0].emails).toEqual(["minor@example.org"]);
    expect(events[0].attendees.map((a) => a.email)).toEqual([
      CALENDAR,
      "full-calendar@example.org",
      "major@example.org",
      "alumni@example.org",
      "unknown@example.org",
      "room@example.org",
    ]);
    expect(events[0].attendees[1]).toMatchObject({ responseStatus: "accepted", optional: true });
    expect(run).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(run.mock.calls[0][0][run.mock.calls[0][0].indexOf("--params") + 1]).sendUpdates,
    ).toBe("none");
    expect(store.listProposalsByType("calendar.remove_attendees")[0]).toMatchObject({
      status: "executed",
      risk_tier: "T3",
      approvals: [{ approver_id: "system:weekly-calendar-membership-policy" }],
    });
    await service.syncLabCalendarMembership(CALENDAR, read, SHARED);
    expect(run).toHaveBeenCalledTimes(1);
    // Being re-added later must be corrected even within the same week.
    events[0].attendees.push({ email: "minor@example.org" });
    await service.syncLabCalendarMembership(CALENDAR, read, SHARED);
    expect(run).toHaveBeenCalledTimes(2);
  });
  it("fails closed on a failed inventory or empty member database", async () => {
    const { service, run, read } = lab();
    await expect(
      service.syncLabCalendarMembership(
        CALENDAR,
        async () => {
          throw new Error("no Google access");
        },
        async () => [],
      ),
    ).rejects.toThrow("no Google access");
    await expect(
      new AdminBotService().syncLabCalendarMembership(CALENDAR, read, SHARED),
    ).rejects.toThrow("empty member database");
    expect(run).not.toHaveBeenCalled();
  });
  it("reports failed writes without recording execution", async () => {
    const { service, run, read, store } = lab();
    run.mockRejectedValue(new Error("permission denied"));
    const result = await service.syncLabCalendarMembership(CALENDAR, read, SHARED);
    expect(result.failed).toHaveLength(1);
    expect(result.removed).toEqual([]);
    expect(store.listProposalsByType("calendar.remove_attendees")[0].status).not.toBe("executed");
  });
  it("shares concurrent passes", async () => {
    const { service, read, run } = lab();
    await Promise.all([
      service.syncLabCalendarMembership(CALENDAR, read, SHARED),
      service.syncLabCalendarMembership(CALENDAR, read, SHARED),
    ]);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it.each(["full@example.org", "outside@example.org"])(
    "refuses cleanup of eligible or unmatched address %s",
    async (email) => {
      const { service, run } = lab();
      const proposal = service.createProposal({
        type: "calendar.remove_attendees",
        summary: "Stale cleanup",
        proposed_payload: {
          calendar_id: CALENDAR,
          event_id: resolveGroupMeetingEventId(),
          removed_attendees: [email],
          membership_filter: true,
        },
      });
      if (!proposal.ok) {
        throw new Error(proposal.error.message);
      }
      service.approve(proposal.payload.id, {
        payload_hash: proposal.payload.payload_hash,
        approver_id: "admin",
        approver_role: "admin",
      });
      expect(await service.execute(proposal.payload.id, { dry_run: false })).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(run).not.toHaveBeenCalled();
    },
  );
  it.each(["full", "coauthor-major", "own-pace-advisee", "coauthor-minor", "", "external-guest"])(
    "enforces calendar invitations for %s",
    async (member_type) => {
      vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
      try {
        const execute = vi.fn(async () => ({ handled: true }));
        const service = new AdminBotService(undefined, { executor: { execute } });
        service.upsertLabMember({
          id: "person",
          name: "Person",
          member_type,
          email: member_type === "external-guest" ? "other@example.org" : "person@example.org",
          privilege_level: "member",
        });
        const proposal = service.createProposal({
          type: "calendar.add_attendees",
          summary: "Invite",
          proposed_payload: {
            calendar_id: CALENDAR,
            event_id: resolveGroupMeetingEventId(),
            attendees: ["person@example.org"],
          },
        });
        if (!proposal.ok) {
          throw new Error(proposal.error.message);
        }
        service.approve(proposal.payload.id, {
          payload_hash: proposal.payload.payload_hash,
          approver_id: "admin",
          approver_role: "admin",
        });
        const result = await service.execute(proposal.payload.id, { dry_run: false });
        expect(result.ok).toBe(
          ["full", "coauthor-major", "own-pace-advisee", "external-guest"].includes(member_type),
        );
        expect(execute).toHaveBeenCalledTimes(result.ok ? 1 : 0);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
  // An alumnus the type rule leaves out, invited to the Monday meeting by an admin's standing
  // calendar grant on their record. Without the grant the invite is refused; with it, it executes
  // and the weekly sync leaves them on the event.
  it.each([false, true])("honors an admin's calendar access override (%s)", async (override) => {
    const alum = {
      id: "alum",
      name: "Alum",
      email: "alum@example.org",
      member_type: "alumni",
      privilege_level: "member" as const,
      ...(override
        ? {
            access_overrides: [
              { service: "calendar", access: "view" as const, scope: "group_meeting" },
            ],
          }
        : {}),
    };
    // The invite check, against a stub executor so only the policy decides.
    vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
    const execute = vi.fn(async () => ({ handled: true }));
    const inviter = new AdminBotService(undefined, { executor: { execute } });
    inviter.upsertLabMember(alum);
    const proposal = inviter.createProposal({
      type: "calendar.add_attendees",
      summary: "Invite",
      proposed_payload: {
        calendar_id: CALENDAR,
        event_id: resolveGroupMeetingEventId(),
        attendees: ["alum@example.org"],
      },
    });
    if (!proposal.ok) {
      throw new Error(proposal.error.message);
    }
    inviter.approve(proposal.payload.id, {
      payload_hash: proposal.payload.payload_hash,
      approver_id: "admin",
      approver_role: "admin",
    });
    expect((await inviter.execute(proposal.payload.id, { dry_run: false })).ok).toBe(override);
    expect(execute).toHaveBeenCalledTimes(override ? 1 : 0);

    // And the weekly sync leaves an overridden alumnus on the Monday event.
    const { service, read, events } = lab();
    service.upsertLabMember(alum);
    events[0].attendees.push({ email: "alum@example.org" });
    const result = await service.syncLabCalendarMembership(CALENDAR, read, SHARED);
    expect(result.removed[0].emails).toEqual(
      override ? ["minor@example.org"] : ["minor@example.org", "alum@example.org"],
    );
  });

  it("does not count an override of access none", async () => {
    vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
    const service = new AdminBotService(undefined, {
      executor: { execute: vi.fn(async () => ({ handled: true })) },
    });
    service.upsertLabMember({
      id: "alum",
      name: "Alum",
      email: "alum@example.org",
      member_type: "alumni",
      access_overrides: [{ service: "calendar", access: "none" }],
    });
    const proposed = service.createProposal({
      type: "calendar.grant_lab_calendar",
      summary: "Grant",
      proposed_payload: { email: "alum@example.org", member_id: "alum" },
    });
    if (!proposed.ok) {
      throw new Error(proposed.error.message);
    }
    service.approve(proposed.payload.id, {
      payload_hash: proposed.payload.payload_hash,
      approver_role: "admin",
      approver_id: "test",
    });
    expect((await service.execute(proposed.payload.id, { dry_run: false })).ok).toBe(false);
  });
});

describe("calendar invitation batch filtering", () => {
  it.each([CALENDAR, "other@example.org"])(
    "filters themed-channel candidates only on the lab calendar (%s)",
    async (calendarId) => {
      vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
      try {
        const execute = vi.fn(async () => ({ handled: true }));
        const store = new AdminBotMemoryStore();
        const service = new AdminBotService(store, { executor: { execute } });
        for (const type of ["full", "coauthor-minor"]) {
          service.upsertLabMember({
            id: type,
            name: type,
            member_type: type,
            slack_user_id: type,
            email: `${type}@example.org`,
          });
        }
        const result = await service.syncThemedMeetingInvites("test", {
          calendarId,
          meetings: [
            { event_id: resolveGroupMeetingEventId(), summary: "Theme: Causal Inference" },
          ],
          channels: [
            { channel: "meeting-causal-inference", slack_user_ids: ["full", "coauthor-minor"] },
          ],
        });
        expect(result.ok).toBe(true);
        const proposal = store.listProposalsByType("calendar.add_attendees")[0];
        expect(proposal.proposed_payload).toMatchObject({
          attendees:
            calendarId === CALENDAR
              ? ["full@example.org"]
              : ["coauthor-minor@example.org", "full@example.org"],
        });
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_id: "admin",
          approver_role: "admin",
        });
        expect((await service.execute(proposal.id, { dry_run: false })).ok).toBe(true);
        expect(execute).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("leaves research-theme invitations unrestricted", async () => {
    vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
    try {
      const execute = vi.fn(async () => ({ handled: true }));
      const store = new AdminBotMemoryStore();
      const service = new AdminBotService(store, { executor: { execute } });
      for (const type of ["full", "coauthor-minor"]) {
        service.upsertLabMember({
          id: type,
          name: type,
          member_type: type,
          email: `${type}@example.org`,
          research_topics: ["Multi-Agent Systems"],
        });
      }
      service.sweepResearchThemeInvites(
        {
          calendarId: CALENDAR,
          meetings: [
            {
              event_id: "theme-event",
              summary: "Theme: Multi-Agent Weekly",
              attendees: ["coauthor-minor@example.org", "speaker@example.org"],
            },
          ],
        },
        "test",
      );
      const proposal = store.listProposalsByType("calendar.add_attendees")[0];
      expect(proposal.proposed_payload).toMatchObject({
        attendees: ["coauthor-minor@example.org", "full@example.org", "speaker@example.org"],
      });
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_id: "admin",
        approver_role: "admin",
      });
      expect((await service.execute(proposal.id, { dry_run: false })).ok).toBe(true);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("revised calendar scope", () => {
  it("cleans Monday but leaves social and other events untouched", async () => {
    const { service, read, events, run } = lab();
    const social = { ...events[0], id: "social" };
    const result = await service.syncLabCalendarMembership(
      CALENDAR,
      async () => [social, { ...events[0], id: "project" }, ...(await read(CALENDAR))],
      async () => [],
    );
    expect(result.removed.map((row) => row.event_id)).toEqual([resolveGroupMeetingEventId()]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(social.attendees.some((a) => a.email === "minor@example.org")).toBe(true);
  });

  it("revokes only known ineligible direct subscriptions through approved proposals", async () => {
    vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
    try {
      const store = new AdminBotMemoryStore();
      const execute = vi.fn(async () => ({ handled: true }));
      const service = new AdminBotService(store, { executor: { execute } });
      for (const member_type of ["full", "coauthor-minor"]) {
        service.upsertLabMember({
          id: member_type,
          name: member_type,
          member_type,
          email: `${member_type}@example.org`,
        });
      }
      const result = await service.syncLabCalendarMembership(
        CALENDAR,
        async () => [],
        async () => [
          {
            id: "minor",
            role: "reader",
            scope: { type: "user", value: "coauthor-minor@example.org" },
          },
          { id: "full", role: "reader", scope: { type: "user", value: "full@example.org" } },
          { id: "guest", role: "reader", scope: { type: "user", value: "guest@example.org" } },
          {
            id: "owner",
            role: "owner",
            scope: { type: "user", value: "coauthor-minor@example.org" },
          },
          {
            id: "group",
            role: "reader",
            scope: { type: "group", value: "coauthor-minor@example.org" },
          },
        ],
      );
      expect(result.failed).toEqual([]);
      expect(result.revoked).toHaveLength(1);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(store.listProposalsByType("calendar.revoke_lab_calendar")[0]).toMatchObject({
        status: "executed",
        risk_tier: "T3",
        approvals: [{ approver_id: "system:weekly-calendar-membership-policy" }],
        proposed_payload: { email: "coauthor-minor@example.org", rule_id: "minor" },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shares the lab calendar with each eligible member's Google account, never a login", async () => {
    vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
    try {
      const store = new AdminBotMemoryStore();
      const execute = vi.fn(async () => ({ handled: true }));
      const service = new AdminBotService(store, { executor: { execute } });
      for (const [id, fields] of [
        ["gmail", {}],
        ["explicit", { calendar_email: "explicit@workspace.example.org" }],
        ["shared", { calendar_email: "shared@gmail.com" }],
        ["dept", { correspondence_email: "dept@utoronto.example" }],
      ] as const) {
        service.upsertLabMember({
          id,
          name: id,
          member_type: "full",
          email: `${id}@cs.example.org`,
          ...fields,
        });
      }
      // A legacy free-text row: today's form refuses a personal correspondence address, but the
      // roster still carries ones written before that rule, and the Gmail in it is a Google account.
      const legacy = store.getLabMember("gmail");
      if (!legacy) {
        throw new Error("fixture missing");
      }
      store.saveLabMember({
        ...legacy,
        correspondence_email: "gmail.person@umontreal.example / Gmail.Person@gmail.com",
      });
      const result = await service.syncLabCalendarMembership(
        CALENDAR,
        async () => [],
        async () => [
          // Case differs from the roster; still the same Google account.
          { id: "s", role: "reader", scope: { type: "user", value: "SHARED@gmail.com" } },
          // A share to the departmental login is not access, and is left alone rather than counted.
          { id: "d", role: "reader", scope: { type: "user", value: "gmail@cs.example.org" } },
        ],
      );
      expect(result.failed).toEqual([]);
      expect(
        result.granted
          .map((row) => [row.member_id, row.email])
          .toSorted((a, b) => a[0].localeCompare(b[0])),
      ).toEqual([
        ["explicit", "explicit@workspace.example.org"],
        ["gmail", "Gmail.Person@gmail.com"],
      ]);
      expect(result.needs_gmail.map((row) => row.member_id)).toEqual(["dept"]);
      expect(store.listProposalsByType("calendar.grant_lab_calendar")[0]).toMatchObject({
        status: "executed",
        approvals: [{ approver_id: "system:lab-calendar-access-policy" }],
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not start writes if the ACL inventory fails", async () => {
    const { service, read, run } = lab();
    await expect(
      service.syncLabCalendarMembership(CALENDAR, read, async () => {
        throw new Error("ACL access denied");
      }),
    ).rejects.toThrow("ACL access denied");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("hasLabCalendarAccess", () => {
  it("counts a matching user share or a calendar-wide one, at reader or above", () => {
    const rule = (role: string, type: string, value?: string) => ({
      id: "r",
      role,
      scope: { type, ...(value ? { value } : {}) },
    });
    expect(hasLabCalendarAccess([rule("reader", "user", "A@gmail.com")], "a@gmail.com")).toBe(true);
    expect(hasLabCalendarAccess([rule("writer", "user", "a@gmail.com")], "a@gmail.com")).toBe(true);
    expect(
      hasLabCalendarAccess(
        [rule("writerWithoutPrivateAccess", "user", "a@gmail.com")],
        "a@gmail.com",
      ),
    ).toBe(true);
    expect(hasLabCalendarAccess([rule("reader", "default")], "a@gmail.com")).toBe(true);
    expect(
      hasLabCalendarAccess([rule("freeBusyReader", "user", "a@gmail.com")], "a@gmail.com"),
    ).toBe(false);
    expect(hasLabCalendarAccess([rule("reader", "user", "b@gmail.com")], "a@gmail.com")).toBe(
      false,
    );
  });
});

describe("subscription authorization", () => {
  it.each(["full", "coauthor-major", "coauthor-minor", "own-pace-advisee"])(
    "gates subscription grants for %s",
    async (member_type) => {
      const store = new AdminBotMemoryStore();
      const execute = vi.fn(async () => ({ handled: true }));
      const service = new AdminBotService(store, { executor: { execute } });
      service.upsertLabMember({
        id: "person",
        name: "Person",
        email: "person@example.org",
        member_type,
      });
      const proposed = service.createProposal({
        type: "calendar.grant_lab_calendar",
        summary: "Grant",
        proposed_payload: { email: "person@example.org", member_id: "person" },
      });
      if (!proposed.ok) {
        throw new Error(proposed.error.message);
      }
      service.approve(proposed.payload.id, {
        payload_hash: proposed.payload.payload_hash,
        approver_role: "admin",
        approver_id: "test",
      });
      const result = await service.execute(proposed.payload.id, { dry_run: false });
      expect(result.ok).toBe(["full", "coauthor-major", "own-pace-advisee"].includes(member_type));
      expect(execute).toHaveBeenCalledTimes(result.ok ? 1 : 0);
    },
  );
  it("requires approval, honors dry-run, and blocks a stale revocation", async () => {
    vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
    const store = new AdminBotMemoryStore();
    const execute = vi.fn(async () => ({ handled: true }));
    const service = new AdminBotService(store, { executor: { execute } });
    service.upsertLabMember({
      id: "person",
      name: "Person",
      email: "person@example.org",
      member_type: "coauthor-minor",
    });
    const proposed = service.createProposal({
      type: "calendar.revoke_lab_calendar",
      summary: "Revoke",
      proposed_payload: { calendar_id: CALENDAR, email: "person@example.org", rule_id: "rule" },
    });
    if (!proposed.ok) {
      throw new Error(proposed.error.message);
    }
    expect((await service.execute(proposed.payload.id, { dry_run: false })).ok).toBe(false);
    service.approve(proposed.payload.id, {
      payload_hash: proposed.payload.payload_hash,
      approver_role: "admin",
      approver_id: "test",
    });
    await service.execute(proposed.payload.id, { dry_run: true });
    expect(execute).not.toHaveBeenCalled();
    service.upsertLabMember({
      id: "person",
      name: "Person",
      email: "person@example.org",
      member_type: "full",
    });
    expect((await service.execute(proposed.payload.id, { dry_run: false })).ok).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });
});

it("recognizes Monday occurrences and split series without matching unrelated events", () => {
  const id = resolveGroupMeetingEventId();
  expect(isRestrictedCalendarEvent(`${id}_20261012T133000Z`)).toBe(true);
  expect(isRestrictedCalendarEvent(`${id}_R20261012T133000`)).toBe(true);
  expect(isRestrictedCalendarEvent("exception", `${id}_R20261012T133000`)).toBe(true);
  expect(isRestrictedCalendarEvent(`${id}_unrelated`)).toBe(false);
  expect(isRestrictedCalendarEvent("social")).toBe(false);
});

describe("professors on the lab calendar", () => {
  const member = (id: string, member_type: string, role?: string) => ({
    id,
    name: id,
    member_type,
    email: `${id}@example.org`,
    ...(role ? { role } : {}),
  });

  it("never removes a professor, whatever their Member Type", () => {
    const ineligible = ineligibleCalendarEmails([
      member("prof", "coauthor-minor", "Professor"),
      member("prof-too", "external-prof", "Postdoc, Professor"),
      member("student", "coauthor-minor", "PhD Student"),
    ]);
    expect(ineligible.has("prof@example.org")).toBe(false);
    expect(ineligible.has("prof-too@example.org")).toBe(false);
    // Everyone else the type rule leaves out is still removable.
    expect(ineligible.has("student@example.org")).toBe(true);
  });

  it("keeps a professor's existing share but never grants one", async () => {
    vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
    try {
      const store = new AdminBotMemoryStore();
      const execute = vi.fn(async () => ({ handled: true }));
      const service = new AdminBotService(store, { executor: { execute } });
      for (const id of ["prof-on", "prof-off"]) {
        service.upsertLabMember({
          ...member(id, "coauthor-minor", "Professor"),
          calendar_email: `${id}@gmail.com`,
        });
      }
      service.upsertLabMember({ ...member("minor", "coauthor-minor", "PhD Student"), calendar_email: "minor@gmail.com" });
      const result = await service.syncLabCalendarMembership(
        CALENDAR,
        async () => [],
        async () => [
          { id: "p", role: "reader", scope: { type: "user", value: "prof-on@example.org" } },
          { id: "m", role: "reader", scope: { type: "user", value: "minor@example.org" } },
        ],
      );
      expect(result.failed).toEqual([]);
      // The professor who is on the calendar stays; the non-professor coauthor is taken off.
      expect(result.revoked.map((row) => row.email)).toEqual(["minor@example.org"]);
      // And the professor who is not on it is not added.
      expect(result.granted).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

