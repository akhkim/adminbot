// Checks the citations of every paper the lab's OpenReview account has submitted, once per
// uploaded version, so a fabricated or garbled reference is caught before a desk rejection.
//
// Read-only against the outside world: the PDF is downloaded and parsed on this host, and only
// the extracted citation strings are looked up in public scholarly databases. The one outbound
// act -- telling someone a paper has flagged citations -- is an `email.send` proposal that an
// admin approves like any other, never a send from here.
//
// The sweep runs in the background of the service process, not inside the request that starts
// it: a first pass over a PI's history is hundreds of papers at several minutes each, far past
// any HTTP or cron timeout. The submission list is re-read after every paper, so a version
// uploaded mid-backfill is checked next rather than after the backlog.

import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  isSettledFinding,
  NO_TEXT_LAYER,
  ReferenceCheckError,
  type PdfReferenceChecker,
  type ReferenceFinding,
} from "../../connectors/reference-check.js";
import {
  OpenReviewLoginError,
  type OpenReviewCitationCheck,
  type OpenReviewCitationSweepSummary,
  type OpenReviewSubmission,
  type OpenReviewSubmissionReader,
} from "../../contracts/openreview-citation-checks.js";
import type { AdminBotService, AdminBotServiceStore } from "../../kernel/service.js";

// A transient failure (download, timeout, every database down) is retried by later sweeps, but
// not forever: a PDF that keeps failing is an operator's problem, not an hourly retry loop's.
export const MAX_CITATION_CHECK_ATTEMPTS = 3;
// A partial check -- the paper read fine, but too many lookups went unanswered -- is the databases'
// failure, not the paper's, and before a deadline it is the common one: the free databases rate
// limit hardest when every lab is checking at once. Three tries spent on a bad hour left papers
// permanently unchecked, so these get more. Still bounded, because each try is dozens of lookups.
export const MAX_PARTIAL_CHECK_ATTEMPTS = 10;
// A paper edited within this window is live work -- under review, being revised for a deadline --
// and is checked ahead of the historical backlog, retries included.
const ACTIVE_WINDOW_MS = 30 * 24 * 60 * 60_000;
// Bump when extraction improves: a version it could not read before is read again once. 1 is the
// first release, which could not split review-mode or ACL-style bibliographies at all.
// 3 splits review-mode and team-report bibliographies and sizes merged chunks by entries.
// 4 compares the indexed author list even on DOI matches. Do not backfill completed history.
export const CITATION_EXTRACTOR_VERSION = 4;
const DEFAULT_CHECK_TIMEOUT_MS = 60 * 60_000;
// More unchecked references than this and the version is retried rather than reported.
const MAX_UNCHECKED_SHARE = 0.2;
// Bounds the email, not the check: every finding stays on the stored record and in the UI.
const MAX_EMAILED_FINDINGS = 40;

export type OpenReviewCitationWatchDeps = {
  store: AdminBotServiceStore;
  service: AdminBotService;
  reader: OpenReviewSubmissionReader;
  check: PdfReferenceChecker;
  /** Who the flagged-citation email proposal is addressed to. Absent: results are stored only. */
  notifyEmail?: string;
  now?: () => Date;
  checkTimeoutMs?: number;
  /**
   * When the databases a "not found" depends on are backing off (epoch ms), or undefined. The
   * sweep waits rather than recording papers as failed and spending their retries.
   */
  pausedUntil?: () => number | undefined;
  /** Gap between papers, so a backfill stays well inside the free databases' limits. */
  pauseBetweenMs?: number;
  /**
   * A back-off at most this long is waited out between papers rather than ending the sweep --
   * a 429's minute otherwise cost the next paper a whole scheduled interval.
   */
  maxPauseWaitMs?: number;
};

export type OpenReviewCitationSweepStart = {
  started: boolean;
  submissions: number;
  pending: number;
  /** Set when the sweep did not start because the required databases are backing off. */
  paused_until?: string;
  last_sweep?: OpenReviewCitationSweepSummary;
};

export function isFlagged(finding: { status: string }): boolean {
  return finding.status === "not_found" || finding.status === "review";
}

export class OpenReviewCitationWatch {
  private running?: Promise<void>;
  private starting = false;
  private current?: OpenReviewCitationSweepSummary;
  private last?: OpenReviewCitationSweepSummary;

  constructor(private readonly deps: OpenReviewCitationWatchDeps) {}

  status() {
    return {
      running: Boolean(this.running || this.starting),
      ...(this.current ? { current_sweep: { ...this.current } } : {}),
      ...(this.last ? { last_sweep: { ...this.last } } : {}),
      notify_email: this.deps.notifyEmail ?? null,
    };
  }

  /** Resolves when the background sweep (if any) has finished. For tests and shutdown. */
  async idle(): Promise<void> {
    await this.running;
  }

  /**
   * Lists the account's submissions (so a credential failure surfaces to the caller) and starts
   * a background sweep over the ones whose current version has not been checked.
   */
  async start(): Promise<OpenReviewCitationSweepStart> {
    if (this.running || this.starting) {
      return {
        started: false,
        submissions: 0,
        pending: 0,
        ...(this.last ? { last_sweep: { ...this.last } } : {}),
      };
    }
    const paused = this.deps.pausedUntil?.();
    if (paused) {
      return {
        started: false,
        submissions: 0,
        pending: 0,
        paused_until: new Date(paused).toISOString(),
        ...(this.last ? { last_sweep: { ...this.last } } : {}),
      };
    }
    this.starting = true;
    let submissions: OpenReviewSubmission[];
    try {
      submissions = await this.deps.reader.listSubmissions();
    } catch (error) {
      this.recordLogin(error);
      throw error;
    } finally {
      this.starting = false;
    }
    this.recordLogin();
    const pending = submissions.filter((submission) => this.needsCheck(submission)).length;
    const previous = this.last;
    const summary: OpenReviewCitationSweepSummary = {
      started_at: this.now().toISOString(),
      checked: 0,
      flagged: 0,
      failed: 0,
      reused: 0,
    };
    this.current = summary;
    this.running = this.sweep(submissions, summary)
      .catch(() => undefined)
      .finally(() => {
        summary.finished_at = this.now().toISOString();
        this.last = summary;
        this.current = undefined;
        this.running = undefined;
      });
    return {
      started: true,
      submissions: submissions.length,
      pending,
      ...(previous ? { last_sweep: { ...previous } } : {}),
    };
  }

  private now() {
    return (this.deps.now ?? (() => new Date()))();
  }

  /** Tells admins when OpenReview refuses the account, and clears that once a login works again. */
  private recordLogin(error?: unknown) {
    if (error === undefined) {
      this.deps.service.recordOpenReviewLogin("citation_checks", { ok: true });
    } else if (error instanceof OpenReviewLoginError && error.credentialsRejected) {
      this.deps.service.recordOpenReviewLogin("citation_checks", {
        ok: false,
        error: error.message,
      });
    }
  }

  private needsCheck(submission: OpenReviewSubmission): boolean {
    const existing = this.deps.store.getOpenReviewCitationCheck(submission.id, submission.pdf_path);
    return (
      !existing ||
      (existing.status === "failed" && existing.attempts < attemptLimit(existing)) ||
      isStale(existing)
    );
  }

  /**
   * What earlier checks already settled, by exact citation string, so this one only looks up the
   * rest. Everything settled for these same bytes -- an earlier, partial try -- and, from any paper
   * or version, a reference that matched a record: a match does not stop being one, and the lab's
   * papers cite each other's references constantly. A "not found" or "review" from another paper
   * is not carried over: those are what a re-upload is meant to change, and they deserve a fresh look.
   */
  private knownFindings(submissionId: string, pdfSha256: string): Map<string, ReferenceFinding> {
    const known = new Map<string, ReferenceFinding>();
    for (const check of this.deps.store.listOpenReviewCitationChecks()) {
      if (check.extractor_version !== CITATION_EXTRACTOR_VERSION) {
        continue;
      }
      const sameBytes = check.submission_id === submissionId && check.pdf_sha256 === pdfSha256;
      for (const finding of check.findings ?? []) {
        if (isSettledFinding(finding) && (sameBytes || finding.status === "matched")) {
          // Same bytes win over another paper's match of the same string.
          if (sameBytes || !known.has(finding.citation)) {
            known.set(finding.citation, finding);
          }
        }
      }
    }
    return known;
  }

  /**
   * Sort key for what to check next, compared element by element.
   *
   * First, papers edited in the last month ahead of the historical backlog. A PI's history is
   * hundreds of never-checked papers, and without this a retry on a paper due tomorrow waited
   * behind all of them.
   *
   * Then, within each of those, a version never tried (newest upload first) ahead of retries, and
   * retries least recently tried first. Retries used to go newest-upload-first, and a sweep stops at
   * the first database back-off, so the paper edited most recently was retried every sweep, hit the
   * back-off and ended it -- and the papers behind it were not reached again for days. Ordering
   * retries by when they were last tried sends the one just tried to the back.
   */
  private priority(submission: OpenReviewSubmission): [number, number, number] {
    const active = this.now().getTime() - submission.modified_at < ACTIVE_WINDOW_MS ? 0 : 1;
    const prior = this.deps.store.getOpenReviewCitationCheck(submission.id, submission.pdf_path);
    if (!prior) {
      return [active, 0, -submission.modified_at];
    }
    return [active, 1, Date.parse(prior.checked_at) || 0];
  }

  private async sweep(initial: OpenReviewSubmission[], summary: OpenReviewCitationSweepSummary) {
    let submissions = initial;
    // Within one sweep a version is tried once; a transient failure waits for the next sweep.
    const attempted = new Set<string>();
    for (;;) {
      const next = submissions
        .filter(
          (submission) => !attempted.has(versionKey(submission)) && this.needsCheck(submission),
        )
        .map((submission) => ({ submission, key: this.priority(submission) }))
        .toSorted(
          (a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2],
        )[0]?.submission;
      // Read the clock before the pause: a back-off read after it can expire between the two reads,
      // and a zero wait used to end the sweep instead of going on to the next paper.
      const now = Date.now();
      const paused = this.deps.pausedUntil?.();
      const wait = paused ? paused - now : 0;
      if (next && paused && wait > 0 && wait <= (this.deps.maxPauseWaitMs ?? 0)) {
        await delay(wait);
        continue;
      }
      if (!next || paused) {
        // Paused: the next scheduled run resumes once the databases are answering again.
        return;
      }
      if (attempted.size > 0 && this.deps.pauseBetweenMs) {
        await delay(this.deps.pauseBetweenMs);
      }
      attempted.add(versionKey(next));
      try {
        await this.checkVersion(next, summary);
      } catch (error) {
        if (!(error instanceof OpenReviewLoginError)) {
          throw error;
        }
        // Every paper left would fail the same way and each would spend one of its few retries,
        // which is how a login outage used to retire every paper from checking for good. Stop
        // here instead; nothing was recorded against this paper and the next run resumes.
        summary.login_error = error.message;
        this.recordLogin(error);
        return;
      }
      // A failed re-read keeps the last list rather than ending a backfill early.
      submissions = await this.deps.reader.listSubmissions().catch(() => submissions);
    }
  }

  private async checkVersion(
    submission: OpenReviewSubmission,
    summary: OpenReviewCitationSweepSummary,
  ) {
    const { store } = this.deps;
    const prior = store.getOpenReviewCitationCheck(submission.id, submission.pdf_path);
    const base = {
      submission_id: submission.id,
      pdf_path: submission.pdf_path,
      title: submission.title,
      venue_id: submission.venue_id,
      attempts: prior && isStale(prior) ? 1 : (prior?.attempts ?? 0) + 1,
      checked_at: this.now().toISOString(),
      extractor_version: CITATION_EXTRACTOR_VERSION,
    };
    let bytes: Uint8Array;
    try {
      bytes = await this.deps.reader.readPdf(submission.id);
    } catch (error) {
      // The account could not log in: not this paper's failure, so the sweep handles it.
      if (error instanceof OpenReviewLoginError) {
        throw error;
      }
      summary.failed++;
      store.saveOpenReviewCitationCheck({
        ...base,
        status: "failed",
        error: "The PDF could not be downloaded from OpenReview.",
      });
      return;
    }
    const pdfSha256 = createHash("sha256").update(bytes).digest("hex");
    // The same bytes uploaded again (or a metadata-only edit that re-stored the file): one check
    // per distinct PDF, and no second email about findings already raised.
    const identical = store
      .listOpenReviewCitationChecks(submission.id)
      .find(
        (check) =>
          check.pdf_sha256 === pdfSha256 &&
          check.status !== "failed" &&
          check.extractor_version === CITATION_EXTRACTOR_VERSION,
      );
    if (identical) {
      summary.reused++;
      store.saveOpenReviewCitationCheck({
        ...base,
        pdf_sha256: pdfSha256,
        status: identical.status,
        ...(identical.findings ? { findings: identical.findings } : {}),
        ...(identical.error ? { error: identical.error } : {}),
        ...(identical.notification_proposal_id
          ? { notification_proposal_id: identical.notification_proposal_id }
          : {}),
      });
      return;
    }
    const signal = AbortSignal.timeout(this.deps.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS);
    const known = this.knownFindings(submission.id, pdfSha256);
    // The best any earlier try of these bytes got: a try that beats it made progress.
    const settledBefore = Math.max(
      0,
      ...store
        .listOpenReviewCitationChecks(submission.id)
        .filter((check) => check.pdf_sha256 === pdfSha256)
        .map((check) => (check.findings ?? []).filter(isSettledFinding).length),
    );
    // What the checker reported as it went, so a check cut short still keeps what it settled.
    const progress: ReferenceFinding[] = [];
    let findings: ReferenceFinding[];
    try {
      findings = (
        await this.deps.check(
          bytes,
          signal,
          ({ finding }) => {
            if (finding) {
              progress.push(finding);
            }
          },
          { known },
        )
      ).findings;
    } catch (error) {
      if (error instanceof ReferenceCheckError) {
        // Deterministic for these bytes; its messages are fixed strings, safe to store and show.
        summary.checked++;
        store.saveOpenReviewCitationCheck({
          ...base,
          pdf_sha256: pdfSha256,
          status: "unreadable",
          error:
            error.message === NO_TEXT_LAYER
              ? "Placeholder PDF with no text; the full paper is checked when it is uploaded."
              : error.message,
        });
        return;
      }
      summary.failed++;
      // Kept so the next try resumes from them; a failed row is never read as clean.
      const settled = progress.filter(isSettledFinding);
      store.saveOpenReviewCitationCheck({
        ...base,
        attempts: settled.length > settledBefore ? base.attempts - 1 : base.attempts,
        pdf_sha256: pdfSha256,
        status: "failed",
        ...(settled.length ? { findings: settled } : {}),
        error: signal.aborted
          ? "The check did not finish in time."
          : "The reference check could not be completed.",
      });
      return;
    }
    // An unsplittable chunk hides several entries; count it as the entries it probably holds.
    const lengths = findings
      .filter((finding) => !finding.oversized_chars)
      .map((finding) => finding.citation.length)
      .toSorted((a, b) => a - b);
    const typical = lengths[Math.floor(lengths.length / 2)] ?? 200;
    const weight = (finding: ReferenceFinding) =>
      finding.oversized_chars ? Math.max(1, Math.round(finding.oversized_chars / typical)) : 1;
    const unchecked = findings
      .filter((finding) => finding.status === "unavailable")
      .reduce((sum, finding) => sum + weight(finding), 0);
    const total = findings.reduce((sum, finding) => sum + weight(finding), 0);
    const unsplittable = findings
      .filter((finding) => finding.oversized_chars)
      .reduce((sum, finding) => sum + weight(finding), 0);
    if (unsplittable > total * MAX_UNCHECKED_SHARE) {
      // The same bytes split the same way every time, so retrying cannot help. What the clean
      // entries showed is kept for a reader, but a mostly unchecked paper raises no email.
      summary.checked++;
      store.saveOpenReviewCitationCheck({
        ...base,
        pdf_sha256: pdfSha256,
        status: "unreadable",
        findings,
        error: `About ${unsplittable} of ${total} references could not be split out of the bibliography.`,
      });
      return;
    }
    if (unchecked > total * MAX_UNCHECKED_SHARE) {
      // The databases, not the paper: a back-off mid-check does not use up one of its retries, and
      // neither does a try that settled more references than any before it -- the next one resumes
      // from there, so a long bibliography finishes over several tries instead of running out.
      const keepRetry =
        Boolean(this.deps.pausedUntil?.()) ||
        findings.filter(isSettledFinding).length > settledBefore;
      // Too little was actually checked; recording this as complete would read as a clean paper.
      // A later sweep retries, by which time a rate-limited database has usually recovered.
      summary.failed++;
      store.saveOpenReviewCitationCheck({
        ...base,
        attempts: keepRetry ? base.attempts - 1 : base.attempts,
        pdf_sha256: pdfSha256,
        status: "failed",
        // Kept so the lab sheet can name the references that could not be confirmed. A failed
        // check still raises no email and is never read as clean -- that is keyed on status.
        findings,
        error:
          unchecked === total
            ? "No reference could be checked."
            : `About ${unchecked} of ${total} references could not be checked.`,
      });
      return;
    }
    const check: OpenReviewCitationCheck = {
      ...base,
      pdf_sha256: pdfSha256,
      status: "completed",
      findings,
    };
    // Stored before the proposal, so a proposal failure never costs the result.
    store.saveOpenReviewCitationCheck(check);
    summary.checked++;
    const flagged = findings.filter(isFlagged);
    // "Review" is mostly a weak or metadata-mismatched match; on its own it would mail about nearly
    // every paper. A reference found nowhere is what a desk rejection is about, so only that mails.
    if (!flagged.some((finding) => finding.status === "not_found")) {
      return;
    }
    summary.flagged++;
    const proposalId = this.proposeNotification(check, flagged);
    if (proposalId) {
      store.saveOpenReviewCitationCheck({ ...check, notification_proposal_id: proposalId });
    }
  }

  private proposeNotification(check: OpenReviewCitationCheck, flagged: ReferenceFinding[]) {
    const to = this.deps.notifyEmail;
    if (!to) {
      return undefined;
    }
    const notFound = flagged.filter((finding) => finding.status === "not_found").length;
    const listed = flagged
      .toSorted((a, b) => Number(b.status === "not_found") - Number(a.status === "not_found"))
      .slice(0, MAX_EMAILED_FINDINGS);
    const result = this.deps.service.createProposal({
      type: "email.send",
      summary: `Review ${flagged.length} flagged citation(s) in OpenReview submission “${check.title}”`,
      target: { service: "google", channel: "email", target: to },
      proposed_payload: {
        to,
        subject: `Citation check: ${flagged.length} reference(s) to review in “${check.title}”`,
        body: [
          `AdminBot checked the references of the latest uploaded version of “${check.title}” (${check.venue_id || "OpenReview"}).`,
          `${notFound} reference(s) had no match in Crossref or in the broad indexes that answered (DBLP, OpenAlex, Semantic Scholar), nor on arXiv, and ${flagged.length - notFound} matched a record whose details differ.`,
          "These are automated findings for human review, not proof of fabrication. Please correct any real errors and upload a new version; it will be checked again automatically.",
          `https://openreview.net/forum?id=${check.submission_id}`,
          ...listed.map(
            (finding) =>
              `${finding.status === "not_found" ? "Not found" : "Check details"}: ${finding.citation}\n${finding.explanation}`,
          ),
          ...(flagged.length > listed.length
            ? [
                `…and ${flagged.length - listed.length} more, listed under General Tools → PDF Reference Checker.`,
              ]
            : []),
        ].join("\n\n"),
        openreview_citation_check: {
          submission_id: check.submission_id,
          pdf_path: check.pdf_path,
        },
      },
      undo_plan: "Email cannot be recalled; review the findings before approving delivery.",
    });
    return result.ok ? result.payload.id : undefined;
  }
}

/**
 * How many tries a failed version gets. The two messages matched here are the ones this file
 * writes for a paper that was read but mostly went unanswered; every other failure (download,
 * timeout, checker error) keeps the tight limit.
 */
function attemptLimit(check: OpenReviewCitationCheck): number {
  const partial =
    check.error === "No reference could be checked." ||
    /^About \d+ of \d+ references could not be checked\.$/u.test(check.error ?? "");
  return partial ? MAX_PARTIAL_CHECK_ATTEMPTS : MAX_CITATION_CHECK_ATTEMPTS;
}

/** Unreadable or failed under an older extractor: read again once, with fresh retries. */
function isStale(check: OpenReviewCitationCheck) {
  return (
    (check.status === "unreadable" || check.status === "failed") &&
    (check.extractor_version ?? 1) < CITATION_EXTRACTOR_VERSION
  );
}

function versionKey(submission: OpenReviewSubmission) {
  return JSON.stringify([submission.id, submission.pdf_path]);
}
