import { describe, expect, it } from "vitest";
import type { AdminBotMemberLocationEntry } from "../../contracts/actions.js";
import {
  LOCATION_SHEET_HEADER,
  sheetAccessProblem,
  syncLocationSheet,
  type DrivePermission,
  type LocationSheetIo,
} from "./location-sheet-sync.js";

const ALLOWED = ["zhijing@example.test", "ayush@example.test"];
const PRIVATE: DrivePermission[] = [
  { type: "user", role: "owner", emailAddress: "Zhijing@example.test" },
  { type: "user", role: "writer", emailAddress: "ayush@example.test" },
];

function entry(id: string, observedAt: string, extra: Partial<AdminBotMemberLocationEntry> = {}) {
  return {
    id,
    member_id: "m_zj",
    observed_at: observedAt,
    source: "login_ip",
    raw: "Zurich, Switzerland",
    country: "Switzerland",
    ...extra,
  } as AdminBotMemberLocationEntry;
}

function fakeSheet(options: { permissions?: DrivePermission[]; header?: string[]; dropAppends?: boolean } = {}) {
  const rows: string[][] = [options.header ?? [...LOCATION_SHEET_HEADER]];
  const appended: string[][][] = [];
  const io: LocationSheetIo = {
    readRows: async () => rows.map((row) => [...row]),
    appendRows: async (next) => {
      appended.push(next);
      if (!options.dropAppends) rows.push(...next);
    },
    readPermissions: async () => options.permissions ?? PRIVATE,
  };
  return { rows, appended, config: { allowedEmails: ALLOWED, io } };
}

describe("sheetAccessProblem", () => {
  it("accepts named allowlisted users, case-insensitively", () => {
    expect(sheetAccessProblem(PRIVATE, ALLOWED)).toBeUndefined();
  });

  it.each([
    ["link sharing", { type: "anyone", role: "reader" }],
    ["a domain", { type: "domain", role: "reader", domain: "example.test" }],
    ["a group", { type: "group", role: "reader", emailAddress: "lab@example.test" }],
    ["someone unlisted", { type: "user", role: "commenter", emailAddress: "other@example.test" }],
  ])("refuses %s", (_label, extra) => {
    expect(sheetAccessProblem([...PRIVATE, extra as DrivePermission], ALLOWED)).toBeDefined();
  });

  it("refuses an empty list, which proves nothing", () => {
    expect(sheetAccessProblem([], ALLOWED)).toMatch(/could not be checked/);
  });
});

describe("syncLocationSheet", () => {
  it("appends only the member's missing rows, oldest first, with the ip column", async () => {
    const sheet = fakeSheet();
    const history = [
      entry("loc_b", "2026-12-02T10:00:00.000Z", { ip: "198.51.100.7" }),
      entry("loc_a", "2026-12-01T10:00:00.000Z", { source: "device", place_label: "Zurich" }),
      entry("loc_other", "2026-12-01T09:00:00.000Z", { member_id: "m_someone" }),
    ];
    const result = await syncLocationSheet(sheet.config, "m_zj", history);
    expect(result).toEqual({ ok: true, appended: 2, total_rows: 2 });
    expect(sheet.rows.slice(1).map((row) => row[0])).toEqual(["loc_a", "loc_b"]);
    expect(sheet.rows[2]?.[8]).toBe("198.51.100.7");
    expect(sheet.rows[1]?.[5]).toBe("Zurich");

    // Second run: idempotent.
    expect(await syncLocationSheet(sheet.config, "m_zj", history)).toEqual({
      ok: true,
      appended: 0,
      total_rows: 2,
    });
    expect(sheet.appended).toHaveLength(1);
  });

  it("writes nothing when the sheet is shared wider than the allowlist", async () => {
    const sheet = fakeSheet({ permissions: [...PRIVATE, { type: "anyone", role: "reader" }] });
    const result = await syncLocationSheet(sheet.config, "m_zj", [entry("loc_a", "2026-12-01T10:00:00.000Z")]);
    expect(result.ok).toBe(false);
    expect(sheet.appended).toHaveLength(0);
  });

  it("writes nothing with an empty allowlist", async () => {
    const sheet = fakeSheet();
    const result = await syncLocationSheet(
      { ...sheet.config, allowedEmails: [] },
      "m_zj",
      [entry("loc_a", "2026-12-01T10:00:00.000Z")],
    );
    expect(result.ok).toBe(false);
    expect(sheet.appended).toHaveLength(0);
  });

  it("refuses a rearranged header instead of appending by position", async () => {
    const header = [...LOCATION_SHEET_HEADER];
    [header[4], header[6]] = [header[6]!, header[4]!];
    const sheet = fakeSheet({ header });
    const result = await syncLocationSheet(sheet.config, "m_zj", [entry("loc_a", "2026-12-01T10:00:00.000Z")]);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/header/) });
    expect(sheet.appended).toHaveLength(0);
  });

  it("reports a write that is not in the sheet on read-back", async () => {
    const sheet = fakeSheet({ dropAppends: true });
    const result = await syncLocationSheet(sheet.config, "m_zj", [entry("loc_a", "2026-12-01T10:00:00.000Z")]);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/read-back/) });
  });
});
