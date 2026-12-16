/**
 * How a nudge reads when it arrives, on Slack and by email. sendMemberNudge renders every nudge
 * through here, so one change reaches every sweep and the admin's hand-written nudge alike.
 *
 * Two rules sit with the formatting because they are about what the recipient sees:
 *
 * - **A nudge comes from AdminBot.** The server signs every one "-- AdminBot", and strips a personal
 *   sign-off ("Thanks, Ayush", "- Ayush") or a line where the triggering admin introduces themself
 *   ("This is Ayush"). A nudge that reads as one admin chasing a student is a different message
 *   from the lab's system asking, and it is the second one the lab wants to send. Who pressed the
 *   button is still in the audit log; the recipient just does not see it.
 * - **Nothing goes out as one raw blob.** Slack gets mrkdwn: a bold title, the paragraphs, bullets
 *   as bullets, and the link as a link. Email gets a plain-text part and an HTML part, the HTML
 *   built from the same text by connectors/email-html.ts, with the link as a button.
 *
 * Pure: the same input renders the same output, so both channels are snapshot-tested.
 */
import { renderEmailBodyHtml } from "../../connectors/email-html.js";

export const NUDGE_SIGNATURE = "AdminBot";

export type NudgeLink = { url: string; label: string };

export type NudgeRenderInput = {
  /** One line naming what this is about. Optional: a sweep that has none renders without it. */
  title?: string;
  /** The message, already cleaned by cleanNudgeMessage. */
  message: string;
  link?: NudgeLink;
};

// Closing words a sign-off starts with. Matched only at the very end of the message, so "thanks for
// the draft" in the middle of a paragraph is left alone.
const CLOSERS = [
  "thanks",
  "thank you",
  "thanks so much",
  "many thanks",
  "thx",
  "best",
  "best wishes",
  "best regards",
  "regards",
  "kind regards",
  "warm regards",
  "cheers",
  "warmly",
  "sincerely",
  "yours",
];
// Case-insensitive on the first letter only, written out rather than with the `i` flag: under
// `iu` the \p{Lu} in NAME_WORDS matches lowercase too, and "Thanks, see you soon" would then read
// as a closing plus a name.
const CLOSER = `(?:${CLOSERS.map(
  (word) => `[${word[0]!.toUpperCase()}${word[0]}]${word.slice(1).replace(/ /gu, "\\s+")}`,
).join("|")})`;
// A person's name as a sign-off writes it: one to three capitalized words.
const NAME_WORDS = String.raw`\p{Lu}[\p{L}'.-]*(?:\s+\p{Lu}[\p{L}'.-]*){0,2}`;
const DASH = String.raw`[-–—~]{1,2}`;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** "Ayush Nangia" -> ["Ayush Nangia", "Ayush"]: how the admin would sign or introduce themself. */
function nameVariants(names: readonly string[]): string[] {
  const variants = new Set<string>();
  for (const name of names) {
    const full = name.trim().replace(/\s+/gu, " ");
    if (full.length < 2) {
      continue;
    }
    variants.add(full);
    const first = full.split(" ")[0];
    if (first && first.length >= 2) {
      variants.add(first);
    }
  }
  // Longest first, so "Ayush Nangia" is removed whole rather than leaving "Nangia" behind.
  return [...variants].sort((a, b) => b.length - a.length);
}

/**
 * True for a trailing line that is a sign-off rather than part of the message. `afterName` is set
 * once a name line below it was removed, which is the only time a bare "Thanks," is a sign-off
 * and not the message's own last word.
 */
function isSignOffLine(line: string, names: readonly string[], afterName: boolean): boolean {
  const text = line.trim();
  if (!text) {
    return false;
  }
  const named = names.map(escapeRegExp).join("|");
  const patterns = [
    // "Thanks, Ayush" / "Best -- Ayush Nangia". Punctuation is required between the two, so a last
    // line like "Best paper award" is not read as a closing.
    new RegExp(`^${CLOSER}(?:,|!|\\s*${DASH})\\s*${NAME_WORDS}[.!]?$`, "u"),
    // "-- Ayush" / "\u2014 Ayush N." / "~ Ayush". Not a single "-": that is a bullet ("- Upload Slides").
    new RegExp(`^(?:--|\u2013|\u2014|~)\\s*${NAME_WORDS}[.!]?$`, "u"),
    // Our own signature, so a message that already carries it is not signed twice.
    new RegExp(`^(?:${DASH}\\s*)?${NUDGE_SIGNATURE}[.!]?$`, "iu"),
  ];
  if (afterName) {
    // "Thanks," on its own line, above the name that was just removed.
    patterns.push(new RegExp(`^${CLOSER}[,.!]*$`, "u"));
  }
  if (named) {
    // The sender's name, bare, after a dash, or after a closer with no comma ("Cheers Ayush").
    patterns.push(new RegExp(`^(?:-\\s*|${CLOSER}\\s+)?(?:${named})[.!]?$`, "iu"));
  }
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * The message as AdminBot will send it: no personal sign-off at the end, and no sentence where
 * the triggering admin names themself. `senderNames` are that admin's names; an unnamed caller (a
 * sweep) still has a generic closing like "Thanks, Ayush" removed.
 */
export function cleanNudgeMessage(
  message: string,
  senderNames: readonly string[] = [],
): { message: string; stripped: boolean } {
  const names = nameVariants(senderNames);
  const lines = message.replaceAll("\r\n", "\n").trim().split("\n");
  let stripped = false;
  // At most two lines ("Thanks," then "Ayush"), and never the whole message.
  for (let removed = 0; removed < 2 && lines.length > 1; removed += 1) {
    while (lines.length > 1 && !lines.at(-1)!.trim()) {
      lines.pop();
    }
    if (lines.length > 1 && isSignOffLine(lines.at(-1)!, names, removed > 0)) {
      lines.pop();
      stripped = true;
    } else {
      break;
    }
  }
  let text = lines.join("\n").trimEnd();
  // A one-line message ending in ", thanks Ayush" or " - Ayush".
  if (names.length > 0) {
    const named = names.map(escapeRegExp).join("|");
    const inline = new RegExp(
      `(?:[,.!]?\\s+(?:${CLOSER})[,]?\\s+|\\s+${DASH}\\s*)(?:${named})[.!]?$`,
      "iu",
    );
    if (inline.test(text)) {
      text = text.replace(inline, "").trimEnd();
      stripped = true;
    }
    // "This is Ayush." / "I'm Ayush from the lab," / "Ayush here." -- the admin naming themself.
    const selfIntro = new RegExp(
      `(?:^|(?<=[.!?\\n]\\s*)|(?<=^(?:hi|hello|hey|dear)[^,\\n]*,\\s*))(?:(?:this is|it's|it is|i'm|i am)\\s+(?:${named})|(?:${named})\\s+here)\\b[^.!?,\\n]*[.!?,]?[ \\t]*`,
      "giu",
    );
    const withoutIntro = text.replace(selfIntro, "");
    if (withoutIntro !== text) {
      text = withoutIntro.replace(/[ \t]+\n/gu, "\n").trim();
      stripped = true;
    }
  }
  return { message: text.trim() || message.trim(), stripped };
}

/** `[label](url)` -> Slack's `<url|label>`, and "- " bullets -> "•". */
function toSlackMrkdwn(text: string): string {
  return text
    .replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/gu, "<$2|$1>")
    .replace(/^(\s*)[-*] +/gmu, "$1• ")
    .replace(/\*\*([^*\n]+)\*\*/gu, "*$1*");
}

/** Slack mrkdwn: bold title, the message, the link, signed. */
export function renderSlackNudge(input: NudgeRenderInput): string {
  const parts: string[] = [];
  if (input.title?.trim()) {
    parts.push(`*${input.title.trim().replace(/\*/gu, "")}*`);
  }
  parts.push(toSlackMrkdwn(input.message.trim()));
  if (input.link) {
    parts.push(`<${input.link.url}|${input.link.label.replace(/[|>]/gu, "")}>`);
  }
  parts.push(`-- ${NUDGE_SIGNATURE}`);
  return parts.join("\n\n");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Email: a plain-text part and an HTML part, both from the same message. */
export function renderEmailNudge(input: NudgeRenderInput): { body: string; body_html: string } {
  const message = input.message.trim();
  const textParts = [message];
  if (input.link) {
    textParts.push(`${input.link.label}: ${input.link.url}`);
  }
  textParts.push(`-- ${NUDGE_SIGNATURE}`);
  const htmlParts = [renderEmailBodyHtml(message)];
  if (input.link) {
    // A button rather than a bare URL: the one thing the mail asks the reader to do is open it.
    htmlParts.push(
      `<p><a href="${escapeHtml(input.link.url)}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#1f6feb;color:#ffffff;text-decoration:none;font-weight:600">${escapeHtml(input.link.label)}</a></p>`,
    );
  }
  htmlParts.push(`<p>-- ${NUDGE_SIGNATURE}</p>`);
  return { body: textParts.join("\n\n"), body_html: htmlParts.join("") };
}
