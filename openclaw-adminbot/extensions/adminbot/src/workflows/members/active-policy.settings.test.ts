import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createAdminBotSqliteService } from "../../persistence/sqlite.js";
import { activePolicyFromSettings } from "./active-policy.js";

describe("active member policy through the settings service", () => {
  function open() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "active-policy-"));
    const created = createAdminBotSqliteService({
      databasePath: path.join(dir, "adminbot.sqlite"),
      executor: { execute: async () => ({ handled: true }) },
    });
    return { ...created, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  it("saves, merges and reads back the policy", () => {
    const { service, close, cleanup } = open();
    try {
      const first = service.updateSettings({
        active_member_policy: { meeting_window_days: 14, exempt_member_ids: ["zhijing"] },
      });
      expect(first.ok).toBe(true);
      const second = service.updateSettings({ active_member_policy: { update_window_days: 45 } });
      expect(second.ok).toBe(true);
      const read = service.getSettings();
      expect(read.ok && read.payload.active_member_policy).toEqual({
        meeting_window_days: 14,
        update_window_days: 45,
        exempt_member_ids: ["zhijing"],
      });
      const config = activePolicyFromSettings(
        read.ok ? read.payload.active_member_policy : undefined,
      );
      expect(config.exemptMemberIds.has("zhijing")).toBe(true);
    } finally {
      close();
      cleanup();
    }
  });

  it("rejects an invalid policy and keeps the stored one", () => {
    const { service, close, cleanup } = open();
    try {
      service.updateSettings({ active_member_policy: { max_warnings: 2 } });
      const bad = service.updateSettings({ active_member_policy: { max_warnings: 0 } });
      expect(bad.ok).toBe(false);
      expect(bad.status).toBe(400);
      const read = service.getSettings();
      expect(read.ok && read.payload.active_member_policy).toEqual({ max_warnings: 2 });
    } finally {
      close();
      cleanup();
    }
  });
});
