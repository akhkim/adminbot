// The one line AdminBot keeps at the top of a meeting's calendar invite, and the Zoom rooms an
// invite carries.
//
// The note is delimited by its own opening words and closing mark, so a later change replaces
// exactly what AdminBot wrote and every other character of the description stays as the organizer
// left it. The invite carries only the AdminBot link: the Zoom room stays where the organizer put
// it (Google's conferencing or the location), and the check-in page itself forwards to it.

const ZOOM_HOST = /(^|\.)(zoom\.us|zoom\.com|zoomgov\.com)$/iu;
const NOTE_START = "Check in and join with AdminBot:";
const NOTE_END = "(AdminBot keeps this line up to date.)";
/**
 * How the note used to end, when it was three lines with a "join on Zoom directly" fallback in the
 * middle. Recognised so the next sync replaces an old note with the one-line one, never adds a
 * second note beside it.
 */
const LEGACY_NOTE_END = "(AdminBot keeps these three lines up to date.)";
/** Google Calendar's own limit on an event description. */
const DESCRIPTION_MAX = 8192;

/** An https Zoom address, normalised, or undefined. */
export function zoomUrl(raw: string): string | undefined {
  let zoom: URL;
  try {
    zoom = new URL(raw);
  } catch {
    return undefined;
  }
  // Only Zoom: a public link that forwards anywhere an admin typed is an open redirect in waiting.
  return zoom.protocol === "https:" && ZOOM_HOST.test(zoom.hostname) ? zoom.toString() : undefined;
}

/** What makes two Zoom addresses the same room: the meeting number, or the personal name. */
export function zoomRoomKey(url: string): string {
  const path = URL.canParse(url) ? new URL(url).pathname : url;
  const [, kind = "", room = ""] = /^\/(j|s|w|my)\/([^/]+)/u.exec(path) ?? [];
  return kind === "my" ? `my:${room.toLowerCase()}` : room;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;|&#160;/giu, " ")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&quot;|&#34;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/&amp;/giu, "&");
}

function plainText(markup: string): string {
  return decodeEntities(markup.replace(/<[^>]*>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
}

type NoteSpan = { start: number; end: number };

/** Where the note sits, undefined when there is none, "edited" when its marks do not pair up. */
function noteSpan(description: string): NoteSpan | undefined | "edited" {
  const start = description.indexOf(NOTE_START);
  const ends = [NOTE_END, LEGACY_NOTE_END].flatMap((mark) => {
    const at = description.indexOf(mark);
    return at < 0 ? [] : [{ mark, at }];
  });
  if (start < 0 && !ends.length) {
    return undefined;
  }
  const [end] = ends;
  if (
    start < 0 ||
    !end ||
    ends.length > 1 ||
    end.at < start ||
    description.includes(NOTE_START, start + 1) ||
    description.includes(end.mark, end.at + 1)
  ) {
    return "edited";
  }
  return { start, end: end.at + end.mark.length };
}

/**
 * The distinct Zoom rooms an invite carries outside AdminBot's own note, best address first: the
 * calendar's conferencing, then the location, then the description, and for one room the address
 * that includes the passcode.
 */
export function zoomRoomsIn(event: {
  description?: string;
  location?: string;
  conference_urls: readonly string[];
}): string[] {
  const description = event.description ?? "";
  const span = noteSpan(description);
  const own =
    span && span !== "edited"
      ? `${description.slice(0, span.start)} ${description.slice(span.end)}`
      : description;
  const rooms = new Map<string, string>();
  for (const text of [...event.conference_urls, event.location ?? "", own]) {
    for (const [raw] of decodeEntities(text).matchAll(/https:\/\/[^\s<>"'()[\]]+/giu)) {
      const url = zoomUrl(raw.replace(/[.,;:!?]+$/u, ""));
      const key = url ? zoomRoomKey(url) : "";
      if (!url || !key) {
        continue;
      }
      const known = rooms.get(key);
      if (!known || (!/[?&]pwd=/u.test(known) && /[?&]pwd=/u.test(url))) {
        rooms.set(key, url);
      }
    }
  }
  return [...rooms.values()];
}

export type CheckinNotePlan =
  | { state: "current" }
  | { state: "write"; description: string }
  | { state: "refused"; reason: string };

/** What an invite's description should become so that it carries the note exactly once. */
export function planCheckinNote(
  description: string,
  note: { checkin_url: string },
): CheckinNotePlan {
  const span = noteSpan(description);
  if (span === "edited") {
    return {
      state: "refused",
      reason: "AdminBot's lines in the invite were edited by hand. Delete them and they come back.",
    };
  }
  // One line: the closing mark follows the link after a space, which ends the link for Calendar's
  // own linkifier as well as for the Zoom scan above.
  const line = `${NOTE_START} ${note.checkin_url} ${NOTE_END}`;
  if (span && plainText(description.slice(span.start, span.end)) === plainText(line)) {
    return { state: "current" };
  }
  // Google shows a description as HTML as soon as it holds a tag, and as plain text otherwise.
  const html = /<\/?[a-z][^>]*>/iu.test(description);
  const block = html ? line.replace(/&/gu, "&amp;") : line;
  const gap = html ? "<br><br>" : "\n\n";
  const next = span
    ? `${description.slice(0, span.start)}${block}${description.slice(span.end)}`
    : `${block}${description ? `${gap}${description}` : ""}`;
  return next.length > DESCRIPTION_MAX
    ? { state: "refused", reason: "The invite's description is too long to add the link to." }
    : { state: "write", description: next };
}
