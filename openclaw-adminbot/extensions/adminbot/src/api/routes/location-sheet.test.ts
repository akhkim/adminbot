import { describe, expect, it, vi } from "vitest";
import { AdminBotMemoryStore } from "../../persistence/memory.js";
import {
  LOCATION_SHEET_HEADER,
  type LocationSheetSyncConfig,
} from "../../workflows/members/location-sheet-sync.js";
import type { AdminBotRouteContext } from "./context.js";
import {
  LOCATION_SHEET_FAILED_EVENT,
  LOCATION_SHEET_SYNCED_EVENT,
  runLocationSheetSync,
} from "./location-sheet.js";

function setup(options: { headProfessor?: string; shared?: boolean } = {}) {
  const store = new AdminBotMemoryStore();
  if (options.headProfessor) {
    store.saveSettings({ ...(store.getSettings() ?? {}), head_professor_member_id: options.headProfessor } as never);
  }
  const rows: string[][] = [[...LOCATION_SHEET_HEADER]];
  const config: LocationSheetSyncConfig = {
    allowedEmails: ["zhijing@example.test"],
    io: {
      readRows: async () => rows.map((row) => [...row]),
      appendRows: vi.fn(async (next: string[][]) => {
        rows.push(...next);
      }),
      readPermissions: async () => [
        { type: "user", role: "owner", emailAddress: "zhijing@example.test" },
        ...(options.shared ? [{ type: "anyone", role: "reader" }] : []),
      ],
    },
  };
  const ctx = { store, locationSheetSync: config } as unknown as AdminBotRouteContext;
  const audits = (type: string) => store.listAuditEvents().filter((event) => event.type === type);
  return { store, ctx, rows, config, audits };
}

describe("runLocationSheetSync", () => {
  it("skips when not configured", async () => {
    const { store } = setup();
    const ctx = { store } as unknown as AdminBotRouteContext;
    expect(await runLocationSheetSync(ctx)).toEqual({ status: "skipped", reason: "not_configured" });
  });

  it("writes nothing and audits when no head professor is set", async () => {
    const { ctx, config, audits } = setup();
    const result = await runLocationSheetSync(ctx);
    expect(result).toMatchObject({ ok: false });
    expect(config.io.appendRows).not.toHaveBeenCalled();
    expect(audits(LOCATION_SHEET_FAILED_EVENT)).toHaveLength(1);
  });

  it("syncs the head professor's history and audits only a run that changed the sheet", async () => {
    const { store, ctx, rows, audits } = setup({ headProfessor: "m_zj" });
    store.appendMemberLocation({
      id: "loc_1",
      member_id: "m_zj",
      observed_at: "2026-12-01T10:00:00.000Z",
      source: "login_ip",
      raw: "Zurich, Switzerland",
      ip: "198.51.100.7",
    });
    expect(await runLocationSheetSync(ctx)).toEqual({ ok: true, appended: 1, total_rows: 1 });
    expect(rows[1]?.[0]).toBe("loc_1");
    expect(await runLocationSheetSync(ctx)).toEqual({ ok: true, appended: 0, total_rows: 1 });
    expect(audits(LOCATION_SHEET_SYNCED_EVENT)).toHaveLength(1);
  });

  it("audits a repeated failure once a day, not every hour", async () => {
    const { ctx, audits } = setup({ headProfessor: "m_zj", shared: true });
    const start = new Date("2026-12-01T00:00:00.000Z");
    await runLocationSheetSync(ctx, start);
    await runLocationSheetSync(ctx, new Date(start.getTime() + 60 * 60 * 1000));
    expect(audits(LOCATION_SHEET_FAILED_EVENT)).toHaveLength(1);
    await runLocationSheetSync(ctx, new Date(start.getTime() + 25 * 60 * 60 * 1000));
    expect(audits(LOCATION_SHEET_FAILED_EVENT)).toHaveLength(2);
  });
});
