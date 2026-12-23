import { describe, expect, it } from "vitest";
import {
  isPendingUpdateTime,
  pendingUpdateClock,
  pendingUpdateDefaults,
  pendingUpdateMessage,
  resolvePendingUpdateConfig,
  sortPendingPeople,
  type PendingPerson,
} from "./pending-update.js";

function person(name: string, fields: Partial<PendingPerson> = {}): PendingPerson {
  return { member_id: name, name, missingProfileFields: 0, papers: [], reminders: [], ...fields };
}

describe("resolvePendingUpdateConfig", () => {
  it("is on with nothing set, and off only when told", () => {
    expect(resolvePendingUpdateConfig({})).toEqual(pendingUpdateDefaults);
    expect(resolvePendingUpdateConfig({ ADMINBOT_PENDING_UPDATE_ENABLED: "0" }).enabled).toBe(
      false,
    );
  });

  it("keeps the default for a value that does not parse", () => {
    expect(
      resolvePendingUpdateConfig({
        ADMINBOT_PENDING_UPDATE_WEEKDAY: "7",
        ADMINBOT_PENDING_UPDATE_HOUR: "nine",
        ADMINBOT_PENDING_UPDATE_AFTER_NUDGES: "0",
        ADMINBOT_PENDING_UPDATE_TIMEZONE: "Mars/Base",
      }),
    ).toEqual(pendingUpdateDefaults);
  });
});

describe("the weekly window", () => {
  const open = (iso: string) =>
    isPendingUpdateTime(pendingUpdateClock(new Date(iso), "America/Toronto"), {
      ...pendingUpdateDefaults,
    });

  it("opens Monday at nine local time and stays open until Friday night", () => {
    expect(open("2027-03-01T13:59:00Z")).toBe(false);
    expect(open("2027-03-01T14:00:00Z")).toBe(true);
    // Tuesday 01:00: a missed Monday is caught up at once.
    expect(open("2027-03-02T06:00:00Z")).toBe(true);
    // Friday 23:00 local is already Saturday in UTC.
    expect(open("2027-03-06T04:00:00Z")).toBe(true);
    expect(open("2027-03-06T14:00:00Z")).toBe(false);
    expect(open("2027-03-07T14:00:00Z")).toBe(false);
  });

  it("counts a week from its local Monday", () => {
    const week = (iso: string) => pendingUpdateClock(new Date(iso), "America/Toronto").week;
    expect(week("2027-03-01T14:00:00Z")).toBe("2027-03-01");
    // Sunday night in Toronto, Monday in UTC.
    expect(week("2027-03-08T04:00:00Z")).toBe("2027-03-01");
    expect(week("2027-03-08T14:00:00Z")).toBe("2027-03-08");
  });
});

describe("pendingUpdateMessage", () => {
  it("says who, what is open and how often they were asked", () => {
    expect(
      pendingUpdateMessage([
        person("Ada Lovelace", {
          papers: [{ title: "Causal abstraction", labels: ["Slides", "Poster"], timesAsked: 4 }],
          missingProfileFields: 2,
          reminders: [{ title: "Your 1:1 folder", since: "2027-02-01T10:00:00Z" }],
        }),
        person("Bob Coauthor", { missingProfileFields: 1, noSlack: true }),
      ]),
    ).toBe(
      [
        "AdminBot has reminded these 2 people and the items below are still open. Please follow up with them directly.",
        "",
        "Ada Lovelace",
        "- “Causal abstraction” still needs: Slides, Poster (asked 4 times)",
        "- Profile: 2 required fields still blank",
        "- No answer since 2027-02-01 to “Your 1:1 folder”",
        "",
        "Bob Coauthor (no Slack account linked)",
        "- Profile: 1 required field still blank",
        "",
        "Finished items drop off next week's update by themselves.",
      ].join("\n"),
    );
  });

  it("still names everybody when the list is long", () => {
    const people = Array.from({ length: 23 }, (_, index) =>
      person(`Member ${String(index).padStart(2, "0")}`, { missingProfileFields: 1 }),
    );
    const message = pendingUpdateMessage(people);
    expect(message).toContain("Also waiting on: Member 20, Member 21, Member 22.");
    for (const { name } of people) {
      expect(message).toContain(name);
    }
  });

  it("puts the most-asked first, then the longest silence", () => {
    const sorted = sortPendingPeople([
      person("Blank profile", { missingProfileFields: 3 }),
      person("Quiet since May", { reminders: [{ title: "x", since: "2027-05-01" }] }),
      person("Quiet since April", { reminders: [{ title: "x", since: "2027-04-01" }] }),
      person("Asked often", { papers: [{ title: "p", labels: ["Slides"], timesAsked: 9 }] }),
    ]);
    expect(sorted.map((entry) => entry.name)).toEqual([
      "Asked often",
      "Quiet since April",
      "Quiet since May",
      "Blank profile",
    ]);
  });
});
