// The parts of a paper's life that are lists rather than single artifacts: the social drafts and
// who has signed off on them, who is actually going to the conference, and who has been
// reimbursed. Plus the ledger that keeps every nudge in the lab on one clock.
//
// These are separate tables rather than more slots because a slot answers "is this one thing
// done" and each of these is "how many of these are done, and by whom". A slot row cannot carry
// four consents, and four consents cannot share one `provided_at`.

// --- social drafts -----------------------------------------------------------------------

export const adminBotSocialPlatforms = ["x", "linkedin"] as const;

export type AdminBotSocialPlatform = (typeof adminBotSocialPlatforms)[number];

/**
 * `draft` is written but not shown to anyone, `circulated` means the consent rows exist and the
 * authors have been asked, `approved` means nobody is still pending or asking for changes, and
 * `superseded` is what a regeneration does to the version before it.
 */
export const adminBotSocialDraftStatuses = [
  "draft",
  "circulated",
  "approved",
  "superseded",
] as const;

export type AdminBotSocialDraftStatus = (typeof adminBotSocialDraftStatuses)[number];

/**
 * A stored social draft.
 *
 * Stored, reversing the earlier "the text lives in the proposal and nowhere else" rule, for one
 * concrete reason: a post that names a senior author has to be shown to that author before it
 * goes out, and you cannot ask for consent on something you threw away. Regeneration supersedes
 * rather than overwrites, so "what did they actually approve" stays answerable afterwards.
 */
export type AdminBotSocialDraftRecord = {
  id: string;
  paper_id: string;
  platform: AdminBotSocialPlatform;
  body: string;
  x_thread?: import("../workflows/papers/x-draft.js").XThreadDraft;
  /** Which model wrote it, or empty when a person did. */
  model?: string;
  generated_at: string;
  generated_by_member_id?: string;
  status: AdminBotSocialDraftStatus;
  /** Set on the older row when a newer draft replaces it. */
  superseded_by?: string;
};

export const adminBotSocialConsentDecisions = ["pending", "ok", "changes_requested"] as const;

export type AdminBotSocialConsentDecision = (typeof adminBotSocialConsentDecisions)[number];

/**
 * One named author's sign-off on one draft.
 *
 * This is what "coauthor feedback" actually means, made queryable: a draft is approved when no
 * row on it is still `pending` or `changes_requested`.
 *
 * Rows exist only for authors who resolve to a roster member. AdminBot has no way to reach an
 * external coauthor and no standing to chase one, so inventing a row for them would create a
 * consent that can never be collected and a draft that can never be approved. External names stay
 * in the paper's `authors` list and are the first author's problem to handle by email, which is
 * what happens today anyway.
 */
export type AdminBotSocialConsentRecord = {
  draft_id: string;
  member_id: string;
  decision: AdminBotSocialConsentDecision;
  comment?: string;
  asked_at: string;
  decided_at?: string;
};

// --- conference logistics ----------------------------------------------------------------

export const adminBotAttendanceStates = ["yes", "no", "unknown"] as const;

export type AdminBotAttendanceState = (typeof adminBotAttendanceStates)[number];

/**
 * Who is going, author-provided. Nothing infers travel.
 *
 * `attendee_key` is the primary key alongside `paper_id`, and it is a stored column rather than
 * the `coalesce(member_id, name)` the spec asked for: SQLite cannot key on an expression. The
 * service computes it once (the member id, or the folded-down name for somebody with no roster
 * row) so both stores agree on what counts as the same person twice.
 */
export type AdminBotConferenceAttendeeRecord = {
  paper_id: string;
  attendee_key: string;
  member_id?: string;
  name: string;
  attending: AdminBotAttendanceState;
  confirmed_at?: string;
};

export const adminBotReimbursementStates = [
  "not_applicable",
  "pending",
  "submitted",
  "reimbursed",
] as const;

export type AdminBotReimbursementState = (typeof adminBotReimbursementStates)[number];

/**
 * One author's reimbursement on one paper.
 *
 * Status only. The actual claim is filed through the existing logistics reimbursement flow, which
 * knows about receipts and forms; this row is the lab's answer to "is that person square yet",
 * which is the last thing a paper is waiting on. Deliberately not linked to a logistics request
 * id: a claim can cover two conferences and a trip can be reimbursed outside AdminBot entirely,
 * so a foreign key here would be wrong more often than it was right.
 */
export type AdminBotPaperReimbursementRecord = {
  paper_id: string;
  member_id: string;
  status: AdminBotReimbursementState;
  submitted_at?: string;
  completed_at?: string;
};

// --- the nudge ledger --------------------------------------------------------------------

/**
 * Which part of AdminBot a nudge is about.
 *
 * The ledger is keyed by domain so one sweep can gather everything a person owes -- a paper slot
 * here, an unfilled profile field there -- and send them one message instead of three. Adding a
 * domain is adding a string and a gatherer, not another table with its own cadence.
 */
export const adminBotNudgeDomains = [
  "paper_slot",
  // The venue-cycle stages chased by email rather than in the Slack sweep. Same ledger because
  // the cadence still belongs to the person: an author who was emailed about reviews this morning
  // should not also be Slacked about a poster this afternoon.
  "paperflow_stage",
  "social_consent",
  "conference_attendance",
  "paper_reimbursement",
  // A thesis on somebody's own timeline: the read-the-guidebook nudge before it, and the reminder
  // to the head professor to grade it after. Same ledger for the same reason as the rest -- the
  // cadence belongs to the person, and a thesis week is exactly when nobody needs a fourth Slack
  // message about a poster.
  "thesis_milestone",
  // Leaving: the member confirming their finishing month, the admins being asked to make the
  // transition, and the yearly ceremony. Same ledger for the same reason -- somebody wrapping up
  // is already hearing from AdminBot about handovers.
  "graduation",
  "profile_field",
  // The Slack Connect invitation an alumnus gets ten days after their welcome. In the ledger for
  // the same reason as the rest -- and because the ledger is what stops a sweep that runs nightly
  // from minting a second invitation every night for the same person.
  "alumni_slack_invite",
  // A member who has never signed in, chased on its own clock. Same ledger as the rest so somebody
  // dormant is not also being Slacked about a poster in the same hour. The rule behind it has no
  // end, so its counts are unbounded; the per-group policy counts on `engagement_reminder` instead.
  "dormant_account",
  // The per-group standing reminder (contracts/engagement.ts), counted per quiet spell against the
  // group's `max_reminders`. Its own domain rather than `dormant_account` so the policy starts every
  // member at zero: inheriting the old rule's counts would escalate some members on the first pass
  // and leave anybody already past the maximum with no reminder and no escalation, ever.
  "engagement_reminder",
  // When the standing reminder last put a member on the professor's desk. Read to escalate once
  // per spell, kept off the count so an escalation never reads as one more reminder sent.
  "engagement_escalation",
  // The ladder after a manual onboarding email: two Slack reminders, then the professor. Separate
  // from `dormant_account` because it is a bounded sequence with an end, not a standing reminder --
  // and while it is running it owns the member, so the two cannot both chase the same person.
  "onboarding_followup",
  // One row per member, stamped by every long-term reminder (contracts/engagement.ts lists them):
  // the dormant and alumni reminders, the onboarding chase, profile fields, weekly notes. Not a
  // subject of its own but the shared clock across them -- each sweep keeps its own cadence on its
  // own domain, and this row is what stops the five adding up to a message a day.
  "long_term_reminder",
  // The workshop recommendations for one conference, sent in the fortnight before its first
  // workshop deadline. A say-once domain rather than a counting one: this is an announcement about
  // an event, not a request repeated until somebody answers, so the ledger question is "have we
  // told them about this conference" and the answer is permanent. `subject_id` is the parent
  // conference key, which is what makes "once per conference" a lookup rather than a convention.
  "workshop_nudge",
  // Telling the head professor that a paper has reached her gate. A say-once domain: the arXiv
  // package is prepared once, and the queue on her own page is what keeps the ask alive after
  // that. The subject carries when the package became ready, so a paper prepared again -- revised,
  // re-submitted, a second arXiv version -- announces itself again rather than staying silent
  // because it was announced a year ago.
  "pi_review",
  // The head professor marking an informational queue row reviewed (workflows/papers/
  // pi-review-ack.ts). Say-once: a row with `nudge_count` above zero is acknowledged; undo sets it
  // back to zero. The `subject_id` carries the row's state, so a changed row asks again.
  "pi_review_ack",
  // The three-day warning before a recommendation letter is due, said once per request per
  // deadline. A say-once domain rather than a counting one, like `workshop_nudge`: this is an
  // announcement about a date, not a request repeated until somebody answers, and the `subject_id`
  // carries the deadline so a school date that moves re-arms it against the new one.
  "rec_letter_reminder",
  // A signature request said to the head professor once per request per deadline; the `subject_id`
  // carries the deadline, so a moved date re-arms it and a repeat filing does not.
  "urgent_signature",
  // The head professor's daily escalation digest. One `sent` row is the once-a-day gate; one row
  // per item counts how many digests it has been in, which is what escalates its wording. Counting
  // rather than say-once because the digest repeats until the thing is resolved.
  "professor_digest",
  // The lab manager's weekly update on unanswered reminders: one row per channel (`slack`,
  // `email`), stamped when that channel had its turn, so each goes out at most once a week.
  "pending_update",
  // The after-deadline "did your letter go in?" mail to the student, said once per request per
  // deadline like `rec_letter_reminder`, with its own domain so the two never silence each other.
  "rec_letter_overdue",
  // One message the inbox pass could not decide, put to the reviewer once as an approval. Say-once
  // like the two above, and for the sharper reason: the hourly pass sees the same held message
  // every hour it runs, so without the ledger a single undecided email would mint a fresh approval
  // in Slack every hour until somebody answered it. The `subject_id` carries the message id and
  // the time the pass last touched it, so a message the pass re-examines and holds again asks
  // again, while one sitting untouched stays asked exactly once.
  "email_review",
  // One automation health issue told to the admins. Not say-once: a problem still there a week
  // later is said again, because the alert is the only thing standing between it and silence. The
  // `subject_id` is the issue key, which changes when the problem does.
  "automation_health",
  // Nudge campaigns (workflows/nudges/campaign.ts): one domain per campaign, so "have we asked this
  // person already" is a ledger lookup and the campaigns listing can count sends per campaign.
  // `profile_photo` keeps its original no-cooldown behaviour and stamps only so the listing can
  // show when it last went out.
  "profile_photo",
  // Telling the admins that an OpenReview sync recorded acceptances at a venue and its outreach
  // drafts are ready. Say-once, like `workshop_nudge`: an announcement about an event, so the
  // ledger question is "have the admins heard about this venue" and the answer is permanent. The
  // `subject_id` is the venue group key (`emnlp 2026`), which is what makes "once per venue" a
  // lookup -- a second batch of acceptances at the same conference a week later stays quiet.
  "outreach_ready",
  // Asking a member to fix their 1:1 folder: rename it, or give the head professor Editor access.
  // The `subject_id` is the folder id, so pointing the profile at a new folder starts a fresh
  // ladder. The count picks the channel: Slack first, then an email follow-up.
  "one_on_one_folder",
] as const;

/**
 * How long after the alumni welcome the Slack Connect invitation follows.
 *
 * Not immediate. The welcome is a lot to take in at once, and the invitation is the half that asks
 * for an action; separating them by a week and a half gives it its own arrival. Comfortably inside
 * the fortnight a Connect link stays fresh, which is why the link is minted when this fires rather
 * than when the welcome went out.
 */
export const adminBotAlumniSlackInviteDelayDays = 10;

/**
 * The alumni welcome, and the invitation that follows it ten days later.
 *
 * Here rather than beside the templates because both the sender and the service need them, and the
 * sender already imports from the service -- naming them there and reading them back would be an
 * import cycle. Contracts is the layer both sides may depend on.
 */
export const ADMINBOT_ALUMNI_TEMPLATE_ID = "alumni";
export const ADMINBOT_ALUMNI_SLACK_CONNECT_TEMPLATE_ID = "alumni_slack_connect";

export type AdminBotNudgeDomain = (typeof adminBotNudgeDomains)[number];

/**
 * When somebody was last chased about one specific thing, and how often.
 *
 * Moved off `paper_slots` on purpose. Cadence is a property of the person being messaged, not of
 * the artifact: four rows on four tables each with their own `last_nudged_at` is four independent
 * clocks, and four clocks with the same period is a person who gets four Slack messages in one
 * morning. One table means the sweep can ask "what does this person owe, across everything" in a
 * single query, and answer it once.
 *
 * `subject_id` is domain-shaped -- `<paper_id>:<slot>` for a slot, a member field key for a
 * profile field -- because the ledger never joins back to anything. It only ever answers "have we
 * already asked, and when".
 */
/**
 * One workshop-matching pass, and what it produced.
 *
 * The match is a cross-product -- every upcoming workshop against every paper -- which on this
 * roster is thousands of model calls and tens of minutes. That never fitted inside the request the
 * button makes, so the browser gave up and the page reported the service as unreachable. It is
 * kept here instead: the pass runs to completion server-side and writes its answer, and opening
 * the page reads the answer rather than starting the work again.
 *
 * Still on command, not on a schedule. Pressing Refresh starts a pass; everyone who opens the page
 * afterwards sees what it found, until somebody asks for a newer one.
 */
export type AdminBotWorkshopMatchRun = {
  id: string;
  /** `running` while the pass is in flight; `ready` and `failed` are both terminal. */
  status: "running" | "ready" | "failed";
  started_at: string;
  finished_at?: string;
  /** Who pressed Refresh. A pass is somebody's decision, and it costs real model time. */
  started_by?: string;
  /** Model calls finished and total, so a page open mid-pass can say how far along it is. */
  calls_done: number;
  calls_total: number;
  /**
   * Model calls that were counted as done because they gave up, not because they answered.
   *
   * A failed call still advances `calls_done` -- it has to, or a pass with one bad batch never
   * reaches its total and the page spins forever. That makes `calls_done` alone a lie about how
   * much of the answer is real, so the count of the ones that failed travels beside it and the
   * page says "2540 of 2540, 37 failed" rather than pretending to a complete sweep.
   */
  calls_failed?: number;
  /**
   * When this run last moved.
   *
   * A pass is a fire-and-forget async task inside the service process, so a restart leaves its row
   * saying `running` with nobody working on it -- and the "one pass at a time" guard then refuses
   * every new pass forever. Progress time is what tells a stuck row from a live one.
   */
  progress_at?: string;
  /** The preview payload, once the pass finished. */
  payload_json?: string;
  /** Why it failed, when it did. */
  error?: string;
};

export type AdminBotNudgeLedgerRecord = {
  domain: AdminBotNudgeDomain;
  subject_id: string;
  /** Who was asked. The cadence belongs to them. */
  member_id: string;
  last_nudged_at?: string;
  nudge_count: number;
  /** Author-set, and bounded by the service. */
  snoozed_until?: string;
};

/** How far ahead somebody may push a nudge. Long enough for a conference week, no longer. */
export const adminBotNudgeMaxSnoozeDays = 14;

/** The ledger id for one paper slot. */
export function adminBotPaperSlotSubjectId(paperId: string, slot: string): string {
  return `${paperId}:${slot}`;
}

/**
 * The `member_id` on the row that records a workshop pass having run for a conference.
 *
 * Not a member, and deliberately shaped so it can never collide with one. The per-member rows
 * beside it say who was messaged; this one says the pass happened at all, which is the difference
 * between "nobody has been told" and "the pass ran and matched nobody". Without it a conference
 * whose pass found no recipients would look untouched and be re-run -- tens of minutes of model
 * time, every night, until its deadline passed.
 */
export const ADMINBOT_WORKSHOP_NUDGE_PASS_MARKER = "__pass__";

/**
 * A stable key for an attendee who may or may not be on the roster.
 *
 * Members key by id so a rename does not split their row in two. Everyone else keys by their name
 * folded down to letters and digits, which is the best available answer for free text and at
 * least collapses "Jane Doe" and "jane  doe".
 */
export function adminBotAttendeeKey(memberId: string | undefined, name: string): string {
  if (memberId) {
    return `member:${memberId}`;
  }
  return `name:${name
    .trim()
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")}`;
}
