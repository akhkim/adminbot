import type { DatabaseSync } from "node:sqlite";
import type { OpenReviewAffiliation } from "../contracts/openreview-alumni.js";

export const OPENREVIEW_REFRESH_MS = 90 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const REQUEST_LIMIT = 18;

export type CachedOpenReviewProfile = {
  id: string;
  found: boolean;
  publicHistory?: boolean;
  aliases: string[];
  history: OpenReviewAffiliation[];
  checkedAt: number;
};

export type CachedOpenReviewPaper = {
  id: string;
  title: string;
  venue?: string | null;
  authorIds: string[];
  keywords: string[];
  acceptedAt: number;
  modifiedAt?: number;
  year: number;
};

export type OpenReviewScan = {
  profileId: string;
  refreshedAt?: number;
  pending?: {
    startedAt: number;
    refreshVenues?: boolean;
    after?: string;
    authorIndex: number;
    authorIds: string[];
    affiliations: OpenReviewAffiliation[];
    publicHistory?: boolean;
    papers: CachedOpenReviewPaper[];
    retiredPaperIds?: string[];
  };
  retryAt?: number;
  affiliations: OpenReviewAffiliation[];
  affiliationUpdates?: { entry: OpenReviewAffiliation; at: number }[];
  papers: CachedOpenReviewPaper[];
};

export function createOpenReviewAlumniStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS adminbot_openreview_scans (
      member_id TEXT PRIMARY KEY, scan_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adminbot_openreview_profiles (
      profile_id TEXT PRIMARY KEY, profile_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adminbot_openreview_publications (
      paper_id TEXT PRIMARY KEY,
      modified_at INTEGER NOT NULL,
      paper_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adminbot_openreview_member_publications (
      member_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      paper_id TEXT NOT NULL REFERENCES adminbot_openreview_publications(paper_id),
      active INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (member_id, profile_id, paper_id)
    );
    CREATE TABLE IF NOT EXISTS adminbot_openreview_requests (
      id INTEGER PRIMARY KEY, requested_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS adminbot_openreview_requests_time
      ON adminbot_openreview_requests(requested_at);
    CREATE TABLE IF NOT EXISTS adminbot_openreview_worker (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      owner TEXT, lease_until INTEGER NOT NULL, retry_after INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO adminbot_openreview_worker VALUES (1, NULL, 0, 0);
  `);
  const scanByMember = db.prepare(
    "SELECT scan_json FROM adminbot_openreview_scans WHERE member_id = ?",
  );
  const saveScan = db.prepare(`
    INSERT INTO adminbot_openreview_scans VALUES (?, ?)
    ON CONFLICT(member_id) DO UPDATE SET scan_json = excluded.scan_json
  `);
  const publicationsByMember = db.prepare(`
    SELECT paper_json FROM adminbot_openreview_member_publications AS member
    JOIN adminbot_openreview_publications AS paper ON paper.paper_id = member.paper_id
    WHERE member.member_id = ? AND member.profile_id = ? AND member.active = 1
    ORDER BY member.paper_id
  `);
  const upsertPublication = db.prepare(`
    INSERT INTO adminbot_openreview_publications VALUES (?, ?, ?)
    ON CONFLICT(paper_id) DO UPDATE SET modified_at = excluded.modified_at, paper_json = excluded.paper_json
    WHERE excluded.modified_at >= adminbot_openreview_publications.modified_at
      AND excluded.paper_json <> adminbot_openreview_publications.paper_json
  `);
  const linkPublication = db.prepare(`
    INSERT INTO adminbot_openreview_member_publications VALUES (?, ?, ?, 1)
    ON CONFLICT(member_id, profile_id, paper_id) DO UPDATE SET active = 1 WHERE active = 0
  `);
  const retirePublication = db.prepare(`
    UPDATE adminbot_openreview_member_publications SET active = 0
    WHERE member_id = ? AND profile_id = ? AND paper_id = ? AND active = 1
  `);
  const profileById = db.prepare(
    "SELECT profile_json FROM adminbot_openreview_profiles WHERE profile_id = ?",
  );
  const saveProfile = db.prepare(`
    INSERT INTO adminbot_openreview_profiles VALUES (?, ?)
    ON CONFLICT(profile_id) DO UPDATE SET profile_json = excluded.profile_json
  `);
  const workerRetry = db.prepare("SELECT retry_after FROM adminbot_openreview_worker WHERE id = 1");
  const requestWindow = db.prepare(`
    SELECT COUNT(*) AS count, MIN(requested_at) AS oldest
    FROM adminbot_openreview_requests WHERE requested_at > ?
  `);
  const recordRequest = db.prepare(`
    INSERT INTO adminbot_openreview_requests (requested_at)
    SELECT ? WHERE (SELECT retry_after FROM adminbot_openreview_worker WHERE id = 1) <= ?
    AND (SELECT COUNT(*) FROM adminbot_openreview_requests WHERE requested_at > ?) < ?
  `);
  const read = <T>(row: Record<string, unknown> | undefined, key: string): T | undefined =>
    row ? (JSON.parse(String(row[key])) as T) : undefined;
  const saveCheckpoint = (memberId: string, scan: OpenReviewScan) => {
    const { papers: _papers, ...checkpoint } = scan;
    saveScan.run(memberId, JSON.stringify(checkpoint));
  };
  const addPublications = (
    memberId: string,
    profileId: string,
    papers: CachedOpenReviewPaper[],
  ) => {
    for (const paper of papers) {
      upsertPublication.run(paper.id, paper.modifiedAt ?? 0, JSON.stringify(paper));
      linkPublication.run(memberId, profileId, paper.id);
    }
  };
  const transaction = (write: () => void) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      write();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  transaction(() => {
    const legacy = db
      .prepare(`
      SELECT member_id, scan_json FROM adminbot_openreview_scans
      WHERE json_type(scan_json, '$.papers') = 'array'
    `)
      .all();
    for (const row of legacy) {
      const scan = read<OpenReviewScan>(row, "scan_json")!;
      const memberId = String(row.member_id);
      addPublications(memberId, scan.profileId, scan.papers);
      saveCheckpoint(memberId, scan);
    }
  });
  return {
    scan(memberId: string): OpenReviewScan | undefined {
      const scan = read<Omit<OpenReviewScan, "papers">>(scanByMember.get(memberId), "scan_json");
      return (
        scan && {
          ...scan,
          papers: publicationsByMember
            .all(memberId, scan.profileId)
            .map((row) => read<CachedOpenReviewPaper>(row, "paper_json")!),
        }
      );
    },
    saveCheckpoint,
    saveScan(
      memberId: string,
      scan: OpenReviewScan,
      additions = scan.papers,
      retiredIds: readonly string[] = [],
    ) {
      transaction(() => {
        addPublications(memberId, scan.profileId, additions);
        for (const id of retiredIds) {
          retirePublication.run(memberId, scan.profileId, id);
        }
        saveCheckpoint(memberId, scan);
      });
    },
    profile(id: string): CachedOpenReviewProfile | undefined {
      return read<CachedOpenReviewProfile>(profileById.get(id), "profile_json");
    },
    saveProfile(id: string, profile: CachedOpenReviewProfile) {
      saveProfile.run(id, JSON.stringify(profile));
    },
    acquire(owner: string, now: number) {
      return Boolean(
        db
          .prepare(`
        UPDATE adminbot_openreview_worker SET owner = ?, lease_until = ?
        WHERE id = 1 AND lease_until <= ?
      `)
          .run(owner, now + 10 * 60_000, now).changes,
      );
    },
    release(owner: string) {
      db.prepare(`
        UPDATE adminbot_openreview_worker SET owner = NULL, lease_until = 0
        WHERE id = 1 AND owner = ?
      `).run(owner);
    },
    reserveRequest(now: number) {
      db.prepare("DELETE FROM adminbot_openreview_requests WHERE requested_at <= ?").run(
        now - HOUR_MS,
      );
      return Boolean(recordRequest.run(now, now, now - HOUR_MS, REQUEST_LIMIT).changes);
    },
    nextRequestAt(now: number) {
      const window = requestWindow.get(now - HOUR_MS);
      return Math.max(
        Number(workerRetry.get()?.retry_after ?? 0),
        Number(window?.count ?? 0) >= REQUEST_LIMIT ? Number(window?.oldest) + HOUR_MS : 0,
      );
    },
    deferRequests(until: number) {
      db.prepare(`
        UPDATE adminbot_openreview_worker SET retry_after = MAX(retry_after, ?) WHERE id = 1
      `).run(until);
    },
  };
}

export type OpenReviewAlumniStore = ReturnType<typeof createOpenReviewAlumniStore>;
