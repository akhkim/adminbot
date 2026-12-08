import type { DatabaseSync } from "node:sqlite";
import type {
  ReimbursementApprovedExample,
  ReimbursementClaim,
  ReimbursementReturnReason,
  ReimbursementStepsConfig,
  ReimbursementUsageEvent,
} from "../contracts/reimbursement-steps.js";

/**
 * The step-by-step reimbursement prep: members' claims, the admin's approved-example library and
 * returned reasons, the finance address, and the usage log. On SQLite when given a database and in
 * memory otherwise, like the poster print store, so sqlite.ts gains one method.
 *
 * Every table is small and read whole or by one key, so records stay as JSON. Example files are
 * kept apart from their metadata: the library listing on every step reads only metadata, and a
 * 5 MB receipt is only loaded when someone opens it.
 */
export function createReimbursementStepsStore(db?: DatabaseSync) {
  db?.exec(`
    CREATE TABLE IF NOT EXISTS adminbot_reimbursement_claims (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS adminbot_reimbursement_claims_member
      ON adminbot_reimbursement_claims (member_id, updated_at);
    CREATE TABLE IF NOT EXISTS adminbot_reimbursement_examples (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adminbot_reimbursement_example_files (
      id TEXT PRIMARY KEY,
      data_base64 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adminbot_reimbursement_return_reasons (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adminbot_reimbursement_config (
      key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adminbot_reimbursement_usage_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
  `);
  const memory = {
    claims: new Map<string, ReimbursementClaim>(),
    examples: new Map<string, ReimbursementApprovedExample>(),
    files: new Map<string, Uint8Array>(),
    reasons: new Map<string, ReimbursementReturnReason>(),
    config: undefined as ReimbursementStepsConfig | undefined,
    events: [] as ReimbursementUsageEvent[],
  };
  const parse = <T>(rows: unknown[]): T[] =>
    (rows as Array<{ payload_json: string }>).map((row) => JSON.parse(row.payload_json) as T);
  const byTime =
    <T>(key: (value: T) => string) =>
    (a: T, b: T) =>
      key(a).localeCompare(key(b));

  return {
    getClaim(id: string): ReimbursementClaim | undefined {
      if (!db) {
        return memory.claims.get(id);
      }
      return parse<ReimbursementClaim>(
        db.prepare("SELECT payload_json FROM adminbot_reimbursement_claims WHERE id = ?").all(id),
      )[0];
    },
    /** The member's claims, most recently changed first. */
    listClaims(memberId: string): ReimbursementClaim[] {
      if (!db) {
        return [...memory.claims.values()]
          .filter((claim) => claim.member_id === memberId)
          .toSorted(byTime<ReimbursementClaim>((claim) => claim.updated_at))
          .toReversed();
      }
      return parse(
        db
          .prepare(
            `SELECT payload_json FROM adminbot_reimbursement_claims WHERE member_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(memberId),
      );
    },
    /** Every member's claims waiting for an admin, oldest submission first. For the admin queue. */
    listPendingClaims(): ReimbursementClaim[] {
      const all = db
        ? parse<ReimbursementClaim>(
            db
              .prepare(
                `SELECT payload_json FROM adminbot_reimbursement_claims
                 WHERE json_extract(payload_json, '$.submission.status') = 'pending'`,
              )
              .all(),
          )
        : [...memory.claims.values()].filter((claim) => claim.submission?.status === "pending");
      return all.toSorted(
        byTime<ReimbursementClaim>((claim) => claim.submission?.submitted_at ?? ""),
      );
    },
    saveClaim(claim: ReimbursementClaim): void {
      if (!db) {
        memory.claims.set(claim.id, claim);
        return;
      }
      db.prepare(
        `INSERT INTO adminbot_reimbursement_claims (id, member_id, updated_at, payload_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at,
           payload_json = excluded.payload_json`,
      ).run(claim.id, claim.member_id, claim.updated_at, JSON.stringify(claim));
    },
    deleteClaim(id: string): void {
      if (!db) {
        memory.claims.delete(id);
        return;
      }
      db.prepare("DELETE FROM adminbot_reimbursement_claims WHERE id = ?").run(id);
    },

    listExamples(): ReimbursementApprovedExample[] {
      const all = db
        ? parse<ReimbursementApprovedExample>(
            db.prepare("SELECT payload_json FROM adminbot_reimbursement_examples").all(),
          )
        : [...memory.examples.values()];
      return all.toSorted(byTime<ReimbursementApprovedExample>((example) => example.uploaded_at));
    },
    saveExample(example: ReimbursementApprovedExample, bytes: Uint8Array): void {
      if (!db) {
        memory.examples.set(example.id, example);
        memory.files.set(example.id, bytes);
        return;
      }
      db.prepare(
        `INSERT INTO adminbot_reimbursement_example_files (id, data_base64) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET data_base64 = excluded.data_base64`,
      ).run(example.id, Buffer.from(bytes).toString("base64"));
      db.prepare(
        `INSERT INTO adminbot_reimbursement_examples (id, payload_json) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json`,
      ).run(example.id, JSON.stringify(example));
    },
    exampleFile(id: string): Uint8Array | undefined {
      if (!db) {
        return memory.files.get(id);
      }
      const row = db
        .prepare("SELECT data_base64 FROM adminbot_reimbursement_example_files WHERE id = ?")
        .get(id) as { data_base64: string } | undefined;
      return row ? Uint8Array.from(Buffer.from(row.data_base64, "base64")) : undefined;
    },
    deleteExample(id: string): boolean {
      if (!db) {
        memory.files.delete(id);
        return memory.examples.delete(id);
      }
      db.prepare("DELETE FROM adminbot_reimbursement_example_files WHERE id = ?").run(id);
      return (
        Number(
          db.prepare("DELETE FROM adminbot_reimbursement_examples WHERE id = ?").run(id).changes,
        ) > 0
      );
    },

    listReturnReasons(): ReimbursementReturnReason[] {
      const all = db
        ? parse<ReimbursementReturnReason>(
            db.prepare("SELECT payload_json FROM adminbot_reimbursement_return_reasons").all(),
          )
        : [...memory.reasons.values()];
      return all.toSorted(byTime<ReimbursementReturnReason>((reason) => reason.recorded_at));
    },
    saveReturnReason(reason: ReimbursementReturnReason): void {
      if (!db) {
        memory.reasons.set(reason.id, reason);
        return;
      }
      db.prepare(
        `INSERT INTO adminbot_reimbursement_return_reasons (id, payload_json) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json`,
      ).run(reason.id, JSON.stringify(reason));
    },
    deleteReturnReason(id: string): boolean {
      if (!db) {
        return memory.reasons.delete(id);
      }
      return (
        Number(
          db.prepare("DELETE FROM adminbot_reimbursement_return_reasons WHERE id = ?").run(id)
            .changes,
        ) > 0
      );
    },

    config(): ReimbursementStepsConfig {
      const stored = db
        ? parse<ReimbursementStepsConfig>(
            db
              .prepare("SELECT payload_json FROM adminbot_reimbursement_config WHERE key = 'steps'")
              .all(),
          )[0]
        : memory.config;
      return { finance_email: stored?.finance_email ?? "" };
    },
    saveConfig(config: ReimbursementStepsConfig): void {
      if (!db) {
        memory.config = config;
        return;
      }
      db.prepare(
        `INSERT INTO adminbot_reimbursement_config (key, payload_json) VALUES ('steps', ?)
         ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json`,
      ).run(JSON.stringify(config));
    },

    recordEvent(event: ReimbursementUsageEvent): void {
      if (!db) {
        memory.events.push(event);
        return;
      }
      db.prepare(
        "INSERT INTO adminbot_reimbursement_usage_events (at, payload_json) VALUES (?, ?)",
      ).run(event.at, JSON.stringify(event));
    },
    /** In the order they happened. */
    listEvents(): ReimbursementUsageEvent[] {
      if (!db) {
        return [...memory.events];
      }
      return parse(
        db
          .prepare("SELECT payload_json FROM adminbot_reimbursement_usage_events ORDER BY seq")
          .all(),
      );
    },
  };
}

export type ReimbursementStepsStore = ReturnType<typeof createReimbursementStepsStore>;
