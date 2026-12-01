/**
 * Turning the email model's calendar event into exact instants, with the zone arithmetic done here
 * rather than by the model.
 *
 * Cut out of adminbot-email-automation.ts's calendar stage. Pure: no I/O, no clock.
 *
 * Why this exists (meeting with Zhijing, 2026-12-01): her assistant forwards itineraries and the
 * bot creates the events, and time zones -- flights above all, which leave in one zone and land in
 * another -- are exactly where entering them by hand kept going wrong. The model used to return
 * RFC3339 strings with offsets it worked out itself. Google places the event by that offset, so a
 * model that knew Zurich is "+01:00" but not that it is "+02:00" by late March, or that stamped the
 * arrival with the departure city's offset, produced a wrong flight with a right-looking zone name.
 *
 * Now the model copies the times as written (local wall-clock, no offset) and names the airports and
 * any zone the email states. Each end's zone is then chosen in a fixed order:
 *
 *   1. a flight end with an airport in AIRPORT_TIME_ZONES -- the airport's zone, whatever the model
 *      said;
 *   2. a zone the email states ("3pm CET", "Zurich time", "UTC+2");
 *   3. the model's zone for the event's place, which is the owner's zone at that location;
 *   4. the calendar's default zone, and the event says so.
 *
 * and the offset comes from the tz database for that date. UTC is never assumed: it is used only
 * when the email says UTC or GMT.
 *
 * Anything the arithmetic cannot settle on its own -- an arrival on a later local day, a time that a
 * clock change skips or repeats, a date on which the clocks change, a zone assumed rather than
 * stated -- is written at the top of the event's description as a "please confirm" line, where
 * whoever opens the event sees it. No mail is sent for it.
 */
import { airportTimeZone } from "./adminbot-airport-time-zones.js";

/** The event as gog receives it: instants with explicit offsets, and a zone per end. */
export type ResolvedCalendarEvent = {
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  description?: string;
  location?: string;
  startTimeZone?: string;
  endTimeZone?: string;
};

/** The model's event, as far as zones go. Extra fields are carried through untouched. */
export type ExtractedCalendarEvent = {
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  description?: string | null;
  location?: string | null;
  startTimeZone?: string | null;
  endTimeZone?: string | null;
  startAirport?: string | null;
  endAirport?: string | null;
  statedTimeZone?: string | null;
};

export type ResolvedEventResult = {
  event: ResolvedCalendarEvent;
  /** Lines written into the description, so tests and logs can see them without parsing it. */
  confirmations: string[];
  /** Where the model's zone was replaced, for the run log. Not written into the event. */
  corrections: string[];
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The zone name if the runtime knows it, otherwise undefined. */
export function validTimeZone(zone: string | null | undefined): string | undefined {
  if (!zone) {
    return undefined;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions();
    return zone;
  } catch {
    return undefined;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** Minutes east of UTC in `zone` at the instant `utcMs`. */
export function zoneOffsetMinutes(zone: string, utcMs: number): number {
  const seconds = Math.floor(utcMs / 1000) * 1000;
  const parts = formatterFor(zone).formatToParts(new Date(seconds));
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    field("year"),
    field("month") - 1,
    field("day"),
    field("hour"),
    field("minute"),
    field("second"),
  );
  return Math.round((asUtc - seconds) / MINUTE);
}

type WallClock = {
  /** The wall-clock fields read as if they were UTC; only differences and offsets are meaningful. */
  wallMs: number;
  /** The offset the model wrote, if it wrote one. Ignored for placement; see parseWallClock. */
  writtenOffset?: number;
};

const WALL_CLOCK =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/u;

/**
 * The local date and time an email gave, ignoring any offset the model attached.
 *
 * The model is told to copy the time as written, and an itinerary's times are local to the place
 * they describe. An offset it adds anyway is its own arithmetic -- the exact thing this module
 * replaces -- so it is dropped rather than trusted.
 */
export function parseWallClock(value: string): WallClock | undefined {
  const match = WALL_CLOCK.exec(value.trim());
  if (!match) {
    return undefined;
  }
  const [, year, month, day, hour, minute, second, offset] = match;
  const wallMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second ?? "0"),
  );
  if (Number.isNaN(wallMs)) {
    return undefined;
  }
  let writtenOffset: number | undefined;
  if (offset === "Z") {
    writtenOffset = 0;
  } else if (offset) {
    const sign = offset.startsWith("-") ? -1 : 1;
    const digits = offset.slice(1).replace(":", "");
    writtenOffset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
  }
  return { wallMs, writtenOffset };
}

export type PlacedTime = {
  utcMs: number;
  /** "gap": the clocks skip this time; "overlap": they show it twice. */
  dst?: "gap" | "overlap";
};

/**
 * The instant a local wall-clock time names in `zone`.
 *
 * A time inside a spring-forward gap does not exist; it is placed with the offset from before the
 * change, which is what Google and most booking systems do (02:30 becomes 03:30). A time inside a
 * fall-back overlap happens twice; the earlier one is chosen. Both are reported so the event can say
 * so.
 */
export function placeWallClock(wallMs: number, zone: string): PlacedTime {
  const candidates = new Set([
    zoneOffsetMinutes(zone, wallMs - DAY),
    zoneOffsetMinutes(zone, wallMs),
    zoneOffsetMinutes(zone, wallMs + DAY),
  ]);
  const valid = [...candidates]
    .map((offset) => wallMs - offset * MINUTE)
    .filter((utcMs) => wallMs - zoneOffsetMinutes(zone, utcMs) * MINUTE === utcMs)
    .toSorted((a, b) => a - b);
  if (valid.length === 1) {
    return { utcMs: valid[0] };
  }
  if (valid.length > 1) {
    return { utcMs: valid[0], dst: "overlap" };
  }
  const before = zoneOffsetMinutes(zone, wallMs - DAY);
  return { utcMs: wallMs - before * MINUTE, dst: "gap" };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const absolute = Math.abs(minutes);
  return `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

/** RFC3339 for `utcMs` as the clock reads in `zone`, with that zone's offset. */
export function formatInZone(utcMs: number, zone: string): string {
  const offset = zoneOffsetMinutes(zone, utcMs);
  const local = new Date(utcMs + offset * MINUTE);
  return (
    `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
    `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}` +
    formatOffset(offset)
  );
}

function localClock(utcMs: number, zone: string): string {
  const local = new Date(utcMs + zoneOffsetMinutes(zone, utcMs) * MINUTE);
  return `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
}

function localDate(utcMs: number, zone: string): string {
  return formatInZone(utcMs, zone).slice(0, 10);
}

/** Whole local days from `fromDate` to `toDate` (YYYY-MM-DD each). */
function dayDifference(fromDate: string, toDate: string): number {
  return Math.round((Date.parse(toDate) - Date.parse(fromDate)) / DAY);
}

/** "06:40", or "06:40+1" / "06:55-1" when the local date differs from the reference date. */
function clockWithDayMark(utcMs: number, zone: string, referenceDate: string): string {
  const days = dayDifference(referenceDate, localDate(utcMs, zone));
  const mark = days === 0 ? "" : days > 0 ? `+${days}` : `${days}`;
  return `${localClock(utcMs, zone)}${mark}`;
}

/** "Mexico City time", "UTC+02:00", "UTC": how a person names the zone in one glance. */
export function zoneDisplayName(zone: string): string {
  if (zone === "UTC" || zone === "Etc/UTC") {
    return "UTC";
  }
  const fixed = /^Etc\/GMT([+-])(\d{1,2})$/u.exec(zone);
  if (fixed) {
    // POSIX Etc names are sign-inverted: Etc/GMT-2 is UTC+2.
    const hours = Number(fixed[2]) * (fixed[1] === "-" ? 1 : -1);
    return `UTC${formatOffset(hours * 60)}`;
  }
  const city = zone.split("/").at(-1)?.replaceAll("_", " ") ?? zone;
  return `${city} time`;
}

type DisplayEnd = { utcMs: number; zone: string; airport?: string };

/**
 * The lines that open a created event's description, so whoever checks it reads both local
 * times without converting: "Departs MEX 18:05 Mexico City time · Arrives YYZ 00:20+1 Toronto
 * time", then the same span in the calendar's zone, which is what the calendar grid shows.
 * Empty for an event wholly in the calendar's zone: the grid already says everything.
 */
export function localTimesLines(
  start: DisplayEnd,
  end: DisplayEnd,
  calendarZone: string,
  journey: boolean,
): string[] {
  if (!journey && start.zone === calendarZone && end.zone === calendarZone) {
    return [];
  }
  const travelling = journey || start.zone !== end.zone;
  const startDate = localDate(start.utcMs, start.zone);
  const side = (verb: string, at: DisplayEnd, clock: string) =>
    [verb, at.airport, clock, zoneDisplayName(at.zone)].filter(Boolean).join(" ");
  const lines = [
    [
      side(travelling ? "Departs" : "Starts", start, localClock(start.utcMs, start.zone)),
      side(travelling ? "Arrives" : "Ends", end, clockWithDayMark(end.utcMs, end.zone, startDate)),
    ].join(" · "),
  ];
  if (start.zone !== calendarZone || end.zone !== calendarZone) {
    const calendarStartDate = localDate(start.utcMs, calendarZone);
    lines.push(
      `On the calendar (${zoneDisplayName(calendarZone)}): ${localClock(start.utcMs, calendarZone)} – ${clockWithDayMark(end.utcMs, calendarZone, calendarStartDate)}`,
    );
  }
  return lines;
}

type Abbreviation = {
  /** Zones the abbreviation names, the usual reading first. */
  zones: string[];
  /** true: daylight-time name (CEST); false: standard-time name (CET); undefined: either (ET). */
  daylight?: boolean;
};

/**
 * Zone abbreviations as people write them in mail.
 *
 * Central and Eastern Europe, Montreal and New York are interchangeable within each group for every
 * date this bot will see, so one city stands for each. CST and IST mean different places to
 * different senders; the model's own zone breaks the tie when it is one of the listed readings.
 */
const ABBREVIATIONS: Readonly<Record<string, Abbreviation>> = {
  UTC: { zones: ["UTC"] },
  GMT: { zones: ["UTC"] },
  Z: { zones: ["UTC"] },
  WET: { zones: ["Europe/Lisbon"], daylight: false },
  WEST: { zones: ["Europe/Lisbon"], daylight: true },
  BST: { zones: ["Europe/London"], daylight: true },
  CET: { zones: ["Europe/Berlin"], daylight: false },
  CEST: { zones: ["Europe/Berlin"], daylight: true },
  MEZ: { zones: ["Europe/Berlin"], daylight: false },
  MESZ: { zones: ["Europe/Berlin"], daylight: true },
  EET: { zones: ["Europe/Athens"], daylight: false },
  EEST: { zones: ["Europe/Athens"], daylight: true },
  MSK: { zones: ["Europe/Moscow"] },
  ET: { zones: ["America/Toronto"] },
  EST: { zones: ["America/Toronto"], daylight: false },
  EDT: { zones: ["America/Toronto"], daylight: true },
  CT: { zones: ["America/Chicago"] },
  CST: { zones: ["America/Chicago", "Asia/Shanghai"], daylight: false },
  CDT: { zones: ["America/Chicago"], daylight: true },
  MT: { zones: ["America/Denver"] },
  MST: { zones: ["America/Denver", "America/Phoenix"], daylight: false },
  MDT: { zones: ["America/Denver"], daylight: true },
  PT: { zones: ["America/Los_Angeles"] },
  PST: { zones: ["America/Los_Angeles"], daylight: false },
  PDT: { zones: ["America/Los_Angeles"], daylight: true },
  AKST: { zones: ["America/Anchorage"], daylight: false },
  AKDT: { zones: ["America/Anchorage"], daylight: true },
  HST: { zones: ["Pacific/Honolulu"] },
  AST: { zones: ["America/Halifax"], daylight: false },
  ADT: { zones: ["America/Halifax"], daylight: true },
  NST: { zones: ["America/St_Johns"], daylight: false },
  NDT: { zones: ["America/St_Johns"], daylight: true },
  IST: { zones: ["Asia/Kolkata", "Europe/Dublin", "Asia/Jerusalem"] },
  PKT: { zones: ["Asia/Karachi"] },
  SGT: { zones: ["Asia/Singapore"] },
  HKT: { zones: ["Asia/Hong_Kong"] },
  JST: { zones: ["Asia/Tokyo"] },
  KST: { zones: ["Asia/Seoul"] },
  AEST: { zones: ["Australia/Sydney"], daylight: false },
  AEDT: { zones: ["Australia/Sydney"], daylight: true },
  NZST: { zones: ["Pacific/Auckland"], daylight: false },
  NZDT: { zones: ["Pacific/Auckland"], daylight: true },
};

type StatedZone =
  | { kind: "zone"; zone: string; abbreviation?: string; daylight?: boolean }
  | { kind: "offset"; minutes: number };

/**
 * What the email's own zone text names: an abbreviation, an IANA name, or a fixed UTC offset.
 * City names ("Zurich time") are left to the model, which maps places to zones well; undefined.
 */
export function parseStatedTimeZone(
  stated: string | null | undefined,
  modelZone: string | undefined,
): StatedZone | undefined {
  const text = stated?.trim();
  if (!text) {
    return undefined;
  }
  const offset = /^(?:UTC|GMT)\s*([+-−])\s*(\d{1,2})(?::?(\d{2}))?$/iu.exec(text);
  if (offset) {
    const sign = offset[1] === "+" ? 1 : -1;
    return { kind: "offset", minutes: sign * (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) };
  }
  const iana = validTimeZone(text);
  if (iana && text.includes("/")) {
    return { kind: "zone", zone: iana };
  }
  const key = text.toUpperCase().replace(/\s*TIME$/u, "");
  const abbreviation = ABBREVIATIONS[key];
  if (!abbreviation) {
    return undefined;
  }
  const zone =
    modelZone && abbreviation.zones.includes(modelZone) ? modelZone : abbreviation.zones[0];
  return { kind: "zone", zone, abbreviation: key, daylight: abbreviation.daylight };
}

/**
 * An IANA zone for a fixed offset, so the event still carries a zone label. Etc/GMT signs are
 * inverted by POSIX convention: UTC+2 is Etc/GMT-2. Only whole hours have Etc names.
 */
function fixedOffsetZone(minutes: number): string | undefined {
  if (minutes === 0) {
    return "UTC";
  }
  if (minutes % 60 !== 0) {
    return undefined;
  }
  const hours = minutes / 60;
  return validTimeZone(`Etc/GMT${hours > 0 ? "-" : "+"}${Math.abs(hours)}`);
}

const ROUTE = /\b([A-Z]{3})\s*(?:→|->|–|—|-|to)\s*([A-Z]{3})\b/u;

/** Departure and arrival codes, from the model's fields or else a "Flight FRA → SFO" title. */
function flightAirports(event: ExtractedCalendarEvent): { from?: string; to?: string } {
  const route = ROUTE.exec(event.summary);
  const looksLikeFlight = /\bflight\b/iu.test(event.summary);
  const from =
    event.startAirport?.trim().toUpperCase() || (looksLikeFlight ? route?.[1] : undefined);
  const to = event.endAirport?.trim().toUpperCase() || (looksLikeFlight ? route?.[2] : undefined);
  return { from: from || undefined, to: to || undefined };
}

type EndZone = {
  zone: string;
  /** A fixed offset to place the time with, when the email gave one rather than a zone. */
  fixedOffset?: number;
  stated?: StatedZone;
  assumed: boolean;
  airport?: string;
  unknownAirport?: string;
};

function chooseZone(
  airport: string | undefined,
  modelZone: string | undefined,
  stated: StatedZone | undefined,
  defaultZone: string,
  label: string,
  corrections: string[],
): EndZone {
  if (airport) {
    const zone = airportTimeZone(airport);
    if (zone) {
      if (modelZone && modelZone !== zone) {
        corrections.push(`${label}: ${airport} is ${zone}, not ${modelZone}`);
      }
      return { zone, assumed: false, airport };
    }
  }
  const unknownAirport = airport && !airportTimeZone(airport) ? airport : undefined;
  if (stated?.kind === "zone") {
    if (modelZone && modelZone !== stated.zone && !stated.abbreviation) {
      corrections.push(`${label}: email states ${stated.zone}, not ${modelZone}`);
    }
    return { zone: stated.zone, stated, assumed: false, unknownAirport };
  }
  if (stated?.kind === "offset") {
    return {
      zone: fixedOffsetZone(stated.minutes) ?? modelZone ?? defaultZone,
      fixedOffset: stated.minutes,
      stated,
      assumed: false,
      unknownAirport,
    };
  }
  if (modelZone) {
    return { zone: modelZone, assumed: false, unknownAirport };
  }
  return { zone: defaultZone, assumed: true, unknownAirport };
}

function describeTransition(zone: string, utcMs: number): string | undefined {
  // Compare the offset at the local day's first midnight with the one at its next; a difference
  // means the clocks change that day, and a booking read either side of the change is an hour out.
  // Changes happen in the small hours, so an hour of slop at either midnight cannot hide one.
  const offset = zoneOffsetMinutes(zone, utcMs) * MINUTE;
  const midnight = Math.floor((utcMs + offset) / DAY) * DAY - offset;
  const before = zoneOffsetMinutes(zone, midnight);
  const after = zoneOffsetMinutes(zone, midnight + DAY);
  if (before === after) {
    return undefined;
  }
  return `UTC${formatOffset(before)} → UTC${formatOffset(after)}`;
}

/**
 * The model's event with each end placed in the right zone, plus any "please confirm" lines.
 *
 * All-day events pass through untouched: a date has no zone. A timed event whose start or end is
 * not a readable date-time is refused rather than guessed at, which sends the mail to review.
 */
export function resolveCalendarEvent(
  extracted: ExtractedCalendarEvent,
  defaultZone: string,
): ResolvedEventResult {
  const base: ResolvedCalendarEvent = {
    summary: extracted.summary,
    start: extracted.start,
    end: extracted.end,
    allDay: extracted.allDay,
    description: extracted.description ?? undefined,
    location: extracted.location ?? undefined,
  };
  if (extracted.allDay) {
    return { event: base, confirmations: [], corrections: [] };
  }

  const start = parseWallClock(extracted.start);
  const end = parseWallClock(extracted.end);
  if (!start || !end) {
    throw new Error(
      `calendar event "${extracted.summary}" has an unreadable time (${extracted.start} – ${extracted.end}); queued for review`,
    );
  }

  const confirmations: string[] = [];
  const corrections: string[] = [];
  const airports = flightAirports(extracted);
  const isFlight = Boolean(airports.from || airports.to);
  const modelStart = validTimeZone(extracted.startTimeZone);
  // A meeting has one place; only a journey's far end has its own zone.
  const modelEnd = validTimeZone(extracted.endTimeZone) ?? (isFlight ? undefined : modelStart);
  const statedStart = parseStatedTimeZone(extracted.statedTimeZone, modelStart);
  const statedEnd = isFlight ? undefined : statedStart;

  const startZone = chooseZone(
    airports.from,
    modelStart,
    statedStart,
    defaultZone,
    "departure",
    corrections,
  );
  const endZone = chooseZone(
    airports.to,
    modelEnd ?? (isFlight ? undefined : startZone.zone),
    statedEnd,
    defaultZone,
    "arrival",
    corrections,
  );

  const place = (wall: WallClock, zone: EndZone): PlacedTime =>
    zone.fixedOffset !== undefined
      ? { utcMs: wall.wallMs - zone.fixedOffset * MINUTE }
      : placeWallClock(wall.wallMs, zone.zone);

  const placedStart = place(start, startZone);
  let placedEnd = place(end, endZone);
  for (const [label, wall, placed, zone] of [
    ["start", start, placedStart, startZone],
    ["end", end, placedEnd, endZone],
  ] as const) {
    const actual = zoneOffsetMinutes(zone.zone, placed.utcMs);
    if (
      wall.writtenOffset !== undefined &&
      wall.writtenOffset !== actual &&
      zone.fixedOffset === undefined
    ) {
      corrections.push(
        `${label}: model wrote UTC${formatOffset(wall.writtenOffset)}, ${zone.zone} is UTC${formatOffset(actual)} then`,
      );
    }
  }

  if (startZone.assumed) {
    const unread = extracted.statedTimeZone?.trim();
    confirmations.push(
      unread
        ? `The email gives the time zone as "${unread}", which could not be matched to a zone; the times were read as ${startZone.zone} (the calendar's zone).`
        : `No time zone or place was given for this event; the times were read as ${startZone.zone} (the calendar's zone).`,
    );
  }
  if (isFlight && endZone.assumed && !startZone.assumed) {
    confirmations.push(
      `No arrival zone could be determined; the arrival was read as ${endZone.zone}.`,
    );
  }
  for (const [label, zone] of [
    ["Departure", startZone],
    ["Arrival", endZone],
  ] as const) {
    if (zone.unknownAirport) {
      confirmations.push(
        `${label} airport ${zone.unknownAirport} is not in AdminBot's airport table; its zone (${zone.zone}) came from the email reader.`,
      );
    }
  }
  if (statedStart?.kind === "zone" && statedStart.daylight !== undefined) {
    const inDaylight = isDaylightTime(statedStart.zone, placedStart.utcMs);
    if (inDaylight !== statedStart.daylight) {
      confirmations.push(
        `The email says ${statedStart.abbreviation}, but on this date ${statedStart.zone} is on ${inDaylight ? "daylight" : "standard"} time; the time was read as local time there (UTC${formatOffset(zoneOffsetMinutes(statedStart.zone, placedStart.utcMs))}).`,
      );
    }
  }

  if (placedEnd.utcMs <= placedStart.utcMs) {
    // An itinerary's "+1" is the detail most easily lost from a screenshot. An arrival that would
    // land before it took off can only mean the next day; anything further off is not a guess
    // worth making.
    const nextDay = place({ wallMs: end.wallMs + DAY }, endZone);
    if (nextDay.utcMs <= placedStart.utcMs) {
      throw new Error(
        `calendar event "${extracted.summary}" ends before it starts even on the next day; queued for review`,
      );
    }
    placedEnd = nextDay;
    confirmations.push(
      `The end time as written (${localClock(placedEnd.utcMs, endZone.zone)}) is before the start, so it was moved to the next day (${localDate(placedEnd.utcMs, endZone.zone)}).`,
    );
  } else if (isFlight) {
    const days = dayDifference(
      localDate(placedStart.utcMs, startZone.zone),
      localDate(placedEnd.utcMs, endZone.zone),
    );
    if (days > 0) {
      // A red-eye across the date line lands two local days later; say how many, not "the next".
      confirmations.push(
        `Overnight flight: arrives ${localDate(placedEnd.utcMs, endZone.zone)} at ${localClock(placedEnd.utcMs, endZone.zone)} ${endZone.zone} time, ${days === 1 ? "the day after departure" : `${days} days after the departure date`}.`,
      );
    }
  }

  for (const [label, placed, zone] of [
    ["start", placedStart, startZone],
    ["end", placedEnd, endZone],
  ] as const) {
    if (placed.dst === "gap") {
      confirmations.push(
        `The ${label} time falls in the hour skipped when ${zone.zone} clocks spring forward; it was placed at ${localClock(placed.utcMs, zone.zone)}.`,
      );
    } else if (placed.dst === "overlap") {
      confirmations.push(
        `The ${label} time happens twice when ${zone.zone} clocks fall back; the first one (UTC${formatOffset(zoneOffsetMinutes(zone.zone, placed.utcMs))}) was used.`,
      );
    }
  }
  const transitions = new Set<string>();
  for (const [placed, zone] of [
    [placedStart, startZone],
    [placedEnd, endZone],
  ] as const) {
    if (zone.fixedOffset !== undefined || placed.dst) {
      continue;
    }
    const change = describeTransition(zone.zone, placed.utcMs);
    if (change && !transitions.has(zone.zone)) {
      transitions.add(zone.zone);
      confirmations.push(
        `Clocks change in ${zone.zone} on ${localDate(placed.utcMs, zone.zone)} (${change}); check the booking's local times against the change.`,
      );
    }
  }

  const blocks = [
    localTimesLines(
      { utcMs: placedStart.utcMs, zone: startZone.zone, airport: startZone.airport },
      { utcMs: placedEnd.utcMs, zone: endZone.zone, airport: endZone.airport },
      defaultZone,
      isFlight,
    ),
    confirmations.length
      ? ["⚠ Please confirm the times:", ...confirmations.map((line) => `- ${line}`)]
      : [],
    base.description ? [base.description] : [],
  ].filter((block) => block.length > 0);
  const description = blocks.length
    ? blocks.map((block) => block.join("\n")).join("\n\n")
    : undefined;

  return {
    event: {
      ...base,
      start: formatInZone(placedStart.utcMs, startZone.zone),
      end: formatInZone(placedEnd.utcMs, endZone.zone),
      description,
      startTimeZone: startZone.zone,
      endTimeZone: endZone.zone,
    },
    confirmations,
    corrections,
  };
}

/** Whether `zone` is on daylight time at `utcMs`: its offset is above the year's smaller one. */
function isDaylightTime(zone: string, utcMs: number): boolean {
  const year = new Date(utcMs).getUTCFullYear();
  const january = zoneOffsetMinutes(zone, Date.UTC(year, 0, 1));
  const july = zoneOffsetMinutes(zone, Date.UTC(year, 6, 1));
  return zoneOffsetMinutes(zone, utcMs) > Math.min(january, july);
}
