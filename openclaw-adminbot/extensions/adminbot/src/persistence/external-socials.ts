import type { DatabaseSync } from "node:sqlite";
import type { AdminBotPaperAuthorLink, AdminBotPaperRecord } from "../contracts/actions.js";
import { externalKey } from "../workflows/papers/external-socials.js";
import { publicProfiles, type PublicProfiles } from "../workflows/papers/public-profiles.js";

// One observation per source paper. Never resolve a disagreement by write order.
export class ExternalSocials {
  private readonly memory = new Map<string, Map<string, PublicProfiles>>();
  constructor(private readonly db?: DatabaseSync) {
    if (
      !db ||
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='adminbot_external_socials'",
        )
        .get()
    ) {
      return;
    }
    db.exec("SAVEPOINT seed_external_socials");
    try {
      db.exec(
        "CREATE TABLE IF NOT EXISTS adminbot_external_socials (identity TEXT NOT NULL, paper TEXT NOT NULL, profiles TEXT NOT NULL, PRIMARY KEY(identity,paper))",
      );
      const rows = db
        .prepare(
          "SELECT id, json_extract(payload_json,'$.author_links') AS links FROM adminbot_papers WHERE json_type(payload_json,'$.author_links')='array'",
        )
        .all();
      for (const row of rows) {
        this.remember(String(row.id), JSON.parse(String(row.links)) as AdminBotPaperAuthorLink[]);
      }
      db.exec("RELEASE seed_external_socials");
    } catch (error) {
      db.exec("ROLLBACK TO seed_external_socials; RELEASE seed_external_socials");
      throw error;
    }
  }
  lookup(identity: string): PublicProfiles[] {
    if (!this.db) {
      return Array.from(this.memory.get(identity)?.values() ?? []);
    }
    return this.db
      .prepare("SELECT profiles FROM adminbot_external_socials WHERE identity=?")
      .all(identity)
      .map((row) => JSON.parse(String(row.profiles)) as PublicProfiles);
  }
  remember(id: AdminBotPaperRecord["id"], links: readonly AdminBotPaperAuthorLink[] = []) {
    for (const row of links) {
      const key = externalKey(row);
      if (!key) {
        continue;
      }
      const profiles = publicProfiles(row);
      if (!this.db) {
        const byPaper = this.memory.get(key) ?? new Map<string, PublicProfiles>();
        byPaper.set(id, profiles);
        this.memory.set(key, byPaper);
      } else {
        this.db
          .prepare(
            "INSERT INTO adminbot_external_socials(identity,paper,profiles) VALUES(?,?,?) ON CONFLICT(identity,paper) DO UPDATE SET profiles=excluded.profiles WHERE profiles<>excluded.profiles",
          )
          .run(key, id, JSON.stringify(profiles));
      }
    }
  }
}
