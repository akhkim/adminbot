/** Google Calendar membership reads and writes; writes are called only by the approved executor. */
export type CalendarMemberEvent = {
  id: string;
  status?: string;
  recurringEventId?: string;
  organizer: { email: string };
  attendees: Array<Record<string, unknown> & { email: string }>;
};
export type CalendarMembershipReader = (calendarId: string) => Promise<CalendarMemberEvent[]>;
type Capture = (args: string[]) => Promise<string>;

/** `gog` arguments for one raw Calendar events call. */
export function calendarApiArgs(method: string, params: Record<string, unknown>) {
  return [
    "--json",
    "--no-input",
    "--enable-commands-exact",
    // gog refuses a discovery method unless the policy names it as well as `api.call`.
    `api.call,api.calendar.events.${method}`,
    "api",
    "call",
    "calendar",
    "v3",
    `calendar.events.${method}`,
    "--params",
    JSON.stringify(params),
    "--scope",
    "https://www.googleapis.com/auth/calendar",
  ];
}

export function parseMembershipEvent(value: unknown): CalendarMemberEvent {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid calendar event");
  }
  const event = value as Record<string, unknown>;
  if (typeof event.id !== "string" || !event.id) {
    throw new Error("Calendar event has no ID");
  }
  if (event.status === "cancelled") {
    return { id: event.id, status: "cancelled", organizer: { email: "" }, attendees: [] };
  }
  const organizer = event.organizer as { email?: unknown } | undefined;
  if (
    typeof organizer?.email !== "string" ||
    !organizer.email ||
    event.attendeesOmitted === true ||
    (event.attendees !== undefined && !Array.isArray(event.attendees))
  ) {
    throw new Error(`Incomplete calendar event ${event.id}`);
  }
  const attendees = (event.attendees ?? []) as unknown[];
  for (const attendee of attendees) {
    if (
      !attendee ||
      typeof attendee !== "object" ||
      typeof (attendee as Record<string, unknown>).email !== "string" ||
      !(attendee as { email: string }).email.trim()
    ) {
      throw new Error(`Invalid attendee in event ${event.id}`);
    }
  }
  return {
    id: event.id,
    organizer: { email: organizer.email },
    ...(typeof event.recurringEventId === "string"
      ? { recurringEventId: event.recurringEventId }
      : {}),
    attendees: attendees as CalendarMemberEvent["attendees"],
  };
}

export function protectedCalendarAttendee(
  event: CalendarMemberEvent,
  attendee: CalendarMemberEvent["attendees"][number],
  calendarId: string,
) {
  const email = attendee.email.trim().toLowerCase();
  return (
    attendee.resource === true ||
    attendee.organizer === true ||
    email === event.organizer.email.trim().toLowerCase() ||
    email === calendarId.trim().toLowerCase()
  );
}

export function calendarMembershipReader(capture: Capture): CalendarMembershipReader {
  return async (calendarId) => {
    const events = new Map<string, CalendarMemberEvent>();
    const seen = new Set<string>();
    let pageToken: string | undefined;
    const timeMin = new Date().toISOString();
    do {
      const body = JSON.parse(
        await capture(
          calendarApiArgs("list", {
            calendarId,
            timeMin,
            singleEvents: false,
            showDeleted: false,
            maxResults: 250,
            ...(pageToken ? { pageToken } : {}),
          }),
        ),
      );
      if (
        body.kind !== "calendar#events" ||
        (body.items !== undefined && !Array.isArray(body.items))
      ) {
        throw new Error("Calendar returned an invalid event list");
      }
      for (const item of body.items ?? []) {
        const event = parseMembershipEvent(item);
        if (event.status !== "cancelled") {
          events.set(event.id, event);
        }
      }
      pageToken = body.nextPageToken;
      if (pageToken !== undefined && (typeof pageToken !== "string" || seen.has(pageToken))) {
        throw new Error("Invalid calendar pagination token");
      }
      if (pageToken) {
        seen.add(pageToken);
      }
    } while (pageToken);
    return [...events.values()];
  };
}

export async function removeFilteredCalendarAttendees(
  payload: Record<string, unknown>,
  capture: Capture,
  run: (args: string[]) => Promise<unknown>,
) {
  const calendarId = payload.calendar_id;
  const eventId = payload.event_id;
  if (
    typeof calendarId !== "string" ||
    !calendarId ||
    typeof eventId !== "string" ||
    !eventId ||
    !Array.isArray(payload.removed_attendees) ||
    !payload.removed_attendees.every((email) => typeof email === "string" && email.trim())
  ) {
    throw new Error("Invalid calendar membership removal payload");
  }
  const removed = new Set(
    (payload.removed_attendees as string[]).map((email) => email.trim().toLowerCase()),
  );
  const event = parseMembershipEvent(
    JSON.parse(await capture(calendarApiArgs("get", { calendarId, eventId }))),
  );
  if (event.id !== eventId) {
    throw new Error("Calendar returned the wrong event");
  }
  if (event.status === "cancelled") {
    return;
  }
  // Re-read just before applying: subtract only approved addresses and preserve other guests,
  // RSVP states and optional/resource metadata. The ordinary gog update command drops these.
  const keep = event.attendees.filter(
    (attendee) =>
      protectedCalendarAttendee(event, attendee, calendarId) ||
      !removed.has(attendee.email.trim().toLowerCase()),
  );
  if (keep.length === event.attendees.length) {
    return;
  }
  await run([
    ...calendarApiArgs("patch", { calendarId, eventId, sendUpdates: "none" }),
    "--allow-write",
    "--force",
    "--body",
    JSON.stringify({ attendees: keep }),
  ]);
}

export type CalendarAccessRule = {
  id: string;
  role: string;
  scope: { type: string; value?: string };
};
export type CalendarAccessReader = (calendarId: string) => Promise<CalendarAccessRule[]>;

function aclArgs(method: string, params: Record<string, unknown>) {
  return calendarApiArgs(method, params).map((arg) =>
    arg.replace(`calendar.events.${method}`, `calendar.acl.${method}`),
  );
}

// Every role Google documents for a calendar ACL. `writerWithoutPrivateAccess` ("make changes to
// events" without seeing private details) is newer than the others; until it was listed here, two
// such shares on the lab calendar made every daily membership sync throw from October 2026 on. An
// unknown role still fails the read: guessing whether it can see events would decide both
// revocation and the "already has access" check.
const CALENDAR_ACCESS_ROLES = new Set([
  "none",
  "freeBusyReader",
  "reader",
  "writerWithoutPrivateAccess",
  "writer",
  "owner",
]);

function parseAccessRule(value: unknown): CalendarAccessRule {
  const rule = value as CalendarAccessRule | undefined;
  if (
    !rule ||
    typeof rule.id !== "string" ||
    !rule.id ||
    !CALENDAR_ACCESS_ROLES.has(rule.role) ||
    !["user", "group", "domain", "default"].includes(rule.scope?.type) ||
    (rule.scope.type !== "default" &&
      (typeof rule.scope.value !== "string" || !rule.scope.value.trim()))
  ) {
    // Name the role and scope type (never the rule ID or value: those carry the address) so the
    // next unfamiliar shape is diagnosable from the cron run summary alone.
    const shape = `role ${String(rule?.role).slice(0, 40)}, scope ${String(rule?.scope?.type).slice(0, 40)}`;
    throw new Error(`Invalid calendar sharing rule (${shape})`);
  }
  return rule;
}

export function calendarAccessReader(capture: Capture): CalendarAccessReader {
  return async (calendarId) => {
    const rules: CalendarAccessRule[] = [];
    const seen = new Set<string>();
    let pageToken: string | undefined;
    do {
      const body = JSON.parse(
        await capture(
          aclArgs("list", {
            calendarId,
            maxResults: 250,
            showDeleted: false,
            ...(pageToken ? { pageToken } : {}),
          }),
        ),
      );
      if (
        body.kind !== "calendar#acl" ||
        (body.items !== undefined && !Array.isArray(body.items))
      ) {
        throw new Error("Invalid calendar sharing list");
      }
      rules.push(...(body.items ?? []).map(parseAccessRule));
      pageToken = body.nextPageToken;
      if (pageToken !== undefined && (typeof pageToken !== "string" || seen.has(pageToken))) {
        throw new Error("Invalid calendar sharing pagination token");
      }
      if (pageToken) {
        seen.add(pageToken);
      }
    } while (pageToken);
    return rules;
  };
}

export async function revokeCalendarAccess(
  payload: Record<string, unknown>,
  capture: Capture,
  run: (args: string[]) => Promise<unknown>,
) {
  const { calendar_id: calendarId, rule_id: ruleId, email } = payload;
  if (
    typeof calendarId !== "string" ||
    !calendarId ||
    typeof ruleId !== "string" ||
    !ruleId ||
    typeof email !== "string" ||
    !email.trim()
  ) {
    throw new Error("Invalid calendar access revocation payload");
  }
  // A fresh complete read makes retries harmless and protects a rule promoted to owner.
  const rule = (await calendarAccessReader(capture)(calendarId)).find((item) => item.id === ruleId);
  if (!rule || rule.role === "none") {
    return;
  }
  if (
    rule.role === "owner" ||
    rule.scope.type !== "user" ||
    rule.scope.value?.trim().toLowerCase() !== email.trim().toLowerCase() ||
    email.trim().toLowerCase() === calendarId.trim().toLowerCase()
  ) {
    throw new Error("Calendar sharing rule changed; refusing revocation");
  }
  await run([...aclArgs("delete", { calendarId, ruleId }), "--allow-write", "--force"]);
}
