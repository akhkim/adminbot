/**
 * The RA List: the research-assistant application form's response sheet, and what the lab's head
 * professor writes on it ("onboard him as full member", "make her an interviewee", "offboard").
 *
 * Pure on purpose. Everything here reads a sheet grid or a comment's text and says what it means;
 * nothing writes. The routes turn the answer into a proposal an admin approves in the browser, and
 * only that approval changes anybody's access (api/server.ra-list-intake.ts).
 *
 * Columns are found by header, never by letter: the form has been edited before, and Google Forms
 * moves every later column when a question is added. A header nobody recognises is ignored; a row
 * with no name or no address is reported as unusable rather than guessed at.
 */
import type { AdminBotMemberType } from "../../contracts/actions.js";

export type RaListApplicant = {
  /** 1-based sheet row, as the sheet shows it and as a comment's anchor names it. */
  sheet_row: number;
  name: string;
  email: string;
  preferred_name?: string;
  personal_website?: string;
  scholar_url?: string;
  github_url?: string;
  cv_url?: string;
  current_city?: string;
  research_topics?: string[];
  hours_per_week?: number;
  submitted_at?: string;
};

/**
 * Header fragments, lower-cased, matched as substrings. The first header that matches a field
 * wins, so put the more specific fragment first ("preferred name" before "name").
 */
const FIELD_HEADERS: ReadonlyArray<readonly [keyof RaListApplicant, readonly string[]]> = [
  ["preferred_name", ["preferred name", "preferred first name"]],
  ["name", ["full name", "name"]],
  ["email", ["email address", "email"]],
  ["personal_website", ["personal website", "website", "homepage"]],
  ["scholar_url", ["google scholar", "scholar"]],
  ["github_url", ["github"]],
  ["cv_url", ["cv", "resume"]],
  ["current_city", ["which city", "current city", "city"]],
  ["research_topics", ["topics", "research interests"]],
  ["hours_per_week", ["hours per week", "hours"]],
  ["submitted_at", ["timestamp"]],
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/** Which column each field reads from, by index into the header; -1 when the sheet has none. */
export function raListColumns(header: readonly string[]): Record<keyof RaListApplicant, number> {
  const lower = header.map((cell) => cell.trim().toLowerCase());
  const taken = new Set<number>();
  const columns = { sheet_row: -1 } as Record<keyof RaListApplicant, number>;
  for (const [field, fragments] of FIELD_HEADERS) {
    let found = -1;
    for (const fragment of fragments) {
      found = lower.findIndex((cell, index) => !taken.has(index) && cell.includes(fragment));
      if (found >= 0) break;
    }
    // "Email" must not claim "Google Drive account (email)" ahead of the form's own address
    // column; Google Forms puts "Email Address" first, so the earliest match is the right one.
    if (found >= 0) taken.add(found);
    columns[field] = found;
  }
  return columns;
}

function cell(row: readonly string[], index: number): string {
  return index >= 0 ? (row[index] ?? "").trim() : "";
}

function urlOrUndefined(value: string): string | undefined {
  return /^https?:\/\//iu.test(value) ? value : undefined;
}

/**
 * One applicant from one row, or why the row cannot be used. `rows[0]` is the header, so the
 * sheet row of `rows[i]` is `i + 1`.
 */
export function raListApplicantAt(
  rows: readonly (readonly string[])[],
  sheetRow: number,
): { ok: true; applicant: RaListApplicant } | { ok: false; reason: string } {
  const header = rows[0];
  const row = rows[sheetRow - 1];
  if (!header || sheetRow < 2 || !row) {
    return { ok: false, reason: `row ${sheetRow} is not a response row on the RA List` };
  }
  const columns = raListColumns(header);
  const name = cell(row, columns.name);
  const email = cell(row, columns.email).toLowerCase();
  if (!name) {
    return { ok: false, reason: `row ${sheetRow} has no name` };
  }
  if (!EMAIL.test(email)) {
    return { ok: false, reason: `row ${sheetRow} has no usable email address` };
  }
  const topics = cell(row, columns.research_topics)
    .split(/[\n,;]/u)
    .map((topic) => topic.trim())
    .filter(Boolean);
  const hours = Number.parseFloat(cell(row, columns.hours_per_week));
  const preferred = cell(row, columns.preferred_name);
  const optional: Partial<RaListApplicant> = {
    ...(preferred && preferred !== name ? { preferred_name: preferred } : {}),
    ...(urlOrUndefined(cell(row, columns.personal_website))
      ? { personal_website: cell(row, columns.personal_website) }
      : {}),
    ...(urlOrUndefined(cell(row, columns.scholar_url))
      ? { scholar_url: cell(row, columns.scholar_url) }
      : {}),
    ...(urlOrUndefined(cell(row, columns.github_url))
      ? { github_url: cell(row, columns.github_url) }
      : {}),
    ...(urlOrUndefined(cell(row, columns.cv_url)) ? { cv_url: cell(row, columns.cv_url) } : {}),
    ...(cell(row, columns.current_city) ? { current_city: cell(row, columns.current_city) } : {}),
    ...(topics.length ? { research_topics: topics } : {}),
    ...(Number.isFinite(hours) && hours > 0 && hours <= 80 ? { hours_per_week: hours } : {}),
    ...(cell(row, columns.submitted_at) ? { submitted_at: cell(row, columns.submitted_at) } : {}),
  };
  return { ok: true, applicant: { sheet_row: sheetRow, name, email, ...optional } };
}

/** Every response row that names somebody, newest last, as the sheet orders them. */
export function raListApplicants(rows: readonly (readonly string[])[]): RaListApplicant[] {
  const found: RaListApplicant[] = [];
  for (let sheetRow = 2; sheetRow <= rows.length; sheetRow += 1) {
    const read = raListApplicantAt(rows, sheetRow);
    if (read.ok) found.push(read.applicant);
  }
  return found;
}

export type RaListCommentIntent =
  | { kind: "onboard"; member_type: AdminBotMemberType }
  | { kind: "offboard" };

/**
 * What a comment on the RA List asks for, or undefined when it asks for nothing this handles.
 *
 * Deliberately narrow. A comment is read as an instruction only when it says onboard/offboard (or
 * a close synonym) in so many words; "nice CV" or "ask him about his hours" stays a comment for a
 * person to read. The Member Type defaults to `full` for a bare "onboard", because that is what the
 * head professor means by it on this sheet; any other type has to be named.
 */
export function parseRaListCommentIntent(text: string): RaListCommentIntent | undefined {
  const said = text.toLowerCase().replace(/\s+/gu, " ").trim();
  if (/\b(off-?board|remove (him|her|them) from the lab|move (him|her|them) to alumni)\b/u.test(said)) {
    return { kind: "offboard" };
  }
  if (!/\b(onboard|on-board|bring (him|her|them) (in|on)|add (him|her|them) (to|as))\b/u.test(said)) {
    return undefined;
  }
  if (/\binterview(ee)?\b/u.test(said)) return { kind: "onboard", member_type: "interviewee" };
  if (/\bacquaintance\b/u.test(said)) return { kind: "onboard", member_type: "acquaintance" };
  if (/\bown[- ]pace\b/u.test(said)) return { kind: "onboard", member_type: "own-pace-advisee" };
  if (/\bmajor co-?author\b|\bco-?author[- ]major\b/u.test(said)) {
    return { kind: "onboard", member_type: "coauthor-major" };
  }
  if (/\bminor co-?author\b|\bco-?author[- ]minor\b/u.test(said)) {
    return { kind: "onboard", member_type: "coauthor-minor" };
  }
  return { kind: "onboard", member_type: "full" };
}

/**
 * The sheet row a comment is anchored to, when Drive says. A Sheets comment's `anchor` is an
 * opaque JSON string that, for a cell comment, carries the zero-based row index; anything else
 * (a comment on the whole file, an anchor format this does not know) yields undefined and the
 * caller asks for the row instead of guessing.
 */
export function raListCommentRow(anchor: string | undefined): number | undefined {
  if (!anchor) return undefined;
  const match = /"r(?:ow)?"\s*:\s*(\d+)/u.exec(anchor) ?? /\bR(\d+)C\d+\b/u.exec(anchor);
  if (!match?.[1]) return undefined;
  const index = Number.parseInt(match[1], 10);
  // R1C1 notation is one-based already; the JSON form is a zero-based index.
  return match[0].startsWith("R") ? index : index + 1;
}
