// Keeps one member's location history mirrored into a private Google Sheet, one row per observation.
//
// The sheet is a record a person relies on for cross-border tax and residency day counts, so the
// rules are the ones a ledger needs, not the ones a dashboard gets away with:
//
//   - Append-only. A row already in the sheet is never rewritten or reordered; the sync only adds
//     observations whose `id` is not yet in the id column. Running it twice, or after a crash
//     halfway through, adds nothing the second time.
//   - Only what was observed. Rows are the stored observations as they are, never the daily
//     projection with its carried days (see location-daily-log.ts for why that would mislead).
//   - Fail closed on access. Before any write the sheet's Drive permissions are read, and the sync
//     refuses to write if anyone outside the configured allowlist can open the file -- including
//     "anyone with the link" and whole-domain grants. Location history is the most sensitive thing
//     this bot handles, and a sheet that was quietly re-shared must stop receiving it.
//   - Fail closed on shape. If the header row is not exactly the expected columns, someone has
//     rearranged the sheet, and appending by position would put a country under "raw". Refused.
//   - Verified. After appending, the id column is read back and every new id must be present
//     exactly once. A write that "succeeded" but is not in the sheet is reported as a failure.
import type { AdminBotMemberLocationEntry } from "../../contracts/actions.js";

export const LOCATION_SHEET_HEADER = [
  "id",
  "observed_at_utc",
  "observed_at_local",
  "source",
  "raw",
  "place_label",
  "country",
  "note",
  "ip",
] as const;

export type DrivePermission = {
  type: string;
  role: string;
  emailAddress?: string;
  domain?: string;
};

export type LocationSheetIo = {
  /** Every row of the tab, header included. */
  readRows: () => Promise<string[][]>;
  appendRows: (rows: string[][]) => Promise<void>;
  /** The file's Drive permissions, as drive.permissions.list returns them. */
  readPermissions: () => Promise<DrivePermission[]>;
};

export type LocationSheetSyncConfig = {
  /** Lower-cased emails allowed to hold any access to the file. Nobody else may. */
  allowedEmails: readonly string[];
  io: LocationSheetIo;
};

export type LocationSheetSyncResult =
  | { ok: true; appended: number; total_rows: number }
  | { ok: false; reason: string };

/**
 * Why the file's sharing is not acceptable, or undefined when it is.
 *
 * Anything that is not a single named user on the allowlist fails: `anyone` and `domain` grants
 * reach people nobody listed, and a `group` grant's membership cannot be checked from here.
 */
export function sheetAccessProblem(
  permissions: readonly DrivePermission[],
  allowedEmails: readonly string[],
): string | undefined {
  if (permissions.length === 0) {
    // drive.permissions.list always includes the owner. An empty list means the read did not see
    // the real sharing (wrong fields, wrong file), so it proves nothing.
    return "Drive returned no permissions for the sheet, so its sharing could not be checked";
  }
  const allowed = new Set(allowedEmails.map((email) => email.trim().toLowerCase()));
  for (const permission of permissions) {
    if (permission.type !== "user") {
      return `the sheet is shared with ${permission.type}${permission.domain ? ` ${permission.domain}` : ""}; only named people on the allowlist may have access`;
    }
    const email = permission.emailAddress?.trim().toLowerCase();
    if (!email || !allowed.has(email)) {
      return `the sheet is shared with ${email ?? "an unnamed user"}, who is not on the allowlist`;
    }
  }
  return undefined;
}

/** The sheet row for one observation, in LOCATION_SHEET_HEADER order. */
export function locationSheetRow(entry: AdminBotMemberLocationEntry): string[] {
  return [
    entry.id,
    entry.observed_at,
    entry.observed_at_local ?? "",
    entry.source,
    entry.raw,
    entry.place_label ?? "",
    entry.country ?? "",
    "",
    entry.ip ?? "",
  ];
}

/**
 * The rows still missing from the sheet, oldest first, or the reason the sheet cannot be trusted.
 *
 * `existing` is the tab as read, header included. An empty tab is refused rather than seeded: the
 * sheet is created by a person, and a tab with no header is more likely the wrong tab than a new one.
 */
export function planLocationSheetAppend(params: {
  existing: readonly string[][];
  history: readonly AdminBotMemberLocationEntry[];
  memberId: string;
}): { ok: true; rows: string[][] } | { ok: false; reason: string } {
  const [header, ...body] = params.existing;
  if (!header || !headerMatches(header)) {
    return {
      ok: false,
      reason: `the sheet's header row is not ${LOCATION_SHEET_HEADER.join(", ")}; refusing to append by position`,
    };
  }
  const present = new Set(body.map((row) => (row[0] ?? "").trim()).filter(Boolean));
  const rows = params.history
    .filter((entry) => entry.member_id === params.memberId && !present.has(entry.id))
    // Oldest first, ties broken by id, so the sheet reads as a timeline and two runs over the same
    // history produce the same order.
    .toSorted(
      (left, right) =>
        left.observed_at.localeCompare(right.observed_at) || left.id.localeCompare(right.id),
    )
    .map(locationSheetRow);
  return { ok: true, rows };
}

function headerMatches(header: readonly string[]): boolean {
  return LOCATION_SHEET_HEADER.every(
    (column, index) => (header[index] ?? "").trim().toLowerCase() === column,
  );
}

/** One pass: check access, append what is missing, read back to prove it landed. */
export async function syncLocationSheet(
  config: LocationSheetSyncConfig,
  memberId: string,
  history: readonly AdminBotMemberLocationEntry[],
): Promise<LocationSheetSyncResult> {
  if (config.allowedEmails.length === 0) {
    return { ok: false, reason: "no allowlist is configured for the location sheet" };
  }
  const accessProblem = sheetAccessProblem(
    await config.io.readPermissions(),
    config.allowedEmails,
  );
  if (accessProblem) {
    return { ok: false, reason: accessProblem };
  }
  const existing = await config.io.readRows();
  const plan = planLocationSheetAppend({ existing, history, memberId });
  if (!plan.ok) {
    return plan;
  }
  if (plan.rows.length === 0) {
    return { ok: true, appended: 0, total_rows: Math.max(existing.length - 1, 0) };
  }
  await config.io.appendRows(plan.rows);
  const after = await config.io.readRows();
  const counts = new Map<string, number>();
  for (const row of after.slice(1)) {
    const id = (row[0] ?? "").trim();
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const missing = plan.rows.filter((row) => counts.get(row[0]) !== 1).map((row) => row[0]);
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `appended ${plan.rows.length} rows but ${missing.length} are not in the sheet exactly once on read-back (first: ${missing[0]})`,
    };
  }
  return { ok: true, appended: plan.rows.length, total_rows: after.length - 1 };
}
