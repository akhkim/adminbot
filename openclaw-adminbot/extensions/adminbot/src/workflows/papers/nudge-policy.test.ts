import { describe, expect, it } from "vitest";
import { nudgeIntervalMs, trimNudgeBatch } from "./nudge-policy.js";
import { buildNudgeMessage, type NudgeItem } from "./paper-slots.js";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-11-23T12:00:00Z");
const item = (label: string, priority: number, extra: Partial<NudgeItem> = {}): NudgeItem => ({
  domain: "paper_slot",
  subjectId: `p:${label}`,
  owner: "first_author",
  label,
  priority,
  deadlineBearing: false,
  ...extra,
});

describe("nudgeIntervalMs", () => {
  const base = 7 * DAY;
  it("keeps the base cadence for the first nudges", () => {
    expect(nudgeIntervalMs({ baseMs: base, nudgeCount: 1, deadlineBearing: false, now })).toBe(
      base,
    );
  });
  it("stretches repeated nudges when nothing is urgent", () => {
    expect(nudgeIntervalMs({ baseMs: base, nudgeCount: 3, deadlineBearing: false, now })).toBe(
      14 * DAY,
    );
  });
  it("stays at base for a close deadline", () => {
    expect(
      nudgeIntervalMs({
        baseMs: base,
        nudgeCount: 5,
        deadlineBearing: true,
        paperDeadline: "2026-11-30T00:00:00Z",
        now,
      }),
    ).toBe(base);
  });
});

describe("trimNudgeBatch", () => {
  it("shrinks a four-paper person to two papers of three items each", () => {
    const groups = new Map(
      ["A", "B", "C", "D"].map((t, i) => [
        t,
        {
          deadline: new Date(now.getTime() + (i + 1) * 10 * DAY).toISOString(),
          items: [item("overleaf", 1), item("authors", 2), item("poster", 3), item("video", 4)],
        },
      ]),
    );
    const trimmed = trimNudgeBatch(groups, now);
    expect([...trimmed.groups.keys()]).toEqual(["A", "B"]);
    expect(trimmed.groups.get("A")?.items).toHaveLength(3);
    expect(trimmed.groups.get("A")?.moreItems).toBe(1);
    expect(trimmed.groups.get("B")?.morePapers).toBe(2);
    expect(trimmed.omittedItems.map((i) => i.label)).toContain("video");
  });
  it("gives an item that was cut its turn once the others have been asked", () => {
    const social = (label: string) => item(label, 3, { timesAsked: 1 });
    const groups = new Map([
      ["A", { items: [social("x"), social("linkedin"), social("copy"), item("poster", 4)] }],
    ]);
    const kept = trimNudgeBatch(groups, now)
      .groups.get("A")
      ?.items.map((i) => i.label);
    expect(kept).toEqual(["poster", "x", "linkedin"]);
  });
  it("still puts a deadline ahead of an item nobody was asked for", () => {
    const groups = new Map([
      [
        "A",
        {
          items: [
            item("poster", 4),
            item("submission", 0, { deadlineBearing: true, timesAsked: 5 }),
          ],
        },
      ],
    ]);
    expect(trimNudgeBatch(groups, now).groups.get("A")?.items[0]?.label).toBe("submission");
  });
  it("takes turns between papers, except when a deadline is close", () => {
    const at = (days: number) => new Date(now.getTime() + days * DAY).toISOString();
    const items = [item("x", 1)];
    const groups = new Map<string, { items: NudgeItem[]; lastAskedAt?: string; deadline?: string }>(
      [
        ["last week", { items, lastAskedAt: at(-7), deadline: at(60) }],
        ["a month ago", { items, lastAskedAt: at(-30) }],
        ["never", { items }],
        ["due soon", { items, lastAskedAt: at(-7), deadline: at(5) }],
      ],
    );
    expect([...trimNudgeBatch(groups, now).groups.keys()]).toEqual(["due soon", "never"]);
    groups.delete("due soon");
    groups.delete("never");
    expect([...trimNudgeBatch(groups, now).groups.keys()]).toEqual(["a month ago", "last week"]);
  });
  it("keeps the one-line profile group alongside the papers", () => {
    const groups = new Map<string, { items: NudgeItem[]; heading?: string }>([
      ["A", { items: [item("x", 1)] }],
      ["profile", { heading: "*Your profile*", items: [item("avail", 9)] }],
    ]);
    expect([...trimNudgeBatch(groups, now).groups.keys()]).toEqual(["A", "profile"]);
  });
});

describe("buildNudgeMessage brevity", () => {
  it("omits generic how-to on repeats and names what was cut", () => {
    const text = buildNudgeMessage({
      now,
      groups: [
        {
          title: "Paper A",
          items: [
            item("Link", 1, { detail: "how to", repeat: true }),
            item("Bad", 2, { detail: "refused", repeat: true, essentialDetail: true }),
          ],
          moreItems: 2,
          morePapers: 1,
        },
      ],
    });
    expect(text).not.toContain("how to");
    expect(text).toContain("refused");
    expect(text).toContain("…and 2 more");
    expect(text).toContain("1 other paper will come up next time.");
  });
});
