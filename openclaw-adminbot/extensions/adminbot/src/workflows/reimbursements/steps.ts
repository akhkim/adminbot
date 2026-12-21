// The step-by-step reimbursement prep: which checks each step shows, and when a step may be
// confirmed.
//
// Nothing here decides whether a rule passes. Every rule item comes from one run of
// checkReimbursementPackage over evidence derived from the claim, so the steps and the forms
// generator can never disagree about the same rule. This module only sorts those findings into
// steps, adds the claim fields and yes/no questions that feed them, and splits R1.2 into the
// elements of a hotel folio (hotel-receipt.ts).
//
// Pure and dependency-free apart from the contracts and check.ts, so the page imports it too and
// re-evaluates a step on every keystroke without a round trip.
import {
  rulesForFunder,
  type AdminBotReimbursementFunder,
  type AdminBotReimbursementEvidence,
  type AdminBotReimbursementFinding,
  type AdminBotReimbursementRule,
} from "../../contracts/reimbursement-rules.js";
import {
  CLAIMANT_ROUTE_HINT,
  claimRoute,
  CLAIMANT_ROUTE_RULE,
  REIMBURSEMENT_CLAIM_FIELDS,
  REIMBURSEMENT_STEP_IDS,
  isReimbursementExpenseCategory,
  isReimbursementStepId,
  type HotelReceiptFacts,
  type ReimbursementAnswerFlag,
  type ReimbursementClaim,
  type ReimbursementClaimantRoute,
  type ReimbursementClaimExpense,
  type ReimbursementClaimField,
  type ReimbursementClaimPatch,
  type ReimbursementExpenseCategory,
  type ReimbursementReturnReason,
  type ReimbursementStepEvaluation,
  type ReimbursementStepId,
  type ReimbursementStepItem,
} from "../../contracts/reimbursement-steps.js";
import { checkReimbursementPackage } from "./check.js";
import { HOTEL_RECEIPT_ELEMENTS, assessHotelReceipt } from "./hotel-receipt.js";

type EvidenceFlag = {
  [K in keyof AdminBotReimbursementEvidence]-?: NonNullable<
    AdminBotReimbursementEvidence[K]
  > extends boolean
    ? K
    : never;
}[keyof AdminBotReimbursementEvidence];

/** A rule shown on a step, and how the member clears it. */
type StepRule = {
  rule: string;
  /** The statement the member ticks to say the rule is met. Absent when the claim derives it. */
  answer?: ReimbursementAnswerFlag;
  /** Shown only while this evidence flag is true: a yes answer, or a fact read off the claim. */
  gate?: EvidenceFlag;
  /** Shown only when the claim has an expense in this category. */
  needs?: ReimbursementExpenseCategory;
  /** Shown only while failing: its trigger is something the step cannot see (a date window). */
  onlyWhenFailing?: boolean;
};

/** A yes/no question whose answer decides which rules apply. */
type StepQuestion = {
  flag: ReimbursementAnswerFlag;
  question: string;
  needs?: ReimbursementExpenseCategory;
  /** Asked only of claims this funder pays. */
  funder?: AdminBotReimbursementFunder;
};

export type ReimbursementStepDefinition = {
  id: ReimbursementStepId;
  title: string;
  /** One line under the title saying what this step is for. */
  intro: string;
  category?: ReimbursementExpenseCategory;
  fields: ReadonlyArray<{ field: ReimbursementClaimField; label: string; required: boolean }>;
  questions: readonly StepQuestion[];
  rules: readonly StepRule[];
};

export const REIMBURSEMENT_STEPS: readonly ReimbursementStepDefinition[] = [
  {
    id: "funder",
    title: "Who is paying",
    intro:
      "DCS and MPI IS have different rules, and some contradict each other. Pick the one paying.",
    fields: [],
    // The grant-restriction question (R0.3) was dropped: claimants are not the ones who track
    // whether a grant category is open, so it only ever got a guessed answer.
    questions: [],
    rules: [],
  },
  {
    id: "trip",
    title: "Trip details",
    intro: "Where, when and why. These go on the claim form exactly as written.",
    fields: [
      { field: "trip_title", label: "Trip or event name", required: true },
      { field: "trip_location", label: "City and country", required: true },
      { field: "trip_dates", label: "Travel dates", required: true },
      { field: "trip_end_date", label: "Date you got back (YYYY-MM-DD)", required: true },
      { field: "purpose", label: "Business purpose", required: true },
      { field: "currency", label: "Currency you are claiming in", required: true },
    ],
    questions: [
      {
        flag: "mixed_personal_business",
        question: "Did the trip mix personal and business travel?",
      },
      {
        flag: "has_legs_away_from_home",
        question: "Did the trip have more than one leg away from home?",
      },
      { flag: "trip_extends_beyond_event", question: "Did you stay longer than the event?" },
      { flag: "split_funding", question: "Is anyone else paying for part of this trip?" },
    ],
    rules: [
      { rule: "R1.5", answer: "business_purpose_per_item" },
      {
        rule: "R2.1",
        answer: "business_portion_quote_at_booking",
        gate: "mixed_personal_business",
      },
      { rule: "R2.2", answer: "quote_and_invoice_comparable", gate: "mixed_personal_business" },
      { rule: "R2.5", answer: "approver_notified_before_booking", gate: "mixed_personal_business" },
      { rule: "R2.3", answer: "purpose_per_leg", gate: "has_legs_away_from_home" },
      { rule: "R2.4", answer: "no_personal_day_claims", gate: "trip_extends_beyond_event" },
      { rule: "R-DCS.2" },
      { rule: "R-DCS.8", answer: "split_funding_declared", gate: "split_funding" },
      { rule: "R-MPI.2", answer: "reason_for_refund_stated" },
      { rule: "R-MPI.11", answer: "director_approved_before_trip" },
    ],
  },
  {
    id: "claimant",
    title: "About you",
    intro:
      "A claim is always for yourself: your name and email come from your AdminBot profile. Payment goes to the address below.",
    fields: [
      { field: "claimant_name", label: "Your full name", required: true },
      { field: "claimant_email", label: "Your email", required: true },
      { field: "claimant_address", label: "Your mailing address", required: true },
      {
        field: "claimant_title",
        label: "Your role (e.g. PhD student, visiting researcher)",
        required: true,
      },
    ],
    questions: [
      {
        flag: "payment_by_wire",
        question: "Do you want the payment by international wire?",
        funder: "DCS",
      },
    ],
    rules: [
      { rule: "R-DCS.5", answer: "payment_address_confirmed" },
      { rule: "R-DCS.10", answer: "institutional_email" },
      { rule: "R-DCS.14", answer: "wire_form_payee_bank_only", gate: "payment_by_wire" },
      { rule: "R-MPI.1", answer: "private_address_matches_bank" },
    ],
  },
  {
    id: "flights",
    title: "Flights and trains",
    intro: "Add each ticket. The boarding pass or e-ticket is the proof you travelled.",
    category: "flights",
    fields: [],
    questions: [
      {
        flag: "claims_airfare",
        question: "Is any of it airfare (not only rail)?",
        needs: "flights",
      },
      { flag: "premium_cabin", question: "Did you fly business or first class?", needs: "flights" },
    ],
    rules: [
      { rule: "R1.3", answer: "travel_occurred_evidence", needs: "flights" },
      {
        rule: "R3.4",
        answer: "airfare_self_purchased",
        gate: "claims_airfare",
        needs: "flights",
      },
      { rule: "R2.7", answer: "booked_14_days_ahead", needs: "flights" },
      { rule: "R2.6", answer: "premium_pre_authorised", gate: "premium_cabin", needs: "flights" },
    ],
  },
  {
    id: "hotel",
    title: "Hotel",
    intro: "Hotel receipts are what finance sends back most. Check each folio against the list.",
    category: "hotel",
    fields: [],
    questions: [
      {
        flag: "accommodation_booked_for_others",
        question: "Did you pay for anyone else's room?",
        needs: "hotel",
      },
      { flag: "accommodation_shared", question: "Did you share the room?", needs: "hotel" },
      {
        flag: "lab_group_lodging_arranged",
        question: "Did the lab arrange group accommodation (e.g. an Airbnb) for this trip?",
        needs: "hotel",
        funder: "DCS",
      },
    ],
    rules: [
      {
        rule: "R3.1",
        answer: "accommodation_payer_seniority_ok",
        gate: "accommodation_booked_for_others",
        needs: "hotel",
      },
      {
        rule: "R3.3",
        answer: "shared_accommodation_on_senior_card",
        gate: "accommodation_shared",
        needs: "hotel",
      },
      { rule: "R-DCS.12", needs: "hotel", onlyWhenFailing: true },
    ],
  },
  {
    id: "transport",
    title: "Local transport",
    intro:
      "Taxis, transit, parking and mileage. Each one needs its own receipt, and DCS needs where each ride started and ended.",
    category: "transport",
    fields: [],
    questions: [],
    // R-DCS.13 shows once per ride (expenseItems), not as one rule item.
    rules: [],
  },
  {
    id: "meals",
    title: "Meals",
    intro: "Meal receipts need the names of everyone who ate.",
    category: "meals",
    fields: [],
    questions: [
      { flag: "claims_per_diem", question: "Are you claiming a per diem instead of receipts?" },
    ],
    // R3.5 (who pays for group meals) is an open lab decision, so no step asks about it.
    rules: [
      { rule: "R1.6", answer: "attendees_per_receipt", needs: "meals" },
      { rule: "R1.7", answer: "per_diem_not_covered_elsewhere", gate: "claims_per_diem" },
    ],
  },
  {
    id: "registration",
    title: "Registration",
    intro: "Conference or workshop fees.",
    category: "registration",
    fields: [],
    questions: [],
    rules: [
      { rule: "R-DCS.6", answer: "registration_confirmation_and_payment", needs: "registration" },
    ],
  },
  {
    id: "documents",
    title: "Documents and signature",
    intro: "The form, the order of the receipts, and anything the funder asks for on top.",
    fields: [
      {
        field: "non_reimbursable_items",
        label:
          "Anything on the receipts you are not claiming (comma-separated; leave blank if none)",
        required: false,
      },
      { field: "director_cap_amount", label: "Cap the director approved, if any", required: false },
    ],
    questions: [
      { flag: "evidence_by_link", question: "Is any receipt a link rather than a file?" },
      {
        flag: "card_statement_attached",
        question: "Are you attaching a personal card or bank statement?",
        funder: "DCS",
      },
    ],
    rules: [
      { rule: "R1.1", answer: "form_signed" },
      { rule: "R1.8", answer: "unclaimed_sections_cleared" },
      { rule: "R1.9", answer: "personally_incurred" },
      { rule: "R1.10", answer: "links_verified_logged_out", gate: "evidence_by_link" },
      { rule: "R1.11", answer: "receipts_ordered" },
      { rule: "R1.12" },
      { rule: "R-DCS.1", answer: "dcs_forms_complete" },
      { rule: "R-DCS.3", onlyWhenFailing: true },
      { rule: "R-DCS.4", answer: "old_transaction_justification", onlyWhenFailing: true },
      { rule: "R-DCS.7", answer: "missing_receipt_form_signed", gate: "uses_missing_receipt_form" },
      { rule: "R-DCS.9", onlyWhenFailing: true },
      { rule: "R-DCS.11", answer: "finance_contact_available" },
      { rule: "R-MPI.3", answer: "all_amounts_in_eur" },
      { rule: "R-MPI.4", answer: "oanda_conversions_attached", onlyWhenFailing: true },
      { rule: "R-MPI.5", answer: "card_statement_attached" },
      { rule: "R-MPI.6", answer: "receipts_attached_as_files" },
      { rule: "R-MPI.7", answer: "totals_within_cap", onlyWhenFailing: true },
      { rule: "R-MPI.8", answer: "director_email_forwarded" },
      { rule: "R-MPI.9", answer: "supervisor_justification_attached" },
      { rule: "R-MPI.10", answer: "guest_signature_and_date" },
    ],
  },
  {
    id: "review",
    title: "Review and submit",
    intro:
      "Everything you confirmed and the notes you wrote. Submit it for the lab admin to approve before anything goes to finance.",
    fields: [],
    questions: [],
    rules: [],
  },
];

const STEP_BY_ID = new Map(REIMBURSEMENT_STEPS.map((step) => [step.id, step]));

export function reimbursementStep(id: ReimbursementStepId): ReimbursementStepDefinition {
  return STEP_BY_ID.get(id)!;
}

/** Rules some step shows. Any other rule that fails lands on the documents step, never nowhere. */
const PLACED_RULES = new Set([
  "R0.1",
  "R1.2",
  "R1.4",
  "R-DCS.13",
  ...REIMBURSEMENT_STEPS.flatMap((step) => step.rules.map((entry) => entry.rule)),
]);

export function nextReimbursementStep(id: ReimbursementStepId): ReimbursementStepId {
  const index = REIMBURSEMENT_STEP_IDS.indexOf(id);
  return REIMBURSEMENT_STEP_IDS[Math.min(index + 1, REIMBURSEMENT_STEP_IDS.length - 1)]!;
}

export function previousReimbursementStep(id: ReimbursementStepId): ReimbursementStepId {
  const index = REIMBURSEMENT_STEP_IDS.indexOf(id);
  return REIMBURSEMENT_STEP_IDS[Math.max(index - 1, 0)]!;
}

// --- evidence ------------------------------------------------------------------------------

function hasCategory(claim: ReimbursementClaim, category: ReimbursementExpenseCategory): boolean {
  return claim.expenses.some((expense) => expense.category === category);
}

export function hotelReceiptPasses(expense: ReimbursementClaimExpense): boolean {
  return assessHotelReceipt({ facts: expense.hotel?.facts, text: expense.hotel?.text }).passes;
}

/**
 * Whether a line is backed by a document. A line with no receipt is backed only by a signed DCS
 * Missing/Difficult to Receipt form; MPI IS has no such form, so there it never is.
 */
function receiptReconciles(claim: ReimbursementClaim, expense: ReimbursementClaimExpense): boolean {
  if (expense.receipt_missing) {
    return claim.funder === "DCS" && claim.answers.missing_receipt_form_signed === true;
  }
  return expense.receipt_shows_amount_and_date === true && expense.receipt_name.trim().length > 0;
}

function transportRouteGiven(expense: ReimbursementClaimExpense): boolean {
  return Boolean(expense.pickup?.trim() && expense.dropoff?.trim());
}

export function expenseLabel(expense: ReimbursementClaimExpense): string {
  const what = expense.description.trim() || expense.category;
  return `${what} (${expense.amount.toFixed(2)} ${expense.currency || "?"}, ${expense.date || "no date"})`;
}

/**
 * The evidence the rule check sees for this claim.
 *
 * What the claim can show for itself it shows; the member's ticks never override it. "Claims
 * accommodation" follows from a hotel line being there, and "folio attached" from every hotel line
 * passing every folio element -- there is no tick for either.
 */
export function claimEvidence(claim: ReimbursementClaim): AdminBotReimbursementEvidence {
  const hotels = claim.expenses.filter((expense) => expense.category === "hotel");
  const cap = Number.parseFloat(claim.fields.director_cap_amount ?? "");
  const nonReimbursable = (claim.fields.non_reimbursable_items ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const nonEur = claim.expenses.some((expense) => expense.currency.toUpperCase() !== "EUR");
  const transport = claim.expenses.filter((expense) => expense.category === "transport");
  return {
    ...claim.answers,
    funder: claim.funder,
    claims_accommodation: hotels.length > 0,
    accommodation_folio_attached: hotels.length > 0 && hotels.every(hotelReceiptPasses),
    claims_air_or_rail: hasCategory(claim, "flights"),
    claims_meals_or_hospitality: hasCategory(claim, "meals"),
    claims_registration: hasCategory(claim, "registration"),
    claims_local_transport: transport.length > 0,
    transport_locations_given: transport.length > 0 && transport.every(transportRouteGiven),
    separate_lodging_claimed: hotels.length > 0,
    uses_missing_receipt_form: claim.expenses.some((expense) => expense.receipt_missing === true),
    has_non_eur_amounts: claim.expenses.length > 0 ? nonEur : claim.answers.has_non_eur_amounts,
    trip_end_date: claim.fields.trip_end_date?.trim() || undefined,
    non_reimbursable_items: nonReimbursable,
    ...(Number.isFinite(cap) ? { director_cap_amount: cap } : {}),
    amounts: claim.expenses.map((expense) => ({
      label: expenseLabel(expense),
      date: expense.date || undefined,
      reconciled: receiptReconciles(claim, expense),
      ...(receiptReconciles(claim, expense)
        ? {}
        : { note: "The receipt has not been checked for this amount and date." }),
    })),
  };
}

// --- evaluation ----------------------------------------------------------------------------

export type ReimbursementEvaluationContext = {
  now?: Date;
  /** Reasons finance gave for past returns. Each shows on its category's step. */
  returnReasons?: readonly ReimbursementReturnReason[];
};

function item(
  claim: ReimbursementClaim,
  base: Omit<ReimbursementStepItem, "resolved" | "justification" | "acknowledgeable"> & {
    acknowledgeable?: boolean;
  },
): ReimbursementStepItem {
  const justification = base.justifiable ? claim.justifications[base.key]?.trim() : undefined;
  const acknowledgeable = base.acknowledgeable === true && !base.passes;
  const acknowledged = acknowledgeable && claim.acknowledged[base.key] === true;
  return {
    ...base,
    acknowledgeable,
    ...(acknowledged ? { acknowledged: true } : {}),
    ...(justification ? { justification } : {}),
    resolved: base.passes || Boolean(justification) || acknowledged,
  };
}

/**
 * Blockers a note cannot stand in for: an amount with no document or date behind it, a hotel with
 * no proof of stay, a ride with no pickup and drop-off. Finance sends these back whatever the note
 * says, so the member has to fix them.
 */
const FIX_ONLY_RULES = new Set(["R1.2", "R1.4", "R-DCS.3", "R-DCS.13"]);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

function fieldProblem(field: ReimbursementClaimField, value: string): string | undefined {
  if (!value) {
    return "Not filled in yet.";
  }
  if (field === "claimant_email" && !EMAIL.test(value)) {
    return "This does not look like an email address.";
  }
  if (field === "trip_end_date" && (!ISO_DATE.test(value) || Number.isNaN(Date.parse(value)))) {
    return "Write the date as YYYY-MM-DD.";
  }
  return undefined;
}

function ruleItem(
  claim: ReimbursementClaim,
  rule: AdminBotReimbursementRule,
  finding: AdminBotReimbursementFinding | undefined,
  answer: ReimbursementAnswerFlag | undefined,
): ReimbursementStepItem {
  return item(claim, {
    key: `rule:${rule.id}`,
    kind: "rule",
    rule_id: rule.id,
    severity: rule.severity,
    title: rule.title,
    detail: finding?.detail ?? "Met.",
    remedy: rule.remedy,
    ...(rule.unrecoverable ? { unrecoverable: true } : {}),
    ...(answer ? { answer } : {}),
    // A warning is read and accepted; a blocker is met, or explained where a note can explain it.
    justifiable: rule.severity === "blocker" && !FIX_ONLY_RULES.has(rule.id),
    acknowledgeable: rule.severity === "warn",
    passes: !finding,
  });
}

function expenseItems(
  claim: ReimbursementClaim,
  expense: ReimbursementClaimExpense,
): ReimbursementStepItem[] {
  const label = expenseLabel(expense);
  const items: ReimbursementStepItem[] = [];
  const missing = [
    expense.receipt_missing || expense.receipt_name.trim() ? undefined : "the receipt's file name",
    expense.date ? undefined : "the date",
    expense.amount > 0 ? undefined : "the amount",
  ].filter(Boolean);
  const reconciles = receiptReconciles(claim, expense);
  const noReceiptDetail =
    claim.funder === "DCS"
      ? reconciles
        ? "No receipt: covered by the signed Missing/Difficult to Receipt form."
        : "No receipt. DCS accepts this only with the Missing/Difficult to Receipt form signed by your approver. Tick once it is signed."
      : "No receipt. MPI IS needs every receipt as a file, so this line cannot be claimed without one.";
  items.push(
    item(claim, {
      key: `receipt:${expense.id}:amount`,
      kind: "receipt",
      rule_id: "R1.4",
      severity: "blocker",
      title: `Receipt matches: ${label}`,
      detail: missing.length
        ? `Add ${missing.join(", ")}.`
        : expense.receipt_missing
          ? noReceiptDetail
          : reconciles
            ? "The receipt shows this amount and date."
            : "Tick once you have checked the receipt shows this exact amount and date.",
      remedy: "Every amount must match a receipt line, including any currency conversion.",
      expense_id: expense.id,
      // The form is asked for here as well as on the Documents step: without it the line would
      // block this step on a question the member only reaches four steps later.
      ...(expense.receipt_missing && claim.funder === "DCS"
        ? { answer: "missing_receipt_form_signed" as const }
        : {}),
      justifiable: false,
      passes: missing.length === 0 && reconciles,
    }),
  );
  if (expense.category === "transport" && claim.funder === "DCS") {
    items.push(
      item(claim, {
        key: `receipt:${expense.id}:route`,
        kind: "receipt",
        rule_id: "R-DCS.13",
        severity: "blocker",
        title: `Pickup and drop-off: ${label}`,
        detail: transportRouteGiven(expense)
          ? `${expense.pickup!.trim()} to ${expense.dropoff!.trim()}.`
          : "Add where this ride started and where it ended.",
        remedy: "DCS needs the pickup and drop-off location for every local transport line.",
        expense_id: expense.id,
        justifiable: false,
        passes: transportRouteGiven(expense),
      }),
    );
  }
  if (expense.category === "hotel") {
    const assessment = assessHotelReceipt({
      facts: expense.hotel?.facts,
      text: expense.hotel?.text,
    });
    const gaps = assessment.elements.filter((element) => !element.shown);
    items.push(
      item(claim, {
        key: `receipt:${expense.id}:folio`,
        kind: "receipt",
        rule_id: "R1.2",
        severity: "blocker",
        title: `Hotel folio is proof of stay: ${label}`,
        detail: gaps.length
          ? `Not shown yet: ${gaps
              .map((gap) => (gap.problem ? `${gap.label} (${gap.problem})` : gap.label))
              .join("; ")}.`
          : "The folio shows everything finance checks for.",
        remedy: gaps[0]?.remedy ?? "",
        expense_id: expense.id,
        justifiable: false,
        passes: assessment.passes,
      }),
    );
  }
  return items;
}

function returnedItems(
  claim: ReimbursementClaim,
  category: ReimbursementExpenseCategory,
  reasons: readonly ReimbursementReturnReason[],
): ReimbursementStepItem[] {
  return reasons
    .filter((reason) => reason.category === category)
    .map((reason) =>
      item(claim, {
        key: `returned:${reason.id}`,
        kind: "returned",
        severity: "blocker",
        title: `Sent back before: ${reason.reason}`,
        detail: "Finance returned a receipt for this. Check yours does not have the same problem.",
        remedy: "Tick once your receipt does not have this problem.",
        justifiable: true,
        passes: claim.acknowledged[`returned:${reason.id}`] === true,
      }),
    );
}

/**
 * Evaluate every step of a claim against one run of the rule check.
 *
 * One run, not one per step: a rule's verdict is a property of the whole package (R1.4 counts
 * every line, R-DCS.3 every date), so each step reads its rules out of the same answer.
 */
export function evaluateClaim(
  claim: ReimbursementClaim,
  context: ReimbursementEvaluationContext = {},
): ReimbursementStepEvaluation[] {
  const evidence = claimEvidence(claim);
  const check = checkReimbursementPackage({
    funder: claim.funder,
    evidence,
    now: context.now,
  });
  const findings = new Map<string, AdminBotReimbursementFinding>();
  for (const finding of [...check.blockers, ...check.warnings]) {
    findings.set(finding.rule_id, finding);
  }
  const funderRules = new Map(
    (claim.funder ? rulesForFunder(claim.funder) : []).map((rule) => [rule.id, rule]),
  );
  const reasons = context.returnReasons ?? [];

  const evaluations = REIMBURSEMENT_STEPS.map((step): ReimbursementStepEvaluation => {
    const items: ReimbursementStepItem[] = [];
    if (step.id === "funder") {
      items.push(
        item(claim, {
          key: "field:funder",
          kind: "field",
          rule_id: "R0.1",
          severity: "blocker",
          title: "Funder chosen",
          detail: claim.funder ? `Paid by ${claim.funder}.` : "Not chosen yet.",
          remedy: "Ask your supervisor which institute pays for this trip.",
          field: "funder",
          justifiable: false,
          passes: Boolean(claim.funder),
        }),
      );
    }
    if (step.id === "claimant" && claim.funder === "DCS") {
      items.push(
        item(claim, {
          key: "field:claimant_route",
          kind: "field",
          severity: "blocker",
          title: "Internal or external claimant",
          detail:
            claim.claimant_route === "internal"
              ? "Internal (UofT payroll). Check the requested payout currency."
              : claim.claimant_route === "external"
                ? "External. Check your location and payout currency."
                : "Not answered yet.",
          remedy: `${CLAIMANT_ROUTE_RULE} ${CLAIMANT_ROUTE_HINT}`,
          field: "claimant_route",
          justifiable: false,
          passes: claim.claimant_route !== undefined,
        }),
      );
    }
    for (const entry of step.fields) {
      const value = claim.fields[entry.field]?.trim() ?? "";
      const problem = entry.required ? fieldProblem(entry.field, value) : undefined;
      items.push(
        item(claim, {
          key: `field:${entry.field}`,
          kind: "field",
          severity: entry.required ? "blocker" : "warn",
          title: entry.label,
          detail: problem ?? (value || "Left blank."),
          remedy: "",
          field: entry.field,
          justifiable: false,
          passes: !problem,
        }),
      );
    }
    for (const question of step.questions) {
      if (question.needs && !hasCategory(claim, question.needs)) {
        continue;
      }
      if (question.funder && question.funder !== claim.funder) {
        continue;
      }
      const answer = claim.answers[question.flag];
      items.push(
        item(claim, {
          key: `question:${question.flag}`,
          kind: "question",
          severity: "blocker",
          title: question.question,
          detail: answer === undefined ? "Not answered yet." : answer ? "Yes." : "No.",
          remedy: "Answer yes or no.",
          answer: question.flag,
          justifiable: false,
          passes: answer !== undefined,
        }),
      );
    }
    if (step.category) {
      for (const expense of claim.expenses.filter((entry) => entry.category === step.category)) {
        items.push(...expenseItems(claim, expense));
      }
    }
    for (const entry of step.rules) {
      const rule = funderRules.get(entry.rule);
      if (!rule) {
        continue; // Not this funder's rule.
      }
      if (entry.needs && !hasCategory(claim, entry.needs)) {
        continue;
      }
      if (entry.gate && evidence[entry.gate] !== true) {
        continue;
      }
      const finding = findings.get(entry.rule);
      if (entry.onlyWhenFailing && !finding) {
        continue;
      }
      items.push(ruleItem(claim, rule, finding, entry.answer));
    }
    if (step.id === "documents") {
      // A failing rule no step places -- one added to the rule table after this file -- still
      // has to stop the claim. It shows here rather than nowhere.
      for (const [ruleId, finding] of findings) {
        const rule = funderRules.get(ruleId);
        if (rule && !PLACED_RULES.has(ruleId)) {
          items.push(ruleItem(claim, rule, finding, undefined));
        }
      }
    }
    if (step.category) {
      items.push(...returnedItems(claim, step.category, reasons));
    }
    return { step: step.id, items, can_confirm: items.every((entry) => entry.resolved) };
  });

  // Review confirms only when everything before it is confirmed. It has no checks of its own.
  const review = evaluations[evaluations.length - 1]!;
  const unconfirmed = REIMBURSEMENT_STEP_IDS.filter(
    (id) => id !== "review" && !claim.confirmed.includes(id),
  );
  review.items.push(
    item(claim, {
      key: "review:steps_confirmed",
      kind: "field",
      severity: "blocker",
      title: "Every step confirmed",
      detail: unconfirmed.length
        ? `Still to confirm: ${unconfirmed.map((id) => reimbursementStep(id).title).join(", ")}.`
        : "All steps confirmed.",
      remedy: "Go back to each step and confirm it.",
      justifiable: false,
      passes: unconfirmed.length === 0,
    }),
  );
  review.can_confirm = review.items.every((entry) => entry.resolved);
  return evaluations;
}

export function evaluateClaimStep(
  claim: ReimbursementClaim,
  step: ReimbursementStepId,
  context: ReimbursementEvaluationContext = {},
): ReimbursementStepEvaluation {
  return evaluateClaim(claim, context).find((evaluation) => evaluation.step === step)!;
}

// --- editing -------------------------------------------------------------------------------

const MAX_TEXT = 2_000;
const MAX_RECEIPT_TEXT = 20_000;
const MAX_EXPENSES = 200;

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

const LOCKED_FIELDS = new Set<string>(["claimant_name", "claimant_email"]);

function isClaimantRoute(value: unknown): value is ReimbursementClaimantRoute {
  return value === "internal" || value === "external";
}

const HOTEL_KEYS = new Set<string>(HOTEL_RECEIPT_ELEMENTS.map((element) => element.key));

function sanitizeExpense(raw: unknown, index: number): ReimbursementClaimExpense | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const input = raw as Record<string, unknown>;
  if (!isReimbursementExpenseCategory(input.category)) {
    return undefined;
  }
  const amount =
    typeof input.amount === "number" && Number.isFinite(input.amount) ? input.amount : 0;
  const id = text(input.id, 64).replace(/[^\w-]/gu, "") || `expense-${index + 1}`;
  const expense: ReimbursementClaimExpense = {
    id,
    category: input.category,
    date: ISO_DATE.test(text(input.date, 10)) ? text(input.date, 10) : "",
    description: text(input.description, 300),
    amount: Math.max(0, Math.round(amount * 100) / 100),
    currency: text(input.currency, 3)
      .toUpperCase()
      .replace(/[^A-Z]/gu, ""),
    receipt_name: text(input.receipt_name, 200),
    ...(input.receipt_shows_amount_and_date === true
      ? { receipt_shows_amount_and_date: true }
      : {}),
    ...(input.receipt_missing === true ? { receipt_missing: true } : {}),
  };
  if (input.category === "transport") {
    const pickup = text(input.pickup, 200).trim();
    const dropoff = text(input.dropoff, 200).trim();
    if (pickup) {
      expense.pickup = pickup;
    }
    if (dropoff) {
      expense.dropoff = dropoff;
    }
  }
  if (input.category === "hotel") {
    const rawHotel = (input.hotel ?? {}) as { facts?: Record<string, unknown>; text?: unknown };
    const facts: HotelReceiptFacts = {};
    for (const [key, value] of Object.entries(rawHotel.facts ?? {})) {
      if (HOTEL_KEYS.has(key) && value === true) {
        facts[key as keyof HotelReceiptFacts] = true;
      }
    }
    const receiptText = text(rawHotel.text, MAX_RECEIPT_TEXT);
    expense.hotel = { facts, ...(receiptText.trim() ? { text: receiptText } : {}) };
  }
  return expense;
}

/** Fingerprint of what a step shows, so an edit un-confirms exactly the steps it changed. */
function stepFingerprint(
  claim: ReimbursementClaim,
  evaluation: ReimbursementStepEvaluation,
): string {
  const step = reimbursementStep(evaluation.step);
  return JSON.stringify([
    evaluation.items.map((entry) => [
      entry.key,
      entry.passes,
      entry.justification ?? "",
      entry.detail,
    ]),
    step.id === "claimant" && claim.funder === "DCS"
      ? [claim.claimant_route, claim.fields.dcs_region]
      : null,
    step.category ? claim.expenses.filter((expense) => expense.category === step.category) : [],
  ]);
}

/**
 * Apply one save from the page and return the new claim.
 *
 * The input is untrusted (it is a request body), so every part is checked and trimmed here rather
 * than trusted to the page. A confirmed step whose checks or expense lines change by this edit is
 * no longer confirmed: "Is this correct?" was answered about what the step showed then.
 */
export function applyClaimPatch(
  claim: ReimbursementClaim,
  patch: ReimbursementClaimPatch,
  context: ReimbursementEvaluationContext & { now: Date },
): ReimbursementClaim {
  const next: ReimbursementClaim = {
    ...claim,
    fields: { ...claim.fields },
    answers: { ...claim.answers },
    acknowledged: { ...claim.acknowledged },
    justifications: { ...claim.justifications },
    confirmed: [...claim.confirmed],
  };
  if (patch.funder === null) {
    delete next.funder;
  } else if (patch.funder === "DCS" || patch.funder === "MPI-IS") {
    next.funder = patch.funder;
  }
  if (patch.claimant_route === null) {
    delete next.claimant_route;
  } else if (isClaimantRoute(patch.claimant_route)) {
    next.claimant_route = patch.claimant_route;
  }
  for (const [key, value] of Object.entries(patch.fields ?? {})) {
    if (LOCKED_FIELDS.has(key) && claim.fields[key as ReimbursementClaimField]) {
      // A claim is for its member only: the name and email come from their profile.
      continue;
    }
    if ((REIMBURSEMENT_CLAIM_FIELDS as readonly string[]).includes(key)) {
      const cleaned = text(value).trim();
      if (cleaned) {
        next.fields[key as ReimbursementClaimField] = cleaned;
      } else {
        delete next.fields[key as ReimbursementClaimField];
      }
    }
  }
  if (
    next.funder !== "DCS" ||
    next.claimant_route !== "external" ||
    (next.fields.dcs_region !== "ca-us" && next.fields.dcs_region !== "outside")
  ) {
    delete next.fields.dcs_region;
  }
  if (claimRoute(next) !== "concur") {
    delete next.fields.concur_report_reference;
  }
  // Only the overseas CAD/USD route has a choice. Never carry a wire election across routes.
  const route = claimRoute(next);
  if (route !== claimRoute(claim)) {
    delete next.answers.payment_by_wire;
    delete next.answers.wire_form_payee_bank_only;
  }
  for (const [key, value] of Object.entries(patch.answers ?? {})) {
    if (!ANSWER_FLAGS.has(key)) {
      continue;
    }
    if (value === null) {
      delete next.answers[key as ReimbursementAnswerFlag];
    } else if (typeof value === "boolean") {
      next.answers[key as ReimbursementAnswerFlag] = value;
    }
  }
  if (route === "wire" || route === "cheque" || route === "concur") {
    next.answers.payment_by_wire = route === "wire";
  }
  if (Array.isArray(patch.expenses)) {
    const seen = new Set<string>();
    next.expenses = patch.expenses
      .slice(0, MAX_EXPENSES)
      .map(sanitizeExpense)
      .filter((expense): expense is ReimbursementClaimExpense => {
        if (!expense || seen.has(expense.id)) {
          return false;
        }
        seen.add(expense.id);
        return true;
      });
  }
  for (const [key, value] of Object.entries(patch.acknowledged ?? {})) {
    // Past return reasons, and warnings (rule items) the member read and accepted.
    if (/^(?:returned|rule):[\w.-]{1,64}$/u.test(key) && typeof value === "boolean") {
      if (value) {
        next.acknowledged[key] = true;
      } else {
        delete next.acknowledged[key];
      }
    }
  }
  for (const [key, value] of Object.entries(patch.justifications ?? {})) {
    if (!/^[\w:.-]{1,120}$/u.test(key)) {
      continue;
    }
    const cleaned = text(value).trim();
    if (cleaned) {
      next.justifications[key] = cleaned;
    } else {
      delete next.justifications[key];
    }
  }
  if (isReimbursementStepId(patch.current_step)) {
    next.current_step = patch.current_step;
  }

  const before = evaluateClaim(claim, context);
  const after = evaluateClaim(next, context);
  const changed = new Set(
    after
      .filter(
        (evaluation, index) =>
          stepFingerprint(next, evaluation) !== stepFingerprint(claim, before[index]!),
      )
      .map((evaluation) => evaluation.step),
  );
  next.confirmed = next.confirmed.filter((step) => !changed.has(step));
  if (next.confirmed.length < claim.confirmed.length) {
    // Any step reopened reopens the review too: it vouched for every step as it stood.
    next.confirmed = next.confirmed.filter((step) => step !== "review");
    delete next.finished_at;
    // What the admin approved is no longer what the claim says.
    delete next.submission;
  }
  next.updated_at = context.now.toISOString();
  return next;
}

export type ConfirmStepResult =
  | { ok: true; claim: ReimbursementClaim }
  | { ok: false; evaluation: ReimbursementStepEvaluation };

/** "Is this correct?" -- yes. Refused while any item on the step is unresolved. */
export function confirmClaimStep(
  claim: ReimbursementClaim,
  step: ReimbursementStepId,
  context: ReimbursementEvaluationContext & { now: Date },
): ConfirmStepResult {
  const evaluation = evaluateClaimStep(claim, step, context);
  if (!evaluation.can_confirm) {
    return { ok: false, evaluation };
  }
  const confirmed = claim.confirmed.includes(step) ? claim.confirmed : [...claim.confirmed, step];
  return {
    ok: true,
    claim: {
      ...claim,
      confirmed,
      current_step: nextReimbursementStep(step),
      updated_at: context.now.toISOString(),
      ...(step === "review" ? { finished_at: context.now.toISOString() } : {}),
    },
  };
}

export function newReimbursementClaim(params: {
  id: string;
  memberId: string;
  now: Date;
  fields?: Partial<Record<ReimbursementClaimField, string>>;
}): ReimbursementClaim {
  const at = params.now.toISOString();
  return {
    id: params.id,
    member_id: params.memberId,
    created_at: at,
    updated_at: at,
    fields: { ...params.fields },
    answers: {},
    expenses: [],
    acknowledged: {},
    justifications: {},
    confirmed: [],
    current_step: "funder",
  };
}

/** Every flag a member may answer: the questions and the rule statements, nothing derived. */
const ANSWER_FLAGS = new Set<string>(
  REIMBURSEMENT_STEPS.flatMap((step) =>
    step.questions
      .map((question) => question.flag)
      .concat(step.rules.flatMap((entry) => (entry.answer ? [entry.answer] : []))),
  ),
);
