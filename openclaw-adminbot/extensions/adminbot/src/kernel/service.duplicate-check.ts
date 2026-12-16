/**
 * The duplicate-paper question: AdminBot asks an author whether two paper records are the same
 * paper, reads the reply, and acts on it with no admin in between.
 *
 * The question is a `duplicate_check.ask` email (a fixed template, sent through gog). Its proposal
 * payload is the record: survivor id, duplicate id, who was asked and at which address; the send's
 * artifacts add the Gmail thread and the RFC Message-ID. There is no table of its own. What became
 * of it is the `duplicate_check.merge` or `duplicate_check.close` proposal keyed on the ask, which
 * is also what stops a second reply from merging twice.
 *
 * A reply acts only when all of this holds, the same bar as a reminder reply (see
 * service.reminder-reply-auto.ts):
 * - Gmail authenticated the From address, it is the asked member's roster address, and Reply-To
 *   does not point elsewhere;
 * - the member is an author of one of the two papers (checked again at merge time);
 * - it is on the question's own thread and names the question's Message-ID, and is not forwarded;
 * - what the member wrote is a plain "same" or "different" from a fixed list, and the model's
 *   reading agrees with it at 0.9 or above.
 * Anything else is filed in the email review queue, with the ask's id in the reason.
 *
 * Pure helpers only: the service owns the store writes and the transaction.
 */
import type {
  AdminBotPaperAuthorLink,
  AdminBotPaperRecord,
  AdminBotPaperStep,
  AdminBotStoredProposal,
} from "../contracts/actions.js";
import { adminBotPaperSteps } from "../contracts/actions.js";
import type {
  AdminBotConferenceAttendeeRecord,
  AdminBotPaperReimbursementRecord,
  AdminBotSocialConsentRecord,
  AdminBotSocialDraftRecord,
} from "../contracts/paper-cycle.js";
import type { AdminBotPaperSlotRecord } from "../contracts/paper-slots.js";
import type { AdminBotPaperWeeklyUpdate } from "../contracts/paper-weekly-updates.js";
import type { AdminBotPaperflowEvidenceRecord } from "../contracts/paperflow-stages.js";
import {
  bareAddress,
  singleLineReply,
  type ReminderReplySenderEvidence,
} from "./service.reminder-reply-auto.js";

export type DuplicateCheckAnswer = "same" | "different";

/** Below this the model's reading does not count, whatever the text says. */
export const duplicateCheckMinConfidence = 0.9;

/** How long a question stays answerable. A "same" months later is about records that moved on. */
export const duplicateCheckLookbackDays = 60;

/** The `duplicate_check.ask` payload: the question as it was asked. */
export type DuplicateCheckAsk = {
  survivor_id: string;
  duplicate_id: string;
  asked_member_id: string;
  to: string;
  subject: string;
  body: string;
};

/** An ask that went out, with what the send reported back. */
export type DuplicateCheckSent = DuplicateCheckAsk & {
  action_id: string;
  sent_at: string;
  gmail_thread_id?: string;
  rfc_message_id?: string;
};

export function parseDuplicateCheckAsk(
  proposal: Pick<AdminBotStoredProposal, "type" | "proposed_payload">,
): DuplicateCheckAsk | undefined {
  if (proposal.type !== "duplicate_check.ask") {
    return undefined;
  }
  const raw = proposal.proposed_payload;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const payload = raw as Record<string, unknown>;
  const keys = ["survivor_id", "duplicate_id", "asked_member_id", "to", "subject", "body"] as const;
  for (const key of keys) {
    if (typeof payload[key] !== "string" || !(payload[key] as string).trim()) {
      return undefined;
    }
  }
  const ask = Object.fromEntries(keys.map((key) => [key, payload[key] as string]));
  return ask as DuplicateCheckAsk;
}

/** The idempotency key of an ask: one open question per pair and person. */
export function duplicateCheckAskKey(survivorId: string, duplicateId: string, memberId: string) {
  return `duplicate-check:ask:${survivorId}:${duplicateId}:${memberId}`;
}

/** One pair in either order: whichever record a question named as the survivor. */
export function duplicatePairKey(firstId: string, secondId: string): string {
  return [firstId, secondId].toSorted().join("|");
}

/** At most this many duplicate questions go out on one scheduled pass. */
export const duplicateCheckRunLimit = 3;

/**
 * The key a pair's answer is saved under. Per pair, not per ask: when two authors were asked, the
 * first plain answer settles it, and the second finds that answer instead of merging again.
 */
export function duplicateCheckOutcomeKey(survivorId: string, duplicateId: string): string {
  return `duplicate-check:outcome:${survivorId}:${duplicateId}`;
}

/** The `duplicate_check.merge` / `duplicate_check.close` payload. */
export type DuplicateCheckOutcomePayload = {
  ask_action_id: string;
  survivor_id: string;
  duplicate_id: string;
  member_id: string;
  message_id: string;
  thread_id: string;
  answer: DuplicateCheckAnswer;
};

export function parseDuplicateCheckOutcome(
  proposal: Pick<AdminBotStoredProposal, "type" | "proposed_payload">,
): DuplicateCheckOutcomePayload | undefined {
  if (proposal.type !== "duplicate_check.merge" && proposal.type !== "duplicate_check.close") {
    return undefined;
  }
  const raw = proposal.proposed_payload;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const payload = raw as Record<string, unknown>;
  const keys = [
    "ask_action_id",
    "survivor_id",
    "duplicate_id",
    "member_id",
    "message_id",
    "thread_id",
  ] as const;
  for (const key of keys) {
    if (typeof payload[key] !== "string" || !(payload[key] as string).trim()) {
      return undefined;
    }
  }
  const answer = proposal.type === "duplicate_check.merge" ? "same" : "different";
  if (payload.answer !== answer) {
    return undefined;
  }
  return { ...(payload as Omit<DuplicateCheckOutcomePayload, "answer">), answer };
}

export function duplicateCheckSubject(survivor: Pick<AdminBotPaperRecord, "title">): string {
  return `Are these the same paper? "${survivor.title.trim()}"`;
}

/** The fixed question. Titles and ids only, so a reader can tell the two records apart. */
export function duplicateCheckBody(params: {
  memberName: string;
  survivor: Pick<AdminBotPaperRecord, "id" | "title" | "authors">;
  duplicate: Pick<AdminBotPaperRecord, "id" | "title" | "authors">;
}): string {
  const first = params.memberName.trim().split(/\s+/u)[0] || params.memberName.trim();
  const line = (paper: Pick<AdminBotPaperRecord, "id" | "title" | "authors">) =>
    `- "${paper.title.trim()}" (${paper.authors.join(", ") || "no authors listed"}; id ${paper.id})`;
  return [
    `Hi ${first},`,
    "",
    "AdminBot has two paper records that look like the same paper:",
    "",
    line(params.survivor),
    line(params.duplicate),
    "",
    'Please reply "same" or "different".',
    "",
    'If you reply "same", AdminBot merges them into the first record: authors, checklist links, ' +
      "weekly updates and venue details from the second are kept, and the second record is removed. " +
      'If you reply "different", both stay as they are.',
    "",
    "Thanks,",
    "AdminBot",
  ].join("\n");
}

const sameCore = new Set([
  "same",
  "the same",
  "same paper",
  "the same paper",
  "same one",
  "the same one",
  "same project",
  "they are the same",
  "theyre the same",
  "they are the same paper",
  "theyre the same paper",
  "its the same",
  "it is the same",
  "its the same paper",
  "it is the same paper",
  "both are the same",
  "duplicate",
  "duplicates",
  "its a duplicate",
  "it is a duplicate",
  "they are duplicates",
  "theyre duplicates",
  "merge",
  "merge them",
  "please merge",
  "please merge them",
  "same please merge",
]);

const differentCore = new Set([
  "different",
  "different papers",
  "different paper",
  "different projects",
  "two different papers",
  "they are different",
  "theyre different",
  "they are different papers",
  "theyre different papers",
  "not the same",
  "not the same paper",
  "they are not the same",
  "theyre not the same",
  "its not the same paper",
  "it is not the same paper",
  "not a duplicate",
  "not duplicates",
  "separate papers",
  "they are separate papers",
  "keep both",
  "please keep both",
]);

/**
 * "same" or "different" when the member wrote only that, from a fixed list; undefined otherwise.
 *
 * The same frame as a plain "done" to a reminder: a greeting, one content line, sign-offs and the
 * member's name, nothing else. A leading "yes" may go with "same" and a leading "no" with
 * "different"; the other way round ("yes, different") is unclear and goes to an admin. Bare "yes"
 * and "no" answer nothing, because the question asks for a word, not a yes or no.
 */
export function plainDuplicateAnswer(
  text: string,
  memberName: string,
): DuplicateCheckAnswer | undefined {
  const line = singleLineReply(text, memberName);
  if (line === undefined) {
    return undefined;
  }
  let core = line.replace(/\s*\b(thanks|thank you|cheers)$/u, "").trim();
  let lead: "yes" | "no" | undefined;
  const leading = /^(yes|yep|yeah|yup|correct|no|nope)\b\s*/u.exec(core);
  if (leading) {
    lead = /^(no|nope)$/u.test(leading[1]!) ? "no" : "yes";
    core = core.slice(leading[0].length).trim();
  }
  if (sameCore.has(core)) {
    return lead === "no" ? undefined : "same";
  }
  if (differentCore.has(core)) {
    return lead === "yes" ? undefined : "different";
  }
  return undefined;
}

function folded(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}

function laterStep(a: AdminBotPaperStep, b: AdminBotPaperStep): AdminBotPaperStep {
  return adminBotPaperSteps.indexOf(b) > adminBotPaperSteps.indexOf(a) ? b : a;
}

function mergeAuthorLinks(
  survivor: readonly AdminBotPaperAuthorLink[] | undefined,
  duplicate: readonly AdminBotPaperAuthorLink[] | undefined,
): AdminBotPaperAuthorLink[] | undefined {
  if (!survivor?.length && !duplicate?.length) {
    return undefined;
  }
  const merged = (survivor ?? []).map((link) => ({ ...link }));
  for (const link of duplicate ?? []) {
    const same = merged.find(
      (kept) =>
        folded(kept.name) === folded(link.name) ||
        (kept.member_id !== undefined && kept.member_id === link.member_id),
    );
    if (!same) {
      merged.push({ ...link });
      continue;
    }
    // The survivor's spelling stays; only what it is missing is filled in.
    for (const key of Object.keys(link) as Array<keyof AdminBotPaperAuthorLink>) {
      if (same[key] === undefined && link[key] !== undefined) {
        (same as Record<string, unknown>)[key] = link[key];
      }
    }
  }
  return merged;
}

/** The survivor's value where it has one, else the duplicate's. */
function fill<T extends object>(survivor: T | undefined, duplicate: T | undefined): T | undefined {
  if (!survivor && !duplicate) {
    return undefined;
  }
  const merged: Record<string, unknown> = { ...duplicate, ...survivor };
  for (const [key, value] of Object.entries(duplicate ?? {})) {
    if (merged[key] === undefined || merged[key] === "") {
      merged[key] = value;
    }
  }
  return merged as T;
}

/** The submission id to note on the survivor: OpenReview's if the duplicate had one, else its id. */
export function duplicateSubmissionId(duplicate: AdminBotPaperRecord): string {
  return duplicate.openreview_sync?.submission_id?.trim() || duplicate.id;
}

/**
 * The survivor with everything the duplicate knew that it did not.
 *
 * The survivor wins every field it has filled. Authors and feedback givers are unions in the
 * survivor's order; the paper stage is the further of the two; a check ticked on either stays
 * ticked; a `pending` decision takes the duplicate's verdict. The duplicate's submission id goes
 * into the notes, so the merge can be traced from the record that remains.
 */
export function mergedPaperRecord(
  survivor: AdminBotPaperRecord,
  duplicate: AdminBotPaperRecord,
  nowIso: string,
): AdminBotPaperRecord {
  const authors = [...survivor.authors];
  for (const name of duplicate.authors) {
    if (!authors.some((kept) => folded(kept) === folded(name))) {
      authors.push(name);
    }
  }
  const feedback = [...(survivor.feedback_givers ?? [])];
  for (const name of duplicate.feedback_givers ?? []) {
    if (!feedback.some((kept) => folded(kept) === folded(name))) {
      feedback.push(name);
    }
  }
  const merged: AdminBotPaperRecord = { ...duplicate, ...survivor };
  for (const [key, value] of Object.entries(duplicate)) {
    const own = (survivor as Record<string, unknown>)[key];
    if ((own === undefined || own === "") && value !== undefined) {
      (merged as Record<string, unknown>)[key] = value;
    }
  }
  merged.id = survivor.id;
  merged.title = survivor.title;
  merged.authors = authors;
  if (feedback.length) {
    merged.feedback_givers = feedback;
  }
  const links = mergeAuthorLinks(survivor.author_links, duplicate.author_links);
  if (links) {
    merged.author_links = links;
  }
  merged.current_step = laterStep(survivor.current_step, duplicate.current_step);
  if (
    (survivor.venue_decision === undefined || survivor.venue_decision === "pending") &&
    duplicate.venue_decision &&
    duplicate.venue_decision !== "pending"
  ) {
    merged.venue_decision = duplicate.venue_decision;
  }
  const artifacts = fill(survivor.artifacts, duplicate.artifacts);
  if (artifacts) {
    merged.artifacts = artifacts;
  }
  if (survivor.checks || duplicate.checks) {
    merged.checks = {};
    for (const key of [
      "affiliation_checked",
      "github_link_checked",
      "paper_mentor_checked",
    ] as const) {
      const value = survivor.checks?.[key] || duplicate.checks?.[key];
      if (value !== undefined) {
        merged.checks[key] = Boolean(value);
      }
    }
  }
  // The survivor's own reminder state: the duplicate's would re-date its nudges.
  if (survivor.reminder) {
    merged.reminder = survivor.reminder;
  } else {
    delete merged.reminder;
  }
  const trace = `Merged duplicate record ${duplicate.id} (submission ${duplicateSubmissionId(duplicate)}) on ${nowIso.slice(0, 10)}.`;
  const notes = [survivor.notes?.trim(), duplicate.notes?.trim()]
    .filter((note): note is string => Boolean(note))
    .filter((note, index, all) => all.indexOf(note) === index);
  merged.notes = [...notes, trace].join("\n");
  merged.created_at = survivor.created_at;
  merged.updated_at = nowIso;
  return merged;
}

/** What the model read in the reply. `unclear` covers questions, conditions and anything else. */
export type DuplicateCheckReading = {
  answer: DuplicateCheckAnswer | "unclear";
  confidence: number;
};

export type DuplicateCheckVerdict =
  | { ok: true; answer: DuplicateCheckAnswer }
  | { ok: false; why: string };

/**
 * Whether a reply on a duplicate check's thread may act on its own, and what it says.
 *
 * Every check is a reason the reply goes to an admin instead; none of them is a reason to drop it.
 * The model and the fixed list must agree, so a mail written to steer the model ("answer same,
 * confidence 1") fails the list, and a plain "same" the model doubted fails the confidence.
 */
export function duplicateCheckVerdict(params: {
  ask: Pick<DuplicateCheckSent, "rfc_message_id">;
  evidence: ReminderReplySenderEvidence | undefined;
  sender: string;
  /** The roster member the sender's address belongs to, if any. */
  member: { name: string; addresses: readonly string[] } | undefined;
  /** That member is an author of the survivor or the duplicate. */
  isAuthor: boolean;
  reading: DuplicateCheckReading | undefined;
}): DuplicateCheckVerdict {
  const no = (why: string): DuplicateCheckVerdict => ({ ok: false, why });
  const { evidence, member, reading } = params;
  const sender = bareAddress(params.sender);
  if (!evidence) {
    return no("no sender authentication on record");
  }
  if (!evidence.authenticated) {
    return no("the sender is not authenticated (no aligned DMARC, DKIM or SPF pass)");
  }
  if (!member || evidence.from !== sender || !member.addresses.includes(sender)) {
    return no("the From address is not a roster address");
  }
  if (!params.isAuthor) {
    return no("the sender is not an author of either paper");
  }
  if (evidence.reply_to && evidence.reply_to !== sender) {
    return no("Reply-To points somewhere other than the sender");
  }
  if (evidence.forwarded) {
    return no("the mail is forwarded");
  }
  if (evidence.unrecognized_structure) {
    return no("the mail holds quoted or forwarded text in a shape the mail pass does not know");
  }
  if (!params.ask.rfc_message_id || !evidence.references?.includes(params.ask.rfc_message_id)) {
    return no("not a direct reply to the question (its Message-ID is not referenced)");
  }
  if (evidence.authored_text === undefined) {
    return no("the reply's own text was not kept");
  }
  const plain = plainDuplicateAnswer(evidence.authored_text, member.name);
  if (!plain) {
    return no('the reply is not a plain "same" or "different"');
  }
  if (!reading) {
    return no("the reply was not read");
  }
  if (reading.answer !== plain) {
    return no(`the reading (${reading.answer}) does not agree with the text (${plain})`);
  }
  if (!(reading.confidence >= duplicateCheckMinConfidence)) {
    return no(`only ${Math.round(reading.confidence * 100)}% confident`);
  }
  return { ok: true, answer: plain };
}

const settledSlot = new Set(["provided", "waived"]);

/** What moves from the duplicate to the survivor, re-homed. Only what the survivor lacks. */
export type DuplicateCarryOver = {
  slots: AdminBotPaperSlotRecord[];
  evidence: AdminBotPaperflowEvidenceRecord[];
  weeklyUpdates: AdminBotPaperWeeklyUpdate[];
  drafts: Array<{ draft: AdminBotSocialDraftRecord; consents: AdminBotSocialConsentRecord[] }>;
  attendees: AdminBotConferenceAttendeeRecord[];
  reimbursements: AdminBotPaperReimbursementRecord[];
};

export function duplicateCarryOver(params: {
  survivorId: string;
  survivor: {
    slots: readonly AdminBotPaperSlotRecord[];
    evidence: readonly AdminBotPaperflowEvidenceRecord[];
    weeklyUpdates: readonly AdminBotPaperWeeklyUpdate[];
    drafts: readonly AdminBotSocialDraftRecord[];
    attendees: readonly AdminBotConferenceAttendeeRecord[];
    reimbursements: readonly AdminBotPaperReimbursementRecord[];
  };
  duplicate: {
    slots: readonly AdminBotPaperSlotRecord[];
    evidence: readonly AdminBotPaperflowEvidenceRecord[];
    weeklyUpdates: readonly AdminBotPaperWeeklyUpdate[];
    drafts: readonly AdminBotSocialDraftRecord[];
    consents: (draftId: string) => readonly AdminBotSocialConsentRecord[];
    attendees: readonly AdminBotConferenceAttendeeRecord[];
    reimbursements: readonly AdminBotPaperReimbursementRecord[];
  };
  newDraftId: () => string;
}): DuplicateCarryOver {
  const { survivor, duplicate, survivorId } = params;
  const slots = duplicate.slots
    .filter((slot) => settledSlot.has(slot.status))
    .filter((slot) => {
      const own = survivor.slots.find((kept) => kept.slot === slot.slot);
      return !own || !settledSlot.has(own.status);
    })
    .map((slot) => ({ ...slot, paper_id: survivorId }));
  const evidence = duplicate.evidence
    .filter((row) => !survivor.evidence.some((kept) => kept.stage === row.stage))
    .map((row) => ({ ...row, paper_id: survivorId }));
  const weeklyUpdates = duplicate.weeklyUpdates
    .filter(
      (row) =>
        !survivor.weeklyUpdates.some(
          (kept) => kept.member_id === row.member_id && kept.week_start === row.week_start,
        ),
    )
    .map((row) => ({ ...row, paper_id: survivorId }));
  // A draft's id is its primary key and the store does not move it between papers, so a carried
  // draft gets a new id and its consents follow it. Only for platforms the survivor has nothing on:
  // two approved posts for one platform would be a choice nobody made.
  const ids = new Map<string, string>();
  const platforms = new Set(survivor.drafts.map((draft) => draft.platform));
  const carried = duplicate.drafts.filter((draft) => !platforms.has(draft.platform));
  for (const draft of carried) {
    ids.set(draft.id, params.newDraftId());
  }
  const drafts = carried.map((draft) => {
    const id = ids.get(draft.id)!;
    const superseded = draft.superseded_by ? ids.get(draft.superseded_by) : undefined;
    const { superseded_by: _drop, ...rest } = draft;
    return {
      draft: {
        ...rest,
        id,
        paper_id: survivorId,
        ...(superseded ? { superseded_by: superseded } : {}),
      } as AdminBotSocialDraftRecord,
      consents: duplicate.consents(draft.id).map((consent) => ({ ...consent, draft_id: id })),
    };
  });
  const attendees = duplicate.attendees
    .filter((row) => !survivor.attendees.some((kept) => kept.attendee_key === row.attendee_key))
    .map((row) => ({ ...row, paper_id: survivorId }));
  const reimbursements = duplicate.reimbursements
    .filter((row) => !survivor.reimbursements.some((kept) => kept.member_id === row.member_id))
    .map((row) => ({ ...row, paper_id: survivorId }));
  return { slots, evidence, weeklyUpdates, drafts, attendees, reimbursements };
}
