import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { createAdminBotMockService } from "../../api/server.js";
import type { AdminBotAuditEvent, AdminBotLabMember } from "../../contracts/actions.js";
import { AdminBotPostgresAuthStore } from "../../persistence/postgres-auth.js";
import { AdminBotSqliteStore } from "../../persistence/sqlite.js";
import {
  bootstrapMaintainers,
  DEFAULT_BOOTSTRAP_MAINTAINER_IDS,
  parseBootstrapMaintainerIds,
} from "./maintainer-bootstrap.js";

const NOW = "2026-12-01T00:00:00.000Z";

function member(id: string, privilege_level: AdminBotLabMember["privilege_level"]) {
  return {
    id,
    name: id,
    email: `${id}@example.test`,
    privilege_level,
    access: [],
    created_at: NOW,
    updated_at: NOW,
  } satisfies AdminBotLabMember;
}

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function tempDatabase(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adminbot-maintainer-bootstrap-"));
  dirs.push(dir);
  return path.join(dir, "adminbot.sqlite");
}

/** The indexed column, read straight from the table: the store's own reads use the payload. */
function storedColumn(databasePath: string, id: string): string | undefined {
  const db = new DatabaseSync(databasePath);
  try {
    const row = db
      .prepare("SELECT privilege_level FROM adminbot_lab_members WHERE id = ?")
      .get(id) as { privilege_level: string } | undefined;
    return row?.privilege_level;
  } finally {
    db.close();
  }
}

function bootstrapEvents(store: { listAuditEvents(): AdminBotAuditEvent[] }) {
  return store
    .listAuditEvents()
    .filter((event) => event.type === "lab_member.maintainers_bootstrapped");
}

describe("parseBootstrapMaintainerIds", () => {
  it("defaults to the rollout maintainers when unset or blank", () => {
    expect(parseBootstrapMaintainerIds(undefined)).toEqual([...DEFAULT_BOOTSTRAP_MAINTAINER_IDS]);
    expect(parseBootstrapMaintainerIds("  ")).toEqual([...DEFAULT_BOOTSTRAP_MAINTAINER_IDS]);
  });

  it("reads a comma-separated list and lets none switch it off", () => {
    expect(parseBootstrapMaintainerIds("ada, bea,ada")).toEqual(["ada", "bea"]);
    expect(parseBootstrapMaintainerIds("none")).toEqual([]);
  });
});

describe("bootstrapMaintainers (SQLite)", () => {
  it("promotes allowlisted admins once, writing both the column and the payload, and audits it", async () => {
    const databasePath = tempDatabase();
    const store = new AdminBotSqliteStore(databasePath);
    store.saveLabMember(member("ada", "admin"));
    store.saveLabMember(member("bea", "admin"));
    store.saveLabMember(member("cy", "admin"));

    const result = await bootstrapMaintainers(store, ["ada", "bea"], () => new Date(NOW));

    expect(result).toEqual({ status: "bootstrapped", promoted: ["ada", "bea"], skipped: [] });
    expect(store.getLabMember("ada")?.privilege_level).toBe("maintainer");
    expect(store.getLabMember("bea")?.privilege_level).toBe("maintainer");
    // Not on the list: an admin stays an admin.
    expect(store.getLabMember("cy")?.privilege_level).toBe("admin");
    const events = bootstrapEvents(store);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor: "adminbot",
      details: { promoted: ["ada", "bea"], skipped: [] },
    });
    store.close();
    // A fresh open hydrates from the payload; the column is the index the queries filter on.
    expect(storedColumn(databasePath, "ada")).toBe("maintainer");
    const reopened = new AdminBotSqliteStore(databasePath);
    expect(reopened.getLabMember("ada")?.privilege_level).toBe("maintainer");

    // Second start: a maintainer exists, so nothing changes and nothing is audited, even for an
    // allowlisted admin who was not promoted the first time.
    const again = await bootstrapMaintainers(reopened, ["cy"]);
    expect(again).toEqual({ status: "maintainer_exists", maintainers: ["ada", "bea"] });
    expect(reopened.getLabMember("cy")?.privilege_level).toBe("admin");
    expect(bootstrapEvents(reopened)).toHaveLength(1);
    reopened.close();
  });

  it("does nothing once any maintainer exists, so a demoted admin is never re-promoted", async () => {
    const store = new AdminBotSqliteStore(":memory:");
    store.saveLabMember(member("keeper", "maintainer"));
    store.saveLabMember(member("ada", "admin"));

    const result = await bootstrapMaintainers(store, ["ada"]);

    expect(result.status).toBe("maintainer_exists");
    expect(store.getLabMember("ada")?.privilege_level).toBe("admin");
    expect(bootstrapEvents(store)).toHaveLength(0);
    store.close();
  });

  it("skips unknown ids and members who are not admins, and audits nothing when nobody qualifies", async () => {
    const store = new AdminBotSqliteStore(":memory:");
    store.saveLabMember(member("mo", "member"));
    store.saveLabMember(member("tia", "trial"));
    store.saveLabMember(member("ext", "external_collaborator"));

    const result = await bootstrapMaintainers(store, ["mo", "tia", "ext", "ghost"]);

    expect(result).toEqual({
      status: "nothing_to_promote",
      promoted: [],
      skipped: [
        { id: "mo", reason: "not_admin" },
        { id: "tia", reason: "not_admin" },
        { id: "ext", reason: "not_admin" },
        { id: "ghost", reason: "not_found" },
      ],
    });
    expect(store.getLabMember("mo")?.privilege_level).toBe("member");
    expect(store.getLabMember("ghost")).toBeUndefined();
    expect(bootstrapEvents(store)).toHaveLength(0);
    store.close();
  });

  it("promotes the qualifying ids and reports the rest in the same audit event", async () => {
    const store = new AdminBotSqliteStore(":memory:");
    store.saveLabMember(member("ada", "admin"));
    store.saveLabMember(member("mo", "member"));

    const result = await bootstrapMaintainers(store, ["ada", "mo", "ghost"]);

    expect(result).toMatchObject({ status: "bootstrapped", promoted: ["ada"] });
    expect(bootstrapEvents(store)[0]?.details).toMatchObject({
      promoted: ["ada"],
      skipped: [
        { id: "mo", reason: "not_admin" },
        { id: "ghost", reason: "not_found" },
      ],
    });
    store.close();
  });
});

describe("bootstrapMaintainers (asynchronous store)", () => {
  it("works through a store whose reads and writes are promises, as the PostgreSQL store's are", async () => {
    const rows = new Map<string, AdminBotLabMember>([
      ["ada", member("ada", "admin")],
      ["mo", member("mo", "member")],
    ]);
    const audits: AdminBotAuditEvent[] = [];
    const store = {
      listLabMembers: async () => [...rows.values()],
      saveLabMember: async (next: AdminBotLabMember) => {
        rows.set(next.id, next);
      },
      recordAudit: async (event: AdminBotAuditEvent) => {
        audits.push(event);
      },
    };

    const result = await bootstrapMaintainers(store, ["ada", "mo"]);

    expect(result).toMatchObject({ status: "bootstrapped", promoted: ["ada"] });
    expect(rows.get("ada")?.privilege_level).toBe("maintainer");
    expect(rows.get("mo")?.privilege_level).toBe("member");
    expect(audits.map((event) => event.type)).toEqual(["lab_member.maintainers_bootstrapped"]);
    expect((await bootstrapMaintainers(store, ["ada"])).status).toBe("maintainer_exists");
    expect(audits).toHaveLength(1);
  });
});

describe("the service runs the bootstrap at startup", () => {
  it("promotes the configured admins of an existing database before serving", async () => {
    const databasePath = tempDatabase();
    const seed = new AdminBotSqliteStore(databasePath);
    seed.saveLabMember(member("lead", "admin"));
    seed.saveLabMember(member("helper", "admin"));
    seed.close();

    const mock = createAdminBotMockService({
      databasePath,
      bootstrapMaintainerIds: ["lead"],
      calendarInviteRunner: async () => {},
      accountApprovedEmailRunner: async () => {},
    });
    try {
      // The bootstrap settles in microtasks; one macrotask is past all of them.
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      const store = (mock.service as never as { store: AdminBotSqliteStore }).store;
      expect(store.getLabMember("lead")?.privilege_level).toBe("maintainer");
      expect(store.getLabMember("helper")?.privilege_level).toBe("admin");
    } finally {
      mock.close();
    }
  });
});

const url = process.env.ADMINBOT_TEST_POSTGRES_URL;
const schema = process.env.ADMINBOT_TEST_POSTGRES_SCHEMA;

// Same opt-in gate as postgres-auth.test.ts: only a local migration schema, never a copied URL.
describe.skipIf(!url || !schema)("bootstrapMaintainers (PostgreSQL)", () => {
  it("writes the column and the payload together, or leaves an existing maintainer alone", async () => {
    const target = new URL(url!);
    if (
      !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
      !/^adminbot_migration_[a-z0-9_]+$/u.test(schema!)
    ) {
      throw new Error("PostgreSQL bootstrap test requires a local migration schema");
    }
    const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 3000 });
    const store = new AdminBotPostgresAuthStore(pool, schema!);
    const id = `dev-bootstrap-${Date.now()}`;
    try {
      await store.saveLabMember(member(id, "admin"));
      const result = await bootstrapMaintainers(store, [id]);
      const row = (
        await pool.query<{ privilege_level: string; payload_json: string }>(
          `SELECT privilege_level, payload_json FROM "${schema}".adminbot_lab_members WHERE id = $1`,
          [id],
        )
      ).rows[0];
      const expected = result.status === "maintainer_exists" ? "admin" : "maintainer";
      expect(row?.privilege_level).toBe(expected);
      expect((JSON.parse(row!.payload_json) as AdminBotLabMember).privilege_level).toBe(expected);
    } finally {
      await pool.query(`DELETE FROM "${schema}".adminbot_lab_members WHERE id = $1`, [id]);
      await pool.query(
        `DELETE FROM "${schema}".adminbot_audit_events
         WHERE event_type = 'lab_member.maintainers_bootstrapped' AND event_json LIKE $1`,
        [`%${id}%`],
      );
      await pool.end();
    }
  });
});
