// Reads the lab calendar's recurring meetings whole, and writes AdminBot's note into one invite.
//
// The write touches nothing but `description`. `gog calendar update` is not used: it resends the
// guest list and resets every answer to "needs a reply". Guests are never emailed about it.
import { createHash } from "node:crypto";
import type { CheckinCalendarEvent } from "../workflows/meetings/checkin-calendar.js";
import { planCheckinNote, zoomRoomsIn } from "../workflows/meetings/checkin-note.js";
import { calendarApiArgs } from "./calendar-membership.js";

type Capture = (args: string[]) => Promise<string>;
export type CheckinCalendarReader = (calendarId: string) => Promise<CheckinCalendarEvent[]>;

/**
 * How far back changed meetings are read. Google drops an instance from a listing once it is over,
 * so reading from this moment would forget at noon that this morning's meeting was cancelled.
 */
const READ_BACK_DAYS = 8;

export function checkinNoteHash(description: string | undefined): string {
  return createHash("sha256")
    .update(description ?? "")
    .digest("hex");
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function parseCheckinEvent(value: unknown, calendarId: string): CheckinCalendarEvent {
  const event = record(value);
  const id = text(event.id);
  if (!id) {
    throw new Error("Calendar event has no ID");
  }
  const organizer = record(event.organizer);
  const start = record(event.start);
  const original = record(event.originalStartTime);
  const entryPoints = record(event.conferenceData).entryPoints;
  return {
    id,
    status: text(event.status),
    summary: text(event.summary),
    description: text(event.description),
    location: text(event.location),
    organized_here:
      organizer.self === true ||
      text(organizer.email)?.toLowerCase() === calendarId.trim().toLowerCase(),
    visibility: text(event.visibility),
    event_type: text(event.eventType),
    ...(Array.isArray(event.recurrence)
      ? { recurrence: event.recurrence.filter((line) => typeof line === "string") }
      : {}),
    recurring_event_id: text(event.recurringEventId),
    original_start: text(original.dateTime) ?? text(original.date),
    start: text(start.dateTime) ?? text(start.date),
    timezone: text(start.timeZone),
    conference_urls: (Array.isArray(entryPoints) ? entryPoints : [])
      .map(record)
      .filter((entry) => entry.entryPointType === "video")
      .flatMap((entry) => text(entry.uri) ?? []),
  };
}

export function checkinCalendarReader(capture: Capture): CheckinCalendarReader {
  return async (calendarId) => {
    const events: CheckinCalendarEvent[] = [];
    const seen = new Set<string>();
    const timeMin = new Date(Date.now() - READ_BACK_DAYS * 86_400_000).toISOString();
    let pageToken: string | undefined;
    do {
      const body = JSON.parse(
        await capture(
          calendarApiArgs("list", {
            calendarId,
            timeMin,
            // Parents and changed instances, not every week: the pattern itself is what is needed.
            // Cancelled instances of a live series are in this listing even without showDeleted.
            singleEvents: false,
            showDeleted: false,
            // Whole events with long guest lists must stay under gog's output limit.
            maxResults: 50,
            ...(pageToken ? { pageToken } : {}),
          }),
        ),
      ) as { kind?: unknown; items?: unknown; nextPageToken?: unknown };
      if (
        body?.kind !== "calendar#events" ||
        (body.items !== undefined && !Array.isArray(body.items))
      ) {
        throw new Error("Calendar returned an invalid event list");
      }
      events.push(...(body.items ?? []).map((item) => parseCheckinEvent(item, calendarId)));
      if (body.nextPageToken !== undefined && typeof body.nextPageToken !== "string") {
        throw new Error("Invalid calendar pagination token");
      }
      pageToken = body.nextPageToken || undefined;
      if (pageToken && seen.has(pageToken)) {
        throw new Error("Invalid calendar pagination token");
      }
      if (pageToken) {
        seen.add(pageToken);
      }
    } while (pageToken);
    return events;
  };
}

function payloadText(payload: Record<string, unknown>, key: string): string {
  const value = text(payload[key]);
  if (!value) {
    throw new Error(`calendar.set_checkin_note needs ${key}`);
  }
  return value;
}

/**
 * Puts the check-in note into one invite. The invite is read first and the write refused when it is
 * not the one that was approved: its text changed since, or the Zoom room the check-in page forwards
 * to is not the invite's own. It is read again afterwards, so "executed" means the note is there.
 */
export async function setCheckinNote(
  payload: Record<string, unknown>,
  capture: Capture,
  run: (args: string[]) => Promise<unknown>,
): Promise<void> {
  const calendarId = payloadText(payload, "calendar_id");
  const eventId = payloadText(payload, "event_id");
  const note = {
    checkin_url: payloadText(payload, "checkin_url"),
    zoom_join_url: payloadText(payload, "zoom_join_url"),
  };
  const approvedHash = payloadText(payload, "description_sha256");
  const read = async () => {
    const event = parseCheckinEvent(
      JSON.parse(await capture(calendarApiArgs("get", { calendarId, eventId }))),
      calendarId,
    );
    if (event.id !== eventId) {
      throw new Error("Calendar returned the wrong event");
    }
    return event;
  };
  const before = await read();
  if (before.status === "cancelled" || !before.organized_here) {
    throw new Error("The meeting is cancelled or belongs to another calendar");
  }
  const rooms = zoomRoomsIn(before);
  if (rooms.length !== 1 || rooms[0] !== note.zoom_join_url) {
    throw new Error("The invite's Zoom link changed; the next check files a new update");
  }
  const plan = planCheckinNote(before.description ?? "", note);
  if (plan.state === "current") {
    return;
  }
  if (plan.state === "refused") {
    throw new Error(plan.reason);
  }
  if (checkinNoteHash(before.description) !== approvedHash) {
    throw new Error("The invite's text changed; the next check files a new update");
  }
  await run([
    ...calendarApiArgs("patch", { calendarId, eventId, sendUpdates: "none" }),
    "--allow-write",
    "--force",
    "--body",
    JSON.stringify({ description: plan.description }),
  ]);
  if (planCheckinNote((await read()).description ?? "", note).state !== "current") {
    throw new Error("The calendar did not keep the check-in link");
  }
}
