// The lab manager's weekly update: who has not answered AdminBot's reminders, and what is still
// missing from each of them.
//
// An unanswered reminder used to end with the member being told a second time. Nobody whose job it
// is to follow up was told, so the item stayed open. Everything listed here is read from the live
// records on the day it goes out: finishing the item is what takes it off the next update.
//
// Pure: the queues and the configuration arrive as arguments. The recipient, the weekly gate and
// the sending are kernel/service.pending-update.ts.
import { isValidTimezone, professorDigestLocalClock } from "./professor-digest.js";

export const PENDING_UPDATE_TITLE = "People who have not answered AdminBot";

/** People written out in full; anyone past this is still named on the last line. */
const PEOPLE_IN_FULL = 20;
const LINES_PER_PERSON = 5;
const LABELS_PER_PAPER = 4;

export type PendingUpdateConfig = {
  /** On unless the deployment sets ADMINBOT_PENDING_UPDATE_ENABLED=0. */
  enabled: boolean;
  /** Weekday it goes out, 1 (Monday) to 5 (Friday). Later weekdays catch up a missed one. */
  weekday: number;
  /** Local hour (0-23) from which it may go out. */
  sendHour: number;
  /** IANA zone for both; the lab manager's roster zone when unset. */
  timezone?: string;
  /** A paper item is listed once its owner has been asked this many times. */
  afterNudges: number;
};

export const pendingUpdateDefaults: PendingUpdateConfig = {
  enabled: true,
  weekday: 1,
  sendHour: 9,
  afterNudges: 3,
};

/** A value that does not parse falls back to its default: a typo must not stop the update. */
export function resolvePendingUpdateConfig(
  env: Readonly<Record<string, string | undefined>>,
): PendingUpdateConfig {
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = env[name]?.trim() ?? "";
    const value = /^\d+$/u.test(raw) ? Number(raw) : fallback;
    return value >= min && value <= max ? value : fallback;
  };
  const timezone = env.ADMINBOT_PENDING_UPDATE_TIMEZONE?.trim();
  return {
    enabled: env.ADMINBOT_PENDING_UPDATE_ENABLED?.trim() !== "0",
    weekday: int("ADMINBOT_PENDING_UPDATE_WEEKDAY", pendingUpdateDefaults.weekday, 1, 5),
    sendHour: int("ADMINBOT_PENDING_UPDATE_HOUR", pendingUpdateDefaults.sendHour, 0, 23),
    afterNudges: int(
      "ADMINBOT_PENDING_UPDATE_AFTER_NUDGES",
      pendingUpdateDefaults.afterNudges,
      1,
      20,
    ),
    ...(timezone && isValidTimezone(timezone) ? { timezone } : {}),
  };
}

export type PendingUpdateClock = {
  /** The Monday of the local week, which is what "once a week" is counted in. */
  week: string;
  /** 1 (Monday) to 7 (Sunday). */
  weekday: number;
  hour: number;
};

export function pendingUpdateClock(now: Date, zone: string): PendingUpdateClock {
  const { date, hour } = professorDigestLocalClock(now, zone);
  const day = new Date(`${date}T00:00:00Z`);
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() - (weekday - 1));
  return { week: day.toISOString().slice(0, 10), weekday, hour };
}

/** Whether this week's update may go out now: from the send hour on its day, until Friday night. */
export function isPendingUpdateTime(clock: PendingUpdateClock, config: PendingUpdateConfig) {
  if (clock.weekday > 5 || clock.weekday < config.weekday) {
    return false;
  }
  return clock.weekday > config.weekday || clock.hour >= config.sendHour;
}

export type PendingPerson = {
  member_id: string;
  name: string;
  /** Set when AdminBot cannot DM them, since that is the reason the reminders went nowhere. */
  noSlack?: boolean;
  /** Required profile fields still blank. */
  missingProfileFields: number;
  papers: Array<{ title: string; labels: string[]; timesAsked: number }>;
  /** Any other reminder still unread, one entry per kind. */
  reminders: Array<{ title: string; since: string }>;
};

/** Longest-chased papers first, then whoever has been silent longest. */
export function sortPendingPeople(people: readonly PendingPerson[]): PendingPerson[] {
  const asked = (person: PendingPerson) =>
    Math.max(0, ...person.papers.map((paper) => paper.timesAsked));
  const since = (person: PendingPerson) =>
    person.reminders.map((reminder) => reminder.since).toSorted()[0] ?? "9999";
  return people.toSorted(
    (left, right) =>
      asked(right) - asked(left) ||
      since(left).localeCompare(since(right)) ||
      left.name.localeCompare(right.name),
  );
}

function personLines(person: PendingPerson): string[] {
  const lines = person.papers
    .toSorted((left, right) => right.timesAsked - left.timesAsked)
    .map((paper) => {
      const shown = paper.labels.slice(0, LABELS_PER_PAPER);
      const more = paper.labels.length - shown.length;
      const asked =
        paper.timesAsked > 0
          ? ` (asked ${paper.timesAsked} time${paper.timesAsked === 1 ? "" : "s"})`
          : "";
      return `“${paper.title}” still needs: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}${asked}`;
    });
  if (person.missingProfileFields > 0) {
    lines.push(
      `Profile: ${person.missingProfileFields} required field${person.missingProfileFields === 1 ? "" : "s"} still blank`,
    );
  }
  for (const reminder of person.reminders) {
    lines.push(`No answer since ${reminder.since.slice(0, 10)} to “${reminder.title}”`);
  }
  const shown = lines.slice(0, LINES_PER_PERSON);
  if (lines.length > shown.length) {
    shown.push(`and ${lines.length - shown.length} more`);
  }
  return shown;
}

export function pendingUpdateSubject(count: number): string {
  return `AdminBot: ${count} ${count === 1 ? "person has" : "people have"} not answered reminders`;
}

/** One text for all three channels, without markup: the portal card shows it exactly as written. */
export function pendingUpdateMessage(people: readonly PendingPerson[]): string {
  const sorted = sortPendingPeople(people);
  const full = sorted.slice(0, PEOPLE_IN_FULL);
  const rest = sorted.slice(PEOPLE_IN_FULL);
  const intro =
    people.length === 1
      ? "AdminBot has reminded this person and the items below are still open. Please follow up with them directly."
      : `AdminBot has reminded these ${people.length} people and the items below are still open. Please follow up with them directly.`;
  return [
    intro,
    ...full.map((person) =>
      [
        `${person.name}${person.noSlack ? " (no Slack account linked)" : ""}`,
        ...personLines(person).map((line) => `- ${line}`),
      ].join("\n"),
    ),
    ...(rest.length ? [`Also waiting on: ${rest.map((person) => person.name).join(", ")}.`] : []),
    "Finished items drop off next week's update by themselves.",
  ].join("\n\n");
}
