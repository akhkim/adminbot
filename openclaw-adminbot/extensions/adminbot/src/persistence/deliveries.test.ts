import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AdminBotDelivery } from "../contracts/deliveries.js";
import {
  createMemoryDeliveryLedger,
  createSqliteDeliveryLedger,
  type DeliveryLedger,
} from "./deliveries.js";

const dir = mkdtempSync(path.join(tmpdir(), "adminbot-deliveries-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function record(id: string, overrides: Partial<AdminBotDelivery> = {}): AdminBotDelivery {
  return {
    action_id: id,
    action_type: "member_nudge.send",
    channel: "slack",
    member_id: "m-synth",
    recipient: "U0SYNTH01",
    status: "delivered",
    attempt_count: 1,
    attempts: [{ at: "2026-12-16T10:00:00.000Z", outcome: "delivered" }],
    proof: { slack_channel: "D0SYNTH01", slack_ts: "1765879300.000100" },
    created_at: "2026-12-16T10:00:00.000Z",
    updated_at: "2026-12-16T10:00:00.000Z",
    ...overrides,
  };
}

describe.each<[string, () => DeliveryLedger]>([
  ["memory", createMemoryDeliveryLedger],
  ["sqlite", () => createSqliteDeliveryLedger(path.join(dir, `${Math.random()}.sqlite`))],
])("%s delivery ledger", (_name, create) => {
  it("round-trips a record and rewrites it in place", () => {
    const ledger = create();
    ledger.save(record("a1"));
    ledger.save(record("a1", { status: "retrying", attempt_count: 2 }));
    expect(ledger.get("a1")).toMatchObject({ status: "retrying", attempt_count: 2 });
    expect(ledger.list()).toHaveLength(1);
    expect(ledger.get("missing")).toBeUndefined();
  });

  it("filters and orders newest first", () => {
    const ledger = create();
    ledger.save(record("old", { updated_at: "2026-12-14T00:00:00.000Z" }));
    ledger.save(record("mail", { channel: "email", recipient: "s@example.invalid" }));
    ledger.save(record("other", { member_id: "m-other", status: "failed" }));
    expect(ledger.list().map((row) => row.action_id)).toEqual(["other", "mail", "old"]);
    expect(ledger.list({ channel: "email" }).map((row) => row.action_id)).toEqual(["mail"]);
    expect(ledger.list({ status: "failed" }).map((row) => row.action_id)).toEqual(["other"]);
    expect(ledger.list({ member_id: "m-other" }).map((row) => row.action_id)).toEqual(["other"]);
    expect(ledger.list({ since: "2026-12-15T00:00:00.000Z" })).toHaveLength(2);
    expect(ledger.list({ limit: 1 })).toHaveLength(1);
  });

  it("lists only retries that are due, soonest first", () => {
    const ledger = create();
    ledger.save(
      record("later", { status: "retrying", next_attempt_at: "2026-12-16T12:00:00.000Z" }),
    );
    ledger.save(
      record("soon", { status: "retrying", next_attempt_at: "2026-12-16T11:00:00.000Z" }),
    );
    ledger.save(record("done"));
    expect(ledger.listDue("2026-12-16T11:30:00.000Z").map((row) => row.action_id)).toEqual([
      "soon",
    ]);
    expect(ledger.listDue("2026-12-16T13:00:00.000Z").map((row) => row.action_id)).toEqual([
      "soon",
      "later",
    ]);
  });
});
