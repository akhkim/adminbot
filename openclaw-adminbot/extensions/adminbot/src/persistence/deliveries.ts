// The delivery ledger (contracts/deliveries.ts): one row per outbound send, rewritten per attempt.
//
// The record is stored whole as JSON beside the columns the reads filter on, so adding a proof
// field never needs a migration. Reads are by action id (primary key) or a bounded, indexed scan.
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import type { AdminBotDelivery, AdminBotDeliveryFilter } from "../contracts/deliveries.js";

const require = createRequire(import.meta.url);

const DELIVERY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS adminbot_deliveries (
    action_id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    member_id TEXT,
    status TEXT NOT NULL,
    next_attempt_at TEXT,
    updated_at TEXT NOT NULL,
    record_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS adminbot_deliveries_updated_idx
    ON adminbot_deliveries(updated_at DESC);
  CREATE INDEX IF NOT EXISTS adminbot_deliveries_due_idx
    ON adminbot_deliveries(status, next_attempt_at);
`;

const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 500;

export type DeliveryLedger = {
  save(record: AdminBotDelivery): void;
  get(actionId: string): AdminBotDelivery | undefined;
  /** Newest first. */
  list(filter?: AdminBotDeliveryFilter): AdminBotDelivery[];
  /** `retrying` records whose next attempt is at or before `nowIso`, oldest due first. */
  listDue(nowIso: string, limit?: number): AdminBotDelivery[];
};

function clampLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit) || !limit || limit < 1) {
    return DEFAULT_LIST_LIMIT;
  }
  return Math.min(Math.floor(limit), MAX_LIST_LIMIT);
}

function matches(record: AdminBotDelivery, filter: AdminBotDeliveryFilter): boolean {
  return (
    (!filter.member_id || record.member_id === filter.member_id) &&
    (!filter.channel || record.channel === filter.channel) &&
    (!filter.status || record.status === filter.status) &&
    (!filter.since || record.updated_at >= filter.since)
  );
}

export function createMemoryDeliveryLedger(): DeliveryLedger {
  const rows = new Map<string, AdminBotDelivery>();
  return {
    save(record) {
      rows.set(record.action_id, structuredClone(record));
    },
    get(actionId) {
      const row = rows.get(actionId);
      return row ? structuredClone(row) : undefined;
    },
    list(filter = {}) {
      // Reversed first so that a tie on updated_at puts the later-created record first, as the
      // sqlite ledger's rowid tie-break does.
      return [...rows.values()]
        .toReversed()
        .filter((row) => matches(row, filter))
        .toSorted((left, right) => right.updated_at.localeCompare(left.updated_at))
        .slice(0, clampLimit(filter.limit))
        .map((row) => structuredClone(row));
    },
    listDue(nowIso, limit = 50) {
      return [...rows.values()]
        .filter((row) => row.status === "retrying" && (row.next_attempt_at ?? "") <= nowIso)
        .toSorted((left, right) =>
          (left.next_attempt_at ?? "").localeCompare(right.next_attempt_at ?? ""),
        )
        .slice(0, limit)
        .map((row) => structuredClone(row));
    },
  };
}

export function createSqliteDeliveryLedger(databasePath: string): DeliveryLedger {
  const sqlite = require("node:sqlite") as typeof import("node:sqlite");
  return createDeliveryLedgerFromDatabase(new sqlite.DatabaseSync(databasePath));
}

export function createDeliveryLedgerFromDatabase(db: DatabaseSync): DeliveryLedger {
  db.exec(DELIVERY_SCHEMA);
  const upsert = db.prepare(`
    INSERT INTO adminbot_deliveries
      (action_id, channel, member_id, status, next_attempt_at, updated_at, record_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(action_id) DO UPDATE SET
      channel = excluded.channel,
      member_id = excluded.member_id,
      status = excluded.status,
      next_attempt_at = excluded.next_attempt_at,
      updated_at = excluded.updated_at,
      record_json = excluded.record_json
  `);
  const get = db.prepare(`SELECT record_json FROM adminbot_deliveries WHERE action_id = ?`);
  // Optional filters as `? IS NULL OR column = ?` pairs: one prepared statement, and the
  // updated_at index still drives the scan.
  const list = db.prepare(`
    SELECT record_json FROM adminbot_deliveries
    WHERE (? IS NULL OR member_id = ?)
      AND (? IS NULL OR channel = ?)
      AND (? IS NULL OR status = ?)
      AND (? IS NULL OR updated_at >= ?)
    ORDER BY updated_at DESC, rowid DESC
    LIMIT ?
  `);
  const due = db.prepare(`
    SELECT record_json FROM adminbot_deliveries
    WHERE status = 'retrying' AND next_attempt_at <= ?
    ORDER BY next_attempt_at ASC
    LIMIT ?
  `);
  const parse = (row: unknown): AdminBotDelivery | undefined => {
    const json = (row as { record_json?: unknown } | undefined)?.record_json;
    return typeof json === "string" ? (JSON.parse(json) as AdminBotDelivery) : undefined;
  };
  return {
    save(record) {
      upsert.run(
        record.action_id,
        record.channel,
        record.member_id ?? null,
        record.status,
        record.next_attempt_at ?? null,
        record.updated_at,
        JSON.stringify(record),
      );
    },
    get(actionId) {
      return parse(get.get(actionId));
    },
    list(filter = {}) {
      const member = filter.member_id ?? null;
      const channel = filter.channel ?? null;
      const status = filter.status ?? null;
      const since = filter.since ?? null;
      return (
        list.all(
          member,
          member,
          channel,
          channel,
          status,
          status,
          since,
          since,
          clampLimit(filter.limit),
        ) as unknown[]
      )
        .map(parse)
        .filter((row): row is AdminBotDelivery => Boolean(row));
    },
    listDue(nowIso, limit = 50) {
      return (due.all(nowIso, limit) as unknown[])
        .map(parse)
        .filter((row): row is AdminBotDelivery => Boolean(row));
    },
  };
}
