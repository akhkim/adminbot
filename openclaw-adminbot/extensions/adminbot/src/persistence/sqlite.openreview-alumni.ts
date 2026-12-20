import type { DatabaseSync } from "node:sqlite";
import type { OpenReviewAffiliation } from "../contracts/openreview-alumni.js";

export const OPENREVIEW_REFRESH_MS = 90 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const REQUEST_LIMIT = 18;

export type CachedOpenReviewProfile = {
  id: string;
  found: boolean;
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
    papers: CachedOpenReviewPaper[];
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
  return {
    scan(memberId: string): OpenReviewScan | undefined {
      return read<OpenReviewScan>(scanByMember.get(memberId), "scan_json");
    },
    saveScan(memberId: string, scan: OpenReviewScan) {
      saveScan.run(memberId, JSON.stringify(scan));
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
