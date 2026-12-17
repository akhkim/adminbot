// Which of a member's addresses the lab writes to.
//
// The roster carries three, and they answer three different questions. `email` is the departmental
// identity the account is keyed by and the one governance requires to be @cs.toronto.edu;
// `calendar_email` is the Google identity an invite has to name to become an ACL; and
// `correspondence_email` is, in the field's own words, the address the lab writes to for outreach.
// They are routinely different -- on the current roster 65 of the 132 members who carry a
// correspondence address wrote a different one from their login, and several members who have no
// departmental mailbox at all have only this one.
//
// So a message *to a person* resolves here, while an invite or a sign-in does not. Pure, and in
// contracts/ rather than inside the service, because "where does mail to this member go" is a fact
// about the record that more than one sweep has to agree on.

/** Only the address fields matter; this takes any record that carries them. */
export type AdminBotAddressableMember = {
  email?: string;
  correspondence_email?: string;
};

/**
 * The roster field is free text filled in by hand, so a member with two addresses writes both into
 * it: "Arian.Khorasani@umontreal.ca / Ariankhorasani1@gmail.com" is a live value. Split on the
 * separators people actually use and take the first address that parses.
 *
 * First rather than all of them: the proposal, the approval card and the audit row each name one
 * recipient, and fanning one nudge out to two mailboxes would make "did we tell them" a question
 * with two answers. The preview prints what this resolved to, so a wrong pick shows up as a roster
 * fix rather than as a silent misdelivery.
 */
function firstAddress(value: string | undefined): string {
  if (typeof value !== "string") {
    return "";
  }
  for (const candidate of value.split(/[/,;\s]+/u)) {
    const trimmed = candidate.trim();
    // Deliberately not a validator: whatever reaches here is already on the roster, and a stricter
    // rule would silently drop an address the lab has been writing to by hand for months.
    if (trimmed.includes("@") && !trimmed.startsWith("@") && !trimmed.endsWith("@")) {
      return trimmed;
    }
  }
  return "";
}

/**
 * Where outreach to this member goes: the correspondence address, else the login address.
 *
 * Empty when neither is usable, which is a member the lab cannot mail -- the caller reports that as
 * a skip rather than inventing a destination.
 */
export function adminBotOutreachEmail(member: AdminBotAddressableMember): string {
  return firstAddress(member.correspondence_email) || firstAddress(member.email);
}

/** A Slack identity can be different from the mailbox receiving the guide. */
export function adminBotSlackInviteEmail(
  member: AdminBotAddressableMember & { slack_email?: string },
): string {
  return member.slack_email?.trim() || adminBotOutreachEmail(member);
}

type CalendarAddressable = AdminBotAddressableMember & { calendar_email?: string };

/**
 * Where the alumni check-in goes: the usual outreach address, else the Calendar email.
 *
 * Alumni only. A member who has left usually loses the departmental login, and the service refuses
 * a personal address as `correspondence_email` -- so the Gmail they gave for the lab calendar is
 * often the one mailbox on the record that still reaches them. For a current member the same
 * fallback would route lab outreach to a calendar-only account, which is why it stays opt-in.
 */
export function adminBotAlumniOutreachEmail(member: CalendarAddressable): string {
  return adminBotOutreachEmail(member) || firstAddress(member.calendar_email);
}

function addressesIn(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[/,;\s]+/u)
    .filter((candidate) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(candidate));
}

/** A Gmail address is always a Google account, so a calendar share to it always lands. */
export function adminBotIsGmailAddress(email: string): boolean {
  return /@(?:gmail|googlemail)\.com$/iu.test(email.trim());
}

/**
 * The Google account the lab calendar is shared with: the explicit Calendar email, else any Gmail
 * address on the record. Empty when neither exists.
 *
 * Never the departmental login. Google accepts a share to any address, but one that is not a
 * Google account cannot open the calendar -- the member sees "request access" while the audit
 * trail says they were invited. An empty answer is reported as "needs a Gmail" instead.
 */
export function adminBotCalendarShareEmail(member: CalendarAddressable): string {
  const explicit = addressesIn(member.calendar_email)[0];
  if (explicit) {
    return explicit;
  }
  return (
    [member.email, member.correspondence_email].flatMap(addressesIn).find(adminBotIsGmailAddress) ??
    ""
  );
}

/**
 * Calendar event destination: the share account above, else any saved address. An event invite,
 * unlike a share, still arrives by email at a non-Google address.
 */
export function adminBotCalendarEmail(member: CalendarAddressable): string {
  return (
    adminBotCalendarShareEmail(member) ||
    [member.email, member.correspondence_email].flatMap(addressesIn)[0] ||
    ""
  );
}
