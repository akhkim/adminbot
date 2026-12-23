// AdminBot client: Lab-wide paper boards and sweeps.
//
// Mirrors the service's api/routes/paper-admin.ts. Cut from auth/session.ts, which keeps the session
// lifecycle and the request plumbing every zone shares.
import {
  type PaperFeedback,
  parsePaperFeedback,
} from "../../../../../extensions/adminbot/src/contracts/paper-feedback.js";
import {
  parsePaperImpactStatement,
  type PaperImpactStatement,
  type PaperSafetyVerdict,
} from "../../../../../extensions/adminbot/src/contracts/paper-impact.js";
import { authedJson, type AuthResult, calendarFailure, mapErrorResponse } from "../auth/session.ts";

/**
 * The roster rows the lab holds no address for, and which of them may go.
 *
 * A read, so the page can show the list before anybody presses anything. `blocked` is the half
 * that matters on screen: it is where the shared `admin` login turns up, and an admin who cannot
 * see why a row survived the purge will assume the purge is broken.
 */
/** One paper in the publication digest, as the preview returns it. */
export type PublicationDigestEntry = {
  id: string;
  title: string;
  authors: string[];
  venue?: string;
  url?: string;
  /** Absent only in venue mode, where acceptance puts a paper in the list rather than its date. */
  date?: { iso: string; precision: "month" | "year"; source: "arxiv" | "accepted_year" };
};

/** A venue the picker offers, with what a digest for it would hold. */
export type PublicationDigestVenue = {
  key: string;
  label: string;
  accepted: number;
  pending: number;
};

export type PublicationDigestPreview = {
  from: string;
  to: string;
  /** The venue this digest was composed from, spelled as the records spell it. Absent = by date. */
  venue?: string;
  /** Every venue the records mention. Always returned, so one call fills the picker. */
  venues: PublicationDigestVenue[];
  publications: PublicationDigestEntry[];
  /**
   * The papers the preview lists as left out: undated ones, and in venue mode the undecided ones.
   * Papers left out only for their date fall outside the range and arrive as a count instead; an
   * older service still lists them here, and the view filters by reason either way.
   */
  excluded: Array<{
    id: string;
    title: string;
    reason: "no_date" | "out_of_range" | "not_accepted";
  }>;
  out_of_range_count?: number;
  undated_count: number;
  /** Venue mode: papers naming the venue with no decision recorded. */
  pending_count: number;
  subject: string;
  body: string;
};

/**
 * What the digest for this range would contain. Read-only.
 *
 * The tab shows this before anything is sent, and the send recomputes it from the same function --
 * so the preview is the email rather than a rehearsal of it.
 */
export async function fetchPublicationDigest(
  params: { from: string; to: string; venue?: string },
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<PublicationDigestPreview>> {
  const search = new URLSearchParams({ from: params.from, to: params.to });
  if (params.venue) {
    search.set("venue", params.venue);
  }
  const result = await authedJson(
    baseUrl,
    `/papers/mailing-list?${search.toString()}`,
    "GET",
    sessionToken,
  );
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...mapErrorResponse(result.response, result.body, { weakOn400: false }) };
  }
  return { ok: true, value: result.body as PublicationDigestPreview };
}

/** Mails the digest for this range to one address. */
export async function sendPublicationDigest(
  params: { from: string; to: string; email: string; venue?: string },
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<{ sent: true; recipient: string; publications: number }>> {
  const result = await authedJson(
    baseUrl,
    "/papers/mailing-list/send",
    "POST",
    sessionToken,
    params,
  );
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...mapErrorResponse(result.response, result.body, { weakOn400: false }) };
  }
  return {
    ok: true,
    value: result.body as { sent: true; recipient: string; publications: number },
  };
}

/** One outlet's draft for a venue's acceptances, as GET /papers/outreach returns it. */
export type PaperOutreachDraft = {
  key: string;
  institute: string;
  label: string;
  stage: "submission" | "acceptance" | "camera_ready" | "pre_conference";
  /** `form` is pasted into a web form; `doc` is an outline a person writes. Neither is mailed. */
  channel: "email" | "form" | "doc";
  cadence: string;
  paper_ids: string[];
  subject: string;
  body: string;
  /** The body still holds a placeholder a person must write, so it can only be copied. */
  needs_edit: boolean;
  notes: string[];
  to: string[];
  cc: string[];
  form_url?: string;
  sendable: boolean;
};

/** One accepted paper as a row of the lab's acceptance tab. */
export type PaperAcceptanceRow = {
  paper_id: string;
  year: string;
  title: string;
  conference: string;
  authors: string;
  paper_link: string;
};

export type PaperOutreach = {
  /** Absent when no venue was asked for: the acceptance rows still come back. */
  venue?: string;
  paper_count: number;
  /** The venue's accepted papers and the one sentence each summary-carrying draft borrows. */
  papers: Array<{ id: string; title: string; summary: string }>;
  drafts: PaperOutreachDraft[];
  acceptance_rows: PaperAcceptanceRow[];
  /** The outreach configuration did not parse, so nothing can be sent until it is fixed. */
  config_error?: string;
  acceptance_sheet_configured: boolean;
};

export type AcceptanceSheetSync = {
  dry_run: boolean;
  total: number;
  /** The rows our records hold that the sheet does not. */
  missing: PaperAcceptanceRow[];
  added: number;
};

async function outreachCall<T>(
  baseUrl: string,
  path: string,
  method: "GET" | "POST",
  sessionToken: string,
  body?: unknown,
): Promise<AuthResult<T>> {
  const result = await authedJson(baseUrl, path, method, sessionToken, body);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...mapErrorResponse(result.response, result.body, { weakOn400: false }) };
  }
  return { ok: true, value: result.body as T };
}

/** Every outlet's draft for one venue's acceptances, plus the acceptance-tab rows. Read-only. */
export function fetchPaperOutreach(
  venue: string,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<PaperOutreach>> {
  const search = venue ? `?${new URLSearchParams({ venue }).toString()}` : "";
  return outreachCall(baseUrl, `/papers/outreach${search}`, "GET", sessionToken);
}

/**
 * Mails one outlet's draft. Only the venue and the outlet's key go up: the service recomposes the
 * draft and reads the recipients from its own configuration, so nothing here chooses either.
 */
export function sendPaperOutreach(
  params: { venue: string; outlet: string },
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<{ sent: true; outlet: string; recipients: string[]; papers: number }>> {
  return outreachCall(baseUrl, "/papers/outreach/send", "POST", sessionToken, params);
}

/** Saves the one sentence the newsletter drafts say about a paper. Blank clears it. */
export function savePaperOutreachSummary(
  params: { paper_id: string; summary: string },
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<{ paper_id: string; summary: string }>> {
  return outreachCall(baseUrl, "/papers/outreach/summary", "POST", sessionToken, params);
}

/** Compares the acceptance tab with our records; with `dry_run: false`, appends what is missing. */
export function syncAcceptanceSheet(
  params: { dry_run: boolean },
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<AcceptanceSheetSync>> {
  return outreachCall(baseUrl, "/papers/outreach/acceptance-sheet", "POST", sessionToken, params);
}

// Creates or edits a paper over the member's own session (PUT /papers/:id). Papers are written on
// the member Bearer rather than the gateway tool path because the service decides there what a
// plain member may touch -- their own submissions, without the governance fields -- and because a
// member's paired device holds read-only gateway scopes, so `tools.invoke` is not open to them.
/**
 * Asks the service to place the import columns the local pass could not.
 *
 * Nothing is written by this call: what comes back is a suggested mapping the grid shows for
 * review. A failure is not an error the member needs to see -- the local pass has already produced
 * a usable mapping -- so the caller treats an empty answer and a dead tunnel the same way.
 */
export async function mapImportColumns(
  unmapped: Array<{ header: string; samples: string[] }>,
  available: string[],
  sessionToken: string,
  baseUrl: string,
): Promise<Record<string, string>> {
  const result = await authedJson(baseUrl, "/papers/import/columns", "POST", sessionToken, {
    unmapped,
    available,
  });
  if ("unreachable" in result || !result.response.ok) {
    return {};
  }
  const mapping = (result.body as { mapping?: Record<string, string> } | null)?.mapping;
  return mapping && typeof mapping === "object" ? mapping : {};
}

/**
 * The parts of the PI queue, in the order the service ranks them (workflows/papers/paper-queue.ts):
 * the hard-clock camera-ready first, a rejection's next steps last.
 */
export const piReviewCategoryLabels = {
  camera_ready: "Camera-ready",
  proofreading: "Proofreading",
  safety_impact: "Safety impact",
  arxiv_release: "arXiv release",
  under_review: "Under review",
  after_rejection: "After rejection",
} as const;

export type PiReviewCategory = keyof typeof piReviewCategoryLabels;

/**
 * Why a row left the queue for its history (extensions/adminbot/src/workflows/papers/paper-queue.ts):
 * the venue's conference was held, its cycle is a past year's, its deadline is long gone, or the
 * feedback has been given.
 */
export const piReviewHistoryReasons = [
  "conference_held",
  "past_cycle",
  "stale_deadline",
  "reviewed",
] as const;

export type PiReviewHistoryReason = (typeof piReviewHistoryReasons)[number];

/** One paper waiting on the head professor. */
export type PiReviewRow = {
  /** Absent only from a service that predates categories. */
  category?: PiReviewCategory;
  /** The venue's hard deadline for this row, when one is known. */
  hardDeadline?: string;
  /** Whole days left until `hardDeadline` when the service read the queue; negative when past. */
  daysLeft?: number;
  /** What OpenReview says about the paper, on rows the OpenReview reading added. */
  openreview?: { status: string; stage?: string; note: string };
  /** A proofreading row: the venue whose submission deadline it is, and what to do. */
  proofreading?: { venue: string; note: string };
  feedback?: PaperFeedback & { label: string; slot: string };
  /** A safety-related impact statement waiting on the PI's read. */
  impact?: {
    statement: PaperImpactStatement | null;
    verdict: PaperSafetyVerdict;
    source: "classifier" | "override";
    reasons: string[];
  };
  /** Rows the PI asked to see first. */
  priority?: "high";
  /** Only on a history row: why it left the queue. */
  historyReason?: PiReviewHistoryReason;
  /**
   * Present on a row that is information rather than a decision: the key "Mark reviewed" sends,
   * and on a reviewed history row the key its Undo sends.
   */
  ackKey?: string;
  paperId: string;
  title: string;
  authors: string[];
  venue?: string;
  /** When the package became ready, which is what the queue is ordered by. */
  waitingSince?: string;
  /** The lab's copy of the exact PDF that would go public. */
  drivePdfUrl?: string;
  /** Whether everything else the arXiv package needs is on file. */
  packageComplete: boolean;
};

/** The impact half of a queue row, re-read through the same parser the service stores with. */
function readImpact(value: unknown): Pick<PiReviewRow, "impact"> {
  if (!value || typeof value !== "object") {
    return {};
  }
  const raw = value as Record<string, unknown>;
  if (
    (raw.verdict !== "related" && raw.verdict !== "uncertain" && raw.verdict !== "unrelated") ||
    (raw.source !== "classifier" && raw.source !== "override")
  ) {
    return {};
  }
  return {
    impact: {
      statement: raw.statement ? parsePaperImpactStatement(JSON.stringify(raw.statement)) : null,
      verdict: raw.verdict,
      source: raw.source,
      reasons: Array.isArray(raw.reasons)
        ? raw.reasons.filter((reason): reason is string => typeof reason === "string")
        : [],
    },
  };
}

function readProofreading(value: unknown): Pick<PiReviewRow, "proofreading"> {
  if (!value || typeof value !== "object") {
    return {};
  }
  const raw = value as Record<string, unknown>;
  return typeof raw.venue === "string" && typeof raw.note === "string"
    ? { proofreading: { venue: raw.venue, note: raw.note } }
    : {};
}

function readOpenReview(value: unknown): Pick<PiReviewRow, "openreview"> {
  if (!value || typeof value !== "object") {
    return {};
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.status !== "string" || typeof raw.note !== "string") {
    return {};
  }
  return {
    openreview: {
      status: raw.status,
      note: raw.note,
      ...(typeof raw.stage === "string" ? { stage: raw.stage } : {}),
    },
  };
}

function isQueueRow(row: Record<string, unknown> | null | undefined): boolean {
  return (
    !!row &&
    typeof row.paper_id === "string" &&
    !!row.paper_id.trim() &&
    typeof row.title === "string" &&
    !!row.title.trim()
  );
}

function readPiReviewRow(row: Record<string, unknown>): PiReviewRow[] {
  const paperId = typeof row.paper_id === "string" ? row.paper_id : "";
  const title = typeof row.title === "string" ? row.title : "";
  if (!paperId || !title) {
    return [];
  }
  const authors = Array.isArray(row.authors)
    ? row.authors.filter((name): name is string => typeof name === "string")
    : [];
  return [
    {
      paperId,
      title,
      authors,
      ...(typeof row.category === "string" && row.category in piReviewCategoryLabels
        ? { category: row.category as PiReviewCategory }
        : {}),
      ...(typeof row.hard_deadline === "string" && Number.isFinite(Date.parse(row.hard_deadline))
        ? { hardDeadline: row.hard_deadline }
        : {}),
      ...(typeof row.days_left === "number" && Number.isFinite(row.days_left)
        ? { daysLeft: row.days_left }
        : {}),
      ...readOpenReview(row.openreview),
      ...readProofreading(row.proofreading),
      ...(typeof row.venue === "string" ? { venue: row.venue } : {}),
      ...(typeof row.waiting_since === "string" ? { waitingSince: row.waiting_since } : {}),
      ...(typeof row.drive_pdf_url === "string" ? { drivePdfUrl: row.drive_pdf_url } : {}),
      ...(row.feedback &&
      typeof row.feedback === "object" &&
      parsePaperFeedback(JSON.stringify(row.feedback)) &&
      typeof (row.feedback as Record<string, unknown>).label === "string" &&
      typeof (row.feedback as Record<string, unknown>).slot === "string"
        ? { feedback: row.feedback as PiReviewRow["feedback"] }
        : {}),
      ...readImpact(row.impact),
      ...(row.priority === "high" ? { priority: "high" as const } : {}),
      ...((piReviewHistoryReasons as readonly unknown[]).includes(row.history_reason)
        ? { historyReason: row.history_reason as PiReviewHistoryReason }
        : {}),
      ...(typeof row.ack_key === "string" && row.ack_key ? { ackKey: row.ack_key } : {}),
      packageComplete: row.package_complete === true,
    },
  ];
}

/**
 * Puts a My Desk row away as reviewed, or brings it back (POST /papers/pi-review/ack). The key
 * is the one the queue handed out, so a row that changed since the read is refused, not guessed.
 */
export async function setPiReviewAck(
  sessionToken: string,
  baseUrl: string,
  key: string,
  reviewed: boolean,
): Promise<AuthResult<void>> {
  const result = await authedJson(baseUrl, "/papers/pi-review/ack", "POST", sessionToken, {
    key,
    reviewed,
  });
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: undefined };
}

/** The queue and what has left it (GET /papers/pi-review). */
export type PiReviewQueue = {
  papers: PiReviewRow[];
  /**
   * Rows that are resolved or out of date, newest first: kept for the desk's history toggle.
   * Empty from a service that predates it, and never mixed into `papers`.
   */
  history: PiReviewRow[];
};

/**
 * The papers at the PI gate (GET /papers/pi-review), with the queue's history.
 *
 * A missing endpoint or invalid response leaves approval status unknown; only a successful
 * queue response can establish that nobody is waiting. A malformed history row is skipped
 * rather than failing the queue: history is for looking things up, not for deciding.
 */
export async function fetchPiReviewQueueAndHistory(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<PiReviewQueue>> {
  const result = await authedJson(baseUrl, "/papers/pi-review", "GET", sessionToken);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (result.response.status === 404) {
    return {
      ok: false,
      kind: "not-found",
      message: "The backend does not support the PI review queue yet.",
    };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  const body = result.body as {
    papers?: Array<Record<string, unknown>>;
    history?: unknown;
  } | null;
  if (!body || !Array.isArray(body.papers) || body.papers.some((row) => !isQueueRow(row))) {
    return {
      ok: false,
      kind: "invalid-response",
      message: "The backend returned an invalid PI review queue.",
    };
  }
  const history = Array.isArray(body.history)
    ? (body.history as Array<Record<string, unknown> | null>)
        .filter((row): row is Record<string, unknown> => isQueueRow(row))
        .flatMap(readPiReviewRow)
        .filter((row) => row.historyReason !== undefined)
    : [];
  return { ok: true, value: { papers: body.papers.flatMap(readPiReviewRow), history } };
}

/** The papers at the PI gate alone (GET /papers/pi-review). See fetchPiReviewQueueAndHistory. */
export async function fetchPiReviewQueue(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<PiReviewRow[]>> {
  const result = await fetchPiReviewQueueAndHistory(sessionToken, baseUrl);
  return result.ok ? { ok: true, value: result.value.papers } : result;
}

// --- Paper evidence slots ---
//
// The tall table behind My Projects & Papers: one row per artifact per paper. The registry that
// says what each slot is called and what shape it accepts is imported straight from the service's
// contracts module (see views/paper-slots.ts), so this file only moves records, never rules.

/**
 * Only the counts. Title, venue, deadline and step come from the paper record the page already
 * holds, so the service stopped repeating them on every row; an older service still sends them
 * and the extra keys are simply ignored.
 */
export type PaperSlotOverviewRow = {
  social_queue?: { platform: "x" | "linkedin"; stage?: string; status: string }[];
  paper_id: string;
  provided_count: number;
  required_count: number;
  dormant: boolean;
  closed: boolean;
  missing_slots: string[];
  cycle_closed?: boolean;
  escalating: boolean;
};

/** Every paper's outstanding evidence, computed by the service on read. */
export async function fetchPaperSlotOverview(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<PaperSlotOverviewRow[]>> {
  const result = await authedJson(baseUrl, "/papers/slot-overview", "GET", sessionToken);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  const body = result.body as { papers?: PaperSlotOverviewRow[] } | null;
  return { ok: true, value: body?.papers ?? [] };
}

/** One person at one conference. Mirrors ConferenceAttendancePerson in the service. */
export type ConferenceRosterPerson = {
  avatar_url?: string;
  attendee_key: string;
  member_id?: string;
  name: string;
  attending: "yes" | "no" | "unknown";
  papers: Array<{ paper_id: string; title: string; attending: "yes" | "no" | "unknown" }>;
};

/** One conference the lab has an accepted paper at, and everyone on its roll-call. */
export type ConferenceRoster = {
  key: string;
  venue: string;
  year: number;
  label: string;
  paper_count: number;
  people: ConferenceRosterPerson[];
  going_count: number;
  unanswered_count: number;
  papers_awaiting: Array<{ paper_id: string; title: string; unanswered: number }>;
};

/** Privileged attendance read; an unavailable backend is not an empty roster. */
export async function fetchConferenceRosters(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<ConferenceRoster[]>> {
  const result = await authedJson(baseUrl, "/papers/conference-rosters", "GET", sessionToken);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: readConferenceRosters(result.body) };
}

type ConferenceRosterWire = Omit<ConferenceRoster, "people" | "papers_awaiting"> & {
  paper_titles?: Record<string, string>;
  people: Array<
    Omit<ConferenceRosterPerson, "papers"> & {
      papers: Array<{ paper_id: string; title?: string; attending: "yes" | "no" | "unknown" }>;
    }
  >;
  papers_awaiting: Array<{ paper_id: string; title?: string; unanswered: number }>;
};

/**
 * The rosters as the views draw them, titles put back.
 *
 * The service names each paper's title once per conference in `paper_titles` and points at it by
 * id from the people and the awaiting list. A service older than that sends the titles inline,
 * which this reads as-is, so the page works against either while the two deploy at different times.
 */
export function readConferenceRosters(body: unknown): ConferenceRoster[] {
  const conferences = (body as { conferences?: unknown } | null)?.conferences;
  if (!Array.isArray(conferences)) {
    return [];
  }
  return (conferences as ConferenceRosterWire[]).map(({ paper_titles, ...conference }) => {
    const titleOf = (paper: { paper_id: string; title?: string }) =>
      paper.title ?? paper_titles?.[paper.paper_id] ?? "";
    return {
      ...conference,
      people: conference.people.map((person) => ({
        ...person,
        papers: person.papers.map((paper) => ({
          paper_id: paper.paper_id,
          title: titleOf(paper),
          attending: paper.attending,
        })),
      })),
      papers_awaiting: conference.papers_awaiting.map((paper) => ({
        paper_id: paper.paper_id,
        title: titleOf(paper),
        unanswered: paper.unanswered,
      })),
    };
  });
}

export type PaperNudgeBatch = {
  member_id: string;
  member_name: string;
  /** False when there is no Slack id on file. The preview says so before anything is sent. */
  deliverable: boolean;
  item_count: number;
  /** How many papers the batch spans. Read from `paper_titles` when an older service sends that. */
  paper_count: number;
  /** The composed message, exactly as it would arrive. */
  message: string;
};

/**
 * What would go out if the button were pressed right now.
 *
 * The same computation the send runs, returned instead of delivered -- so the preview is the send,
 * looked at rather than performed.
 */
export async function fetchPaperNudgeBatches(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<PaperNudgeBatch[]>> {
  const result = await authedJson(baseUrl, "/papers/nudge-batches", "GET", sessionToken);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  const body = result.body as {
    batches?: Array<
      Omit<PaperNudgeBatch, "paper_count"> & {
        paper_count?: number;
        paper_titles?: string[];
      }
    >;
  } | null;
  return {
    ok: true,
    value: (body?.batches ?? []).map(({ paper_titles, paper_count, ...batch }) => ({
      ...batch,
      paper_count: paper_count ?? paper_titles?.length ?? 0,
    })),
  };
}

/**
 * Sends the batches. Recipients and text are server-computed, never ours.
 *
 * `recipientIds` narrows the send to the people an admin ticked in the preview; the service still
 * recomputes the batches, so the list only ever subtracts.
 */
export async function runPaperSlotReminder(
  sessionToken: string,
  baseUrl: string,
  recipientIds?: string[],
): Promise<AuthResult<{ created: number; skipped: number }>> {
  const result = await authedJson(baseUrl, "/papers/slot-reminder/run", "POST", sessionToken, {
    ...(recipientIds?.length ? { recipient_member_ids: recipientIds } : {}),
  });
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  const body = result.body as { created?: unknown[]; skipped?: unknown[] } | null;
  return {
    ok: true,
    value: { created: body?.created?.length ?? 0, skipped: body?.skipped?.length ?? 0 },
  };
}

export type AnnouncementPreview = {
  venue: string;
  revision: string;
  configured: boolean;
  papers: {
    title: string;
    authors: string[];
    editors: string[];
    missing: string[];
    summary: string;
  }[];
  url?: string;
};
export function announcementRequest(
  venue: string,
  revision: string | undefined,
  token: string,
  baseUrl: string,
): Promise<AuthResult<AnnouncementPreview>> {
  return outreachCall(baseUrl, "/papers/outreach/announcement-doc", "POST", token, {
    venue,
    create: Boolean(revision),
    revision,
  });
}
