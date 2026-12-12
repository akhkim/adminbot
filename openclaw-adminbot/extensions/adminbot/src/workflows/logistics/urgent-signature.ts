// A signature request read against the clock: is it close enough that the head professor should
// hear about it now rather than whenever the form's own notifications get round to it.
//
// Pure, like rec-letter-reminders.ts: the request and the instant arrive as arguments and the
// result is a decision. The service resolves the recipient and does the sending.

import {
  adminBotLogisticsSettledStatuses,
  type AdminBotLogisticsRequest,
} from "../../contracts/actions.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SETTLED = new Set<string>(adminBotLogisticsSettledStatuses);

/**
 * How many calendar days out a signature request counts as urgent.
 *
 * Three, matching the letter reminder window. Override with ADMINBOT_URGENT_SIGNATURE_DAYS; a
 * value that is not a whole number from 0 to 30 is ignored rather than trusted, because a typo
 * that widened this to "always" would mail the head professor about every request.
 */
export const adminBotUrgentSignatureDefaultLeadDays = 3;

export function resolveUrgentSignatureLeadDays(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.ADMINBOT_URGENT_SIGNATURE_DAYS?.trim();
  if (!raw || !/^\d{1,2}$/u.test(raw)) {
    return adminBotUrgentSignatureDefaultLeadDays;
  }
  const days = Number(raw);
  return days <= 30 ? days : adminBotUrgentSignatureDefaultLeadDays;
}

export type StoredSignatureDue = {
  request_id: string;
  member_id: string;
  member_name: string;
  deadline_at: string;
  days_until: number;
  documents: string[];
  /** The Drive link the member filed, when the request names one instead of an upload. */
  document_url?: string;
  description?: string;
};

/**
 * Open signature requests already filed in AdminBot whose deadline is inside the window.
 *
 * The same reading as the letter reminder -- whole days from the instant, floored, late side open
 * -- but only "waiting" requests count: anything completed, declined or withdrawn is not waiting
 * on a signature any more. Soonest first.
 */
export function storedSignaturesDue(
  requests: readonly AdminBotLogisticsRequest[],
  now: Date,
  leadDays: number = adminBotUrgentSignatureDefaultLeadDays,
): StoredSignatureDue[] {
  return requests
    .filter((request) => request.kind === "document_signature" && !SETTLED.has(request.status))
    .flatMap((request) => {
      const deadlineMs = request.deadline_at ? Date.parse(request.deadline_at) : Number.NaN;
      if (!request.deadline_at || !Number.isFinite(deadlineMs)) {
        return [];
      }
      const daysUntil = Math.floor((deadlineMs - now.getTime()) / DAY_MS);
      if (daysUntil < 0 || daysUntil > leadDays) {
        return [];
      }
      const description = request.description?.trim();
      const documentUrl = request.document_url?.trim();
      return [
        {
          request_id: request.id,
          member_id: request.member_id,
          member_name: request.member_name,
          deadline_at: request.deadline_at,
          days_until: daysUntil,
          documents: (request.documents ?? []).map((doc) => doc.name),
          ...(documentUrl ? { document_url: documentUrl } : {}),
          ...(description ? { description } : {}),
        },
      ];
    })
    .toSorted(
      (a, b) =>
        a.deadline_at.localeCompare(b.deadline_at) || a.request_id.localeCompare(b.request_id),
    );
}

/** Say-once key: the request and the deadline it carried, so a moved date re-arms it. */
export function storedSignatureLedgerSubject(due: StoredSignatureDue): string {
  return `signature|${due.request_id}|${due.deadline_at}`;
}

function whenLabel(daysUntil: number): string {
  return daysUntil <= 0 ? "today" : daysUntil === 1 ? "tomorrow" : `in ${daysUntil} days`;
}

export function storedSignatureNotice(
  due: readonly StoredSignatureDue[],
  portalUrl?: string,
): { subject: string; body: string } {
  const first = due[0];
  const subject =
    due.length === 1 && first
      ? `Signature needed from ${first.member_name}: due ${whenLabel(first.days_until)}`
      : `${due.length} signature requests are waiting`;
  const lines = due.flatMap((entry) => [
    `• ${entry.member_name} — due ${entry.deadline_at.slice(0, 10)} (${whenLabel(entry.days_until)})`,
    ...(entry.documents.length ? [`  Document: ${entry.documents.join(", ")}`] : []),
    ...(entry.document_url ? [`  Document: ${entry.document_url}`] : []),
    ...(entry.description ? [`  Context: ${entry.description}`] : []),
  ]);
  return {
    subject,
    body: [
      "These document signature requests are waiting for a signature:",
      "",
      ...lines,
      ...(portalUrl ? ["", `Open them in AdminBot: ${portalUrl}`] : []),
    ].join("\n"),
  };
}
