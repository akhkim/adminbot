// The email to the finance office, as a Gmail compose link and a mailto: fallback.
//
// AdminBot never sends it. The link opens a draft in the member's own Gmail; they attach the
// receipts by hand and press send themselves. That keeps AdminBot out of the finance office's inbox
// entirely, needs no OAuth, and leaves the member responsible for what goes out under their name.
//
// The body is built from the claim alone, so the same claim always gives the same email.
import { claimRoute, filingMethod } from "../../contracts/reimbursement-steps.js";
import type {
  ReimbursementClaim,
  ReimbursementStepEvaluation,
} from "../../contracts/reimbursement-steps.js";
import { collectJustifications, formatJustifications } from "./justifications.js";
import { expenseLabel } from "./steps.js";

/**
 * Gmail's compose URL breaks somewhere past 8 KB depending on the browser; mail clients are worse
 * with mailto:. Past these, the body is cut to the essentials and the full summary goes as a file.
 */
export const GMAIL_URL_LIMIT = 7_500;
export const MAILTO_URL_LIMIT = 1_900;

export type ReimbursementEmailDraft = {
  to: string;
  subject: string;
  /** The full summary. Also offered as a file to attach when the link had to be shortened. */
  summary: string;
  body: string;
  /** True when the body in the links is the short form and says the full summary is attached. */
  shortened: boolean;
  gmail_url: string;
  mailto_url: string;
  /** Receipt file names, in claim order, for the member to attach. */
  attachments: string[];
};

function total(claim: ReimbursementClaim): string {
  const byCurrency = new Map<string, number>();
  for (const expense of claim.expenses) {
    const currency = expense.currency || "?";
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + expense.amount);
  }
  return (
    [...byCurrency].map(([currency, amount]) => `${amount.toFixed(2)} ${currency}`).join(" + ") ||
    "0.00"
  );
}

function subject(claim: ReimbursementClaim): string {
  if (claimRoute(claim) === "concur") {
    return `Concur review request · ${claim.fields.concur_report_reference?.trim() || "Report reference needed"}`;
  }
  const who = claim.fields.claimant_name || "Reimbursement";
  const trip = claim.fields.trip_title || claim.fields.trip_location || "travel";
  return `Reimbursement claim: ${who} - ${trip}${claim.fields.trip_dates ? ` (${claim.fields.trip_dates})` : ""}`;
}

export function buildClaimSummary(
  claim: ReimbursementClaim,
  evaluations: readonly ReimbursementStepEvaluation[],
): string {
  const field = (key: keyof ReimbursementClaim["fields"]) => claim.fields[key] || "-";
  const method = filingMethod(claim);
  const notes = formatJustifications(collectJustifications(evaluations));
  return [
    `Claimant: ${field("claimant_name")} (${field("claimant_title")})`,
    `Email: ${field("claimant_email")}`,
    `Mailing address: ${field("claimant_address")}`,
    `Funder: ${claim.funder ?? "-"}`,
    ...(claim.claimant_route ? [`Claimant: ${claim.claimant_route} to UofT`] : []),
    ...(claimRoute(claim) === "concur" && claim.fields.concur_report_reference
      ? [`Concur report: ${claim.fields.concur_report_reference}`]
      : []),
    `Trip: ${field("trip_title")}, ${field("trip_location")}, ${field("trip_dates")}`,
    ...(claim.funder === "DCS" ? [`Requested currency: ${field("currency")}`] : []),
    ...(method === "wire"
      ? ["Payment method: wire transfer"]
      : method === "cheque"
        ? ["Payment method: cheque"]
        : []),
    `Business purpose: ${field("purpose")}`,
    "",
    `Expenses (${claim.expenses.length}), total ${total(claim)}:`,
    ...claim.expenses.map(
      (expense, index) =>
        `${index + 1}. ${expense.category}: ${expenseLabel(expense)}${claim.funder === "DCS" && expense.pickup && expense.dropoff ? ` (${expense.pickup} to ${expense.dropoff})` : ""} - receipt: ${expense.receipt_name || "(none)"}`,
    ),
    ...(notes ? ["", notes] : []),
  ].join("\n");
}

function attachmentBlock(attachments: readonly string[]): string {
  return attachments.length
    ? [
        "Attached (in this order):",
        ...attachments.map((name, index) => `${index + 1}. ${name}`),
      ].join("\n")
    : "";
}

function composeBody(parts: readonly string[]): string {
  return parts.filter(Boolean).join("\n\n");
}

function gmailUrl(to: string, subjectLine: string, body: string): string {
  const params = new URLSearchParams({ view: "cm", fs: "1", to, su: subjectLine, body });
  return `https://mail.google.com/mail/?${params.toString()}`;
}

function mailtoUrl(to: string, subjectLine: string, body: string): string {
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subjectLine)}&body=${encodeURIComponent(body)}`;
}

export function buildReimbursementEmailDraft(params: {
  claim: ReimbursementClaim;
  evaluations: readonly ReimbursementStepEvaluation[];
  /** From the admin setting. Blank leaves the To line for the member to fill. */
  financeEmail: string;
}): ReimbursementEmailDraft {
  const { claim, evaluations } = params;
  const to = params.financeEmail.trim();
  const subjectLine = subject(claim);
  const method = filingMethod(claim);
  const review = claimRoute(claim) === "concur";
  const attachments = review
    ? []
    : claim.expenses.map((expense) => expense.receipt_name).filter(Boolean);
  if (method === "wire" || method === "cheque") {
    attachments.unshift("Signed DCS Expense Form");
  }
  const greeting = review
    ? "Hello,\n\nPlease review my prepared Concur report before I submit it."
    : "Hello,\n\nPlease find my reimbursement claim below. The signed form and receipts are attached.";
  const signoff = `Thank you,\n${claim.fields.claimant_name ?? ""}`.trim();
  // A delegate needs the report reference and purpose, including in the long-body fallback.
  const summary = review
    ? composeBody([
        `Report reference: ${claim.fields.concur_report_reference ?? ""}`,
        `Purpose: ${claim.fields.purpose ?? ""}`,
      ])
    : buildClaimSummary(claim, evaluations);
  const fullBody = review
    ? composeBody([greeting, summary, signoff])
    : composeBody([greeting, summary, attachmentBlock(attachments), signoff]);

  const fits = (body: string) =>
    gmailUrl(to, subjectLine, body).length <= GMAIL_URL_LIMIT &&
    mailtoUrl(to, subjectLine, body).length <= MAILTO_URL_LIMIT;

  let body = fullBody;
  let shortened = false;
  if (!fits(fullBody)) {
    shortened = true;
    const short = review
      ? composeBody([
          greeting,
          "The report reference and purpose are in the attached reimbursement-summary.txt.",
          signoff,
        ])
      : composeBody([
          greeting,
          ...(method === "wire" || method === "cheque"
            ? [
                `Requested payment: ${claim.fields.currency} by ${method}. Dates: ${claim.fields.trip_dates}.`,
              ]
            : []),
          `Claimant: ${claim.fields.claimant_name ?? "-"}. Trip: ${claim.fields.trip_title ?? "-"}. ` +
            `${claim.expenses.length} expense(s), total ${total(claim)}.`,
          "The full summary, including notes on items that do not fully meet the guidelines, is attached as reimbursement-summary.txt.",
          signoff,
        ]);
    body = short;
  }
  return {
    to,
    subject: subjectLine,
    summary,
    body,
    shortened,
    gmail_url: gmailUrl(to, subjectLine, body),
    mailto_url: mailtoUrl(to, subjectLine, body),
    attachments: shortened ? [...attachments, "reimbursement-summary.txt"] : attachments,
  };
}
