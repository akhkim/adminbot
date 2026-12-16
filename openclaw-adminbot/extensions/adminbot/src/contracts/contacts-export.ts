// Contacts export: one group of lab members as a calendar guest list, a Google Contacts vCard
// file or an Outlook CSV.
//
// The lab keeps two addresses per person because they do two jobs. `correspondence_email` is the
// professional address the lab writes to; `calendar_email` is the Google account an invite has to
// reach, very often a personal Gmail. A guest list built from the wrong one lands invites in an
// inbox nobody checks for calendars, which is the problem this exists to remove.
//
// Pure and shared: the service picks the rows, the Collaborate panel formats them, and both import
// this file so the address order cannot differ between what the server checks and what is copied.

/** What the copied list is for. It decides which of a member's addresses leads. */
export type ContactsExportPurpose = "calendar" | "email";

/**
 * Which address to copy. "best" follows the purpose's own order (see `contactAddressFor`); the
 * others ask for one field by name, for the member who knows their list wants, say, everyone's
 * sign-in address. A person without that field keeps their best address so nobody drops out.
 */
export type ContactsExportAddress = "best" | "calendar" | "correspondence" | "account";

export const CONTACTS_EXPORT_ADDRESSES: readonly { value: ContactsExportAddress; label: string }[] =
  [
    { value: "best", label: "Best for the purpose" },
    { value: "calendar", label: "Calendar Gmail" },
    { value: "correspondence", label: "Correspondence email" },
    { value: "account", label: "Sign-in email" },
  ];

export type ContactsExportMember = {
  id: string;
  name: string;
  email?: string;
  calendar_email?: string;
  correspondence_email?: string;
};

/** One person in an export, with the address for each purpose already chosen. */
export type ContactsExportRow = {
  id: string;
  name: string;
  /** For calendar invites: the Google account first. */
  calendar?: string;
  /** For correspondence: the professional address first. */
  correspondence?: string;
  /** The address they sign in to AdminBot with, for a list that asks for it by name. */
  account?: string;
};

/** A group the viewer may export, with how many members it holds. */
export type ContactsExportGroup = { key: string; label: string; count: number };

export type ContactsExportGroupKind = "channel" | "project" | "type" | "member";

export type ContactsExportGroups = {
  channels: ContactsExportGroup[];
  projects: ContactsExportGroup[];
  types: ContactsExportGroup[];
  /** Names only, for picking people by hand; their addresses come with the export itself. */
  people: { id: string; name: string }[];
};

/** Hand-picked people per export: a lab-sized ceiling that keeps the query string short. */
export const CONTACTS_EXPORT_MAX_PEOPLE = 200;

export type ContactsExportResult = {
  group: { kind: ContactsExportGroupKind; key: string; label: string };
  contacts: ContactsExportRow[];
  /** In the group, but with no usable address on record. Named so somebody can chase them. */
  unreachable: { id: string; name: string }[];
};

// The member types the export offers as groups. Alumni are deliberately absent: the export is for
// the people the lab works with now (see `contactsExportIncludes`).
export const CONTACTS_EXPORT_MEMBER_TYPES = [
  { value: "full", label: "Full members" },
  { value: "own-pace-advisee", label: "Own-pace advisees" },
  { value: "coauthor-major", label: "Major coauthors" },
] as const;

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/u;

function usable(address: string | undefined): string | undefined {
  const trimmed = address?.trim();
  return trimmed && EMAIL.test(trimmed) ? trimmed : undefined;
}

/**
 * The address to use for one purpose, falling back through the others.
 *
 * Calendar takes the same order as the Calendar tab's guest sync (calendar, directory,
 * correspondence), so a list copied here matches the invites AdminBot itself would send.
 * Correspondence takes the professional address first and falls back to the directory address
 * before a personal calendar account, because a cs.toronto.edu address is still a work address.
 */
export function contactAddressFor(
  member: ContactsExportMember,
  purpose: ContactsExportPurpose,
): string | undefined {
  const order =
    purpose === "calendar"
      ? [member.calendar_email, member.email, member.correspondence_email]
      : [member.correspondence_email, member.email, member.calendar_email];
  for (const candidate of order) {
    const address = usable(candidate);
    if (address) {
      return address;
    }
  }
  return undefined;
}

export function contactsExportRow(member: ContactsExportMember): ContactsExportRow | undefined {
  const calendar = contactAddressFor(member, "calendar");
  const correspondence = contactAddressFor(member, "email");
  if (!calendar && !correspondence) {
    return undefined;
  }
  const account = usable(member.email);
  return {
    id: member.id,
    name: member.name,
    ...(calendar ? { calendar } : {}),
    ...(correspondence ? { correspondence } : {}),
    ...(account ? { account } : {}),
  };
}

/**
 * The address one row contributes. Calendar and correspondence are already resolved with their own
 * fallbacks; a sign-in address that is missing gives way to the purpose's best.
 */
export function contactsRowAddress(
  row: ContactsExportRow,
  purpose: ContactsExportPurpose,
  choice: ContactsExportAddress = "best",
): string | undefined {
  const best = purpose === "calendar" ? row.calendar : row.correspondence;
  switch (choice) {
    case "calendar":
      return row.calendar ?? best;
    case "correspondence":
      return row.correspondence ?? best;
    case "account":
      return row.account ?? best;
    default:
      return best;
  }
}

/**
 * Addresses for the "Add guests" or "To" box: comma-separated, each once.
 *
 * Calendar and Gmail both split a pasted list on commas, and both refuse a duplicate quietly, so
 * deduplicating here is what keeps the count the panel shows equal to the count that lands.
 */
export function contactsGuestList(
  rows: readonly ContactsExportRow[],
  purpose: ContactsExportPurpose,
  choice: ContactsExportAddress = "best",
): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const address = contactsRowAddress(row, purpose, choice);
    const key = address?.toLowerCase();
    if (address && key && !seen.has(key)) {
      seen.add(key);
      out.push(address);
    }
  }
  return out.join(", ");
}

function splitName(name: string): { first: string; last: string } {
  const parts = name.trim().split(/\s+/u);
  if (parts.length < 2) {
    return { first: parts[0] ?? "", last: "" };
  }
  return { first: parts.slice(0, -1).join(" "), last: parts.at(-1) ?? "" };
}

// RFC 6350 text escaping: a stray comma or semicolon in a name would otherwise start a new field.
function vcardText(value: string): string {
  return value
    .replace(/\\/gu, "\\\\")
    .replace(/\r?\n/gu, "\\n")
    .replace(/,/gu, "\\,")
    .replace(/;/gu, "\\;");
}

/**
 * A vCard 3.0 file Google Contacts and Apple Contacts both import.
 *
 * The professional address is WORK and comes first, so it becomes the contact's primary email; the
 * calendar account is HOME when it differs. `category` lands as a label, which is how a member
 * finds "everyone from #proj-x" again after the import.
 */
export function contactsVcard(rows: readonly ContactsExportRow[], category?: string): string {
  const cards = rows.map((row) => {
    const { first, last } = splitName(row.name);
    const lines = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      `FN:${vcardText(row.name)}`,
      `N:${vcardText(last)};${vcardText(first)};;;`,
    ];
    if (row.correspondence) {
      lines.push(`EMAIL;TYPE=INTERNET,WORK:${row.correspondence}`);
    }
    if (row.calendar && row.calendar.toLowerCase() !== row.correspondence?.toLowerCase()) {
      lines.push(`EMAIL;TYPE=INTERNET,HOME:${row.calendar}`);
    }
    if (category) {
      lines.push(`CATEGORIES:${vcardText(category)}`);
    }
    lines.push("END:VCARD");
    return lines.join("\r\n");
  });
  return cards.length ? `${cards.join("\r\n")}\r\n` : "";
}

// A cell a spreadsheet would read as a formula is prefixed so it stays text: the file is opened in
// Excel as often as it is imported, and a name is free text somebody else typed.
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(safe) ? `"${safe.replace(/"/gu, '""')}"` : safe;
}

/**
 * Outlook's contact-import CSV, using the column names its import wizard maps without asking.
 *
 * The professional address is "E-mail Address" (Outlook's primary) and the calendar account is
 * "E-mail 2 Address" when it differs.
 */
export function contactsOutlookCsv(rows: readonly ContactsExportRow[], category?: string): string {
  const header = ["First Name", "Last Name", "E-mail Address", "E-mail 2 Address", "Categories"];
  const lines = rows.map((row) => {
    const { first, last } = splitName(row.name);
    const second =
      row.calendar && row.calendar.toLowerCase() !== row.correspondence?.toLowerCase()
        ? row.calendar
        : "";
    return [first, last, row.correspondence ?? row.calendar ?? "", second, category ?? ""]
      .map(csvCell)
      .join(",");
  });
  return `${[header.join(","), ...lines].join("\r\n")}\r\n`;
}

/**
 * A new Google Calendar event with the guests already filled in: the shortest path from "these
 * people" to an invite, and the reason the calendar address leads. Opens in the member's own
 * Google session; nothing is created until they press Save there.
 */
export function contactsCalendarUrl(addresses: readonly string[], title?: string): string {
  const params = new URLSearchParams({ action: "TEMPLATE", add: addresses.join(",") });
  if (title) {
    params.set("text", title);
  }
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * A new email to the group in whatever mail app the member uses (Gmail, Outlook, Apple Mail).
 * Nothing is sent until they press Send there.
 */
export function contactsMailtoUrl(addresses: readonly string[], subject?: string): string {
  const to = addresses.map((address) => encodeURIComponent(address)).join(",");
  return `mailto:${to}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;
}

/**
 * The same new event in Outlook on the web, for members whose calendar is the university's
 * Microsoft 365 account rather than Google. Nothing is created until they press Save there.
 */
export function contactsOutlookEventUrl(addresses: readonly string[], title?: string): string {
  const params = new URLSearchParams({ to: addresses.join(",") });
  if (title) {
    params.set("subject", title);
  }
  return `https://outlook.office.com/calendar/deeplink/compose?${params.toString()}`;
}
