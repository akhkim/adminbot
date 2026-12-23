import type { AdminBotEngagementPolicyOverrides, AdminBotMemberEngagement } from "./engagement.js";
import type { MaintenanceNotice } from "./maintenance.js";
import { adminBotOwnerOnlyMemberFields } from "./member-owner-fields.js";

export const adminBotRiskTiers = ["T0", "T1", "T2", "T3", "T4"] as const;

export type AdminBotRiskTier = (typeof adminBotRiskTiers)[number];

export const adminBotActionTypes = [
  "reference.scan",
  "slack.send_message",
  "slack.profile_photo_update",
  "slack.channel_naming_notify_owner",
  "slack.rename_channel",
  "calendar.create_tentative_hold",
  // The yearly all-day event for one member's birthday. Its own type rather than a
  // `create_tentative_hold` because a birthday is not a hold on anybody's time and should not read
  // as one in the audit trail -- and because "when did AdminBot put somebody's birthday on the
  // shared calendar, and at whose request" is a question about personal data that deserves its own
  // answerable row.
  "calendar.create_birthday",
  "calendar.send_invite",
  // Adds people to an event that already exists. Distinct from `calendar.reschedule`, which is the
  // only other way to touch an existing event: that one writes the whole attendee list, so using it
  // to invite two people would uninvite everyone already on the event.
  "calendar.add_attendees",
  // Takes people off an event that already exists. It writes the whole attendee list, like
  // `calendar.reschedule`, because `gog calendar update` has no remove-attendee flag — so the
  // payload carries the exact set that will remain rather than the set to drop. That makes the
  // approval card show what the event will look like afterwards, which is the thing worth reading
  // before saying yes to uninviting somebody.
  "calendar.remove_attendees",
  // Read-only access to the lab's shared calendar for one member. Its own type because it is not an
  // event write: it adds an ACL entry to the calendar itself, silently (Google's "shared a calendar
  // with you" mail is suppressed). Typed so an onboarding that no admin is present for -- the
  // weekly sheet sweep -- can queue the grant for approval like every other step, instead of either
  // skipping it or granting access with nobody having said yes.
  "calendar.grant_lab_calendar",
  "calendar.revoke_lab_calendar",
  // Keeps a lab meeting's check-in link at the top of its invite. Its own type because it may only
  // ever touch the description: no guest, time or place changes, and nobody is emailed.
  "calendar.set_checkin_note",
  "calendar.reschedule",
  "calendar.cancel",
  "email.draft",
  "email.send",
  // An answer inside an existing Gmail thread, sent from the view that shows the thread (the
  // member page, an Email Review row). Its own type rather than `email.send` so the audit log says
  // it was a reply, and so the connector can insist on the message it answers: the payload carries
  // the Gmail message id and gog threads the mail with In-Reply-To and References.
  "email.reply",
  // The onboarding guide for one person, sent through the same path the Onboarding tab uses.
  //
  // Its own type rather than `email.send` because sending it is not only sending: the path mints a
  // Slack Connect invite, provisions a Drive folder, invites the project channels and files the DCS
  // account request, and the copy tells the reader those are coming. An `email.send` carrying the
  // rendered body would deliver the promise and none of the provisioning, which is the failure
  // guide-sender.ts orders its steps to prevent. The payload therefore names the template and the
  // recipient and lets the sender compose, rather than carrying a body an approver could edit into
  // something the provisioning no longer matches.
  "onboarding.send_guide",
  // Sets a sheet joiner's access level from their Member Type and enrolls them in what that level
  // grants (api/server.member-onboarding.ts). Its own action because the weekly sweep that creates
  // them runs unattended, and a spreadsheet row is not an authorization: the member is created at
  // the least-privileged level and an admin approving this is what raises it.
  "lab_member.enroll",
  // One person's row on the DCS roster sheet the department's sysadmin works from, filed when they
  // become a full member or a major coauthor (workflows/onboarding/dcs-roster-entry.ts). Its own
  // type rather than `sheet.append_rows` because the row is laid out against the sheet's header
  // when it is written, not when it is proposed: a proposal the unattended roster sync files may
  // be approved days later, and a column moved in between must not shift a person's address into
  // somebody's permission cell. The payload carries the values by column name, so the approval
  // card is the row.
  "dcs_roster.add_row",
  // Removes one roster record that the Slack roster sync judged a placeholder or test account
  // ("Test User", an @example address -- never a do-not-contact opt-out). Its own type so the sync
  // never deletes anything itself: it files this, an admin approves it, and the delete runs through
  // the same guarded path as the Members tab (no self-delete, no head professor, no credentialed
  // account).
  "lab_member.remove",
  // A person onboarded from one RA List row (the research-assistant form's response sheet), as
  // the Member Type the admin chose: the same Add-row path the Members page runs, filed as a
  // proposal so the CLI and a sheet comment can prepare it and an admin approves it in the browser.
  // The payload carries the row's values, so the approval card is what gets onboarded.
  "lab_member.intake",
  // A member moved to alumni (offboarded) from the CLI or an RA List comment. Its own type rather
  // than a member edit so it waits for an admin's click like an intake does; executing it is the
  // same Member Type change the Members tab makes, alumni welcome and channel moves included.
  "lab_member.offboard",
  // The finished reimbursement package, mailed to the funder's office with the forms attached.
  //
  // Its own type rather than `email.send` for two reasons. The recipient is resolved from settings
  // by funder and is never caller-supplied, which is what makes an auto policy defensible where
  // `email.send` (T3, arbitrary recipient and body) is not; and the audit row for "we submitted
  // Ada's EMNLP claim to MPI IS" is worth being able to find without reading every email the lab
  // has ever sent.
  "reimbursement.submit",
  "social_media.post_publicly",
  "paper_publish.prepare",
  "paper.overleaf_edit",
  "paper_publish.submit",
  "paper_publish.nudge_author",
  "paper_publish.escalate_to_pi",
  "join_form.classify",
  // Mailing a signed document back to the member who asked for it. An external effect (Gmail with
  // an attachment), so it is a typed action rather than a call out of the service.
  "logistics.send_signed_document",
  // The letter deadline reminder that lands on the head professor's desk three days out. Its own
  // type rather than a `member_nudge.send` because the nudge pipeline deliberately refuses to
  // message the head professor -- the lab does not chase its PI -- and this is the one mail that
  // is addressed to that desk about its own queue rather than about somebody else's chore. The
  // recipient is the head professor on file and the body is composed from the request log, so
  // nothing about who it reaches or what it says comes from a caller.
  "logistics.rec_letter_reminder",
  // A signature request due within a few days, mailed to the head professor as it is filed or by an
  // on-demand sweep of the requests already on file. Same reasoning as the reminder above: the
  // recipient is the head professor on file, never a caller-supplied address.
  "logistics.urgent_signature_notice",
  // The daily escalation digest to the head professor: everything waiting on her, grouped by how
  // urgent it is, repeated until each item is resolved. Its own type for the same reason as the
  // letter reminder above -- it is addressed to that desk about its own queue -- and separate from
  // it because it repeats, where the letter reminder is said once per deadline.
  "professor.escalation_digest",
  // The after-deadline question to a student: their letter's deadline passed and the portal still
  // shows it open, so did it go in? Its own type because it is the one sweep mail addressed to the
  // requester rather than the professor's desk, and the recipient is that member's own address on
  // the roster, never one a caller supplied.
  "logistics.rec_letter_overdue_check",
  /**
   * One message the hourly inbox pass could not decide, put to the reviewer as an approval.
   *
   * The queue it drains is the four-or-so messages a pass leaves behind, and until now the only way
   * to clear one was to open the Control UI and work the Email Review tab. That is a page somebody
   * has to remember to visit, so items sat there.
   *
   * An approval rather than an agent tool, and the distinction is the whole point. A tool call
   * carries no caller identity -- `ToolPluginExecutionContext` has the tool-call id and the runtime
   * api and nothing about who is typing -- so "only Andrew may resolve these" would have to trust
   * whoever claimed to be him. An approval is checked against the sender id the platform supplies:
   * `isSlackApprovalAuthorizedSender` in the Slack plugin tests the real Slack user against the
   * account's allowFrom list, which is why chat approval is switched off everywhere else and why
   * this rides the approval path instead of going around it.
   *
   * The payload names one resolution AdminBot already believes is right -- a paper and the stage
   * the message is evidence for, or a dismissal -- so approving is a press rather than an answer.
   * What is being approved is the resolution, not merely the reading.
   */
  "email_review.resolve",
  // A member's reply to a reminder, applied without a reviewer because the reading was confident
  // and the sender is the member who was nudged. In-service (the write is to this store); its
  // artifacts carry what the store looked like before, which is what `reminder_reply.undo` puts
  // back. Separate types so the audit log can answer "what did a reply change, and was it undone".
  "reminder_reply.apply",
  "reminder_reply.undo",
  // The one-line confirmation on the member's own thread ("I've marked ... Reply 'undo' if that's
  // wrong"). A Gmail reply from the bot mailbox, so a connector performs it.
  "reminder_reply.confirm",
  // The duplicate-paper question and what its answer did. The ask is an email sent through gog;
  // its payload is the record of the question (which two papers, who was asked). The merge and the
  // close are in-service and created only by AdminBot from an authenticated author's plain reply.
  "duplicate_check.ask",
  "duplicate_check.merge",
  "duplicate_check.close",
  // A member's one-tap answer (✅ / ⏳ / 🚫) on a Slack nudge that asked about one thing. `apply`
  // is the answer that settles it by itself -- a stage closed or skipped, a slot waived, a two-week
  // snooze -- built by AdminBot from what the nudge asked, never from the member. `review` is every
  // other answer, kept for an admin: executing it records that a person saw it and changes nothing.
  // Both are in-service and created only by the reaction pass (service.slack-reactions.ts).
  "slack_reaction.apply",
  "slack_reaction.review",
  "member_nudge.send",
  // The three-way Slack DM that asks the head professor to chase what AdminBot could not. Its own
  // type rather than a member_nudge.send with two targets: the audit trail should be able to
  // answer "when did we last pull the professor in", and a shape that opens a group conversation
  // is a different external effect from one that DMs a person.
  "member_nudge.escalate",
  // The Slack group DM -- the head professor and a paper's first two full / coauthor-major lab
  // authors -- raised when an ICLR submission's AI-text score or citation check trips before the
  // deadline. Its own type because "when did AdminBot tell a PI a paper read as AI-written, and on
  // what evidence" is a question the audit log has to answer on its own row.
  "paper_integrity.alert",
  // A Slack DM, after every hourly integrity sweep, listing each ICLR submission's current AI-text
  // score and citation status -- to the operators named in ADMINBOT_ICLR_INTEGRITY_REPORT_SLACK_USERS,
  // never to authors. Its own type so a routine digest and a warning about one paper are never the
  // same row in the audit log.
  "paper_integrity.report",
  // The three-person Slack group DM that introduces a lab member who just confirmed Going to a
  // conference to the two co-attendees whose research is closest to theirs (or a seeded sample when
  // nobody overlaps), with the dates, location and event page. Its own type so "who did AdminBot
  // introduce to whom, and when" is one row per introduction in the audit log.
  "slack.conference_intro",
  // A Slack DM about printing a conference poster: an author's reminder to answer the print
  // question or link the file, or the printer's list of everything due for one conference site.
  // Its own type rather than slack.send_message because it is auto-approved, and so that "what did
  // the printer receive, and when" is answerable from the audit log on its own rows.
  "poster_print.notify",
  // One Slack message to the admins -- the head professor's DM, or the admin channel when one is
  // configured -- saying that an OpenReview sync recorded acceptances at a venue and the outreach
  // drafts for it are waiting on the Mailing List tab. Its own type so "when were the admins told a
  // venue's outreach was ready" is one row per venue in the audit log, and because it only points
  // at the drafts: nothing this type does reaches an outlet.
  "slack.outreach_ready",
  "slack.collaborator_chat",
  // Writes each ICLR submission's AI-text score into one column of the lab's paper sheet
  // (ADMINBOT_ICLR_INTEGRITY_SHEET_ID). Its own type, rather than sheet.update_cells, because it is
  // auto-approved -- and the executor enforces what makes that safe: single cells, in the one
  // column the payload names, nothing else.
  "paper_integrity.sheet_scores",
  // Adds one member to one public channel. Its own type rather than a generic Slack call because
  // the audit log has to be able to answer "who did AdminBot put where, and when" -- which is the
  // question somebody asks after finding themselves in a room they did not join.
  "slack.invite_to_channel",
  // Takes one member back out of one public channel. Its own type rather than a flag on the invite
  // for the same reason the invite is its own type -- "who did AdminBot remove from where, and
  // when" is the question somebody asks after finding a room gone from their sidebar -- and
  // because the two carry different risk: an unwanted invite is noise, an unwanted removal is
  // somebody losing a conversation they were part of.
  "slack.remove_from_channel",
  // A Slack Connect invitation to the lab's #friends-and-collaborators channel for somebody who is
  // not in the workspace, so has no user id `slack.invite_to_channel` could name. Slack mails them
  // the invitation. The onboarding guide mints the same invite for the Member Types it mails; this
  // is for the types the access design onboards without a mail but still gives the channel.
  "slack.connect_invite",
  // Opens one project channel. Its own type because creating a room is a decision about the shape
  // of the workspace, not a membership change, and the audit log has to be able to answer "who
  // opened this, and why" -- which for a `proj-` channel is "a project was created with that alias".
  "slack.create_channel",
  "openreview.nudge",
  "openreview.warning",
  "deadline.publish",
  "deadline.recommend",
  // Writing cells back to the lab's member spreadsheet from the Membership tab's grid. A typed
  // action rather than a call out of the service for the usual reason -- it reaches Google and
  // changes a document several people read -- and for one specific to this sheet: the roster is
  // what the onboarding and nudge sweeps read, so a bad write is not a cosmetic problem. The
  // payload carries the exact ranges that will be written, so the approval card shows the cells
  // rather than a diff the approver has to reconstruct.
  "sheet.update_cells",
  // A new row at the bottom of the member roster, from the Onboarding tab's Add row. Separate from
  // `sheet.update_cells` because an append names no cells -- Sheets finds the first empty row -- so
  // it cannot overwrite anything, and the approval card reads as "adds Ada" rather than as a range
  // the approver has to locate.
  "sheet.append_rows",
  // Removing a deleted member's row from the member roster (PeopleList). The nightly roster sync
  // reads that tab into the database, so a row left behind re-adds the person the next morning.
  // Separate from `sheet.update_cells` because blanking cells would leave an empty row inside the
  // native table; the payload names the tab's gid and each row with the id it must still hold.
  "sheet.delete_rows",
  // Rearranging the member photos on the lab's "Scaling to 50-100 Technical Members" slide: adds,
  // removes, and moves/resizes faces in the working-group boxes. Typed rather than a call out of a
  // sweep because it writes to a deck other people present from, and the payload carries the exact
  // Slides requests so the approval card is the change, not a description of one.
  "slides.sync_working_groups",
  // Renaming a member's 1:1 Drive folder to the lab's convention. Typed so the rename shows in the
  // audit log as a change to a member's confidential folder, approved under a standing policy,
  // rather than as a side effect of a sweep nobody can see.
  "drive.rename_folder",
] as const;

export type AdminBotActionType = (typeof adminBotActionTypes)[number];

export type AdminBotEvidencePointer = {
  source: string;
  id?: string;
  url?: string;
  snippet?: string;
  hash?: string;
};

// Ordered least- to most-privileged.
export const adminBotPrivilegeLevels = [
  "external_collaborator",
  "trial",
  "member",
  "admin",
  "maintainer",
] as const;

export type AdminBotPrivilegeLevel = (typeof adminBotPrivilegeLevels)[number];

/**
 * Admin work (papers, nudges, onboarding, calendar, Slack, member fields): admins and maintainers.
 * Every check that used to read `privilege_level === "admin"` means this.
 */
export function adminBotIsAdminOrAbove(level: string | undefined | null): boolean {
  return level === "admin" || level === "maintainer";
}

/**
 * The few powers that could seriously break the lab's records or take an account over: moving
 * someone's sign-in email, granting or removing privilege, deleting or merging members, viewing as
 * somebody else. Maintainers only.
 */
export function adminBotIsMaintainer(level: string | undefined | null): boolean {
  return level === "maintainer";
}

/**
 * The Member Type column's vocabulary, in the spreadsheet's own hyphenated spelling.
 *
 * Ordered most-committed first, matching how member-type-template.ts picks a row's onboarding mail
 * when it carries several: the first token that matches wins, because that role's onboarding covers
 * the others. The tail is the roles that send no mail at all -- their onboarding is the access
 * algorithm in collaborator-subgroups.ts -- followed by the operational tags the sheet uses to mark
 * who runs AdminBot itself and who only receives the mailing list.
 *
 * Deliberately not the same list as `adminBotExternalCollaboratorSubgroups`, which is a different
 * question in a different spelling: that one is the access matrix for a single `external_collaborator`
 * privilege level, this one is what the roster spreadsheet says a person *is*.
 *
 * This is the list the Onboarding grid offers as a dropdown. It is a floor, not a ceiling: the grid
 * also offers whatever the sheet already holds, so a value the lab has started using is never
 * unselectable just because it has not been added here yet.
 */
export const adminBotMemberTypes = [
  "full",
  "alumni",
  "own-pace-advisee",
  "coauthor-major",
  "coauthor-minor",
  "disappearing-coauthor",
  "slightly-better-than-emails",
  "interviewee",
  // No onboarding mail; the backend grants their access items instead.
  "acquaintance",
  "coauthor-discussant-or-designer",
  "external-prof",
  "benefit-partner",
  "benefit-direct-relative",
  // Operational tags rather than collaboration shapes.
  "adminbot-admin",
  "adminbot-developer",
  "mailing-list",
] as const;

export type AdminBotMemberType = (typeof adminBotMemberTypes)[number];

// Subgroups an `external_collaborator` can be sorted into, ordered least- to most-engaged. Each
// one carries its own access-item matrix (collaborator-subgroups.ts). `alumni` here is a
// collaboration shape, unrelated to the member *status* of the same name.
export const adminBotExternalCollaboratorSubgroups = [
  "interviewee",
  "slightly_better_than_emails",
  "acquaintance",
  "alumni",
  "own_pace_advisee",
  "coauthor_minor",
  "coauthor_major",
  "coauthor_discussant_designer",
  "disappearing_coauthor",
  "external_prof",
  // Not collaborators on the work: a partner organisation (office access, e.g. Vector) and a
  // member's direct relative. The access design gives both follows and Slack Connect, no portal.
  "benefit_partner",
  "benefit_direct_relative",
] as const;

export type AdminBotExternalCollaboratorSubgroup =
  (typeof adminBotExternalCollaboratorSubgroups)[number];

export type AdminBotAccessGrant = {
  service: string;
  access: "none" | "view" | "comment" | "edit" | "admin";
  scope?: string;
};

// The roles a person picks for themselves when they ask for an account. Free text on the record
// rather than an enum: 158 imported profiles predate this list and several carry shapes it does
// not cover ("PhD Mentee / MSc"), so the service keeps accepting any string and this is the
// vocabulary the forms offer. Distinct from privilege_level, which is what someone may do rather
// than what they are — an external collaborator can hold any privilege the lab grants them.
export const adminBotMemberRoles = [
  "Undergraduate Student",
  "Master's Student",
  "Predoctoral gap-year researcher",
  "PhD Student",
  "Postdoc",
  "Research Assistant",
  "Research Intern",
  "Professor",
  "Industry Researcher",
  "External Collaborator",
  "Lab Manager",
  "Other",
] as const;

export type AdminBotMemberRole = (typeof adminBotMemberRoles)[number];

/**
 * The profile fields a member is expected to fill in, in the order the profile page asks for them.
 *
 * One list, deliberately here rather than on either side that uses it. The Control UI renders the
 * required marks and the completion ledger from this; the service's daily reminder chases exactly
 * the same set. Those were two hand-maintained lists that disagreed from the day they were written
 * — the service chased five fields the page called optional, and the page marked eight the service
 * never mentioned — so a member could fill in everything the page asked and still be nudged, or be
 * nudged for something the page told them was skippable. The contracts module is the one place both
 * may import (`extensions/` must not reach into `ui/`, and the UI already takes
 * `adminBotMemberRoles` from here), so it is the only place the list can live and stay true.
 *
 * Membership is "the member sheet's own columns, plus the CV": what the lab keeps a record of for
 * everyone. Fields that not everyone has an answer for (a Twitter, a graduation month) stay out —
 * a checklist that can never reach zero stops being a checklist and just nags. So do the fields the
 * lab plans *with* rather than files (hours per week, timezone): they are still editable and still
 * on the page, they simply are not what a member is chased about.
 *
 * `name` is here because the profile page marks it required, but the service leaves it out of the
 * reminder: validateLabMember already refuses to store a member without one, so it can never be the
 * reason a stored record is incomplete.
 *
 * `slack_user_id` is deliberately absent. It is still stored and still self-editable through the
 * whitelist -- the Slack directory sync writes it -- but it is no longer a field anybody types, so
 * chasing a member for it would be nagging them about something they cannot fix.
 */
/**
 * How many timeline entries count as "has actually planned their term".
 *
 * Two, from the brainstorming doc: one row is somebody trying the page out, and the people a
 * sweep is looking for are the ones who never came back to it. Shared between the service (which
 * decides who gets chased) and the Profile Overview page (which decides who is flagged), because
 * a page that flags a different set from the one the reminder chases is a page nobody trusts.
 */
export const adminBotTimelineEntryTarget = 2;

/**
 * Which onboarding test batch a member is in, if any.
 *
 * Kept on the roster rather than read from the spreadsheet it originates in: a sweep that had to
 * open an xlsx on somebody's laptop is a sweep that runs only when that laptop is open. The
 * importer writes it (scripts/adminbot-import-test-onboard.mjs); nothing else does.
 *
 * Absent is meaningful. A member with no batch and no full-member privilege is deliberately out of
 * scope for the batch sweeps -- they are the people the lab has not started onboarding.
 */
export const adminBotTestOnboardBatches = [1, 2, 3] as const;
export type AdminBotTestOnboardBatch = (typeof adminBotTestOnboardBatches)[number];

/**
 * Has the lab already sent this person their onboarding email?
 *
 * Columns R and S of the spreadsheet and nothing else: an explicit Test Onboard batch, or the
 * Member Type column calling them a full member. `privilege_level` is not this question -- the
 * roster marks nearly everyone the lab has ever collaborated with as `member`, which sweeps in
 * alumni, one-paper coauthors and two visiting professors.
 *
 * Alumni are out even when they carry a batch: the spreadsheet keeps the batch after somebody
 * leaves, and reading it alone has already sent one sweep's mail to three people who had gone.
 *
 * Somebody in neither column is deliberately false rather than unknown. They are the people the
 * lab has not started onboarding, and for the follow-up ladder that is the right answer -- they
 * begin at the email, not partway down.
 */
export function adminBotHasBeenOnboardEmailed(member: {
  member_type?: string;
  test_onboard_batch?: number;
}): boolean {
  if (adminBotIsAlumniType(member.member_type)) {
    return false;
  }
  const batch = member.test_onboard_batch;
  return (
    (adminBotTestOnboardBatches as readonly number[]).includes(batch ?? 0) ||
    adminBotIsFullMemberType(member.member_type)
  );
}

/**
 * Does the lab's own Member Type column call this person a full member?
 *
 * The spreadsheet's column S, kept verbatim: a comma-separated list like "full",
 * "full, coauthor-major", "alumni, coauthor-minor", "external-prof". Matched token-wise rather
 * than by substring, so the answer is about what the list *says* rather than what it contains.
 *
 * This exists because `privilege_level` is not the same question and makes a bad proxy for it.
 * The roster marks nearly everyone the lab has ever collaborated with as `member` -- visiting
 * professors, alumni, one-paper coauthors -- so a sweep aimed at "full members" that read
 * privilege_level addressed 47 people out of 77 who the spreadsheet does not call full, including
 * two external professors. Whoever the lab means by "full member" is written down in one place,
 * and this reads that place.
 */
export function adminBotIsFullMemberType(memberType: string | undefined): boolean {
  return adminBotMemberTypeTokens(memberType).includes("full");
}

/**
 * A major coauthor: somebody carrying a paper with the lab rather than commenting on one.
 *
 * Separate from `coauthor-minor` and `disappearing-coauthor`, which are the same word for much
 * less involvement -- the roster distinguishes them precisely so a sweep can address the people
 * doing the work without also mailing everyone who read a draft once.
 */
export function adminBotIsCoauthorMajorType(memberType: string | undefined): boolean {
  return adminBotMemberTypeTokens(memberType).includes("coauthor-major");
}

/**
 * Has this person left?
 *
 * Checked *after* the batch, and it wins. A batch is a note about a term that has already
 * happened, and the spreadsheet keeps it after somebody leaves -- three alumni still carry batch 2
 * and 3 from when they were active. Reading the batch alone put them back in a sweep about next
 * term's submissions, which is a message to somebody who is no longer here.
 */
export function adminBotIsAlumniType(memberType: string | undefined): boolean {
  return adminBotMemberTypeTokens(memberType).includes("alumni");
}

/**
 * Somebody who has left, however the roster happens to record it.
 *
 * Two places record it and they disagree in practice: `status` is the field the code was written
 * against, but the roster was imported from a spreadsheet that spells it in `member_type`, and 22
 * of the 24 alumni on the live roster carry the type with no status at all. Anything asking "has
 * this person left" has to ask both, which is what this exists to make unmissable.
 */
export function adminBotIsAlumniMember(member: { status?: string; member_type?: string }): boolean {
  return member.status === "alumni" || adminBotIsAlumniType(member.member_type);
}

/**
 * Somebody the head professor works with directly: a full member or a major coauthor.
 *
 * The audience of My Desk's "needs a word from you" list, which asks her to go and write to a
 * person herself. That is worth her time for the people carrying the lab's work and not for the
 * rest of the roster -- acquaintances, minor coauthors, visiting professors, mailing-list rows --
 * who get the same automatic nudges but whom she would not chase in person.
 *
 * Narrower than `adminBotNudgeableMemberTypes` on purpose: own-pace advisees are chased by the lab
 * but not by her. A blank type is out too: "unknown" is not "works with me", and filling the
 * column in is what puts somebody back on the list.
 *
 * Alumni lose even when they are also coauthor-major, the same rule as everywhere else. Tokens are
 * read through `adminBotMemberTypeTokens`, with `_` taken as `-` so a hand-typed "coauthor_major"
 * is not silently dropped from the one list that asks her to act.
 */
export function adminBotIsDirectCollaborator(member: {
  status?: string;
  member_type?: string;
}): boolean {
  if (adminBotIsAlumniMember(member)) {
    return false;
  }
  return adminBotMemberTypeTokens(member.member_type)
    .map((token) => token.replaceAll("_", "-"))
    .some((token) => token === "full" || token === "coauthor-major");
}

/**
 * Member types the lab has decided may sign in to the Control UI.
 *
 * Transcribed from "Have AdminBot portal access" -- row 7 of the External Collab Access Design
 * sheet in the lab's contact spreadsheet, which is where the access levels are actually decided.
 * `full` is not on that sheet at all because the sheet describes external collaborators; a full
 * member obviously has the portal.
 */
export const adminBotPortalAccessMemberTypes = [
  "full",
  "alumni",
  "own-pace-advisee",
  "coauthor-major",
] as const;

/**
 * The member types the lab chases.
 *
 * Not the same question as portal access, though it is nearly the same list. Alumni keep their
 * portal -- they can read their own record -- but they are not chased in it, so this list is the
 * portal-access one minus alumni. `full` covers the lab's own people; own-pace-advisee and
 * coauthor-major are the two external levels doing enough of the work that the lab's reminders are
 * about them too.
 */
export const adminBotNudgeableMemberTypes = ["full", "own-pace-advisee", "coauthor-major"] as const;

/** The access levels row 7 leaves blank: on the roster, but with no portal to sign in to. */
export const adminBotNoPortalAccessMemberTypes = [
  "slightly-better-than-emails",
  "acquaintance",
  "interviewee",
  "coauthor-minor",
  "disappearing-coauthor",
  "external-prof",
  "coauthor-discussant-or-designer",
  "benefit-partner",
  "benefit-direct-relative",
] as const;

/**
 * Whether the roster says to chase this person: `true` on, `false` off, `undefined` cannot say.
 *
 * The one place the eligibility rule is written down, so the seeding pass is an application of it
 * rather than a second copy. Three answers, because the roster genuinely has three states and
 * collapsing the third would turn a gap in the spreadsheet into a decision about a person.
 *
 * Off wins over on. Somebody who has left is not chased whatever else they are, and neither is
 * somebody whose access level has no portal to act on a nudge in -- an "alumni, coauthor-major"
 * row is an alumnus who used to do a lot of the work, not a coauthor-major.
 *
 * A test-onboard batch counts as on by itself. The batch is the lab saying "we are onboarding this
 * person", which is a stronger statement than the Member Type column, and that column is blank for
 * 94 of the 200 rows -- including at least one active author holding a paper's venue cycle. Left
 * to the type alone, the roster's own gaps would silence people the lab is actively working with.
 */
export function adminBotNudgeRosterDecision(member: {
  status?: string;
  member_type?: string;
  test_onboard_batch?: number;
}): boolean | undefined {
  if (adminBotIsAlumniMember(member)) {
    return false;
  }
  if (adminBotHasPortalAccess(member.member_type) === false) {
    return false;
  }
  const tokens = adminBotMemberTypeTokens(member.member_type).filter(Boolean);
  if (tokens.some((token) => (adminBotNudgeableMemberTypes as readonly string[]).includes(token))) {
    return true;
  }
  return (adminBotTestOnboardBatches as readonly number[]).includes(member.test_onboard_batch ?? 0)
    ? true
    : undefined;
}

/**
 * Whether this person can sign in to the portal, or `undefined` when the roster cannot say.
 *
 * Three states, not two, and the third one matters: 94 of the 200 roster rows carry no member type
 * at all, and reading that absence as "no access" would turn a gap in the spreadsheet into a
 * decision about a person. Unknown stays unknown and a human resolves it.
 *
 * Access is the union of somebody's types: "alumni, coauthor-minor" is an alumnus who also wrote a
 * paper with us, and the alumnus half is what gets them in.
 */
export function adminBotHasPortalAccess(memberType: string | undefined): boolean | undefined {
  const tokens = adminBotMemberTypeTokens(memberType).filter(Boolean);
  if (tokens.length === 0) {
    return undefined;
  }
  if (
    tokens.some((token) => (adminBotPortalAccessMemberTypes as readonly string[]).includes(token))
  ) {
    return true;
  }
  return tokens.every((token) =>
    (adminBotNoPortalAccessMemberTypes as readonly string[]).includes(token),
  )
    ? false
    : undefined;
}

// Exported so a caller outside this file can ask the same question the type predicates above ask.
// The Member Type column is multi-valued ("alumni, coauthor-major"), and every consumer that
// splits it itself is a consumer that will eventually split it differently.
export function adminBotMemberTypeTokens(memberType: string | undefined): string[] {
  return (memberType ?? "").split(",").map((part) => part.trim().toLowerCase());
}

/**
 * Privilege levels that count as being *on* the lab rather than adjacent to it.
 *
 * The timeline chase is aimed at these and not at collaborators or trials: a term plan is a thing
 * the lab asks of its own people, and asking a coauthor at another university when they are
 * working is both useless and slightly rude.
 */
export const adminBotFullMemberPrivileges = ["member", "admin", "maintainer"] as const;

/** Which gap a profile reminder pass chases. See sendMandatoryFieldsReminders. */
export type AdminBotProfileReminderScope = "profile" | "timeline" | "both";

export function isAdminBotFullMember(member: { privilege_level?: string }): boolean {
  return (adminBotFullMemberPrivileges as readonly string[]).includes(member.privilege_level ?? "");
}

export const adminBotMandatoryProfileFields = [
  // Required only when arr_reviewer_qualified is true.
  "arr_review_capacity",
  "arr_reviewer_qualified",
  "name",
  "calendar_email",
  "location",
  "research_topics",
  "correspondence_email",
  "whatsapp",
  "github_url",
  "linkedin_url",
  "linkedin_urn",
  "twitter_url",
  "personal_website",
  "intake_form_url",
  "cv_url",
  // Where the member's one-on-one notes live. Required of the record because the folder is what
  // every later one-on-one is filed into: a blank here is not "this person has no meetings", it is
  // a meeting whose notes went somewhere nobody else can find. Either side may create it, so it is
  // an answer the member can give (see SELF_PROFILE_EDITABLE_FIELDS).
  "one_on_one_folder_url",
  "openreview_id",
  "affiliation",
  "hours_per_week",
  "joined_month",
] as const;

export type AdminBotMandatoryProfileField = (typeof adminBotMandatoryProfileFields)[number];

/**
 * Mandatory fields whose answer only the lab can give.
 *
 * Required *of the record* but never of the member: the profile page leaves these out of its
 * required marks and its completion denominator, so nobody is chased for a box their own page will
 * not let them fill. Chasing somebody for an answer they cannot give is a reminder they cannot act
 * on, and this list is what keeps every reader agreeing on which fields those are.
 *
 * It is a list rather than a flag on the UI's field table because the reminder runs in the service,
 * which cannot see that table. They disagreed once: the page dropped `linkedin_urn` from its
 * completion ledger and the reminder did not, so 173 of 174 active members read as complete on
 * their own page and were chased every three days anyway.
 *
 * Empty at present. `linkedin_urn` was the only entry, and it is no longer exempt: the field is on
 * SELF_PROFILE_EDITABLE_FIELDS, its control is an ordinary input, and its help text points at the
 * collector tool that reads the value off the member's own account -- so it is an answer the member
 * can give, and the lab now asks for it like any other. Expect the completion ledger to fall for
 * everyone who has not supplied one, which is most of the roster; that is the ask, not a
 * regression. The list stays as the hook for the next field only an admin can answer.
 */
export const adminBotAdminOwnedProfileFields: readonly string[] = [];

/**
 * Whether AdminBot may send this person a nudge.
 *
 * An allowlist, and deliberately not a rule anything can infer. Eligibility used to be opt-*out*
 * -- everyone on the roster minus explicit alumni and external -- and since almost every imported
 * row has a blank status, 175 of 200 rows qualified. The roster is not a list of lab members: it
 * carries coauthors at other institutions, people interviewed once, acquaintances and 92 rows with
 * no member type at all, and all of them were being DMed and emailed. They are on the roster
 * because the lab wants their record, which is a different question from whether the lab may write
 * to them unprompted.
 *
 * So: off unless somebody turned it on. Absent reads as off, which means a newly imported row is
 * silent until a human decides otherwise -- the failure mode of a missing flag is an unsent nudge
 * rather than a stranger's inbox. It is enforced in sendMemberNudge, the one place every sweep and
 * every hand-written nudge passes through, and it is kept off SELF_PROFILE_EDITABLE_FIELDS so
 * nobody can add themselves.
 */
export function adminBotReceivesNudges(member: { receives_nudges?: boolean }): boolean {
  return member.receives_nudges === true;
}

/**
 * The member types the dormant-account and onboarding follow-up sweeps chase.
 *
 * **This list is the knob.** Adding `"alumni"`, `"own-pace-advisee"` or `"coauthor-major"` here is
 * the whole change needed to bring those groups into both sweeps -- nothing else reads a member
 * type to decide who is chased, and the sweeps' tests assert against this constant rather than
 * against a hardcoded "full".
 *
 * Matched against `member_type`, not `privilege_level`. The two answer different questions and the
 * lab has been bitten by the confusion twice already: almost every imported row defaults to
 * `privilege_level: member`, which is why the nudge allowlist and the Vector sponsor roster both
 * moved onto this column.
 */
export const adminBotDormantChaseMemberTypes: readonly string[] = ["full"];

/**
 * How often a member who has never signed in is reminded.
 *
 * The same three days as the mandatory-fields sweep, deliberately: a member who has never been
 * here is usually short of profile fields too, and two sweeps on different clocks would take turns
 * messaging them.
 */
export const adminBotDormantChaseIntervalDays = 3;

/**
 * The onboarding follow-up ladder, measured from the day the welcome email went out.
 *
 * Three named steps rather than a loop with a counter, because the lab chose these gaps and each
 * one means something: five business days is long enough that a member who started on a Thursday
 * is not chased over their first weekend; three days is a reminder; and the escalation after five
 * more is the point where AdminBot stops asking and a person does.
 *
 * `firstChaseBusinessDays` skips weekends -- the welcome is work mail and the clock on it should
 * be a working one. The two later gaps are calendar days, which is how the lab stated them.
 */
export const adminBotOnboardingFollowUpPlan = {
  firstChaseBusinessDays: 5,
  secondChaseDays: 3,
  escalateAfterDays: 5,
} as const;

/**
 * TEMPORARY -- the compressed ladder, for the current catch-up round only.
 *
 * The standing plan above is the lab's considered pace. This one exists to work through a backlog
 * of people who were emailed a while ago and never arrived, so every gap is two days instead of
 * five, three and five.
 *
 * The first gap only bites on somebody the system emailed itself, since the backlog enters at the
 * first Slack reminder regardless (see `alreadyEmailed` in planOnboardingFollowUp). It is set here
 * so a member welcomed *during* the round is chased at the round's pace rather than the standing
 * one -- two people on the same ladder moving at different speeds would be the confusing outcome.
 *
 * To end the round, delete this constant and the `plan:` line in chaseDisengagedMembers that reads
 * it. Nothing else refers to it, and the standing plan is already the default everywhere else --
 * so removal is a revert, not a migration.
 */
export const adminBotTemporaryOnboardingFollowUpPlan = {
  // Still *business* days, unlike the two calendar-day gaps below. Keeping the unit is what stops
  // the first reminder landing on a Sunday: two calendar days from a Friday welcome is the
  // weekend, and a ladder that opens by messaging somebody on their day off is not a faster
  // ladder, only a ruder one. Two business days from Friday is Tuesday.
  firstChaseBusinessDays: 2,
  secondChaseDays: 2,
  escalateAfterDays: 2,
} as const;

/**
 * TEMPORARY -- everything the current catch-up round changes, in one object.
 *
 * Passed to `chaseDisengagedMembers` as its default. Ending the round is deleting this constant
 * and the `?? ADMINBOT_ONBOARDING_CATCH_UP_ROUND` that reads it; the standing behaviour is what the
 * parameters already default to underneath.
 *
 * Two changes, and the second is the one with reach:
 *
 *   - `plan`: two days between every step instead of five, three and five.
 *   - `claimAlreadyEmailed`: the sweep considers everybody the roster says has had the onboarding
 *     email -- full members *and* Test Onboard batches 1-3 -- rather than full members alone, and
 *     starts the ones with no recorded welcome at the first Slack reminder instead of waiting five
 *     business days from a date nobody wrote down.
 *
 * Worth knowing while this is on: the ladder then owns nearly everybody the standing dormant
 * reminder used to chase, because `adminBotDormantChaseMemberTypes` is `["full"]` and every full
 * member has had the email. That is the intended trade -- two messages and then the professor's
 * desk, rather than the same reminder every three days forever -- and the dormant sweep takes them
 * back once the ladder escalates and lets go.
 */
export const ADMINBOT_ONBOARDING_CATCH_UP_ROUND = {
  plan: adminBotTemporaryOnboardingFollowUpPlan,
  claimAlreadyEmailed: true,
} as const;

/**
 * Whether a member holds any of these types.
 *
 * `member_type` is free text holding a comma-separated list, because somebody can be more than one
 * thing ("alumni, coauthor-major"). Splitting on the comma rather than substring-matching is what
 * keeps `coauthor-major` from also selecting a `coauthor-minor` row.
 */
export function adminBotHasMemberType(
  member: { member_type?: string },
  types: readonly string[],
): boolean {
  const held = new Set(
    String(member.member_type ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
  return types.some((type) => held.has(type.toLowerCase()));
}

/**
 * The mandatory fields a reminder may actually chase a member about.
 *
 * `name` is off it because validateLabMember already refuses to store a member without one, so it
 * can never be the reason a stored record is incomplete; the admin-owned fields are off it because
 * the member cannot answer them. What is left is the set the profile page marks required *and*
 * lets the member fill in, which is the only set a nudge can honestly ask for.
 */
export const adminBotMemberAnswerableProfileFields = adminBotMandatoryProfileFields.filter(
  (key): key is AdminBotMandatoryProfileField =>
    key !== "name" && !adminBotAdminOwnedProfileFields.includes(key),
);

/** How many entries a member has on their Time Availability page, by list. */
export type AdminBotMemberTimelineCounts = {
  availability: number;
  time_off: number;
  milestones: number;
  trips: number;
  total: number;
};

/**
 * One member's row on the profile overview: how much of their own record they have filled in.
 *
 * `filled_field_count` is carried rather than derived so every reader agrees on the denominator --
 * the mandatory field list is versioned in this file and a client that counted it itself would
 * drift the moment a field is added.
 */
export type AdminBotMemberProfileOverviewRow = {
  id: string;
  name: string;
  status?: string;
  privilege_level: AdminBotPrivilegeLevel;
  /**
   * The lab's own statement of what this person is: `full`, `alumni`, `coauthor-major` and so on,
   * as a comma-separated list because somebody can be more than one ("alumni, coauthor-major").
   *
   * Carried so the overview can be filtered by it. `privilege_level` cannot answer the same
   * question -- almost every imported row defaults to `member`, which is why the nudge allowlist
   * and the Vector roster both moved off it and onto this column.
   */
  member_type?: string;
  missing_fields: string[];
  filled_field_count: number;
  timeline: AdminBotMemberTimelineCounts;
  /** When the daily reminder pass last nudged them, so nobody is chased twice in a day. */
  last_reminded_at?: string;
  /**
   * How much of their own record this member filled in themselves, as opposed to an admin or the
   * spreadsheet importer doing it for them. This is the adoption number: a row can be complete and
   * still have `self_filled_field_count: 0`, which is exactly the person to chase.
   *
   * Fields written before provenance was recorded count as not-self, which understates adoption for
   * the first few weeks and never overstates it.
   */
  self_filled_field_count: number;
  /** Papers this member is on, and how many carry a weekly update they wrote themselves. */
  projects: { total: number; self_updated: number };
  /** Last successful sign-in. Absent means never — which is the strongest possible non-adoption signal. */
  last_login_at?: string;
  /** When any hand last wrote to this record, whoever it was. */
  updated_at?: string;
  /** When this member last changed anything themselves. Absent means they never have. */
  last_self_edit_at?: string;
  /**
   * What this member has actually *done*, counted from the audit trail rather than inferred from
   * a latest-stamp on their record.
   *
   * The two say different things and the page needs both. `self_filled_field_count` answers "how
   * much of this record did they write", which a bulk importer can flatten to zero for somebody
   * who uses AdminBot every day. These counts answer "have they been here at all", which is the
   * question a blank profile row cannot distinguish from a dormant account.
   *
   * Bounded by the audit retention window (see AUDIT_RETENTION_DAYS): activity older than that has
   * been pruned, so every count here is a floor. `window_days` carries the horizon so the page can
   * say so rather than presenting a floor as a total.
   */
  activity: AdminBotMemberActivityCounts;
  /** Last authenticated CLI/API-token request. Throttled, so it can trail the real use by minutes. */
  last_cli_at?: string;
  /**
   * The one "is this person around" answer, over every channel (web, CLI, self-edit, Slack). The
   * dormant sweep reads the same derivation, so the row and the reminder can never disagree about
   * who has gone quiet.
   */
  engagement: AdminBotMemberEngagement;
};

export type AdminBotMemberActivityCounts = {
  logins: number;
  /** Saves to their own profile. Admin edits of this member are somebody else's activity. */
  profile_edits: number;
  /** Evidence slots filled and papers saved, together -- both are "worked on a paper". */
  paper_updates: number;
  /** Newest of the above. Absent means nothing of theirs survives in the window. */
  last_active_at?: string;
};

/**
 * Plain-English names for the fields above, used to compose the reminder.
 *
 * Deliberately not the UI's translated labels: this text goes out over Slack to a member who has no
 * locale set on it, and the message has to be byte-identical for every recipient so it can be sent
 * once rather than composed per person.
 */
export const adminBotMandatoryProfileFieldLabels: Record<AdminBotMandatoryProfileField, string> = {
  arr_reviewer_qualified: "ARR reviewer qualification",
  arr_review_capacity: "ARR review capacity",
  name: "Name",
  calendar_email: "Calendar email",
  location: "Location",
  research_topics: "Research topics",
  correspondence_email: "Correspondence email",
  whatsapp: "WhatsApp",
  github_url: "GitHub",
  linkedin_url: "LinkedIn",
  linkedin_urn: "LinkedIn URN",
  twitter_url: "X / Twitter",
  personal_website: "Website",
  intake_form_url: "Application form response link (or mark that you cannot find it)",
  cv_url: "CV",
  one_on_one_folder_url: "Link to 1:1 Folder",
  openreview_id: "OpenReview",
  affiliation: "Main affiliation",
  hours_per_week: "Hours per week on Jinesis projects",
  joined_month: "Joined month",
};

/**
 * When a member counts as active in Slack.
 *
 * One threshold, here rather than on either side that uses it, for the same reason the mandatory
 * profile fields ended up in one list: the sweep that counts messages and the badge that reads the
 * count must agree, or a member is told they are active by one surface and inactive by the other.
 *
 * Two messages rather than one: a single message is as likely to be an emoji reaction thread or an
 * out-of-office note as it is participation. Seven days rather than a month because the question the
 * badge answers is "is this person around right now".
 */
export const adminBotSlackActivityWindowDays = 7;
export const adminBotSlackActivityThreshold = 2;

/** Active, inactive, or not yet measured. */
export type AdminBotSlackActivity = "active" | "inactive" | "unknown";

/**
 * Whether a member reads as active from what the last sweep stored.
 *
 * `unknown` is a real answer and the default: before the first sweep, and for anyone whose Slack
 * account the roster has never linked, there is no measurement. Calling those members inactive
 * would be an accusation drawn from missing data rather than from silence, so the badge shows
 * nothing at all for them.
 */
export function adminBotSlackActivityOf(member: {
  slack_user_id?: string;
  /** Messages this member sent in the last adminBotSlackActivityWindowDays, from the Slack sweep. */
  slack_messages_7d?: number;
  /** When that count was last measured. Absent means never, which reads as "unknown", not zero. */
  slack_activity_checked_at?: string;
}): AdminBotSlackActivity {
  if (!member.slack_user_id?.trim() || !member.slack_activity_checked_at?.trim()) {
    return "unknown";
  }
  const count = member.slack_messages_7d;
  if (typeof count !== "number" || !Number.isFinite(count)) {
    return "unknown";
  }
  return count >= adminBotSlackActivityThreshold ? "active" : "inactive";
}

/**
 * Member-record fields nobody but the member and an admin may read.
 *
 * `GET /lab/members` serves whole member records to every signed-in member -- the roster loads at
 * sign-in and the Control UI reads from it -- so a field on the record is readable by the whole lab
 * in devtools no matter what the UI chooses to draw. That is the right default for a roster of
 * names, topics and links. It is the wrong one for what a member discloses about their health or
 * their family, which is written for one reader.
 *
 * So these are stripped on the way out unless the caller is the member themselves or an admin.
 * The service keeps the full record for its own work; this is a boundary rule, not storage.
 */
export const adminBotConfidentialMemberFields = [
  "slack_email",
  "safe_eu_email",
  "safe_eu_forwarding_address",
  "personal_circumstances",
  // Where someone wants to move next, and when. Written for the person who can help with it, not
  // for a roster their current collaborators read: "applying for PhDs in December" is a fact about
  // a job search, and a member should not have to weigh who else sees it before answering.
  "next_position",
  // Their application. It is the most one-reader document on the record -- written for the people
  // deciding, and nobody else's to reread afterwards.
  "intake_form_url",
  "intake_form_unavailable",
  // Where a member's one-on-one notes live. Same reason: written for two people, and the roster
  // should not be the thing that tells the other 198 where to look.
  "one_on_one_folder_url",
  // Expenses a member has paid and plans to claim back, with what the PI said when allowing them.
  // Written for the PI's budget review, not for the roster: what somebody spends, and on what, is
  // between them and whoever reimburses it.
  "financial_support_needs",
] as const;

/**
 * Record fields readable by full lab members (member, admin, maintainer) and nobody else.
 *
 * A personal phone number. Most of the lab already shares one big WhatsApp group, so the number is
 * not a secret between full members, and near a deadline -- or when somebody rarely opens Slack --
 * it is how one member reaches another (Zhijing, 2026-12-15). It is still stripped for external
 * collaborators, trial members and the service principal: they are not in that group, and a CLI
 * token or devtools would otherwise publish every member's number to them.
 */
export const adminBotFullMemberOnlyFields = ["whatsapp"] as const;

/**
 * Whether an answer is written for the lab or for the member and the admins.
 *
 * Public-to-lab is the default and the reason the roster is useful: names, topics, GitHub,
 * OpenReview and the rest are how the lab finds each other. This names the exceptions, and it is
 * the same list `redactConfidentialMemberFields` enforces -- one fact, so the label a member reads
 * on the form cannot promise something the boundary does not do.
 *
 * `correspondence_email` is deliberately not private. It is the address the lab writes to, and a
 * member composing a coauthor email from their own paper reads it off the roster; making it
 * self-only would silently downgrade those to the directory address instead.
 */
export function adminBotMemberFieldVisibility(key: string): "lab" | "members" | "self" {
  if ((adminBotFullMemberOnlyFields as readonly string[]).includes(key)) {
    return "members";
  }
  return (adminBotConfidentialMemberFields as readonly string[]).includes(key) ||
    (adminBotScheduleMemberFields as readonly string[]).includes(key) ||
    (adminBotStaffOnlyMemberFields as readonly string[]).includes(key)
    ? "self"
    : "lab";
}

/**
 * The schedule half of the record: readable by the member it belongs to and by admins, nobody else.
 *
 * A schedule says when someone is on holiday, which course is eating their term, that they are
 * interning somewhere else, and -- in `availability_notes` -- whatever complication they wrote up
 * for the admins. That is planning data for the people who do the planning, not roster data for the
 * whole lab, so it travels under the same rule as `adminBotConfidentialMemberFields` rather than
 * being served to every signed-in member the way names and links are.
 *
 * Stripped only for *member* callers who are neither the member nor an admin. The service principal
 * stays entitled: it drives the availability importer and the scheduling tools, which cannot plan
 * against records they cannot read.
 */
export const adminBotScheduleMemberFields = [
  "availability",
  "time_off",
  "milestones",
  // Where a member will be for the next three weeks is planning data, like the rest of this list:
  // their own to read and edit, and visible to the admins who schedule around it.
  "trips",
  "dismissed_deadlines",
  "availability_notes",
  "availability_doc_url",
  "availability_updated_at",
] as const;

/**
 * Inferred location fine-grained enough that only the member and the admins should see it.
 *
 * `last_login_country` is deliberately not here: a country has been on every member's record,
 * visible lab-wide, since login geolocation shipped. A *city* is a different disclosure -- it says
 * which neighbourhood-sized place somebody was in last night, which nobody asked to publish -- so
 * it is held to the same audience as the schedule fields above: yourself, and the admins who
 * schedule around you.
 */
export const adminBotInferredLocationMemberFields = [
  "last_login_city",
  "last_login_region",
  "last_login_timezone",
  "last_ip_observed_at",
  "last_ip_suspected_vpn",
  "last_device_tz",
  "last_device_tz_at",
  "device_city",
  "device_region",
  "device_country",
  "device_located_at",
] as const;

/**
 * Record fields that are for the member and the admins, not for other members' sessions.
 *
 * None of these is something a member wrote for the lab to read: free-text admin `notes`, the
 * other addresses and Slack accounts a merge folded in, the facts pulled from a CV scan, when
 * somebody last signed in or used AdminBot, which machines they can reach, and the switches that
 * govern their own access. The roster is read whole and a CLI token can page through all of it,
 * so these are stripped from every other member's view. The AdminBot service keeps them: it is the
 * one doing the work these fields exist for.
 */
export const adminBotStaffOnlyMemberFields = [
  "notes",
  "alternate_emails",
  "alternate_slack_user_ids",
  "former_member_ids",
  "cv_snapshot",
  "last_login_at",
  "last_seen_at",
  // When somebody last used an API token: the terminal-side twin of `last_seen_at`.
  "last_cli_at",
  "compute_access",
  "access_overrides",
  "cli_role",
  "receives_nudges",
  "test_onboard_batch",
  // The photo moderation verdict and the reviewer opt-out are about the person, for admins.
  "profile_photo_review",
  "reviewer_exempt",
] as const;

/** What a browser said about the location permission. See `AdminBotLabMember.location_permission`. */
export const adminBotLocationPermissions = ["granted", "denied", "dismissed"] as const;
export type AdminBotLocationPermission = (typeof adminBotLocationPermissions)[number];

/**
 * Member fields that never leave the service on a member record, to anyone, the member included.
 * The browser's answer to the location prompt is for admins, who read it only through
 * `GET /member-map/coverage` (as `state` and `at`); a member is never shown that it was noted.
 * Dropped by `sendJson` itself, so no route can forget to.
 */
export const adminBotNeverServedMemberFields: ReadonlySet<string> = new Set([
  "location_permission",
  "location_permission_at",
  "membership_history",
]);

/**
 * A member record with the confidential fields removed unless the viewer is entitled to them.
 *
 * Deletes the keys rather than blanking them: an empty string is indistinguishable from a member
 * who wrote nothing, which would quietly tell every reader that this person has "nothing to
 * declare" -- itself a disclosure.
 */
export function redactConfidentialMemberFields<T extends { id?: string }>(
  member: T,
  viewer: {
    memberId?: string;
    isAdmin: boolean;
    isMemberSession?: boolean;
    /** Viewer is a member session at member/admin/maintainer level. Absent means no. */
    isFullMember?: boolean;
  },
): T {
  const entitled = viewer.isAdmin || Boolean(viewer.memberId && viewer.memberId === member.id);
  // A non-member principal (the service token) is entitled to the schedule but not to the
  // confidential disclosures, so the two sets cannot share one early return.
  if (entitled) {
    return member;
  }
  const copy = { ...member } as Record<string, unknown>;
  for (const field of [...adminBotConfidentialMemberFields, ...adminBotOwnerOnlyMemberFields]) {
    delete copy[field];
  }
  if (!(viewer.isMemberSession && viewer.isFullMember)) {
    for (const field of adminBotFullMemberOnlyFields) {
      delete copy[field];
    }
  }
  if (viewer.isMemberSession) {
    for (const field of adminBotScheduleMemberFields) {
      delete copy[field];
    }
    for (const field of adminBotInferredLocationMemberFields) {
      delete copy[field];
    }
    for (const field of adminBotStaffOnlyMemberFields) {
      delete copy[field];
    }
  }
  return copy as T;
}

/**
 * One accepted paper as it sits in a venue's search index.
 *
 * The embedding vector is stored beside the paper rather than recomputed per search: a venue is
 * thousands of papers and embedding them is the expensive half of this feature, while a member's
 * own interests are one short string embedded on demand. So the index is built rarely (an admin
 * job) and read constantly.
 */
export type AdminBotVenuePaper = {
  venue_id: string;
  paper_id: string;
  title: string;
  abstract: string;
  keywords: string[];
  /** Track as the venue words it: "ICLR 2025 Oral", "ACL 2025 Findings". */
  venue: string;
  pdf_url?: string;
  forum_url: string;
  vector: number[];
};

/** What an indexed venue looks like from outside: how much is in it, and how stale it is. */
export type AdminBotVenueIndexStatus = {
  venue_id: string;
  label: string;
  paper_count: number;
  indexed_at?: string;
  /**
   * The embedding model the vectors were built with. Recorded because a query embedded by a
   * different model is not comparable to them -- it scores as noise rather than failing loudly,
   * so the mismatch has to be visible somewhere.
   */
  embedding_model?: string;
};

/** A conference an admin has made searchable. */
export type AdminBotVenueSource = {
  /** OpenReview group id, e.g. "ICLR.cc/2025/Conference". */
  id: string;
  /** What a member sees in the picker, e.g. "ICLR 2025". */
  label: string;
};

export const adminBotMemberStatuses = [
  "active",
  "part_time",
  "on_leave",
  "alumni",
  "external",
] as const;

export type AdminBotMemberStatus = (typeof adminBotMemberStatuses)[number];

export type AdminBotMemberOnboardingStepStatus = "complete" | "current" | "remaining";

export type AdminBotMemberOnboardingLink = {
  label: string;
  url: string;
};

// One scannable point in a step. `points` nests a second level so a long instruction becomes a
// short lead line plus its details, instead of a paragraph wearing a bullet.
export type AdminBotMemberOnboardingBullet = {
  text: string;
  points?: string[];
};

export type AdminBotMemberOnboardingStep = {
  id: string;
  label: string;
  status: AdminBotMemberOnboardingStepStatus;
  // Section header the step renders under in the Control UI welcome screen (e.g. "Social media").
  category: string;
  // Short summary shown above the bullet breakdown, if any.
  detail?: string;
  // Longer instructions broken into scannable points instead of one paragraph.
  bullets?: AdminBotMemberOnboardingBullet[];
  // Clickable buttons (social pages, docs, application forms) shown below the text.
  links?: AdminBotMemberOnboardingLink[];
  required: boolean;
  // Set when the member clicks "I've read this". Acknowledgement is what completes a step: the
  // checklist is reading material, so nothing else can tell us they have actually read it.
  acknowledged_at?: string;
  /**
   * Whether this step is asked again when the member's standing changes.
   *
   * Most of the checklist is one-time fact -- follow the lab on LinkedIn, put a photo on your
   * profile, set your Drive folder up the agreed way -- and re-asking it on a promotion would train
   * people to click through the whole list without reading, which is the one thing a checklist of
   * reading material cannot survive.
   *
   * The exceptions are the steps whose content is *about* standing: what compute a person may
   * request, and what the lab expects of them week to week. Those genuinely say something different
   * to a full member than to a trial, so a change of standing is exactly when they are worth
   * reading again.
   */
  reaffirm_on_standing_change?: true;
};

/** Why the member's current checklist is open. */
export type AdminBotOnboardingCycleReason = "registration" | "status_change" | "privilege_change";

export type AdminBotMemberOnboarding = {
  steps: AdminBotMemberOnboardingStep[];
  /**
   * When the current cycle opened: at registration, or when the member's standing last changed.
   *
   * This is the clock the follow-up runs on, and it is why a cycle is a thing rather than the
   * checklist simply existing. Without it, "still not done after ten days" could only be measured
   * from the account's creation, so somebody promoted two years in would be chased on day one for a
   * checklist that opened that morning.
   */
  opened_at?: string;
  reason?: AdminBotOnboardingCycleReason;
  /** When the follow-up last chased this cycle, so the every-two-months cadence has a memory. */
  last_nudged_at?: string;
};

/**
 * How long a checklist may sit open before the member hears about it, and how often after that.
 *
 * Ten days rather than a week: a checklist that opens with a promotion lands in the middle of
 * whatever the promotion was for, and being asked about it two days later reads as the lab watching
 * a box rather than caring whether the reading happened. Two months after that, because at that
 * point what is left is the part they have decided not to do, and monthly would be nagging.
 */
export const adminBotOnboardingFirstChaseDays = 10;
export const adminBotOnboardingRepeatChaseDays = 60;

export type AdminBotProfilePhotoAssessment = {
  compliant: boolean;
  issues: string[];
  summary: string;
  checked_at: string;
  photo_url?: string;
  source: "ai" | "heuristic";
};

export type AdminBotProfilePhotoPolishVariant = {
  id: string;
  image_data_url: string;
  created_at: string;
  note?: string;
};

export type AdminBotProfilePhotoReviewState = {
  assessment?: AdminBotProfilePhotoAssessment;
  last_guideline_dm_at?: string;
  variants?: AdminBotProfilePhotoPolishVariant[];
  selected_variant_id?: string;
};
// Why a member is not on lab work for a stretch. `personal` and `other_project` were added for the
// Control UI's time-availability tab, which asks members to categorise their non-Jinesis time:
// `personal` is time off that is nobody's business but their own (distinct from `vacation`, which
// reads as a holiday), and `other_project` is real work that simply is not Jinesis work.
//
// Appending only: these values are stored on member records, so removing or renaming one silently
// invalidates existing rows.
export const adminBotTimeOffKinds = [
  "vacation",
  "internship",
  "course_load",
  "travel",
  "conference",
  "personal",
  "other_project",
  "other",
] as const;

export type AdminBotTimeOffKind = (typeof adminBotTimeOffKinds)[number];

// Longest a member-supplied free-text label may be. Long enough for "Reading week (CSC2515)",
// short enough that it cannot be used as a storage channel.
export const ADMINBOT_MAX_LABEL_LENGTH = 120;

// Longest an elevator pitch may run. Roughly a paragraph somebody reads out loud in half a minute,
// which is the only length that makes the field usable for what it is for -- an introduction, not
// a biography. The profile control counts against this same number so an over-long answer is
// refused where it is typed rather than coming back as a rejected save.
export const ADMINBOT_ELEVATOR_PITCH_MAX = 600;

// Reserved project name for hours a member has explicitly declared as spare
// capacity ("can take on something new / help others"). It is a sentinel, not a
// real project, so it never earns a categorical colour slot in the charts and
// never appears in the member's own `projects` list.
export const ADMINBOT_OPEN_PROJECT = "__open__";

// The Google account the availability importer reads planning docs as, so a member has to share
// their doc with it (Viewer is enough) or the import silently finds nothing. Must stay in step with
// the account `scripts/adminbot-drive-download.ts` downloads with; the UI shows this same value so
// the instruction can never drift from the account actually doing the reading.
//
// It names a real mailbox, so it is deployment configuration. Resolved at the use site rather than
// read at module load: this file is the contract surface every route imports, and a required env
// read here would turn a missing var into a boot failure instead of a failure on the one action
// that needs it.
export const ADMINBOT_BOT_EMAIL_ENV = "ADMINBOT_BOT_EMAIL";

export function resolveAdminBotDriveAccount(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env[ADMINBOT_BOT_EMAIL_ENV]?.trim() || undefined;
}

// One allocation of weekly hours over a date range. The same shape covers both
// horizons: a near-term entry is a one-week row with a project set, a term
// baseline is a long row with `project` omitted. Keeping them one type is what
// lets the form, the validator, and the timeline renderer stay single-path.
export type AdminBotAvailabilityRow = {
  start: string;
  end: string;
  project?: string;
  hours_per_week: number;
  note?: string;
  // Optional supporting page for the commitment — a course syllabus, a project board, a shared
  // schedule. https only; see validateExternalLink in kernel/service.ts.
  link?: string;
};

export type AdminBotTimeOffRow = {
  start: string;
  end: string;
  kind: AdminBotTimeOffKind;
  // "partial" still counts toward capacity at a reduced rate; "none" zeroes the
  // week. Callers must not infer this from `kind` — a conference can be either.
  availability: "none" | "partial";
  // How many hours a week this commitment actually takes, for a "partial" row.
  //
  // A whole-day row needs no figure: it zeroes the week by definition. A partial one was a claim
  // with no number attached — "around, but less" — which no chart could draw and no admin could
  // plan against, so a member with a twelve-hour-a-week course and a member with a standing
  // Tuesday call recorded the identical row. This is that missing number, in the same unit and
  // range as `AdminBotAvailabilityRow.hours_per_week` so the two stack.
  //
  // Omitted on a "none" row, and optional on a "partial" one: rows written before this field
  // existed have no answer, and inventing one would put hours on a chart nobody typed.
  hours_per_week?: number;
  note?: string;
  // What the member called this when `kind` is "other". The enum stays closed so the categories
  // mean the same thing lab-wide; this is the escape hatch for the one that does not fit.
  label?: string;
  link?: string;
};

/**
 * A stretch away from home: a conference, an internship, a term abroad, a month at a parent's.
 *
 * A range with a place on it, which is the one thing none of the other schedule rows carry. A
 * `time_off` row says a member is unavailable and a `trips` row says nothing about availability at
 * all -- somebody working normal hours from Berlin is fully available and six hours off the lab's
 * clock, which is exactly the case that kept producing 10am invites that land at 4pm. Logged the
 * same way a commitment is, because it is the same act: a member saying in advance what their next
 * few weeks look like.
 *
 * `timezone` is optional and derived from the city by the form. It is stored rather than re-derived
 * on read so a member who corrects the guess keeps their correction.
 */
/** What an unreimbursed expense was for: the categories the PI estimates the lab budget by. */
export const adminBotFinancialSupportCategories = ["ai_subscription", "travel", "other"] as const;
export type AdminBotFinancialSupportCategory = (typeof adminBotFinancialSupportCategories)[number];
export const ADMINBOT_MAX_FINANCIAL_SUPPORT_ROWS = 20;
export const ADMINBOT_MAX_FINANCIAL_SUPPORT_TEXT = 500;

/**
 * One expense a member has paid (or is paying) and plans to claim back, registered roughly so the
 * PI can estimate spending by category before the claims arrive. Not a reimbursement request:
 * nothing is filed or paid from this row, and the amount is the member's own estimate.
 */
export type AdminBotMemberFinancialSupportNeed = {
  category: AdminBotFinancialSupportCategory;
  /** Rough total so far, in `currency`. Absent when the member cannot put a number on it yet. */
  amount?: number;
  /** ISO 4217 code, e.g. "USD", "CAD". */
  currency?: string;
  /** What it is: "Claude Max for agent runs, Sep-Nov", "Flights to EMNLP". */
  description: string;
  /** What the PI said when allowing it, in the member's words or quoted from Slack. */
  pi_permission?: string;
};

export type AdminBotMemberTrip = {
  start: string;
  end: string;
  /** Free text, the way a member writes a place: "Berlin", "Berlin, Germany", "NeurIPS (Vancouver)". */
  city: string;
  timezone?: string;
  note?: string;
  link?: string;
};

// A single dated milestone on a member's horizon — a thesis deadline, a defence, graduation, or a
// deadline they opted to copy from the board. A date rather than a range: these are moments to plan
// back from, not stretches of time, which is what keeps them out of `availability` (hours over a
// range) and `time_off` (absence over a range).
export type AdminBotMemberMilestone = {
  // Present only for a deadline copied from the board. Personal milestones remain valid without
  // one; linked rows use it to follow accepted date revisions and prevent duplicate additions.
  deadline_id?: string;
  date: string;
  label: string;
  link?: string;
  // The wall-clock cutoff on `date`, as "HH:MM" on a 24-hour clock, and the zone that clock is
  // read in (an IANA name — "America/Toronto", not "EST"). Both optional and both meaningless
  // alone: a time with no zone is a number a reader in another country has to guess at, and a zone
  // with no time says nothing. A milestone with neither is a whole-day deadline, which is what
  // every stored row was before these fields existed.
  //
  // Kept off `date` rather than folded into an ISO instant because the date is what the timeline,
  // the countdown and the "in N days" label all sort and bucket by; an instant would make every
  // one of them re-derive a calendar day in a zone none of them knows.
  time?: string;
  timezone?: string;
};

// "HH:MM" on a 24-hour clock, which is what <input type="time"> hands back. Seconds are not
// accepted: no deadline in this system is stated to the second, and allowing them would mean two
// spellings of the same minute.
export const ADMINBOT_DEADLINE_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/u;

/**
 * Whether a string names a time zone this runtime can actually resolve.
 *
 * Asked of Intl rather than checked against a bundled list: the list a validator ships goes stale,
 * and the only zones worth storing are the ones the formatter on the other end can print.
 */
export function isAdminBotTimezone(value: string): boolean {
  try {
    // Constructing is the check -- Intl throws a RangeError on a zone it cannot resolve. The
    // formatter is read back rather than discarded so this is an expression with a use, not a
    // `new` for side effects.
    return Boolean(
      new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone,
    );
  } catch {
    return false;
  }
}

// One dated line off a CV. `kind` is what makes a change newsworthy or not: a new `position` or
// `education` entry is a career move worth announcing, an `award` is worth congratulating, and
// anything the model cannot place lands in `other` and is reported but never drafted.
export type AdminBotCvEntryKind =
  | "position"
  | "education"
  | "award"
  // A paper. `organization` carries the venue ("NeurIPS 2026", "Nature"), rather than adding a
  // field: it is the thing that identifies the work alongside its title, which is exactly what
  // `organization` does for every other kind, and cvEntryKey already keys on it.
  | "publication"
  // A talk the member gave: invited talk, keynote, seminar, panel. `organization` is the host or
  // venue ("Stanford NLP Seminar", "ICML 2026 workshop").
  | "talk"
  // Press about the member or their work: an interview, article, podcast. `organization` is the
  // outlet ("Wired", "The Gradient podcast").
  | "media"
  | "other";

export type AdminBotCvEntry = {
  kind: AdminBotCvEntryKind;
  title: string;
  organization: string;
  // Free text exactly as printed on the CV ("Sept 2025", "2024-present"). Kept verbatim because
  // it is what the newsletter quotes back, and because CVs write ranges a hundred ways.
  start?: string;
  end?: string;
  // `start` normalized to YYYY-MM, for deciding whether an entry describes something that just
  // happened. Absent whenever the model could not place the date with confidence — a missing value
  // means "unknown", never "old", so an undated entry is reported for a human rather than
  // silently dropped or silently announced.
  start_iso?: string;
  // Talks only: true when the CV marks the talk as invited (an invited talk, keynote, seminar or
  // panel the member was asked to give), false for a contributed talk or an oral presentation of
  // their own paper. Absent when the CV does not say, which the talk leaderboard counts as not
  // invited rather than guessing.
  invited?: boolean;
};

// Why an added entry is, or is not, news.
//
// A CV edit is not a career event. Someone backfilling a 2019 internship has changed their
// document, not their career, and announcing it would be wrong in a way that is obvious to every
// reader but invisible to a plain diff. The three cases are kept apart rather than collapsed into
// a boolean so the console can show what was skipped and why.
export type AdminBotCvRecency = "recent" | "backfilled" | "undated";

export type AdminBotCvSnapshot = {
  fetched_at: string;
  // Hash of the extracted CV text. A re-scan whose hash is unchanged skips the model call
  // entirely, so repeat scans over an unchanged roster cost one fetch each and nothing more.
  content_hash: string;
  // Hash of the downloaded PDF bytes. Checked before the text is even extracted: a file that is
  // byte-for-byte the one already read skips parsing and the model. Absent on older snapshots, which
  // fall back to the text hash and gain this field on their next read.
  pdf_hash?: string;
  // Which version of the extraction prompt produced `entries`. Absent on snapshots written before
  // versioning. When the prompt learns to read something new, an unchanged CV is read once more
  // despite its hash, or the new field would only ever appear on CVs their owners happen to edit.
  extractor_version?: number;
  entries: AdminBotCvEntry[];
};

// What one member's CV produced on a scan. `status` is a closed set rather than an ok/error pair
// so the console can tell "nothing changed" apart from "we could not read it" -- they look the
// same in a count but mean opposite things to whoever is chasing the roster.
// One entry that appeared on a CV, with the judgement of whether it is news.
export type AdminBotCvChange = {
  entry: AdminBotCvEntry;
  recency: AdminBotCvRecency;
};

export type AdminBotCvScanMemberResult = {
  member_id: string;
  member_name: string;
  status: "unchanged" | "changed" | "first_scan" | "skipped" | "failed";
  // Present when status is "failed" or "skipped": why this member produced nothing.
  reason?: string;
  added: AdminBotCvChange[];
  // Removals carry no recency: taking a line off a CV says nothing about when the thing happened,
  // and it is never drafted either way.
  removed: AdminBotCvEntry[];
};

/**
 * Identity of a CV entry, for diffing and for the stored-change primary key.
 *
 * Dates are deliberately excluded. CVs get retyped and reformatted constantly ("Sept 2025" becomes
 * "09/2025"), and keying on the date would report every such edit as a new job. Recency is judged
 * separately, from `start_iso`.
 *
 * One definition, here rather than beside either caller, because the differ and the store must
 * agree exactly: if they drifted, a change would be re-reported on every scan.
 */
export function cvEntryKey(entry: AdminBotCvEntry): string {
  const normalize = (value: string) => value.trim().toLocaleLowerCase().replace(/\s+/gu, " ");
  return [entry.kind, normalize(entry.title), normalize(entry.organization)].join("\0");
}

// A change, as stored. `detected_at` is when the scan noticed it, which is deliberately not the
// same as when it happened — a member who updates their CV in September for a July move is
// detected in September, and the digest window is about what the lab learned, not what occurred.
export type AdminBotCvChangeEvent = {
  member_id: string;
  member_name: string;
  detected_at: string;
  recency: AdminBotCvRecency;
  entry: AdminBotCvEntry;
};

export type AdminBotCvScanResult = {
  scanned_at: string;
  results: AdminBotCvScanMemberResult[];
  // Newsletter copy built from the newsworthy additions across every member. Empty when nothing
  // changed. Draft only -- publishing is not part of this flow.
  newsletter_draft: string;
};

export type AdminBotLabMemberInput = {
  id: string;
  name: string;
  preferred_name?: string;
  /**
   * The lab spreadsheet's "Member Type" column, verbatim ("full", "full, coauthor-major",
   * "alumni", "external-prof", ...).
   *
   * Governance-owned and imported, for the same reason the batch is: it decides who a sweep
   * addresses. Read it through adminBotIsFullMemberType rather than comparing strings.
   */
  member_type?: string;
  /**
   * Onboarding test batch, imported from the lab spreadsheet's "Test Onboard" column.
   *
   * Governance-owned: it decides who a batch sweep addresses, so it is not something a member
   * sets about themselves. See adminBotTestOnboardBatches.
   */
  test_onboard_batch?: number;
  /**
   * Whether AdminBot may send this person unsolicited mail at all. See adminBotReceivesNudges.
   *
   * Governance-owned and off unless an admin turns it on, which is the whole point: it is a list
   * the lab adds to, not a property of the record that some import can set.
   */
  receives_nudges?: boolean;
  /**
   * The member's own answer to "introduce me to lab members nearby / at events".
   *
   * Absent means the defaults in workflows/members/meetups.ts (both on: zero setup). Self-owned
   * and set from the Events tab or the profile toggle; `snoozed_until` (YYYY-MM-DD) pauses both
   * kinds through that day.
   */
  meetup_intros?: { events?: boolean; city?: boolean; snoozed_until?: string };
  /**
   * Admin-owned: never message, introduce or name this person in a meetup intro or a Say hi, and
   * never list them as nearby. Not self-editable (a member turns intros off instead).
   */
  do_not_contact?: boolean;
  /**
   * When the member last DMed AdminBot "stop" (workflows/members/slack-stop.ts). While set, no
   * intro names them and optional nudges skip them; "start", or turning an intro back on in the
   * portal, clears it. Self-owned: the member's own word, so neither an admin nor an import sets it.
   */
  slack_stop_at?: string;
  // Governance-owned: the department directory address, required to be @cs.toronto.edu for
  // everyone except external_collaborator (see validateCsEmail in kernel/service.ts).
  email?: string;
  // Self-editable and unrestricted in domain: whatever address the member actually uses for
  // Google Calendar, which is very often not their cs.toronto.edu address.
  calendar_email?: string;
  slack_user_id?: string;
  /**
   * What this member would like from the next lab merch order -- a size, an item, a quantity.
   *
   * Free text rather than a size dropdown because the orders are not uniform: one term it is
   * t-shirts, the next it is hoodies and stickers for a reading group, and a closed vocabulary
   * would have to be edited before every run. Public to the lab like the rest of the record; there
   * is nothing here worth hiding, and whoever is placing the order needs to read it.
   */
  merch_requests?: string;
  /**
   * Where the member wants to go next -- the position or move they are aiming for, when they want
   * it to happen, and what the lab can do to help. Free text: the useful answers are sentences,
   * not a job title picked off a list.
   */
  next_position?: string;
  /**
   * Free text a member may share about health or family circumstances. Confidential: see
   * adminBotConfidentialMemberFields, which strips it for every reader but the member and admins.
   */
  personal_circumstances?: string;
  /** Messages sent in the last adminBotSlackActivityWindowDays, stamped by the Slack sweep. */
  slack_messages_7d?: number;
  /** When that count was last measured. Absent means never, which reads as unknown, not zero. */
  slack_activity_checked_at?: string;
  /**
   * When the Slack roster sync first saw this member's Slack account deactivated. A flag, never a
   * removal: leaving Slack is not leaving the lab record. Cleared ("") when the account comes back.
   */
  slack_deactivated_at?: string;
  privilege_level?: AdminBotPrivilegeLevel;
  // Which kind of external collaborator this person is, which decides the access items they get.
  // Only meaningful while `privilege_level` is "external_collaborator"; governance-owned like
  // `privilege_level`, so a member self-edit can never set it.
  collaborator_subgroup?: AdminBotExternalCollaboratorSubgroup;
  /** Admin-managed CLI pilot enrollment, independent of the website privilege level. */
  cli_role?: "power_user" | "default";
  access_overrides?: AdminBotAccessGrant[];
  notes?: string;
  role?: string;
  status?: AdminBotMemberStatus;
  research_branch?: string;
  research_topics?: string[];
  /**
   * The member's own one-paragraph account of what they work on and why it matters.
   *
   * `research_topics` is a list of tags, which is what a roster filter needs and exactly what a
   * person introducing a colleague cannot use: "causal inference, NLP" says nothing about the
   * question somebody is actually chasing. This is that sentence, written by the person it is
   * about, so an introduction, a grant blurb or a conference bio quotes them rather than
   * paraphrasing three keywords.
   *
   * Public to the lab like the rest of the research group: it is written to be read by other
   * members. Capped at ADMINBOT_ELEVATOR_PITCH_MAX -- a pitch that runs past that is a bio, and
   * the field stops doing the one job it was added for.
   */
  elevator_pitch?: string;
  projects?: string[];
  hours_per_week?: number;
  // Where the member lives. The member map and the timezone suggestion are keyed on this one.
  location?: string;
  // Where the member is right now, when that is not `location` — a conference trip, a term
  // abroad, an internship. Self-editable and stored, but it was never declared here, so every
  // reader had to reach for it untyped. Audience filters on the Calendar tab read both.
  current_city?: string;
  /**
   * When AdminBot added this member to their city Slack channel.
   *
   * Set means never again, which is the entire opt-out. A member added to #group-toronto who leaves
   * has to stay left; without a stamp the next sweep would put them back every few days, which is
   * an argument with a person that a cron job always wins. Reading channel membership instead would
   * be the same bug in better clothes -- "not in the channel" is exactly what leaving looks like.
   */
  city_channel_invited_at?: string;
  /** City channels already offered, by channel name. See workflows/members/city-channels.ts. */
  city_channels_invited?: string[];
  affiliation?: string;
  timezone?: string;
  personal_website?: string;
  // OpenReview tilde id (e.g. "~Jane_Doe1"). First-class rather than buried in `notes`
  // because the reviewing-cycle automation maps OpenReview profiles back to members
  // with it, and posts assignment edges against it.
  openreview_id?: string;
  // Account links, each validated server-side against its platform's real URL shape
  // (see SOCIAL_URL_FIELDS in kernel/service.ts) so a self-edit can't stash an arbitrary
  // redirect or lookalike link behind a "GitHub" label.
  cv_url?: string;
  // The member's own copy of their intake answers. Google Forms mails each respondent an edit link
  // scoped to their single submitted response, so this is per-person and only they can produce it
  // -- the lab cannot derive it from the shared form URL, which is why it is a field they fill in
  // rather than a link the profile can render for them.
  intake_form_url?: string;
  intake_form_unavailable?: boolean;
  /** Self-reported ARR eligibility; not verified or a reviewing assignment. */
  arr_reviewer_qualified?: boolean | null;
  arr_review_capacity?: number | null;
  /**
   * Languages the member is fluent enough to annotate data in, comma-joined from the closed
   * ANNOTATION_LANGUAGE_OPTIONS list (contracts/member-profile-values.ts). Lab-visible: its point
   * is that whoever is staffing an annotation job can find the people who read the language.
   */
  annotation_languages?: string;
  /**
   * The Google Drive folder holding this member's one-on-one notes.
   *
   * A folder and never a document: the notes accumulate one file per meeting, so the stable thing
   * to store is the container. Validated as a Drive *folder* URL (see SOCIAL_URL_FIELDS in
   * kernel/service.ts) rather than any Google link, because a pasted Doc link here is the first
   * meeting's notes filed as if it were the whole series -- it looks right until the second
   * meeting, and then quietly stops being the answer to "where are my one-on-ones".
   *
   * Confidential (adminBotConfidentialMemberFields): the folder is Drive-permissioned anyway, but
   * what the roster would otherwise publish to every signed-in member is *that these notes exist
   * and where*, which is between the member and the admins keeping them.
   */
  one_on_one_folder_url?: string;
  linkedin_url?: string;
  // The numeric LinkedIn URN behind a member's profile ("ACoAAB..." or the digits form), which the
  // social automation needs to @-mention someone in a post: LinkedIn's API addresses people by URN,
  // never by the vanity URL in `linkedin_url`, and offers no way to resolve one to the other.
  // Members read theirs off https://linkedin-urn-collector.vercel.app and paste it here.
  linkedin_urn?: string;
  twitter_url?: string;
  /** Self-reported; used only for the Media Impact audience badge. */
  twitter_followers?: number;
  linkedin_followers?: number;
  github_url?: string;
  scholar_url?: string;
  acl_anthology_url?: string;
  // Never propose or assign this person as an emergency reviewer, whatever their topic
  // match. Governance-owned: it encodes a standing commitment about someone's time, so
  // it is deliberately absent from the fields a member may edit on their own profile.
  reviewer_exempt?: boolean;
  // Last location read from this person's Slack profile, stamped by the member-map
  // refresh. Kept apart from `location` so the two sources never overwrite each other:
  // `location` is what they told us when they joined, this is what Slack knows now.
  // Promoted out of the free-text `notes` column, where ui/src/ui/adminbot/data/member-notes.ts
  // encoded them as "Label: value" lines with no server-side schema. Five of that convention's
  // seven keys already had first-class fields (location, research_topics, calendar_email,
  // github_url, personal_website), so the same fact was stored in two places and whichever the
  // reader happened to consult decided the answer. These are the two that had nowhere else to go.
  joined_month?: string;
  // When they left, for alumni. Empty for everyone currently on the sheet, but it is the column the
  // roster will eventually age members out by, so it is stored rather than inferred from `status`.
  graduated_month?: string;
  /**
   * Month and day only, as `MM-DD`. Never a year.
   *
   * The lab's use for this is sending birthday wishes, which a month and a day answer completely.
   * A year would additionally publish every member's age to the whole roster as a side effect of
   * them wanting to be wished a happy birthday -- see workflows/members/birthday.ts. Filling it in
   * puts a recurring all-day event on the shared lab calendar, which is the whole point of the
   * field and is said plainly where it is typed rather than only here.
   */
  birthday?: string;
  whatsapp?: string;
  // The address the lab writes to for outreach, kept apart from `email` (the login identity) and
  // `calendar_email` (the Google account invites go to). The roster spreadsheet has one for every
  // member, and it is frequently neither of the other two.
  correspondence_email?: string;
  slack_email?: string;
  safe_eu_email?: string;
  safe_eu_forwarding_address?: string;
  /** Gmail destination only when this member opts to forward their DCS mailbox. */
  gmail_forwarding_address?: string;
  /**
   * The unix account DCS sponsors for this person, e.g. "akim".
   *
   * Stored rather than derived from the institutional address, even though it is usually its local
   * part. The sysadmin's roster is keyed on this string, and a person whose account was minted
   * under a different spelling than their mail would otherwise be reported under a name that does
   * not exist on her side.
   */
  dcs_username?: string;
  /**
   * What this record absorbed in admin merges: the retired records' ids, and the addresses and
   * Slack accounts that were theirs rather than this record's own. Written only by
   * mergeLabMembers (see absorbedIdentity).
   *
   * The daily imports read them so a merged duplicate is recognized as this person. Without them
   * the Slack roster sync and the onboarding sheet sweep re-created every merged duplicate the next
   * morning: the merge keeps one Slack id and one login email, so the other account and the sheet
   * row's address matched nobody.
   */
  former_member_ids?: string[];
  alternate_emails?: string[];
  alternate_slack_user_ids?: string[];
  /**
   * Whether this person holds a UofT affiliation, which is what makes a DCS account sponsorable.
   *
   * Its own field rather than a reading of `affiliation`: that column is free text and is empty
   * for most of the roster, and "blank" would otherwise be reported to DCS as "not at UofT",
   * which is a claim about somebody's eligibility rather than an absence of information.
   */
  at_uoft?: boolean;
  /**
   * Which clusters this person is allowed onto. See contracts/compute-access.ts.
   *
   * A list because the cell it feeds is multiple-choice, and because access accumulates: somebody
   * on the H100 also has the Slurm cluster and the Slack account under it.
   */
  compute_access?: string[];
  /**
   * Vector's own categories, which decide how their sponsor reads the row: their PhD students and
   * postdocs are counted against a different line than everybody else the lab sends over.
   */
  vector_role?: "phd" | "postdoc" | "other";
  // Kept for the rows the member-sheet import filled in; the profile page no longer offers it.
  // One named column per platform only ever covered the platforms someone thought of, so what the
  // page asks for now is `other_socials` below.
  lesswrong_url?: string;
  // Anywhere else the member posts, as free text: several links and the labels saying what they
  // are. Deliberately unvalidated as a URL -- it is a paragraph, not an address.
  other_socials?: string;
  // Profile photo, normally the member's Slack avatar carried over by the directory sync. Stored
  // as a URL rather than bytes: Slack already hosts and resizes it, and copying it would leave the
  // roster serving a stale face after someone changes theirs.
  avatar_url?: string;
  // Every channel the member is in, by name, as the directory sync last observed. Only what the
  // bot can see -- a private channel it is not in is invisible to it -- so absence is not proof.
  slack_channels?: string[];
  slack_location?: string;
  slack_location_updated_at?: string;
  profile_photo_review?: AdminBotProfilePhotoReviewState;
  // Coarse (country-level) location derived from the IP address of this person's most recent
  // successful login, via IP geolocation (see ip-geolocation.ts). Distinct from `location` and
  // `slack_location`, which are both self-reported: this one is inferred, so it is never taken
  // as an input and never overwrites either — it is only ever set by the login path itself.
  last_login_at?: string;
  last_login_country?: string;
  last_login_continent?: string;
  /**
   * City-level location of the most recent sign-in, and the timezone the provider reports for it.
   *
   * Finer-grained than `last_login_country`, and carried for one reason: scheduling. A member who
   * flew somewhere last night has a correct clock here days before they get round to editing their
   * profile, and a country is not a timezone. Inferred like the two fields above and under the same
   * rule -- never written to `location`, `current_city` or `timezone`, which are the member's own.
   *
   * Read only alongside `last_login_at`: a city is a statement about where someone was at that
   * moment, and a month-old one says nothing about today. See ADMINBOT_LOGIN_CITY_FRESH_DAYS.
   */
  last_login_city?: string;
  /**
   * The subdivision `last_login_city` is in ("Ontario", "England"), only ever written with it, so
   * "London, Ontario" and "London, England" place differently. Same audience as the city.
   */
  last_login_region?: string;
  last_login_timezone?: string;
  /**
   * How the member wants to appear on the lab map, set by them in Profile. "auto" (the default when
   * absent) places them at the city of a recent sign-in, else what they stated; "stated" uses only
   * what they wrote (`current_city`, `location`, Slack); "hidden" leaves them off the map.
   */
  map_visibility?: "auto" | "stated" | "hidden";
  /**
   * When the member last answered the "you seem to have moved" question, either way.
   *
   * Stamped on a confirmation *and* on a dismissal, because both are answers: someone who signs in
   * from a conference for a week should be able to say "no, still Toronto" and not be asked again
   * for that trip. A later move to a different country starts a new divergence and asks again.
   */
  location_prompt_answered_at?: string;
  /** The country the member was asked about when they last answered, so a new country re-asks. */
  location_prompt_answered_country?: string;
  /**
   * Answers to the retired "Where are you based right now?" check-in. Nothing asks it any more --
   * location is automatic -- but answers already given stay readable until they age out.
   *
   * `location_checkin_at` is when the member last *answered* it, and `location_checkin_city` the
   * answer as they gave it (also written to `current_city`). The map reads the pair as its second
   * source, behind only a fresh sign-in city. A snooze and a decline are stamped separately so each
   * keeps its own clock: a snooze ends, a decline stands until the member changes their mind.
   * Never self-editable, and nothing writes them now.
   */
  location_checkin_at?: string;
  location_checkin_city?: string;
  location_checkin_snoozed_until?: string;
  location_checkin_declined_at?: string;
  /**
   * The IANA zone Slack reports for the member (`users.info` `tz`), and when the sync last saw it.
   *
   * Kept apart from `timezone` even though the Slack sync also writes that one: `timezone` can be
   * typed by the member, and the timezone cross-check needs the zone the member's *device* reports,
   * dated, to compare a placed city against. Written by the Slack directory sync only.
   */
  slack_tz?: string;
  slack_tz_observed_at?: string;
  /**
   * When the account's IP was last geolocated, and whether that reading looked like a VPN.
   *
   * Written by the daily observation on any authenticated request (auth.ts `noteAccountUse`) and by
   * the sign-in itself, at most once per member per UTC day for an unchanged address. A trusted
   * reading also rewrites the `last_login_*` place fields above; a reading whose city keeps a clock
   * more than two hours from the member's device (or Slack) zone writes only these two, so a VPN
   * exit city never reaches anything that places the member. The map dates the IP city by this
   * stamp ("IP today"), not by `last_login_at`, which only moves when somebody signs in.
   */
  last_ip_observed_at?: string;
  last_ip_suspected_vpn?: boolean;
  /**
   * The IANA zone the member's browser reported (`Intl.DateTimeFormat().resolvedOptions().timeZone`),
   * and when. A setting on the device in front of them, so it does not move when a VPN does --
   * which is what lets it vouch for, or veto, an IP city. Only a zone name: no coordinates, no
   * permission prompt. Written by the daily observation only, never self-editable.
   */
  last_device_tz?: string;
  last_device_tz_at?: string;
  /**
   * The city the member's own browser last put them in, from the passive "Use my precise location"
   * control or its silent refresh (which runs only where that permission is already granted). The
   * position is reduced to the nearest GeoNames city on the server and discarded there: no
   * coordinate is ever stored, logged or audited. `device_country` is ISO alpha-2. Written by
   * `POST /profile/device-location` only, never self-editable, and only for members whose map
   * visibility is "auto".
   */
  device_city?: string;
  device_region?: string;
  device_country?: string;
  device_located_at?: string;
  /**
   * What the member's browser last said about the location permission, and when: "granted",
   * "denied" (blocked for the site) or "dismissed" (the prompt was closed or ignored without an
   * answer). Reported by the page through `POST /profile/location-permission`, only when it
   * changes; never self-editable. Absent means the browser has not been asked since this shipped.
   * Admin-only and never on a served record: see `adminBotNeverServedMemberFields`.
   */
  location_permission?: AdminBotLocationPermission;
  location_permission_at?: string;
  /**
   * The last UTC day this member used AdminBot with their own session (any authenticated request;
   * never an admin "view as"). Stamped at most once a day by auth.ts `noteAccountUse`, whatever the
   * member's map visibility, so the admin coverage panel can say when a stale entry was last here.
   */
  last_seen_at?: string;
  /**
   * The last time this member used AdminBot through one of their own API tokens (the CLI, a
   * script). Stamped by api-tokens.ts `noteUse`, at most every ten minutes, so somebody who lives
   * in the terminal and never opens the web app still reads as present to the dormant sweep.
   * System-stamped; never self-editable.
   */
  last_cli_at?: string;
  availability?: AdminBotAvailabilityRow[];
  time_off?: AdminBotTimeOffRow[];
  // Dated milestones the member is planning back from. Self-editable like the two lists above.
  milestones?: AdminBotMemberMilestone[];
  // Where the member is when that is not home, over a range. Self-editable like the lists above,
  // and read by anything that needs a member's local time on a given date.
  trips?: AdminBotMemberTrip[];
  /**
   * Expenses the member has not been reimbursed for yet but plans to claim (AI agent and
   * subscription bills, travel, other). Self-editable; confidential on read
   * (adminBotConfidentialMemberFields). See AdminBotMemberFinancialSupportNeed.
   */
  financial_support_needs?: AdminBotMemberFinancialSupportNeed[];
  /**
   * Conference deadlines from the bundled snapshot that this member has taken off their own panel.
   *
   * By venue name rather than id: the snapshot is regenerated from OpenReview, and an id that
   * shifted between regenerations would quietly resurrect a row somebody dismissed. The name is
   * also what an added venue is stored as on `milestones`, so one identity covers both directions.
   *
   * A dismissal is per member and hides nothing for anyone else -- the lab's deadline board is
   * unaffected. Re-adding the venue from the picker brings it back as the member's own row.
   */
  dismissed_deadlines?: string[];
  // The complication the three lists above cannot express: a custody arrangement, a visa date that
  // may move, a medical treatment that makes some weeks unpredictable. Written for the admins who
  // plan around it -- see adminBotScheduleMemberFields, which keeps it off every other member's
  // copy of the roster -- and self-editable, because the member is the one it happens to.
  availability_notes?: string;
  // Link to the member's own planning doc in Drive, which the availability importer reads to
  // prefill the rows above. Member-owned and self-editable: whatever the importer gets wrong, the
  // member fixes in the same panel.
  availability_doc_url?: string;
  // Career facts from the last successful CV scan, kept so the next scan has something to diff
  // against. Deliberately holds the extracted *facts* and a hash, never the CV text: the roster is
  // read whole on every members/capacity load, and a stored CV body would bloat all of them.
  cv_snapshot?: AdminBotCvSnapshot;
  // Stamped server-side on every write that touches availability/time_off, so
  // the UI can show staleness without diffing payloads.
  availability_updated_at?: string;
};

/**
 * Who last put a value in a field.
 *
 * The roster is written by three different hands and until now the record could not tell them
 * apart: a member filling in their own profile, an admin correcting it for them, and the
 * spreadsheet importer merging in a column. `updated_at` said only that *something* wrote, so
 * "has this person actually engaged with their profile, or did I type it all in for them" had no
 * answer -- which is the question the adoption rate exists to ask.
 *
 * `member` is the only one of the three that counts as adoption. `admin` is a correction made on
 * somebody's behalf and `import` is the spreadsheet; both mean the field is filled and neither
 * means the member has been here.
 */
export type AdminBotFieldSource = "member" | "admin" | "import";

export type AdminBotFieldProvenance = {
  source: AdminBotFieldSource;
  /** When this source last *changed* the value. Unchanged rewrites do not re-stamp. */
  at: string;
  /** The member id or script name behind it, when there is one. Free text: a cron has no member id. */
  actor?: string;
};

export type AdminBotLabMember = Omit<AdminBotLabMemberInput, "privilege_level"> & {
  privilege_level: AdminBotPrivilegeLevel;
  access: AdminBotAccessGrant[];
  onboarding?: AdminBotMemberOnboarding;
  /**
   * Per-field: who last changed it and when. Keyed by field name.
   *
   * Derived state, never an input -- it is stamped by the service on every write from the source
   * the route authenticated, so a client cannot claim a member filled in a field they did not.
   * Sparse: a field nobody has written since this was introduced simply has no entry, which reads
   * as "unknown provenance", not as "imported".
   */
  field_provenance?: Record<string, AdminBotFieldProvenance>;
  /** @internal Prior membership periods, archived by the service when an alumnus returns. */
  membership_history?: Array<{
    joined_month?: string;
    graduated_month?: string;
    resumed_month: string;
  }>;
  created_at: string;
  updated_at: string;
};

export type AdminBotSettingsInput = {
  paper_escalation_business_days?: number;
  // How many months back a CV entry's start date may sit and still count as news. Configurable
  // because the right answer depends on how often a lab's members actually refresh their CVs:
  // too tight and a real move lands as backfilled, too wide and "recently" stops meaning it.
  cv_recency_window_months?: number;
  head_professor_member_id?: string;
  // Contact number the onboarding "what to expect" note hands to direct mentees. Governance
  // config rather than a repo constant: it is a real phone number, so it never belongs in the
  // source tree, and /settings is admin-gated on read as well as write.
  head_professor_whatsapp?: string;
  /**
   * The city a standing local event's guest list is drawn from ("Zurich"), and the zone that city
   * sits in ("Europe/Zurich").
   *
   * Setting the city is load-bearing beyond this sweep: it is what opts the lab into stamping
   * every member's sign-in with the place the IP resolved to. Until it is set, only the head
   * professor's sign-ins carry a place (workflows/members/travel-history.ts explains why), and the
   * audience sweep has no IP signal to read for anybody else. Clearing it stops the collection.
   */
  location_audience_city?: string;
  location_audience_zone?: string;
  /** The event whose guest list the weekly sweep reconciles. */
  location_audience_event_id?: string;
  /**
   * Where AdminBot's admin-facing notices land: the lab manager, not the head professor.
   *
   * Separate from `head_professor_member_id` because the two answer different questions. The head
   * professor is who an unanswered nudge escalates *towards*; the lab manager is who does the
   * resulting work. Routing the second to the first is how the professor ended up being DMed about
   * every finishing month in the lab, which is administration rather than escalation.
   *
   * Absent falls back to the Slack-linked admins, minus the head professor.
   */
  lab_manager_member_id?: string;
  applicant_sheet_id?: string;
  /**
   * Where a finished reimbursement package is mailed, per funder.
   *
   * Settings rather than constants because these are people: a secretariat changes hands and a
   * hardcoded address in a release is a claim that silently goes nowhere. Unset means the submit
   * step refuses rather than guessing -- the same fail-closed rule the ruleset check follows, and
   * for the same reason: a reimbursement sent to the wrong office is worse than one not sent.
   */
  reimbursement_dcs_email?: string;
  reimbursement_mpi_email?: string;
  /**
   * The partner desks each recurring roster and paper report is mailed to.
   *
   * Settings rather than constants for the reason the reimbursement addresses above already give:
   * these are people, a desk changes hands, and an address compiled into a release is a claim that
   * silently goes nowhere. Unset means the pass refuses to send rather than guessing -- the same
   * fail-closed rule, and a stronger case for it here, because every one of these recipients is
   * outside the lab and a misdirected roster carries other people's names and emails.
   */
  /** DCS: the weekly server-access roster, and the ping when an account needs creating. */
  dcs_server_access_email?: string;
  /** Vector: the weekly sponsor roster. */
  vector_roster_email?: string;
  /** Where the submissions snapshot goes once a conference deadline passes. */
  papers_submission_report_email?: string;
  /**
   * MPI, on an acceptance. Two addresses on one mail rather than two mails, because the desk is
   * one desk -- the pair read the same queue and a second copy is a second thing to reconcile.
   */
  papers_acceptance_mpi_emails?: string[];
  /**
   * Copied on every letter-deadline reminder to the head professor, e.g. the inbox she keeps for
   * letter requests. Settings rather than a constant for the same reason as the desks above.
   */
  rec_letter_reminder_cc_emails?: string[];
  /**
   * The other three partners, on an acceptance, one mail each.
   *
   * Separate fields rather than a list, so that a missing SRI address cannot silently shorten the
   * DCS mail's recipient list -- each desk is either configured or it is not, and the pass reports
   * which.
   */
  papers_acceptance_dcs_email?: string;
  papers_acceptance_vector_email?: string;
  papers_acceptance_sri_email?: string;
  /**
   * When the weekly group meeting is, for the reminders that are aimed at it.
   *
   * Settings rather than a constant: the meeting moves, and a nudge that fires against a
   * hard-coded Monday morning would keep firing after it moved. Weekday is 0 Sunday..6 Saturday.
   */
  group_meeting_weekday?: number;
  group_meeting_time?: string;
  group_meeting_timezone?: string;
  applicant_last_reviewed_at?: string;
  /**
   * Recorded meetings shorter than this are filed but not listed. A test call, a two-minute room
   * check and a meeting somebody rejoined by accident all produce a cloud recording, and a tab
   * three-quarters full of them is a tab nobody reads. Zero shows everything.
   */
  meeting_minimum_minutes?: number;
  /** See AdminBotSettings.venue_sources. */
  venue_sources?: AdminBotVenueSource[];
  /** See AdminBotSettings.engagement_policy. `{}` goes back to the shipped defaults. */
  engagement_policy?: AdminBotEngagementPolicyOverrides;
  /** See AdminBotSettings.activeness_enabled. */
  activeness_enabled?: boolean;
  /** See AdminBotSettings.one_on_one_folder_check_enabled. */
  one_on_one_folder_check_enabled?: boolean;
  /** See AdminBotSettings.activeness_exempt_member_ids. `[]` clears the list. */
  activeness_exempt_member_ids?: string[];
  /** See AdminBotSettings.public_channel_inactivity_enabled. */
  public_channel_inactivity_enabled?: boolean;
  /** See AdminBotSettings.public_channel_inactivity_days. */
  public_channel_inactivity_days?: number;
  /** See AdminBotSettings.public_channel_inactivity_exempt_channels. `[]` clears the list. */
  public_channel_inactivity_exempt_channels?: string[];
  /** See AdminBotSettings.ra_list_intake_enabled. */
  ra_list_intake_enabled?: boolean;
  /** See AdminBotSettings.ra_list_comment_replies_enabled. */
  ra_list_comment_replies_enabled?: boolean;
  /** See AdminBotSettings.ra_list_resolve_comments. */
  ra_list_resolve_comments?: boolean;
};

/** One member's practice-mode switch. */
export type AdminBotPracticeAccount = {
  enabled: boolean;
  /** Whether the member may switch practice off (and on) themselves. Admins can always. */
  allow_self_toggle: boolean;
  updated_at: string;
  updated_by: string;
};

export type AdminBotSettings = {
  maintenance_notice?: MaintenanceNotice;
  paper_escalation_business_days: number;
  cv_recency_window_months: number;
  head_professor_member_id?: string;
  /**
   * Read-only: the members the host names in ADMINBOT_PI_APPROVER_IDS, who approve publication and
   * mark paper feedback reviewed alongside the head professor. GET /settings reports it; PUT
   * ignores it, since an admin who could edit the list could add themselves.
   */
  pi_approver_member_ids?: string[];
  head_professor_whatsapp?: string;
  /**
   * The city a standing local event's guest list is drawn from ("Zurich"), and the zone that city
   * sits in ("Europe/Zurich").
   *
   * Setting the city is load-bearing beyond this sweep: it is what opts the lab into stamping
   * every member's sign-in with the place the IP resolved to. Until it is set, only the head
   * professor's sign-ins carry a place (workflows/members/travel-history.ts explains why), and the
   * audience sweep has no IP signal to read for anybody else. Clearing it stops the collection.
   */
  location_audience_city?: string;
  location_audience_zone?: string;
  /** The event whose guest list the weekly sweep reconciles. */
  location_audience_event_id?: string;
  /**
   * Where AdminBot's admin-facing notices land: the lab manager, not the head professor.
   *
   * Separate from `head_professor_member_id` because the two answer different questions. The head
   * professor is who an unanswered nudge escalates *towards*; the lab manager is who does the
   * resulting work. Routing the second to the first is how the professor ended up being DMed about
   * every finishing month in the lab, which is administration rather than escalation.
   *
   * Absent falls back to the Slack-linked admins, minus the head professor.
   */
  lab_manager_member_id?: string;
  applicant_sheet_id?: string;
  /**
   * Where a finished reimbursement package is mailed, per funder.
   *
   * Settings rather than constants because these are people: a secretariat changes hands and a
   * hardcoded address in a release is a claim that silently goes nowhere. Unset means the submit
   * step refuses rather than guessing -- the same fail-closed rule the ruleset check follows, and
   * for the same reason: a reimbursement sent to the wrong office is worse than one not sent.
   */
  reimbursement_dcs_email?: string;
  reimbursement_mpi_email?: string;
  /**
   * Members in practice mode, by member id (kernel/practice-mode.ts). Written only through the
   * practice routes, never through PUT /settings, which keeps whatever is stored here.
   */
  practice_accounts?: Record<string, AdminBotPracticeAccount>;
  /**
   * The partner desks each recurring roster and paper report is mailed to.
   *
   * Settings rather than constants for the reason the reimbursement addresses above already give:
   * these are people, a desk changes hands, and an address compiled into a release is a claim that
   * silently goes nowhere. Unset means the pass refuses to send rather than guessing -- the same
   * fail-closed rule, and a stronger case for it here, because every one of these recipients is
   * outside the lab and a misdirected roster carries other people's names and emails.
   */
  /** DCS: the weekly server-access roster, and the ping when an account needs creating. */
  dcs_server_access_email?: string;
  /** Vector: the weekly sponsor roster. */
  vector_roster_email?: string;
  /** Where the submissions snapshot goes once a conference deadline passes. */
  papers_submission_report_email?: string;
  /**
   * MPI, on an acceptance. Two addresses on one mail rather than two mails, because the desk is
   * one desk -- the pair read the same queue and a second copy is a second thing to reconcile.
   */
  papers_acceptance_mpi_emails?: string[];
  /**
   * Copied on every letter-deadline reminder to the head professor, e.g. the inbox she keeps for
   * letter requests. Settings rather than a constant for the same reason as the desks above.
   */
  rec_letter_reminder_cc_emails?: string[];
  /**
   * The other three partners, on an acceptance, one mail each.
   *
   * Separate fields rather than a list, so that a missing SRI address cannot silently shorten the
   * DCS mail's recipient list -- each desk is either configured or it is not, and the pass reports
   * which.
   */
  papers_acceptance_dcs_email?: string;
  papers_acceptance_vector_email?: string;
  papers_acceptance_sri_email?: string;
  /** See the note on AdminBotSettingsInput. Defaults live in contracts/group-meeting.ts. */
  group_meeting_weekday?: number;
  group_meeting_time?: string;
  group_meeting_timezone?: string;
  applicant_last_reviewed_at?: string;
  /** See the note on AdminBotSettingsInput. Optional so a settings row written before meetings existed still parses. */
  meeting_minimum_minutes?: number;
  /**
   * Conferences members can search for relevant papers, newest first as an admin orders them.
   *
   * Admin-owned rather than free entry: each venue is a few thousand papers to fetch and embed,
   * so an arbitrary id typed by a member would be a multi-minute job triggered by a typo.
   */
  venue_sources?: AdminBotVenueSource[];
  /**
   * The lab's changes to the per-group reminder policy, laid field by field over
   * `adminBotDefaultEngagementPolicy` (contracts/engagement.ts). Only the differences are stored, so
   * a default that improves in a later release reaches every group nobody has customized.
   */
  engagement_policy?: AdminBotEngagementPolicyOverrides;
  /**
   * The lab-wide switch for the activeness sweep (workflows/members/activeness.ts). The sweep acts
   * live only when this is `true` AND the cron job has ADMINBOT_ACTIVENESS_ENFORCE=1; absent or
   * `false` leaves it a preview, so a settings row that predates the field cannot turn it on.
   */
  activeness_enabled?: boolean;
  /**
   * The lab-wide switch for the 1:1 folder check (kernel/service.one-on-one-folders.ts). Only
   * `true` lets it rename folders and nudge members; absent or `false` leaves every run a preview,
   * so a lab has to opt in before AdminBot touches anyone's confidential folder.
   */
  one_on_one_folder_check_enabled?: boolean;
  /**
   * Members the activeness sweep never warns or pauses, by member id. Beats every other rule: an
   * exempt member who is already paused is let back in on the next run. Admins are exempt by
   * privilege already, but may be listed too (so removing admin rights later does not expose them).
   */
  activeness_exempt_member_ids?: string[];
  /**
   * The switch for removing quiet members from public channels
   * (workflows/members/public-channel-inactivity.ts). Live only when this is `true` AND the cron
   * job has ADMINBOT_PUBLIC_CHANNEL_INACTIVITY_ENFORCE=1; anything else is a preview that proposes
   * nothing, so a settings row that predates the field cannot turn it on.
   */
  public_channel_inactivity_enabled?: boolean;
  /** Days without a message before a member is removed from a public channel. Default 35. */
  public_channel_inactivity_days?: number;
  /** Public channels (names or ids) the inactivity sweep never touches. */
  public_channel_inactivity_exempt_channels?: string[];
  /**
   * The switch for onboarding and offboarding from the RA List (`applicant_sheet_id`) and the CLI
   * (api/routes/ra-list-intake.ts). Off, absent included, refuses every filing route; a proposal
   * filed while it was on still runs when approved, since an admin read and approved that one.
   */
  ra_list_intake_enabled?: boolean;
  /**
   * Whether AdminBot answers the RA List comment a request came from with "done" or "failed: why"
   * once the approved proposal has run. Off leaves the comment alone.
   */
  ra_list_comment_replies_enabled?: boolean;
  /** Whether a "done" reply also resolves the comment thread. A failure never resolves it. */
  ra_list_resolve_comments?: boolean;
  updated_at: string;
};

export const adminBotPaperSteps = [
  "brainstorming_docs",
  "overleaf_writing",
  "submission",
  "google_drive_pdf",
  "arxiv_polish",
  "social_posts",
  "slide_making",
  "poster_making",
] as const;

export type AdminBotPaperStep = (typeof adminBotPaperSteps)[number];

export type AdminBotPaperProgressUpdate = { current_step: AdminBotPaperStep };

export type AdminBotPaperArtifactLinks = {
  /** Human confirmation that the paper has been presented; blank reopens it. */
  completed_at?: string;
  /** Publication track is independent of presentation_type; blank explicitly clears it. */
  publication_track?: string;
  conference?: string;
  topic?: string;
  /** One sentence for the institute newsletters that ask for one. Blank clears it. */
  outreach_summary?: string;
  brainstorming_doc_url?: string;
  overleaf_view_url?: string;
  overleaf_edit_url?: string;
  /**
   * Overleaf's link-sharing URL, which is a credential rather than an address.
   *
   * Separate from `overleaf_edit_url` because the two are not interchangeable despite both
   * granting write access. That one holds a project id, which is inert on its own and is what
   * PaperMentor is addressed with; this one holds a token that works for anyone who has it. A
   * single field would have made "can PaperMentor review this" unanswerable from the value.
   */
  overleaf_share_url?: string;
  submission_url?: string;
  google_drive_pdf_url?: string;
  arxiv_url?: string;
  github_url?: string;
  twitter_draft_url?: string;
  linkedin_draft_url?: string;
  google_slides_url?: string;
  poster_url?: string;
};

export type AdminBotPaperReminderState = {
  status?: "idle" | "waiting_on_authors" | "blocked" | "complete";
  requested_step_at?: string;
  last_author_dm_at?: string;
  last_author_reply_at?: string;
  next_nudge_at?: string;
  escalation_after_business_days?: number;
  head_professor_member_id?: string;
};

/**
 * What the venue said. `pending` is the normal state; a `reject` prunes every branch downstream of
 * the decision, and the paper comes back as a new attempt at another venue rather than as a new
 * record -- keeping the history of a paper on the paper.
 */
export const adminBotPaperVenueDecisions = ["pending", "accept", "reject"] as const;

export type AdminBotPaperVenueDecision = (typeof adminBotPaperVenueDecisions)[number];

/** How the paper appears at the venue. Ordered least to most prominent. */
export const adminBotPaperPresentationTypes = [
  "poster",
  "findings",
  "main",
  "spotlight",
  "oral",
  "award",
] as const;

export type AdminBotPaperPresentationType = (typeof adminBotPaperPresentationTypes)[number];

/**
 * One author, and who they are.
 *
 * Three states, and the distinction matters:
 *   - `member_id` set: a lab member. The paper appears on their My Projects page, and every sweep
 *     that walks the roster can reach them.
 *   - `email` set: an external coauthor. They appear in this list, on the paper card, and nowhere
 *     else in AdminBot -- no roster row, no account, no nudges, nothing addressed to them. The
 *     address is recorded so the lab knows who the person on the paper actually is.
 *   - neither: a name nobody has linked yet. Legacy rows and imports start here; the card offers
 *     to resolve them.
 *
 * Never both. A member's address belongs on their roster row, and carrying a second copy here
 * would be a second place for it to go stale.
 */
export type AdminBotPaperAuthorLink = {
  /** The printed spelling, exactly as the paper prints it. Marks and all. */
  name: string;
  member_id?: string;
  email?: string;
  /**
   * The X handle to tag this author with, stored bare and lowercase-insensitive ("alice_ai").
   *
   * Only ever set on an author who is not on the roster, for the same reason `email` is: a lab
   * member's handle is `twitter_url` on their profile, and a second copy here would be a second
   * thing to keep in step. It exists because the announcement wants to tag everyone on the paper,
   * and before this an external coauthor could only ever land in the payload's `missing` list --
   * the lab knew their address and their name and still had nothing to @ them by.
   */
  twitter?: string;
  linkedin_url?: string;
  github_url?: string;
  bluesky_url?: string;
};

export type AdminBotExternalAuthorInput = {
  name: string;
  email: string;
  twitter?: string;
  linkedin_url?: string;
  github_url?: string;
  bluesky_url?: string;
};

/**
 * An X handle as it will be stored, or null when the text cannot be one.
 *
 * Accepts what people actually paste: a bare handle, an @-prefixed one, or the profile URL off
 * their address bar. Returns the handle without the "@", so a renderer adds the sigil once rather
 * than every caller guessing whether the stored value already carries it.
 *
 * Both patterns are anchored. An unanchored profile pattern lets the optional host group simply
 * not participate, and the handle group then matches the first word it finds -- turning
 * "https://x.com/alice_ai" into "https". X's own rule is the length and character class: 1-15 of
 * letters, digits and underscore.
 */
export function adminBotNormalizeXHandle(raw: string | undefined): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return null;
  }
  const fromUrl =
    /^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/(?:#!\/)?@?([A-Za-z0-9_]{1,15})\/?$/u.exec(
      trimmed,
    );
  if (fromUrl?.[1]) {
    return fromUrl[1];
  }
  const bare = /^@?([A-Za-z0-9_]{1,15})$/u.exec(trimmed);
  return bare?.[1] ?? null;
}

/** Slack's own rule, which is why the alias is stored in this shape rather than converted later. */
export const adminBotPaperAliasMaxLength = 24;

/**
 * The alias as it will be stored, or null when the text cannot be one.
 *
 * Lowercased and hyphen-joined because `proj-<alias>` has to be a legal Slack channel name the
 * moment it is read off the record. Refusing here rather than silently rewriting is deliberate for
 * the one case that matters: "CAIS" becomes "cais", which is the same name; "C.A.I.S. v2" becoming
 * "c-a-i-s-v2" is not, and an author who typed the second should be told rather than discover what
 * the lab called their channel afterwards.
 */
export function adminBotNormalizePaperAlias(raw: string | undefined): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.toLowerCase().replace(/\s+/gu, "-");
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(normalized)) {
    return null;
  }
  return normalized.length <= adminBotPaperAliasMaxLength ? normalized : null;
}

/** The Slack channel a project's alias names. One function, so nothing spells it by hand. */
export function adminBotProjectChannelName(alias: string): string {
  return `proj-${alias}`;
}

/** What the OpenReview sync applied to a paper; see `openreview_sync` on the record. */
export type AdminBotPaperOpenReviewSync = {
  /** Submission, status, venue, track and presentation, joined: changes when OpenReview does. */
  fingerprint: string;
  status: "accepted" | "under_review" | "rejected" | "desk_rejected" | "withdrawn";
  /** "notifications" only on records synced before the PI's e-mails stopped being a source. */
  source: "author_results" | "notifications" | "citation_checks";
  venue: string;
  submission_id?: string;
  observed_at?: string;
  reference?: string;
  /**
   * The camera-ready due date the submission's own OpenReview forum shows (its earliest
   * camera-ready author task), as an ISO instant. Kept so a venue the deadline dataset does not
   * track still has a camera-ready date; see workflows/papers/camera-ready-deadlines.ts. Not part
   * of `fingerprint`: a venue moving the date is not a new decision.
   */
  camera_ready_due?: string;
  applied_at: string;
};

export type AdminBotPaperRecordInput = {
  id: string;
  title: string;
  /**
   * The author list, in the order the paper prints it. Free text, because it is how the *paper*
   * spells the names -- which is not always how the roster does, and is the thing a reader
   * recognises. Order is load-bearing: the PaperFlow stage nudges walk it to find the first full
   * member (workflows/papers/paperflow-stages.ts).
   */
  authors: string[];
  /**
   * The same author list, with each entry linked to whoever it names.
   *
   * `authors` above is how the *paper* spells the names, and matching it back to the roster is
   * guesswork: a co-first author signs "Joeun Yook*", a BibTeX paste says "Yook, Joeun", an accent
   * is dropped, two people share a surname. That guess decided whose My Projects page a paper
   * appeared on, so a paper filed by one coauthor was invisible to the rest until somebody
   * happened to spell a name the way the roster did.
   *
   * This is the answer recorded rather than inferred: one entry per author, in print order, each
   * carrying the printed spelling plus either a roster id (a lab member) or an email (somebody who
   * is not on the roster and is not being added to it).
   *
   * `authors` is regenerated from this list on write, so the two cannot disagree -- and a caller
   * that only knows the names (the admin form, an agent tool, an import) may still write `authors`
   * alone, in which case the service resolves what it unambiguously can and leaves the rest as
   * unlinked entries.
   */
  author_links?: AdminBotPaperAuthorLink[];
  /**
   * The short name the lab calls this project: "CAIS" for Causal AI Scientist.
   *
   * Distinct from `id`, which is slugged from the title and is consequently long, ugly and tied to
   * a title that changes ("a-causal-framework-to-quantify-the-robustness-of..."). The alias is
   * chosen by a person, stays put, and is what the project is called out loud.
   *
   * Stored lowercase and channel-safe because its first real use is naming the project's Slack
   * channel `proj-<alias>`: Slack refuses uppercase, spaces and most punctuation, and a name that
   * has to be transformed at the point of creation is a name nobody can predict from the record.
   * Validated on write (adminBotNormalizePaperAlias) rather than at the point of use, so the
   * channel name is knowable the moment the project exists.
   */
  alias?: string;
  /**
   * When work on the project actually started, as YYYY-MM-DD.
   *
   * Asked at creation rather than inferred from the record's own timestamps: a paper is routinely
   * filed here weeks after the work began, and "when did this start" is a question about the
   * project, not about when somebody got round to typing it in.
   */
  started_on?: string;
  /**
   * People asked to read and comment on the draft, as names. Distinct from `authors`: a feedback
   * giver has not signed the paper and may never appear on it, and distinct from the social
   * coauthor-consent rows, which are about a post rather than the draft. Kept because "who have
   * we actually shown this to" is a question the card could not answer at all before.
   */
  feedback_givers?: string[];
  /**
   * What each author actually does on this paper, in prose.
   *
   * Free text and deliberately not a per-author map: contributions do not divide cleanly by name
   * ("Ada and Rahul ran the experiments; Zhijing advised throughout"), the CRediT-style taxonomies
   * that try are filled in badly or not at all, and the thing a reader wants at submission time is
   * a paragraph they can paste into the contributions statement. One field, one paragraph.
   *
   * Distinct from `notes`, which is the paper's own scratchpad. This is about people.
   */
  author_roles?: string;
  current_step: AdminBotPaperStep;
  // Who the nudges go to by default. Free-text `authors` cannot answer this: it is how the paper
  // spells the names, not who on the roster owes the work.
  first_author_member_id?: string;
  // The venue as a plain string ("ICLR 2027") and its deadline as a date, so a hard-deadline nudge
  // does not have to guess which of the deadline board's rows this paper meant.
  venue?: string;
  deadline?: string;
  venue_decision?: AdminBotPaperVenueDecision;
  /** Increments on reject -> new venue. Same record, next try. */
  attempt?: number;
  /** Admin-only exemption from the 24-month dormancy rule. */
  dormant_override?: boolean;
  // Acceptance details. Author-provided, and only meaningful once `venue_decision` is `accept`;
  // the conference branch (who is going, posters, reimbursements) stays shut until all four are
  // in, because none of it can be asked sensibly without them. Nothing infers these today --
  // reading them off OpenReview is plausible later, and would still end in the author confirming.
  accepted_venue?: string;
  accepted_year?: number;
  // Archival vs non-archival decides whether this counts as a publication, which is why it is
  // asked rather than guessed: the same workshop can be either in different years.
  is_archival?: boolean;
  presentation_type?: AdminBotPaperPresentationType;
  artifacts?: AdminBotPaperArtifactLinks;
  mentor_member_id?: string;
  checks?: {
    affiliation_checked?: boolean;
    github_link_checked?: boolean;
    paper_mentor_checked?: boolean;
  };
  reminder?: AdminBotPaperReminderState;
  notes?: string;
  /**
   * The OpenReview observation last applied to this record by the OpenReview sync.
   *
   * Set only by the sync (upsertPaper ignores it on input). The sync re-applies a submission's
   * status only when this fingerprint changes, so a field a person corrects afterwards stays
   * corrected until OpenReview itself reports something new.
   */
  openreview_sync?: AdminBotPaperOpenReviewSync;
  // Member who filed this paper themselves. Set by the service on a member-authored create, never
  // accepted from request input, and it is one of the two ways a member is recognized as an owner
  // allowed to edit the record (the other is being named in `authors`).
  submitted_by_member_id?: string;
};

export type AdminBotPaperRecord = AdminBotPaperRecordInput & {
  created_at: string;
  updated_at: string;
};

export type AdminBotPaperNudge = {
  type: "author_nudge" | "head_professor_escalation";
  paper_id: string;
  title: string;
  step: AdminBotPaperStep;
  recipients: string[];
  message: string;
  business_days_since_author_dm?: number;
};

// Member nudge: an admin-composed message (paper-flow reminder or general announcement) sent to a
// chosen set of members over Slack or email. Each recipient becomes its own `member_nudge.send`
// proposal (same propose -> approve -> execute pipeline as every other outbound message), so
// approval/audit granularity stays per-recipient.
export type AdminBotMemberNudgeChannel = "slack" | "email";

export type AdminBotMemberNudgeRequest = {
  channel: AdminBotMemberNudgeChannel;
  recipient_member_ids: string[];
  message: string;
  // Email subject line. Required for channel "email"; ignored for "slack".
  subject?: string;
  /**
   * The heading on the notification every nudge also files. Defaults to a generic one, because a
   * caller that has not been taught to say still leaves the member something to read; a caller
   * that has should say what this is about in five words.
   */
  title?: string;
  /** Which sender this is, so a resend can find and replace its own row. */
  kind?: AdminBotMemberNotificationKind;
  /** Where in the Control UI to go about it, by tab id. */
  tab?: string;
  /**
   * One of the things the lab actually chases.
   *
   * Only an important nudge escalates. Everything the lab says is worth saying, but a sweep that
   * pulls the head professor into every unanswered reminder trains everyone to ignore the ones
   * that matter, which is the failure this flag exists to avoid.
   */
  important?: boolean;
  /**
   * A nice-to-have rather than lab work (a photo campaign, a channel welcome). A member who DMed
   * "stop" is skipped; reminders about papers, reviews and onboarding still reach them.
   */
  optional?: boolean;
};

/**
 * The body of POST /nudges/send: an admin's hand-written nudge.
 *
 * `admin_override` is an option of this route alone, not of AdminBotMemberNudgeRequest, so no sweep
 * that builds a request can carry it. Set, it reaches named recipients the loop would otherwise
 * skip as alumni or as off the nudge list. The head-professor skip and an optional nudge's "replied
 * stop" still apply.
 */
export type AdminBotAdminNudgeSendRequest = AdminBotMemberNudgeRequest & {
  admin_override?: boolean;
};

/**
 * The body of POST /papers/{paper_id}/nudge: a nudge about one paper, routed by author order
 * (workflows/papers/paper-author-routing.ts) rather than by a recipient list the admin picked.
 *
 * `dry_run` defaults to true: the reply is the plan (who, on which channel, who was skipped and
 * why, and whether the group email applies) and nothing is sent. The CLI sends `dry_run: false`
 * only with `--live`.
 */
export type AdminBotPaperAuthorNudgeRequest = {
  message: string;
  /** Email subject. Defaults to "About your paper: <title>". */
  subject?: string;
  /** Heading on the portal notification. Defaults to the subject. */
  title?: string;
  /** "auto" (default): Slack where the member has a live Slack account, email otherwise. */
  channel?: "auto" | AdminBotMemberNudgeChannel;
  /** Members to leave out even if they are nudgeable, e.g. the author who already answered. */
  exclude_member_ids?: string[];
  /** Ask nudgeable authors up to this 1-based position as well as the first one. Default 3. */
  through_position?: number;
  /** Include every eligible linked author, with no off-list email fallback. */
  all_eligible?: boolean;
  dry_run?: boolean;
};

export type AdminBotMemberNudgeSkip = {
  member_id: string;
  reason: string;
};

/**
 * What became of one channel send (the Slack DM or the email), as far as AdminBot can know.
 *
 * - `executed`: the connector returned without error. That is AdminBot's side of the send; it is
 *   not a provider receipt and not proof the member saw it, so it is never called "delivered".
 * - `not_delivered`: the connector recognized the send and declined it (a delivery kill switch).
 *   Nothing left the building.
 * - `failed`: refused before any send was attempted (no connector, not approved, bad payload).
 * - `unknown`: the connector raised part-way through. The message may or may not have gone out,
 *   so this is a thing to reconcile against the provider, not something to send again blindly.
 */
export type AdminBotMemberNudgeDeliveryOutcome =
  | "executed"
  | "not_delivered"
  | "failed"
  | "unknown";

export type AdminBotMemberNudgeDelivery = {
  member_id: string;
  outcome: AdminBotMemberNudgeDeliveryOutcome;
  /** The `member_nudge.send` proposal, for reconciling against the execution ledger. */
  action_id: string;
  reason?: string;
};

export type AdminBotMemberNudgeResult = {
  /** Proposals whose execution returned, including any the connector declined to deliver. */
  created: AdminBotStoredProposal[];
  skipped: AdminBotMemberNudgeSkip[];
  /**
   * Members a portal notification was filed for. Separate from the channel send on purpose: the
   * portal copy is written before the DM is tried and kept whatever the DM does, so "told in the
   * portal" and "sent on Slack" are two different counts. Absent from older services and from
   * sweeps that merge several sends into one result.
   */
  portal_notified?: string[];
  /** One row per channel send that was attempted, with its outcome. Absent as above. */
  deliveries?: AdminBotMemberNudgeDelivery[];
};

// --- OpenReview reviewing cycles ---

export const adminBotOpenReviewRoles = ["reviewer", "ac", "sac"] as const;

export type AdminBotOpenReviewRole = (typeof adminBotOpenReviewRoles)[number];

// One reviewing cycle: a venue plus the role being served there. The same venue can
// appear twice (an SAC who also reviews), and the two are chased independently.
export type AdminBotOpenReviewCycleRecord = {
  venue_id: string;
  role: AdminBotOpenReviewRole;
  title: string;
  deadline_ms: number;
  cycle_start_ms?: number;
  discovered_at: string;
  updated_at: string;
  // Latest missing-review snapshot, refreshed each run so the UI has something to
  // show between runs without re-querying OpenReview.
  papers_total?: number;
  reviews_missing?: number;
  last_error?: string;
};

export type AdminBotOpenReviewMilestoneStatus =
  | "sent"
  | "dry_run"
  | "proposed"
  | "blocked"
  | "skipped";

// Firing history, one row per milestone per cycle. The (venue_id, role, milestone_key)
// uniqueness is what makes the automation idempotent: a milestone with a row here is
// never sent again, whatever restarts or double-triggers happen.
export type AdminBotOpenReviewMilestoneRecord = {
  venue_id: string;
  role: AdminBotOpenReviewRole;
  milestone_key: string;
  fired_at: string;
  status: AdminBotOpenReviewMilestoneStatus;
  recipients: number;
  detail?: string;
};

// The `proposed_payload` an `email.draft`, `email.send`, or email-channel `member_nudge.send`
// carries. `proposed_payload` on a proposal stays `unknown` -- the broker is type-agnostic and the
// gog connector validates what it reads -- so this is the written-down shape of what that connector
// accepts, and what an approver is approving.
//
// `body_html` is additive and optional: `body` remains the canonical copy and the only required
// one, so every payload written before this field existed is still valid and still sends. When it
// is present the connector adds an HTML alternative to the same message; it is part of the approved
// payload (and therefore of `payload_hash`), so an approval can never be re-used for different
// markup than it was granted for.
export type AdminBotEmailPayload = {
  to: string | string[];
  subject: string;
  body: string;
  body_html?: string;
  cc?: string | string[];
  bcc?: string | string[];
  reply_to?: string;
  account?: string;
};

/** One contiguous block of cells to write, in Sheets A1 notation. */
export type AdminBotSheetValueRange = {
  /** A1 notation including the tab: "Full Slack Member List!S169:T169". */
  range: string;
  /** Row-major values for that range. Empty string clears a cell; the range shape must match. */
  values: string[][];
};

// Writing the member roster back to Google. `before` is not sent to Sheets -- it is what the cell
// held when the grid was read, kept so the approval card can show what is being overwritten and so
// the executor can refuse a write whose ground has moved under it.
export type AdminBotSheetUpdatePayload = {
  spreadsheet_id: string;
  updates: AdminBotSheetValueRange[];
  before?: AdminBotSheetValueRange[];
  account?: string;
};

export type AdminBotActionProposal = {
  type: AdminBotActionType;
  risk_tier?: AdminBotRiskTier;
  summary: string;
  target?: Record<string, unknown>;
  evidence?: AdminBotEvidencePointer[];
  proposed_payload?: unknown;
  rationale?: string;
  undo_plan?: string;
  idempotency_key?: string;
  dry_run?: boolean;
};

export type AdminBotApprovalRequest = {
  payload_hash: string;
  approver_role: string;
  approver_id?: string;
  note?: string;
};

export type AdminBotRemovePendingRequest = {
  actor?: string;
  note?: string;
};

export type AdminBotExecutionRequest = {
  idempotency_key?: string;
  dry_run?: boolean;
};

export type AdminBotPrivacyTaskRequest = {
  task: string;
  privacy?: "auto" | "private";
  sensitive_terms?: string[];
};

export type AdminBotPrivacyTaskResult = {
  route: "local" | "remote" | "hybrid";
  output: string;
};

export type AdminBotSensitiveInfoRecord = {
  markdown: string;
  path?: string;
};

export type AdminBotApprovalRequirement = {
  requires_approval: boolean;
  approver_roles: string[];
  min_approvals: number;
};

export type AdminBotStoredProposal = AdminBotActionProposal & {
  id: string;
  risk_tier: AdminBotRiskTier;
  payload_hash: string;
  status: "pending" | "approved" | "executed" | "rejected";
  approval_requirement: AdminBotApprovalRequirement;
  approvals: AdminBotApprovalRequest[];
  created_at: string;
  updated_at: string;
};

export type AdminBotExecutionResult = {
  action_id: string;
  status: "simulated" | "executed";
  dry_run: boolean;
  idempotency_key?: string;
  executed_at: string;
  /** What the connector reported creating (see AdminBotExecutorOutcome.artifacts). */
  artifacts?: Record<string, string>;
  /** Why nothing was sent, when a live run came back `simulated`; absent for a dry run. */
  not_delivered_reason?: string;
};

export type AdminBotAuditEvent = {
  id: string;
  action_id?: string;
  type:
    | "lab_help.saved"
    | "lab_help.closed"
    | "lab_status.saved"
    | "lab_status.cleared"
    | "lab_interest.saved"
    | "lab_interest.withdrawn"
    // A member pulled one group's addresses from Collaborate. Group and count only, never addresses.
    | "lab_contacts.exported"
    // The Travel tab's location opt-in switched on or off. Never a position: an audit line per fix
    // would turn the trail into the location history the opt-in promises not to keep.
    | "location_sharing.enabled"
    | "location_sharing.disabled"
    // The working-groups slide sync ran and either proposed a change or found nothing to do. Its
    // own pair so "why did the slide not update this week" has an answer that is not a log file.
    | "slides.working_groups_planned"
    | "slides.working_groups_failed"
    | "proposal.created"
    | "proposal.auto_approved"
    | "proposal.removed"
    | "approval.recorded"
    | "execution.simulated"
    // An account in practice mode reached the execute path: what the approved action would have
    // sent is recorded and nothing is sent. Never followed by execution.executed for the same run.
    | "execution.practice"
    | "execution.executed"
    | "execution.failed"
    | "execution.idempotent_replay"
    // Delivery records (kernel/deliveries.ts): a Slack or email send's outcome with the provider's
    // ids, a retry, a lost outcome settled by checking the provider, and a send given up on.
    | "delivery.sent"
    | "delivery.failed"
    | "delivery.retried"
    | "delivery.reconciled"
    | "delivery.gave_up"
    | "deadline_proposal.submitted"
    | "deadline_proposal.revised"
    | "deadline_proposal.published"
    | "lab_member.upserted"
    // A Lab Members type change applied on the spot: access level, sheet, Slack, meeting, mail.
    | "lab_member.member_type_applied"
    | "lab_member.notes_migrated"
    | "nudge_list.seeded"
    // One pass of a standing local event's guest list against where people actually are.
    | "calendar.local_audience_swept"
    // One pass over the back catalogue, linking printed author names to the people they name.
    | "paper_author_links.backfilled"
    // Carries the whole retired record in `details`, because a merge has no undo.
    | "lab_member.merged"
    | "lab_member.id_changed"
    // An admin moved a member's sign-in address; carries the old and new address.
    | "lab_member.login_email_changed"
    | "lab_member.deleted"
    // The startup bootstrap promoted allowlisted admins because the lab had no maintainer.
    | "lab_member.maintainers_bootstrapped"
    | "lab_members.purged_without_email"
    | "lab_member_request.submitted"
    | "lab_member_request.edited"
    | "lab_member_request.approved"
    | "lab_member_request.rejected"
    | "lab_member_request.withdrawn"
    | "paper.upserted"
    | "paper.accepted"
    // A paper record brought in line with the PI's OpenReview submissions, field by field.
    | "paper.openreview_synced"
    | "paper_slot.updated"
    // Poster print batches (contracts/poster-printing.ts): an author's answer, an admin's batch
    // settings, and the printer marking a batch printed.
    | "poster_print.request_saved"
    | "poster_print.batch_saved"
    | "poster_print.printed"
    | "paper_slot.waived"
    | "paper_slots.nudged"
    | "paperflow_stages.nudged"
    // One cron run, reported by scripts/lib/adminbot-cron-run.sh: job name, schedule, ok, and the
    // last line of a failure. The automation health check reads staleness and failure from these.
    | "automation_health.heartbeat"
    // The health check told the admins about these issue keys (deduped by the ledger).
    | "automation_health.alerted"
    | "paperflow_stage.evidenced"
    | "email_review.resolved"
    // A reminder reply applied without a reviewer, and the member's "undo" taking it back.
    | "reminder_reply.applied"
    | "reminder_reply.undone"
    // A duplicate-paper question answered: the two records merged, or kept apart.
    | "paper.merged"
    | "duplicate_check.closed"
    // One Slack reaction pass: how many answers it read, applied and left for an admin.
    | "slack_reactions.swept"
    | "email_review.reminder_reply"
    | "paper_social_draft.saved"
    | "paper_social_draft.circulated"
    | "paper_social_consent.recorded"
    | "paper_attendee.updated"
    | "conference_trip.updated"
    | "conference_trip.withdrawn"
    | "paper_reimbursement.updated"
    | "paper_slots.backfilled"
    // One author's account of one week. The prose stays out of `details` -- see the service.
    | "paper_weekly_update.saved"
    | "paper_weekly_updates.nudged"
    | "alumni_slack_invites.swept"
    | "rec_letter_channel.swept"
    // One PDF sent from the Reference Checker page to references-validation or GPTZero: checker,
    // hash, admin and outcome only. The PDF and its findings are deliberately never stored.
    | "reference_check.pdf_checked"
    // The three-day letter warning to the head professor's inbox. One row per pass that actually
    // sent, naming the address it went to: this is the one mail AdminBot sends that desk, so "did
    // she hear about this letter, and when" has an answer that does not depend on her mailbox.
    | "rec_letter_reminders.swept"
    // A signature request mailed to the head professor as it was filed, and the on-demand sweep
    // of requests already on file. Each names the address it went to.
    | "urgent_signature.notified"
    | "urgent_signature.swept"
    // One daily escalation digest that was sent, failed, or may have been sent. Quiet runs (off,
    // before the send hour, already sent, nothing due) are not recorded: they happen hourly.
    | "professor_digest.swept"
    // One weekly update to the lab manager on unanswered reminders, with each channel's outcome.
    // Quiet runs (off, not yet, already sent, nothing pending) are not recorded.
    | "pending_update.swept"
    // One after-deadline pass that mailed at least one student, failed, or skipped somebody for
    // having no address on file. Quiet runs (off, nothing due) are not recorded.
    | "rec_letter_overdue.swept"
    // A member uploaded a zip in the PaperMentor tab, and how its review ended. Counts only: the
    // comments are on an unpublished draft and stay in the files the member downloads.
    | "papermentor.upload_requested"
    | "papermentor.upload_finished"
    // A paper moving itself along the trunk on the strength of its own evidence, and the slots
    // that released the step. The audit row is the proof: "why is this paper at submission" has an
    // answer that names four pieces of evidence rather than "somebody changed a dropdown".
    // One pass of the evidence checker: how much was confirmed, how much contradicted, and how
    // much it could not tell. Counts rather than rows -- which paper is which is on the rows.
    | "paper_evidence.verified"
    | "paper.stage_advanced"
    // The head professor being signed up to decide, once per prepared package. Never an approval:
    // nothing in AdminBot ticks `pi_approval`.
    | "paper.pi_review_requested"
    // The nightly roster sync. Three rows rather than one because they answer three different
    // questions after the fact: what one person's Member Type became and what that cost them, what
    // Slack removals it filed, and whether the pass ran at all (a refused pass records a
    // `roster_sync.completed` with `refused` set, so a guard that trips is visible rather than
    // looking like a night nothing changed).
    | "roster_sync.member_type_changed"
    | "roster_sync.access_revocations_proposed"
    | "roster_sync.completed"
    // One pass of the Slack users.list roster sync: counts, refusal reason, dry-run flag.
    | "slack_roster_sync.completed"
    | "external_slack_photos.completed"
    | "project_channels.swept"
    | "project_channel.opened"
    | "topic_channels.swept"
    | "themed_meeting_invites.swept"
    // The same calendar, reached from the other direction: `themed_meeting_invites` fills a theme
    // meeting from its Slack channel, this one fills it from what members say they work on. Its own
    // row because "why was I invited to this" has two different answers and the audit trail should
    // say which.
    | "research_theme_invites.swept"
    // The pre-meeting pre-registration reminder, keyed by the meeting it was sent before.
    | "prereg.nudged"
    | "paper.deleted"
    | "onboarding.email_attempted"
    | "onboarding.guide_sent"
    // One weekly pass over the sheet for joiners and re-typed members. Its timestamp is what the
    // next pass reads to know which applied type changes it has already seen.
    | "onboarding_sweep.ran"
    | "members.disengagement_swept"
    | "members.activeness_warned"
    | "members.activeness_cleared"
    | "members.activeness_paused"
    | "members.activeness_restored"
    | "members.activeness_review_requested"
    // One live pass of the 1:1 folder check over one or more members, with what it did to each.
    | "members.one_on_one_folder_checked"
    | "settings.updated"
    // What somebody thought of one surface. Carries the rating, never the comment -- a comment can
    // name a person, and the audit log is read by more people than the feedback table is.
    | "feedback.recorded"
    | "auth.login_succeeded"
    | "auth.login_failed"
    | "auth.rate_limited"
    | "auth.logged_out"
    | "auth.password_changed"
    | "auth.password_reset_requested"
    | "auth.password_reset_completed"
    | "auth.password_reset_email_sent"
    | "auth.password_reset_email_failed"
    | "auth.email_changed"
    | "auth.registration_submitted"
    | "auth.registration_approved"
    | "auth.registration_rejected"
    | "auth.calendar_invite_sent"
    | "auth.calendar_invite_failed"
    | "auth.approval_email_sent"
    | "auth.approval_email_failed"
    | "badge.definition_saved"
    | "badge.assigned"
    | "badge.removed"
    | "badge.nomination_submitted"
    | "badge.nomination_approved"
    | "badge.nomination_rejected"
    // A member proposing a badge the catalogue does not have, and the admin answer to it. Kept
    // distinct from the nomination events above: those are about who holds an existing badge,
    // these are about what the catalogue contains.
    | "badge.suggestion_submitted"
    | "badge.suggestion_approved"
    | "badge.suggestion_rejected"
    | "opportunity.submitted"
    | "opportunity.updated"
    | "opportunity.approved"
    // The refresh sweep proposing a date off an entry's own page, and the human answer to it.
    | "opportunity.discovered"
    | "opportunity.deadline_proposed"
    | "opportunity.deadline_accepted"
    | "opportunity.deadline_dismissed"
    | "opportunity.rejected"
    | "opportunity.deleted"
    | "auth.dcs_roster_row_added"
    | "auth.dcs_roster_row_failed"
    | "auth.location_updated"
    | "auth.location_update_failed"
    | "member_nudge.sent"
    // POST /papers/{paper_id}/nudge fell back to one email to every off-list author.
    | "paper_author_nudge.group_email_sent"
    // One recipient of a nudge campaign (workflows/nudges/campaign.ts), on top of member_nudge.sent.
    | "nudge_campaign.sent"
    | "member_nudge.escalated"
    | "mandatory_fields.reminded"
    | "onboarding.step_updated"
    | "onboarding.chased"
    | "city_channels.synced"
    | "invite_membership.planned"
    | "thesis_milestones.swept"
    | "graduation.swept"
    | "reimbursement.anonymous_use"
    // A member asking the lab for something, and the lab answering. The submit line is what makes
    // "nobody told me" checkable; the status line is who answered and when.
    | "logistics_request.submitted"
    | "logistics_request.status_changed"
    | "logistics_request.withdrawn"
    // The student saying their letter went in, and taking it back. Separate from status_changed
    // because the actor is the requester rather than an admin, and "who said it was done" is the
    // question these rows exist to answer.
    | "logistics_request.letter_confirmed"
    | "logistics_request.letter_confirmation_undone"
    | "logistics_request.deleted"
    // The signed document going back to the member who asked for it, and the copies being dropped
    // once it has.
    | "logistics_request.signed_document_sent"
    | "logistics_request.files_cleared"
    | "rec_letter_freeze.recorded"
    | "scheduled_member_change.created"
    | "scheduled_member_change.done"
    | "scheduled_member_change.cancelled"
    | "scheduled_member_change.failed"
    | "rec_letter_freeze.deleted"
    | "rec_letter_attestation.recorded"
    | "rec_letter_attestation.deleted"
    | "openreview.cycle_run"
    | "openreview.milestone_sent"
    | "openreview.milestone_blocked"
    | "openreview.assignment_changed"
    | "openreview.login_rejected"
    | "openreview.login_restored"
    | "member_map.refreshed"
    | "member_directory.slack_synced"
    | "profile_photo.reviewed"
    | "profile_photo.guideline_nudged"
    | "profile_photo.polished"
    | "profile_photo.applied"
    | "auth.login_location_updated"
    | "auth.login_location_suspected_vpn"
    // An admin opening, and dropping, a session that sees the lab as another member. Both halves
    // are recorded on the admin: "who looked at my account" is a question a member is entitled to
    // an answer to, and an unclosed start is itself worth being able to see.
    | "auth.impersonation_started"
    | "auth.impersonation_ended"
    // Personal API tokens (docs/adminbot/api-tokens.md). Never carries the secret, only its id.
    | "auth.api_token.created"
    | "auth.api_token.revoked"
    | "auth.api_token.revoked_all"
    | "auth.api_token.new_ip"
    | "auth.api_token.cli_login_started"
    | "auth.api_token.cli_login_approved"
    | "auth.api_token.cli_login_denied"
    // Where members are. An observation is a fact about a person's whereabouts, and the answer to
    // the prompt is the only thing that turns one into a profile change, so both are recorded.
    | "member.slack_stopped"
    | "member.slack_started"
    | "member.location_observed"
    | "member.location_prompt_answered"
    | "member.location_checkin_answered"
    | "member.location_checkin_snoozed"
    | "member.location_checkin_declined"
    // Recorded meetings. Filing one is not an external effect, but attendance is personal data
    // and a summary is machine-written, so who filed or corrected what stays answerable.
    | "meeting.recorded"
    | "meeting.updated"
    | "meeting.attendance_updated"
    // The series' check-in link created or changed, an admin saying who an unmatched name is, and
    // AdminBot matching a typed name or email to the one member it names.
    // A check-in itself is not audited: it is a public write whose own row is the record.
    | "meeting_checkin.link_saved"
    | "meeting_checkin.mapped"
    | "meeting_checkin.auto_matched"
    | "meeting_checkin.deleted"
    // One meeting moved or cancelled (by an admin, or applied from the lab calendar), and undone.
    | "meeting_checkin.exception_set"
    | "meeting_checkin.exception_cleared"
    | "meeting_checkin.calendar_synced"
    | "meeting_checkin.calendar_unavailable"
    // One row per member per streak of missed meetings. Keyed on the meetings themselves rather
    // than on the day it ran, so a cron, a retry and an admin's button collapse into one message.
    | "meeting_attendance.nudged"
    | "meeting.deleted"
    // Slack channel-naming enforcement. The sweep renames other people's channels, which is an
    // external effect with no undo, so who triggered a pass and what it did is recorded here.
    | "slack.channel_naming_checked"
    | "slack.channel_naming_swept"
    // The CV digest job. It rewrites a Google Doc without going through propose/approve -- the
    // job is admin-only on both the tab and the route -- so the audit row is the only record that
    // the document changed and who changed it.
    | "cv.digest_published"
    | "cv.digest_failed"
    // The daily CV sweep finished a scan; its timestamp is what decides when the next one is due.
    | "cv.sweep_completed"
    | "cv.sweep_failed"
    // Rebuilding the conference paper indexes. It spends a few minutes of an external API's quota
    // and replaces what every member then searches, so who triggered one is worth keeping.
    | "venue_index.rebuilt"
    // The publication digest going out to an address an admin typed. Recorded because it leaves
    // the lab: the recipient and the range are the whole of what was disclosed and to whom.
    | "publication_digest.sent"
    | "publication_digest.failed"
    | "paper_outreach.sent"
    | "paper_outreach.failed"
    | "acceptance_sheet.rows_added"
    | "acceptance_sheet.failed"
    | "announcement_doc.failed"
    | "announcement_doc.ready"
    | "location_sheet.synced"
    | "location_sheet.sync_failed"
    // The admins told that a venue's acceptances are in and its outreach drafts are waiting, or the
    // reason they could not be (no recipient configured, the Slack send refused). One row per
    // venue: `details` carries the venue, the paper ids and where the note went.
    | "outreach_ready.notified"
    | "outreach_ready.skipped"
    // Practice mode (kernel/practice-mode.ts). `blocked`: a write from an account in practice was
    // stopped before its handler ran; `details` carries the would-be request, recipients and the
    // checklist item it counts towards. `changed`: practice or self-toggle switched for a member.
    | "practice.blocked"
    | "practice.changed";
  timestamp: string;
  actor?: string;
  details?: Record<string, unknown>;
};

// Per-member credential row. `password_scrypt` is the serialized scrypt string
// (`scrypt$N$r$p$salt$hash`), never a plaintext or reversible secret.
export type AdminBotMemberCredential = {
  member_id: string;
  email: string;
  password_scrypt: string;
  claimed_at: string;
  updated_at: string;
};

// A single outstanding "forgot my password" request. Only the SHA-256 of the emailed token is
// stored, so a database reader cannot mint a reset link; `used_at` is stamped instead of deleting
// the row so a replayed link is distinguishable from an expired one in the audit trail.
export type AdminBotPasswordReset = {
  token_hash: string;
  member_id: string;
  created_at: string;
  expires_at: string;
  used_at?: string | null;
};

export const adminBotRegistrationKinds = ["claim", "signup"] as const;

export type AdminBotRegistrationKind = (typeof adminBotRegistrationKinds)[number];

export const adminBotRegistrationStatuses = ["pending", "approved", "rejected"] as const;

export type AdminBotRegistrationStatus = (typeof adminBotRegistrationStatuses)[number];

// Pending account request awaiting admin decision. `member_id` is set for `claim`
// (an existing roster profile); `profile_json` carries the proposed member fields for `signup`.
// `password_scrypt` is the serialized scrypt string, copied into a credential only on approval.
export type AdminBotAccountRegistration = {
  id: string;
  kind: AdminBotRegistrationKind;
  member_id?: string;
  email: string;
  password_scrypt: string;
  profile_json?: string;
  status: AdminBotRegistrationStatus;
  created_at: string;
  decided_at?: string;
  decided_by?: string;
};

// Session row. Only the sha256 hex of the raw token is persisted (`token_hash`);
// the raw token lives solely in the caller's cookie/bearer header.
export type AdminBotAuthSession = {
  token_hash: string;
  member_id: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  revoked_at?: string;
  /**
   * Set only on an admin's "view as" session: the admin who opened it.
   *
   * `member_id` stays the member being viewed, so every route reads the roster, the access matrix
   * and the privilege level of the person being impersonated without knowing this field exists --
   * which is the point, since the whole value of the feature is seeing exactly what they see.
   *
   * What it does change is attribution. Anything this session writes is recorded against the
   * admin, never the member: an impersonated session that could file edits under somebody else's
   * name is precisely the confusion the `lab_member.upserted` actor fix removed, and it would be a
   * worse version of it because there would be no way to notice from the data.
   */
  impersonated_by?: string;
};

// ---------------------------------------------------------------------------
// Where members are, over time
//
// The roster already carries three location fields, and each answers a different question:
// `location` is where a member lives, `current_city` is where they are right now, and
// `last_login_country` is where they last signed in from. All three are point-in-time: each write
// overwrites the last, so nothing in the system could ever answer "when did they move".
//
// That question is what a scheduling lab actually needs. A member on a three-month internship in
// Berlin who never edits their profile keeps getting invited to a 10am Toronto meeting that is 4pm
// where they are, and nothing surfaces the mismatch — the login geolocation *knows*, and
// deliberately does not write it anywhere a scheduler would look, because an inferred country must
// never silently overwrite what a person told us about themselves.
//
// So observations are appended here instead of overwriting anything, and divergence between what
// is inferred and what is on the profile becomes a question put to the member rather than a write
// behind their back. The member's answer is the only thing that changes the profile.
// ---------------------------------------------------------------------------

export const adminBotLocationSources = [
  "self_reported",
  "login_ip",
  // The free-text "location" on somebody's Slack profile. A statement they typed, like
  // `self_reported`, just typed somewhere else.
  "slack_profile",
  // Slack's `tz`, which their device sets and keeps current without them touching it. Kept apart
  // from `slack_profile` because the two are different claims arriving on different schedules, and
  // sharing a source would make each one's change-detection fight the other's: `isNewObservation`
  // compares against the latest entry *per source*, so alternating a zone and a city under one
  // name would make every write look new.
  "slack_timezone",
  // The zone the member's browser reports, sent with their own requests. Like `slack_timezone` a
  // zone their device sets, kept apart because it arrives on a different schedule (each day they
  // use AdminBot) and is the signal the VPN check compares an IP city against.
  "device_timezone",
  // The city the member's browser reported (Auto visibility, reverse-geocoded on the server). The
  // coordinates never reach this table: only the city, region and country GeoNames answered with.
  // Logged on a change of city and otherwise once per UTC day, like `login_ip`.
  "device",
  "admin",
] as const;

export type AdminBotLocationSource = (typeof adminBotLocationSources)[number];

export type AdminBotMemberLocationEntry = {
  id: string;
  member_id: string;
  observed_at: string;
  source: AdminBotLocationSource;
  /** The text the source gave, kept verbatim so an unresolved place is still diagnosable. */
  raw: string;
  /** Gazetteer key, when the text resolved to a place the map knows. */
  place_key?: string;
  place_label?: string;
  country?: string;
  /**
   * Only ever set on a self-report. Inference states a country and never a timezone: the two are
   * not the same claim, and countries with several zones would make it a guess presented as fact.
   */
  timezone?: string;
  /**
   * The same instant as `observed_at`, rendered in the local wall-clock of wherever the
   * observation came from, offset included (`2026-08-11T23:30:00-04:00`).
   *
   * `observed_at` is UTC, which is the right key for ordering and dedup but the wrong one for the
   * one question this data is kept to answer: a residency day is a *local* calendar day. A sign-in
   * at 23:30 in Toronto is one Canada day; recorded only as `...T03:30:00Z` it lands on the next
   * UTC date and would be miscounted at every month boundary. This field is that instant told in
   * the zone that owns the day, so the count is done against the clock the border uses.
   *
   * A rendering, not a second claim: it carries a numeric offset, never a zone name, so it says
   * nothing `timezone` does not and cannot be mistaken for a self-reported zone. Absent whenever
   * the collecting source had no zone to render it in -- an offset invented from a country would
   * be the exact guess the `timezone` note above refuses.
   */
  observed_at_local?: string;
  /**
   * Set only on rows written by the explicit check-in. "answered" rows are ordinary
   * `self_reported` observations; "snoozed" and "declined" rows place nothing (no place, no
   * country) and exist so the log shows every time the member was asked and what they did.
   * Readers that want "where is this member" skip the two non-answers (see `latestBySource`).
   */
  checkin?: AdminBotLocationCheckinOutcome;
  /** How an answer was given: picked from the city list, typed, or resolved from this device. */
  checkin_via?: AdminBotLocationCheckinVia;
  /**
   * Set on a `login_ip` row whose city keeps a clock more than two hours from the member's device
   * zone (or their Slack zone, when the device sent none): most likely a VPN exit. Still logged, so
   * the history shows what the address said, but it places nobody and drift detection skips it.
   */
  suspected_vpn?: boolean;
  /**
   * The sign-in's IP address, on a `login_ip` row. Kept for the travel-history subject (the head
   * professor, who asked for her own IP history for cross-border tax and residency records) and
   * for nobody else: every other member's row still holds only the country the address resolved
   * to. Gated at the write by `isTravelHistorySubject`, the same gate as the rest of her history.
   */
  ip?: string;
};

export type AdminBotLocationCheckinOutcome = "answered" | "snoozed" | "declined";
export type AdminBotLocationCheckinVia = "picker" | "text" | "device";

/** What the member is being asked to confirm, and the evidence for asking. */
export type AdminBotLocationDrift = {
  member_id: string;
  /** Where the recent sign-ins say they are. */
  observed_country: string;
  observed_label?: string;
  /** What the profile says, for the question to quote back. */
  profile_location?: string;
  profile_country?: string;
  /** When the divergence started, and how many sign-ins have agreed with it since. */
  since: string;
  observation_count: number;
};

// ---------------------------------------------------------------------------
// Meetings
//
// A recorded group meeting: the link members open, who was there, and a summary of what was said.
//
// The account this comes from is an educational Zoom with developer mode off, so there is no API
// behind any of it. A record is assembled from the notice Zoom mails the host (link, topic, time),
// a participant CSV a host exports by hand (attendance), and the cloud recording's own transcript
// (summary). Each arrives separately and none is guaranteed, so every field past the link is
// optional and a record is worth keeping with only some of them.
//
// What is deliberately absent is the transcript itself. It is read, summarized and dropped: lab
// meetings discuss unpublished work and people's circumstances, and a verbatim record of that in
// a database that backs a web UI is a liability nobody asked for. `transcript` keeps the fact that
// one was processed, not what it said.
// ---------------------------------------------------------------------------

/**
 * Where an attendance line came from. Ranked in `mergeAttendance`: manual beats every import.
 *
 * `video_snapshot` is a name the local vision model read off a gallery-view frame of the
 * recording. It sits above the transcript (it sees the people who never unmuted) and below the
 * participant report (it reads a rendered label, not an account, and a tile can be mislabeled).
 *
 * `checkin` is a name typed into the meeting's check-in link (contracts/meeting-checkins.ts). It
 * sits above the vision model and below the participant report: a person said they were joining,
 * but nothing says they stayed.
 */
export type AdminBotMeetingAttendanceSource =
  | "participant_report"
  | "checkin"
  | "video_snapshot"
  | "transcript"
  | "manual";

export type AdminBotMeetingAttendee = {
  /** Set when the row resolved to someone on the roster. Absent means a guest, or an unmatched name. */
  member_id?: string;
  /** The name as Zoom reported it, kept even when matched so an admin can see what was matched. */
  display_name: string;
  email?: string;
  joined_at?: string;
  minutes?: number;
  source: AdminBotMeetingAttendanceSource;
  /** False records a considered absence — an admin unticking someone an import added. */
  present: boolean;
};

export type AdminBotMeetingActionItem = {
  text: string;
  owner_member_id?: string;
  /** The name the summarizer read off the transcript, when it did not resolve to a member. */
  owner_name?: string;
};

export type AdminBotMeetingSummary = {
  overview: string;
  decisions: string[];
  action_items: AdminBotMeetingActionItem[];
  generated_at: string;
  /** Which local model wrote it. Recorded because a summary is machine-written and readers should be able to tell which machine. */
  model: string;
};

export type AdminBotMeetingRecordingLinks = {
  /** The Zoom share URL from the notice. The one field a meeting record cannot be created without. */
  share_url?: string;
  passcode?: string;
  /** Copy on the lab's Drive, which is what survives Zoom's cloud retention window deleting the original. */
  drive_url?: string;
};

export type AdminBotMeetingTranscriptState = {
  processed_at: string;
  /** Speakers the transcript named, which is what pre-ticks the attendance roster. */
  speaker_names: string[];
  duration_seconds?: number;
};

/**
 * That a gallery-view recording was sampled for attendance, and how.
 *
 * Like `transcript`, this keeps the fact of processing and never the frames: a frame is every
 * attendee's face, and it exists on disk only for the length of one model call.
 */
export type AdminBotMeetingSnapshotState = {
  processed_at: string;
  /** Offsets into the recording that were sampled, in seconds (1800, 3600, ...). */
  checkpoints_seconds: number[];
  /**
   * How many of those frames showed participant tiles (a gallery grid, or a shared screen with a
   * tile strip) and so had their names read. Zero says the file was not really a gallery view.
   */
  gallery_frames: number;
  /** Which local vision model read the frames. */
  model: string;
};

export type AdminBotMeetingRecordInput = {
  id: string;
  topic: string;
  /** RFC3339. Falls back to when the notice was received if Zoom's date line did not parse. */
  started_at: string;
  duration_minutes?: number;
  /**
   * Recording length in seconds, as the Zoom notice stated it.
   *
   * Alongside `duration_minutes` rather than replacing it: that one is what a person types when
   * filing a meeting by hand, and it is the length of the *meeting*. This is the length of the
   * *recording*, which is a different number -- somebody starts recording late, or stops it before
   * the conversation ends -- and it is exact, so the card can say "1m 38s" instead of rounding a
   * short clip to nothing.
   */
  duration_seconds?: number;
  host_email?: string;
  recording: AdminBotMeetingRecordingLinks;
  transcript?: AdminBotMeetingTranscriptState;
  summary?: AdminBotMeetingSummary;
  snapshots?: AdminBotMeetingSnapshotState;
  attendees?: AdminBotMeetingAttendee[];
  /**
   * How the record got here: parsed from a forwarded notice, filed by hand in the Control UI, or
   * filed from Zoom's own usage report for a meeting no notice described (which may have no
   * recording at all -- see validateMeeting).
   */
  source: "zoom_email" | "manual" | "participant_report";
  notes?: string;
};

/**
 * The few fields of a meeting that place it in a series and decide whether it is listed. What the
 * store hands back for the series index, so building that index never parses a roster.
 */
export type AdminBotMeetingHead = Pick<
  AdminBotMeetingRecordInput,
  "id" | "topic" | "started_at" | "duration_minutes" | "duration_seconds"
> & { transcript?: { duration_seconds?: number } };

/**
 * One recurring meeting on the Meetings tab: every recording sharing a title (case and spacing
 * ignored), counted. Names no person, so a member is sent the same index an admin is.
 */
export type AdminBotMeetingSeries = {
  /** `meetingSeriesKey(topic)`; what `GET /meetings?series=` takes back. */
  key: string;
  /** The newest recording's title, as written. */
  topic: string;
  count: number;
  latest_started_at: string;
};

export type AdminBotMeetingRecord = AdminBotMeetingRecordInput & {
  created_at: string;
  updated_at: string;
  /**
   * How many people were present. Derived on read, never stored: a member is not shown the roster,
   * and a headcount is the part of it that is useful to whoever missed the meeting without naming
   * anybody. An admin's list row carries it in place of the roster; the admin roster read
   * (GET /meetings/:id) leaves it out, having the roster itself.
   */
  attendee_count?: number;
};

// ---------------------------------------------------------------------------
// Member notifications
//
// Something the lab has told one person, kept so it survives the moment it was sent. A Slack DM is
// the loudest channel the lab has and also the easiest to lose: it scrolls away, it arrives while
// somebody is asleep, and it is unreadable to anyone who has not linked their Slack account. So
// every nudge that is worth a DM is also filed here, where the member's own dashboard can show it
// and where "was this person actually told" has an answer that does not depend on Slack.
//
// Deliberately small. This is not an inbox and it is not a message bus: each row is one sentence
// the lab has already decided to say, plus where to go about it. Anything that needs a
// conversation belongs in Slack, which is why every notification carries a Slack DM alongside it
// rather than replacing one.
// ---------------------------------------------------------------------------

/** What produced a notification. One per sender, so a resend can find and replace its own row. */
export type AdminBotMemberNotificationKind =
  | "meeting_attendance"
  | "nudge"
  | "paper_slot"
  /** The mandatory-fields / timeline reminder. Retracted once the member closes the gap. */
  | "profile"
  /**
   * The headshot reminder. Its own kind rather than `profile` because the two settle on different
   * evidence: filling in a blank field cannot make a photo compliant, and sharing a kind meant the
   * profile retraction would have marked an outstanding photo nudge as dealt with.
   */
  | "profile_photo"
  | "workshop"
  /** An automation health issue, for the admins: a job stopped or failing, or an invite paused. */
  | "automation"
  /** A review the member asked for in the PaperMentor tab is ready, or could not be done. */
  | "papermentor"
  /** A recommendation letter past its deadline that the portal still shows as not submitted. */
  | "rec_letter";

export type AdminBotMemberNotification = {
  id: string;
  member_id: string;
  kind: AdminBotMemberNotificationKind;
  /** One line, shown as the card heading and as the popup title. */
  title: string;
  /** A sentence or two of detail. Plain text: this is rendered in three places and styled in none. */
  body: string;
  /**
   * The Control UI tab this is about, by tab id, so the card and the popup both have somewhere to
   * send the reader. Untyped here on purpose -- contracts/ is service-side and the tab list is a
   * UI fact; the UI validates it against its own Tab union on the way in.
   */
  tab?: string;
  created_at: string;
  /** When the member acknowledged it. Absent is unread, which is what the popup fires on. */
  read_at?: string;
  /**
   * One of the things the lab actually chases, and so a candidate for escalation.
   *
   * Set by whoever sent the nudge. Absent means no: a sender that has not decided is not one whose
   * reminders should be pulling the head professor into a group DM.
   */
  important?: boolean;
  /**
   * When the head professor was brought in, so it happens once.
   *
   * Stamped whether or not the DM reached Slack. A second escalation is far worse than a missed
   * one: the first is the lab appearing to nag through its professor, the second is a reminder the
   * member already has.
   */
  escalated_at?: string;
  /**
   * When AdminBot saw that what this asked for is done or no longer applies: the failing job
   * recovered, the weekly line was written, the workshop deadlines went by. A resolved notification
   * leaves the dashboard and is marked read, so it also drains from the escalation queue.
   */
  resolved_at?: string;
};

/**
 * How long an important, unanswered nudge waits before the head professor is asked to chase it.
 *
 * Five days, in calendar days rather than business ones: it is a limit on how long somebody can be
 * unaware of something, and being away for a week is exactly the case worth catching.
 */
export const adminBotNudgeEscalateAfterDays = 5;

// ---------------------------------------------------------------------------
// Logistics requests
//
// The routine asks a member makes of the lab: sign these documents, write these recommendation
// letters, book me this meeting. Each has a fixed shape, which is why they are templates in the
// Control UI and one record type here rather than free-text tickets.
//
// A submitted request is a stored record, not a typed action -- storing one reaches nothing outside
// this service, so a member never waits on an approval to be heard. The one outbound step is the
// signed document going back, and that is `logistics.send_signed_document` above.
//
// The kinds are open-coded rather than one payload blob because an admin's queue sorts and filters
// on them, and because each kind carries different fields that the service validates separately.
// ---------------------------------------------------------------------------

export const adminBotLogisticsRequestKinds = [
  "document_signature",
  "recommendation_letters",
  "book_meeting",
] as const;

export type AdminBotLogisticsRequestKind = (typeof adminBotLogisticsRequestKinds)[number];

/**
 * Where a request stands, from the lab's side.
 *
 * `submitted` is the only status a member can create, and `withdrawn` the only one they can move it
 * to: everything between is the lab saying what it has done, and a requester grading their own
 * request would make the column useless to the people working through the list.
 */
export const adminBotLogisticsRequestStatuses = [
  "submitted",
  "in_progress",
  "completed",
  "declined",
  "withdrawn",
] as const;

export type AdminBotLogisticsRequestStatus = (typeof adminBotLogisticsRequestStatuses)[number];

/** Statuses that mean nobody is waiting on this request any more. */
export const adminBotLogisticsSettledStatuses = [
  "completed",
  "declined",
  "withdrawn",
] as const satisfies readonly AdminBotLogisticsRequestStatus[];

/** Calendar months on either side of a letter deadline. */
export const adminBotRecLetterChannelWindowMonths = 3;

/** The existing Slack channel managed by the letter-request sweep. */
export const ADMINBOT_REC_LETTER_CHANNEL = "help-rec-letters";

/**
 * A file travelling with a request, bytes and all.
 *
 * Base64 in the record rather than a blob store because there is no blob store: every other record
 * here is one JSON payload in one row, and a second storage system for the handful of PDFs a lab
 * signs each term would be more moving parts than the feature is worth. Two things keep that safe:
 * the size caps in `workflows/logistics/requests.ts`, and the fact that the bytes are dropped once
 * the request is settled -- see `clearSettledRequestFiles`. What is left then is this same record
 * with `size` and `name` intact and `data_base64` gone, which still reads as a complete history.
 */
export type AdminBotLogisticsAttachment = {
  name: string;
  /** Bytes of the decoded file, checked against the caps rather than trusted from the client. */
  size: number;
  /** As the browser reported it. Advisory: the service never executes or renders these. */
  content_type?: string;
  /** Standard base64, no data: prefix. Absent on a list read, and after the request is settled. */
  data_base64?: string;
};

/** One school on a recommendation letters request, as the member filled the row in. */
export type AdminBotLogisticsSchool = {
  school: string;
  /** yyyy-mm-dd. Application deadlines are informational and do not determine the letter deadline. */
  application_deadline?: string;
  /** HH:mm, in `deadline_timezone`. A date with no time is treated as end of that day. */
  application_deadline_time?: string;
  /** Required for new submissions/edits; optional here to allow reading legacy records. */
  letter_deadline?: string;
  letter_deadline_time?: string;
  /** IANA zone or AoE. Letter deadlines default to AoE (UTC−12), with a blank time due at 23:59. */
  deadline_timezone?: string;
  application_status?: string;
  letter_status?: string;
  program?: string;
  program_link?: string;
  notes?: string;
};

/** One line of what the member actually did, which is the part a letter template cannot supply. */
export type AdminBotLogisticsFact = {
  project: string;
  contribution: string;
};

/** One proposed meeting on a book-meeting request. */
export type AdminBotLogisticsMeeting = {
  purpose: string;
  /** yyyy-mm-ddTHH:mm as typed, read in `timezone`. */
  preferred_time?: string;
  timezone?: string;
  length_minutes?: number;
  /** When the member added the row, which is what decides order of service. */
  submitted_at?: string;
  /**
   * Where the member is, in their own words -- "Zurich", "IST time zone", "Pacific".
   *
   * Kept as free text next to the machine-readable `timezone` rather than folded into it, because
   * the call is placed by a human between flights: "Toronto" and "flexible after 6pm" are both
   * answers she can act on, and neither survives being parsed into an IANA zone.
   */
  city?: string;
  /**
   * The document of questions written before the call.
   *
   * Stored as the member typed it and validated separately -- see `doc-prep-link.ts`. A link that
   * nobody but its author can open is the failure this field exists to catch, so an unreachable
   * one is kept on the request rather than rejected at submit: the member needs to see what they
   * gave in order to fix its sharing.
   */
  doc_prep_url?: string;
  /**
   * Whether the member has messaged a "hello" on WhatsApp, so their number is findable there.
   *
   * Tri-state on purpose: `undefined` is "not answered", which is a different thing from "no" and
   * is what most rows in the sheet actually hold today.
   */
  whatsapp_hello?: boolean;
  /**
   * yyyy-mm-dd after which the call is no longer worth placing.
   *
   * Distinct from `preferred_time`: these calls are not booked into a slot, they are placed at a
   * trip break, so the useful question is not "when would you like it" but "how long does this
   * stay worth doing".
   */
  latest_ok_date?: string;
};

export type AdminBotLogisticsRequestInput = {
  kind: AdminBotLogisticsRequestKind;
  /** Document signature. */
  documents?: AdminBotLogisticsAttachment[];
  /** The document as a link, when it was asked for through the signature form and never uploaded. */
  document_url?: string;
  /** yyyy-mm-dd the signature is needed by, as typed on the signature form. End of that day, AoE. */
  signature_deadline?: string;
  description?: string;
  attachments?: AdminBotLogisticsAttachment[];
  /** Recommendation letters. */
  schools?: AdminBotLogisticsSchool[];
  facts?: AdminBotLogisticsFact[];
  cv_overleaf_url?: string;
  drive_folder_url?: string;
  /** Book meeting. */
  meetings?: AdminBotLogisticsMeeting[];
};

export type AdminBotLogisticsRequest = AdminBotLogisticsRequestInput & {
  id: string;
  /** Who asked. Taken from the session, never from the body: a request is signed by whoever sent it. */
  member_id: string;
  /** The roster name at submission time, so a queue stays readable after someone leaves. */
  member_name: string;
  status: AdminBotLogisticsRequestStatus;
  submitted_at: string;
  updated_at: string;
  /**
   * RFC3339 instant of the soonest thing this request is working towards, or absent when it names
   * none. Letters use only the earliest letter deadline. This comparison instant never replaces
   * the entered wall-clock date, time, or timezone shown to the user. Recomputed on letter reads
   * so legacy records cannot retain an application-based deadline.
   */
  deadline_at?: string;
  /**
   * What the lab sent back, signed.
   *
   * Kept only until it has been mailed and the request settled; what survives is the name and the
   * fact that it was sent, which is what an admin looking at an old request needs to know.
   */
  signed_documents?: AdminBotLogisticsAttachment[];
  /** When the signed document was mailed to the requester, and to which address. */
  signed_sent_at?: string;
  signed_sent_to?: string;
  /** When the stored file bytes were dropped, so a reader can tell "never had one" from "gone". */
  files_cleared_at?: string;
  /** What the lab said back, shown to the member. Set with the status. */
  resolution_note?: string;
  /** Which admin last moved the status, for the member reading "declined" and wondering who by. */
  decided_by?: string;
  decided_at?: string;
  /**
   * Who said a recommendation letter went in, when, and how. Set when the request is completed by
   * the student (after the overdue question or on their own) or by an admin; cleared when it is
   * reopened. Kept apart from `decided_by` because the professor reading "Submitted" wants to know
   * whether that is her own mark or the student's word.
   */
  confirmed_by?: string;
  confirmed_by_name?: string;
  confirmed_at?: string;
  confirmed_via?: AdminBotLetterConfirmationVia;
};

/**
 * How a letter came to be marked submitted. `member_after_reminder` is the student answering the
 * overdue question; `member` is the student marking it without having been asked; `admin` is the
 * professor or an admin moving the status.
 */
export const adminBotLetterConfirmationVias = ["member_after_reminder", "member", "admin"] as const;
export type AdminBotLetterConfirmationVia = (typeof adminBotLetterConfirmationVias)[number];
