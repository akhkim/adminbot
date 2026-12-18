/**
 * Who a nudge about one paper goes to, read off the paper's own author order.
 *
 * Before this an admin who wanted a paper chased picked the people by hand, and anybody off the
 * nudge list was dropped by sendMemberNudge without anyone being asked instead -- so a paper whose
 * first author is on the no-nudge list was simply never chased. The rule here:
 *
 * 1. Walk `author_links` in print order. Skip anybody AdminBot must not or cannot ask: an author
 *    with no roster link (an outside coauthor), a member the caller excluded, an alumnus, the head
 *    professor, a member marked do-not-contact, a member on leave, a member off the nudge list, and
 *    a member with neither a live Slack account nor an email on file.
 * 2. The first author left is the primary recipient. Every further nudgeable author who sits at or
 *    before `throughPosition` (1-based, default 3) is added, so a paper whose first three authors
 *    are all reachable asks the three of them, while a paper whose only reachable author is fifth
 *    asks just that one.
 * 3. When nobody is left and at least one author was skipped *only* for being off the nudge list,
 *    the fallback is one email to every one of those authors who has an address, To and CC on the
 *    same message, prefaced by an apology. One message to the group is the smallest intrusion that
 *    still gets the paper an owner: nobody is singled out and nobody gets a DM.
 *
 * An alumnus is passed over exactly like an off-list member -- the next author is asked, and the
 * preview says "member is alumni", the reason sendMemberNudge gives -- but is not in the group
 * email: "AdminBot does not chase people who have left" is a rule of the system, not a list
 * choice, and the fallback must not become a way round it.
 *
 * Every message is signed "-- AdminBot" by the shared renderer (workflows/nudges/nudge-format.ts),
 * never with the sending admin's name: the nudge is the lab's system asking, whoever pressed it.
 *
 * Outside coauthors are never in the fallback. They are not on the roster's nudge list at all --
 * the list is the lab deciding whom it may write to unprompted, and they were never on it.
 *
 * The member's own Slack "stop" (`slack_stop_at`) covers optional nudges only, and a paper nudge
 * is lab work, so it does not skip anybody here; it does not change the channel either. The
 * admin-owned `do_not_contact` is the hard opt-out and keeps a member out of the fallback too.
 *
 * Pure: the service supplies the paper and the roster and does every send.
 */
import {
  adminBotIsAlumniMember,
  adminBotReceivesNudges,
  type AdminBotLabMember,
  type AdminBotMemberNudgeChannel,
  type AdminBotPaperAuthorLink,
} from "../../contracts/actions.js";
import { adminBotOutreachEmail } from "../../contracts/member-outreach-email.js";

/** Default for `throughPosition`: the first nudgeable author, plus any others among the first 3. */
export const PAPER_NUDGE_DEFAULT_THROUGH_POSITION = 3;
/** The highest `throughPosition` a caller may ask for. Past this it is a mailing list. */
export const PAPER_NUDGE_MAX_THROUGH_POSITION = 10;

export const PAPER_NUDGE_GROUP_PREFACE =
  "You're all on AdminBot's no-nudge list, so sorry to bother you, but this paper needs one of you to act:";

export type PaperNudgeSkipReason =
  | "external_author"
  | "member_not_found"
  | "excluded"
  | "duplicate_author"
  | "alumni"
  | "head_professor"
  | "do_not_contact"
  | "on_leave"
  | "not_on_nudge_list"
  | "no_contact_channel"
  | "beyond_through_position";

export type PaperNudgeSkip = {
  /** 1-based author position, as the paper prints it. */
  position: number;
  name: string;
  member_id?: string;
  reason: PaperNudgeSkipReason;
  /** The reason in words; where sendMemberNudge has its own wording for it, the same words. */
  detail: string;
};

const SKIP_DETAIL: Record<PaperNudgeSkipReason, string> = {
  external_author: "author is not linked to a lab member",
  member_not_found: "member not found",
  excluded: "excluded by the caller",
  duplicate_author: "same member listed earlier",
  // sendMemberNudge's words, so the preview and a live skip read the same.
  alumni: "member is alumni",
  head_professor: "member is the head professor",
  do_not_contact: "member is marked do-not-contact",
  on_leave: "member is on leave",
  not_on_nudge_list: "member is not on the nudge list",
  no_contact_channel: "member has no Slack account or email on file",
  beyond_through_position: "after through_position, and an earlier author is already asked",
};

export type PaperNudgeRecipient = {
  position: number;
  name: string;
  member_id: string;
  channel: AdminBotMemberNudgeChannel;
};

export type PaperNudgeGroupEmail = {
  /** Every address on the one message, in author order. The first is To; the rest are CC. */
  to: string;
  cc: string[];
  member_ids: string[];
  preface: string;
};

export type PaperNudgePlan =
  | {
      mode: "authors";
      recipients: PaperNudgeRecipient[];
      skipped: PaperNudgeSkip[];
    }
  | {
      mode: "group_email";
      group_email: PaperNudgeGroupEmail;
      skipped: PaperNudgeSkip[];
    }
  | {
      mode: "none";
      /** Why nobody can be asked, in a sentence an admin can act on. */
      error: string;
      skipped: PaperNudgeSkip[];
    };

export type PaperNudgeRoutingInput = {
  /** In print order. */
  authorLinks: readonly AdminBotPaperAuthorLink[];
  members: ReadonlyMap<string, AdminBotLabMember>;
  headProfessorMemberId?: string;
  excludeMemberIds?: readonly string[];
  throughPosition?: number;
  /** Ignore author position, but never contact anyone off the nudge list. */
  allEligible?: boolean;
  /** "auto" (default): Slack when the member has a live Slack account, else email. */
  channel?: "auto" | AdminBotMemberNudgeChannel;
};

function hasLiveSlack(member: AdminBotLabMember): boolean {
  return Boolean(member.slack_user_id?.trim()) && !member.slack_deactivated_at?.trim();
}

function channelFor(
  member: AdminBotLabMember,
  preference: PaperNudgeRoutingInput["channel"],
): AdminBotMemberNudgeChannel | undefined {
  const slack = hasLiveSlack(member);
  const email = Boolean(adminBotOutreachEmail(member));
  if (preference === "slack") {
    return slack ? "slack" : undefined;
  }
  if (preference === "email") {
    return email ? "email" : undefined;
  }
  return slack ? "slack" : email ? "email" : undefined;
}

/** Why AdminBot may never ask this member, whatever the list says; undefined when it may. */
function hardSkip(
  member: AdminBotLabMember,
  headProfessorMemberId: string | undefined,
): PaperNudgeSkipReason | undefined {
  if (adminBotIsAlumniMember(member)) {
    return "alumni";
  }
  if (headProfessorMemberId && member.id === headProfessorMemberId) {
    return "head_professor";
  }
  if (member.do_not_contact === true) {
    return "do_not_contact";
  }
  if (member.status === "on_leave") {
    return "on_leave";
  }
  return undefined;
}

export function clampThroughPosition(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return PAPER_NUDGE_DEFAULT_THROUGH_POSITION;
  }
  return Math.min(PAPER_NUDGE_MAX_THROUGH_POSITION, Math.max(1, Math.floor(value)));
}

export function resolvePaperNudgeRouting(input: PaperNudgeRoutingInput): PaperNudgePlan {
  const throughPosition = input.allEligible
    ? input.authorLinks.length
    : clampThroughPosition(input.throughPosition);
  const excluded = new Set((input.excludeMemberIds ?? []).map((id) => id.trim()).filter(Boolean));
  const headProfessor = input.headProfessorMemberId?.trim() || undefined;
  const skipped: PaperNudgeSkip[] = [];
  const recipients: PaperNudgeRecipient[] = [];
  // Off the nudge list and otherwise askable: the fallback's audience, in author order.
  const offList: Array<{ position: number; member: AdminBotLabMember }> = [];
  const seen = new Set<string>();

  input.authorLinks.forEach((link, index) => {
    const position = index + 1;
    const name = link.name?.trim() || `Author ${position}`;
    const memberId = link.member_id?.trim();
    const skip = (reason: PaperNudgeSkipReason) =>
      skipped.push({
        position,
        name,
        ...(memberId ? { member_id: memberId } : {}),
        reason,
        detail: SKIP_DETAIL[reason],
      });
    if (!memberId) {
      skip("external_author");
      return;
    }
    // A co-first author linked twice is one person; asking them twice is the same nudge twice.
    if (seen.has(memberId)) {
      skip("duplicate_author");
      return;
    }
    seen.add(memberId);
    if (excluded.has(memberId)) {
      skip("excluded");
      return;
    }
    const member = input.members.get(memberId);
    if (!member) {
      skip("member_not_found");
      return;
    }
    const hard = hardSkip(member, headProfessor);
    if (hard) {
      skip(hard);
      return;
    }
    if (!adminBotReceivesNudges(member)) {
      offList.push({ position, member });
      skip("not_on_nudge_list");
      return;
    }
    const channel = channelFor(member, input.channel);
    if (!channel) {
      skip("no_contact_channel");
      return;
    }
    // The first reachable author is always asked, wherever they sit; the rest only up to the cut.
    if (recipients.length > 0 && position > throughPosition) {
      skip("beyond_through_position");
      return;
    }
    recipients.push({ position, name, member_id: member.id, channel });
  });

  if (recipients.length > 0) {
    return { mode: "authors", recipients, skipped };
  }
  if (input.allEligible && offList.length > 0) {
    return {
      mode: "none",
      error: "No eligible authors. Check the skipped authors before retrying.",
      skipped,
    };
  }
  if (offList.length > 0) {
    const addressed = offList.flatMap(({ member }) => {
      const address = adminBotOutreachEmail(member);
      return address ? [{ member_id: member.id, address }] : [];
    });
    if (addressed.length === 0) {
      return {
        mode: "none",
        error:
          "Every linked author is off the nudge list and none of them has an email on file, so there is nobody to write to. Add an email to one of their profiles, or put one of them on the nudge list.",
        skipped,
      };
    }
    // Two members sharing one mailbox would otherwise be listed twice on the same message.
    const addresses = [...new Set(addressed.map((entry) => entry.address))];
    return {
      mode: "group_email",
      group_email: {
        to: addresses[0]!,
        cc: addresses.slice(1),
        member_ids: addressed.map((entry) => entry.member_id),
        preface: PAPER_NUDGE_GROUP_PREFACE,
      },
      skipped,
    };
  }
  return {
    mode: "none",
    error:
      input.authorLinks.length === 0 || input.authorLinks.every((link) => !link.member_id?.trim())
        ? "No author on this paper is linked to a lab member. Link the authors (POST /papers/author-links/backfill, or edit the paper) and try again."
        : "No linked author can be nudged: each one is excluded, has left, is the head professor, is marked do-not-contact, is on leave, or has no Slack or email on file.",
    skipped,
  };
}

/** The group email's message: the apology, then the admin's text. The renderer signs it. */
export function paperNudgeGroupEmailBody(message: string): string {
  return `${PAPER_NUDGE_GROUP_PREFACE}\n\n${message.trim()}`;
}
