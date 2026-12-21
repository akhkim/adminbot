// The step flow: a step confirms only when every check on it is met or explained, edits reopen
// exactly the steps they change, and the steps never disagree with the rule check.
import { describe, expect, it } from "vitest";
import type {
  ReimbursementClaim,
  ReimbursementClaimExpense,
  ReimbursementStepId,
} from "../../contracts/reimbursement-steps.js";
import { REIMBURSEMENT_STEP_IDS } from "../../contracts/reimbursement-steps.js";
import { dcsRoute } from "../../contracts/reimbursement-steps.js";
import { checkReimbursementPackage } from "./check.js";
import {
  applyClaimPatch,
  claimEvidence,
  confirmClaimStep,
  evaluateClaim,
  evaluateClaimStep,
  newReimbursementClaim,
} from "./steps.js";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const CONTEXT = { now: NOW };

const FLIGHT: ReimbursementClaimExpense = {
  id: "f1",
  category: "flights",
  date: "2026-10-01",
  description: "YYZ-ZRH return",
  amount: 1180.4,
  currency: "CAD",
  receipt_name: "01-flight.pdf",
  receipt_shows_amount_and_date: true,
};

const HOTEL: ReimbursementClaimExpense = {
  id: "h1",
  category: "hotel",
  date: "2026-11-06",
  description: "Hotel Alma Zurich, 3 nights",
  amount: 577.5,
  currency: "CHF",
  receipt_name: "02-hotel-folio.pdf",
  receipt_shows_amount_and_date: true,
  hotel: {
    facts: {
      issued_by_hotel: true,
      final_folio: true,
      guest_name: true,
      stay_dates: true,
      nightly_rates_itemized: true,
      taxes_shown: true,
      paid_in_full: true,
    },
  },
};

/** A DCS claim with every check met, every step still unconfirmed. */
function readyDcsClaim(): ReimbursementClaim {
  const claim = newReimbursementClaim({ id: "c1", memberId: "m1", now: NOW });
  return applyClaimPatch(
    claim,
    {
      funder: "DCS",
      claimant_route: "external",
      fields: {
        claimant_name: "Priya Raman",
        claimant_email: "priya.raman@utoronto.ca",
        claimant_address: "40 St George St, Toronto",
        claimant_title: "Visiting researcher",
        trip_title: "Workshop on causal NLP",
        trip_location: "Zurich, Switzerland",
        trip_dates: "2026-11-02 to 2026-11-06",
        trip_end_date: "2026-11-06",
        purpose: "Presented a paper",
        currency: "CAD",
      },
      answers: {
        mixed_personal_business: false,
        has_legs_away_from_home: false,
        trip_extends_beyond_event: false,
        split_funding: false,
        business_purpose_per_item: true,
        payment_address_confirmed: true,
        institutional_email: true,
        payment_by_wire: false,
        claims_airfare: true,
        lab_group_lodging_arranged: false,
        card_statement_attached: false,
        premium_cabin: false,
        travel_occurred_evidence: true,
        airfare_self_purchased: true,
        booked_14_days_ahead: true,
        accommodation_booked_for_others: false,
        accommodation_shared: false,
        claims_per_diem: false,
        evidence_by_link: false,
        form_signed: true,
        unclaimed_sections_cleared: true,
        personally_incurred: true,
        receipts_ordered: true,
        dcs_forms_complete: true,
        finance_contact_available: true,
      },
      expenses: [FLIGHT, HOTEL],
    },
    CONTEXT,
  );
}

function confirmAll(claim: ReimbursementClaim, upTo: ReimbursementStepId = "review") {
  let current = claim;
  for (const step of REIMBURSEMENT_STEP_IDS) {
    const result = confirmClaimStep(current, step, CONTEXT);
    if (!result.ok) {
      throw new Error(
        `${step} would not confirm: ${result.evaluation.items
          .filter((item) => !item.resolved)
          .map((item) => `${item.key} (${item.detail})`)
          .join("; ")}`,
      );
    }
    current = result.claim;
    if (step === upTo) {
      break;
    }
  }
  return current;
}

describe("evaluateClaim", () => {
  it("blocks a new claim on the funder step and nowhere it cannot see yet", () => {
    const claim = newReimbursementClaim({ id: "c1", memberId: "m1", now: NOW });
    const funder = evaluateClaimStep(claim, "funder", CONTEXT);
    expect(funder.can_confirm).toBe(false);
    expect(funder.items.map((item) => item.key)).toEqual(["field:funder"]);
    // Without a funder there is no ruleset, so the expense steps show no rules yet.
    expect(evaluateClaimStep(claim, "hotel", CONTEXT).items).toEqual([]);
  });

  it("walks a complete DCS claim through every step to finished", () => {
    const finished = confirmAll(readyDcsClaim());
    expect(finished.confirmed).toEqual([...REIMBURSEMENT_STEP_IDS]);
    expect(finished.finished_at).toBe(NOW.toISOString());
    // The steps agree with the gate the forms generator uses.
    expect(
      checkReimbursementPackage({ funder: "DCS", evidence: claimEvidence(finished), now: NOW })
        .verdict,
    ).toBe("ready_to_submit");
  });

  it("no longer asks about grant restrictions, even on a claim that answered yes before", () => {
    const legacy = applyClaimPatch(
      readyDcsClaim(),
      { answers: { grant_restricted: true } },
      CONTEXT,
    );
    const funder = evaluateClaimStep(legacy, "funder", CONTEXT);
    expect(funder.items.map((item) => item.key)).toEqual(["field:funder"]);
    const finished = confirmAll(legacy);
    expect(
      checkReimbursementPackage({ funder: "DCS", evidence: claimEvidence(finished), now: NOW })
        .verdict,
    ).toBe("ready_to_submit");
  });

  it("shows each step only its own checks", () => {
    const evaluations = evaluateClaim(readyDcsClaim(), CONTEXT);
    const keysOf = (step: ReimbursementStepId) =>
      evaluations.find((evaluation) => evaluation.step === step)!.items.map((item) => item.key);
    expect(keysOf("flights")).toContain("rule:R1.3");
    expect(keysOf("flights")).toContain("receipt:f1:amount");
    expect(keysOf("hotel")).toEqual(
      expect.arrayContaining(["receipt:h1:amount", "receipt:h1:folio"]),
    );
    expect(keysOf("hotel")).not.toContain("rule:R1.3");
    expect(keysOf("trip")).not.toContain("receipt:h1:folio");
    // No meal expenses: the attendees rule does not appear.
    expect(keysOf("meals")).not.toContain("rule:R1.6");
    // MPI's card-statement rule is not DCS's.
    expect(keysOf("documents")).not.toContain("rule:R-MPI.5");
  });

  it("gives MPI IS claims the MPI rules", () => {
    const claim = applyClaimPatch(readyDcsClaim(), { funder: "MPI-IS" }, CONTEXT);
    const documents = evaluateClaimStep(claim, "documents", CONTEXT);
    expect(documents.items.map((item) => item.key)).toContain("rule:R-MPI.5");
    expect(documents.items.map((item) => item.key)).not.toContain("rule:R-DCS.1");
    expect(documents.can_confirm).toBe(false);
  });

  it("requires a gate question answered before the step confirms", () => {
    const claim = applyClaimPatch(readyDcsClaim(), { answers: { premium_cabin: null } }, CONTEXT);
    const flights = evaluateClaimStep(claim, "flights", CONTEXT);
    expect(flights.items.find((item) => item.key === "question:premium_cabin")?.resolved).toBe(
      false,
    );
    expect(flights.can_confirm).toBe(false);
    // Answering yes brings in the rule it gates.
    const premium = applyClaimPatch(claim, { answers: { premium_cabin: true } }, CONTEXT);
    expect(evaluateClaimStep(premium, "flights", CONTEXT).items.map((item) => item.key)).toContain(
      "rule:R2.6",
    );
  });

  it("checks the trip fields, and blocks on a missing end date (3-working-week deadline)", () => {
    const claim = applyClaimPatch(readyDcsClaim(), { fields: { trip_end_date: "6 Nov" } }, CONTEXT);
    const trip = evaluateClaimStep(claim, "trip", CONTEXT);
    const failing = trip.items.filter((item) => !item.passes).map((item) => item.key);
    expect(failing).toEqual(expect.arrayContaining(["field:trip_end_date", "rule:R-DCS.2"]));
    // Due within 15 working days of the trip ending: 2026-10-01 is well past it.
    const late = applyClaimPatch(
      readyDcsClaim(),
      { fields: { trip_end_date: "2026-10-01" } },
      CONTEXT,
    );
    const deadline = evaluateClaimStep(late, "trip", CONTEXT).items.find(
      (item) => item.key === "rule:R-DCS.2",
    )!;
    expect(deadline.passes).toBe(false);
    expect(deadline.detail).toMatch(/working days/u);
  });

  it("asks DCS claimants internal or external on the claimant step, and MPI claimants not", () => {
    const unanswered = applyClaimPatch(readyDcsClaim(), { claimant_route: null }, CONTEXT);
    const claimant = evaluateClaimStep(unanswered, "claimant", CONTEXT);
    expect(claimant.items[0]!.key).toBe("field:claimant_route");
    expect(claimant.can_confirm).toBe(false);
    const mpi = applyClaimPatch(unanswered, { funder: "MPI-IS" }, CONTEXT);
    expect(evaluateClaimStep(mpi, "claimant", CONTEXT).items.map((item) => item.key)).not.toContain(
      "field:claimant_route",
    );
    const remedy = claimant.items[0]!.remedy ?? "";
    expect(remedy).toContain("University of Toronto payroll");
    expect(remedy).toContain("cs.toronto");
    expect(remedy).toContain("lab admin");
  });

  it("checks the wire form only when the member wants a wire (R-DCS.14, a warning)", () => {
    const claim = readyDcsClaim();
    expect(
      evaluateClaimStep(claim, "claimant", CONTEXT).items.map((item) => item.key),
    ).not.toContain("rule:R-DCS.14");
    const wire = applyClaimPatch(claim, { answers: { payment_by_wire: true } }, CONTEXT);
    const item = evaluateClaimStep(wire, "claimant", CONTEXT).items.find(
      (entry) => entry.key === "rule:R-DCS.14",
    )!;
    expect(item.severity).toBe("warn");
    expect(item.acknowledgeable).toBe(true);
  });

  it("never asks about group meals: R3.5 is an open lab decision", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      {
        answers: { claims_group_meal: true } as never,
        expenses: [
          FLIGHT,
          HOTEL,
          { ...FLIGHT, id: "m1", category: "meals", description: "Dinner" },
        ],
      },
      CONTEXT,
    );
    const keys = evaluateClaim(claim, CONTEXT).flatMap((step) =>
      step.items.map((item) => item.key),
    );
    expect(keys).not.toContain("rule:R3.5");
    expect(keys).not.toContain("question:claims_group_meal");
  });
});

describe("hotel receipts on the hotel step", () => {
  it("blocks a hotel line whose pasted text is a booking confirmation", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      {
        expenses: [
          FLIGHT,
          {
            ...HOTEL,
            hotel: {
              facts: HOTEL.hotel!.facts,
              text: "Booking.com\nYour booking is confirmed!\nPay at the property.",
            },
          },
        ],
      },
      CONTEXT,
    );
    const hotel = evaluateClaimStep(claim, "hotel", CONTEXT);
    const folio = hotel.items.find((item) => item.key === "receipt:h1:folio")!;
    expect(folio.passes).toBe(false);
    expect(folio.detail).toMatch(/booking confirmation/u);
    expect(hotel.can_confirm).toBe(false);
    // And the rule check now fails R1.2 too, since the flag is derived from the folio.
    expect(claimEvidence(claim).accommodation_folio_attached).toBe(false);
  });

  it("does not let a note stand in for proof of stay", () => {
    const missing = applyClaimPatch(
      readyDcsClaim(),
      {
        expenses: [
          FLIGHT,
          { ...HOTEL, hotel: { facts: { ...HOTEL.hotel!.facts, taxes_shown: false } } },
        ],
      },
      CONTEXT,
    );
    expect(evaluateClaimStep(missing, "hotel", CONTEXT).can_confirm).toBe(false);
    const explained = applyClaimPatch(
      missing,
      {
        justifications: {
          "receipt:h1:folio": "  The hotel is tax-exempt for university guests.  ",
        },
      },
      CONTEXT,
    );
    const hotel = evaluateClaimStep(explained, "hotel", CONTEXT);
    const folio = hotel.items.find((item) => item.key === "receipt:h1:folio")!;
    expect(folio.passes).toBe(false);
    expect(folio.justifiable).toBe(false);
    expect(folio.resolved).toBe(false);
    expect(hotel.can_confirm).toBe(false);
  });

  it("does not let a justification stand in for a missing field", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      { fields: { claimant_address: "" }, justifications: { "field:claimant_address": "Forgot" } },
      CONTEXT,
    );
    const address = evaluateClaimStep(claim, "claimant", CONTEXT).items.find(
      (item) => item.key === "field:claimant_address",
    )!;
    expect(address.resolved).toBe(false);
  });

  it("warns when a hotel is claimed although the lab arranged group lodging (R-DCS.12)", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      { answers: { lab_group_lodging_arranged: true } },
      CONTEXT,
    );
    const hotel = evaluateClaimStep(claim, "hotel", CONTEXT);
    const warning = hotel.items.find((item) => item.key === "rule:R-DCS.12")!;
    expect(warning.severity).toBe("warn");
    expect(hotel.can_confirm).toBe(false);
    const accepted = applyClaimPatch(claim, { acknowledged: { "rule:R-DCS.12": true } }, CONTEXT);
    expect(evaluateClaimStep(accepted, "hotel", CONTEXT).can_confirm).toBe(true);
  });
});

describe("amounts that cannot be traced", () => {
  it("blocks an undated amount, and a note does not clear it", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      {
        expenses: [{ ...FLIGHT, date: "" }, HOTEL],
        justifications: { "receipt:f1:amount": "Lost the date", "rule:R-DCS.3": "Lost" },
      },
      CONTEXT,
    );
    const flights = evaluateClaimStep(claim, "flights", CONTEXT);
    const amount = flights.items.find((item) => item.key === "receipt:f1:amount")!;
    expect(amount.detail).toMatch(/the date/u);
    expect(amount.resolved).toBe(false);
    const documents = evaluateClaimStep(claim, "documents", CONTEXT);
    const r3 = documents.items.find((item) => item.key === "rule:R-DCS.3")!;
    expect(r3.passes).toBe(false);
    expect(r3.resolved).toBe(false);
  });

  it("accepts a missing receipt for DCS only with the signed missing-receipt form", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      {
        expenses: [
          FLIGHT,
          HOTEL,
          {
            id: "t1",
            category: "transport",
            date: "2026-11-03",
            description: "Taxi",
            amount: 32,
            currency: "CHF",
            receipt_name: "",
            receipt_missing: true,
            pickup: "Hotel Alma",
            dropoff: "ETH Zurich",
          },
        ],
      },
      CONTEXT,
    );
    const line = () =>
      evaluateClaimStep(current, "transport", CONTEXT).items.find(
        (item) => item.key === "receipt:t1:amount",
      )!;
    let current = claim;
    expect(line().passes).toBe(false);
    expect(line().detail).toMatch(/Missing\/Difficult to Receipt form/u);
    // The line itself asks for the form, so the transport step is not stuck until Documents.
    expect(line().answer).toBe("missing_receipt_form_signed");
    expect(claimEvidence(current).uses_missing_receipt_form).toBe(true);
    // The form question appears on the documents step once a line has no receipt.
    expect(
      evaluateClaimStep(current, "documents", CONTEXT).items.map((item) => item.key),
    ).toContain("rule:R-DCS.7");
    current = applyClaimPatch(current, { answers: { missing_receipt_form_signed: true } }, CONTEXT);
    expect(line().passes).toBe(true);
    // MPI IS has no such form.
    current = applyClaimPatch(current, { funder: "MPI-IS" }, CONTEXT);
    expect(line().passes).toBe(false);
    expect(line().answer).toBeUndefined();
  });

  it("needs a pickup and drop-off for every DCS local transport line (R-DCS.13)", () => {
    const taxi: ReimbursementClaimExpense = {
      id: "t1",
      category: "transport",
      date: "2026-11-03",
      description: "Taxi",
      amount: 32,
      currency: "CHF",
      receipt_name: "03-taxi.pdf",
      receipt_shows_amount_and_date: true,
      pickup: "Hotel Alma",
    };
    const claim = applyClaimPatch(readyDcsClaim(), { expenses: [FLIGHT, HOTEL, taxi] }, CONTEXT);
    const route = evaluateClaimStep(claim, "transport", CONTEXT).items.find(
      (item) => item.key === "receipt:t1:route",
    )!;
    expect(route.passes).toBe(false);
    expect(route.justifiable).toBe(false);
    expect(claimEvidence(claim).transport_locations_given).toBe(false);
    const fixed = applyClaimPatch(
      claim,
      { expenses: [FLIGHT, HOTEL, { ...taxi, dropoff: "ETH Zurich" }] },
      CONTEXT,
    );
    expect(evaluateClaimStep(fixed, "transport", CONTEXT).can_confirm).toBe(true);
  });
});

describe("returned reasons", () => {
  const reasons = [
    {
      id: "r1",
      category: "hotel" as const,
      reason: "Folio showed one total for the stay",
      recorded_by: "admin",
      recorded_at: NOW.toISOString(),
    },
  ];

  it("shows on its category's step and blocks until acknowledged", () => {
    const claim = readyDcsClaim();
    const hotel = evaluateClaimStep(claim, "hotel", { ...CONTEXT, returnReasons: reasons });
    const returned = hotel.items.find((item) => item.key === "returned:r1")!;
    expect(returned.title).toMatch(/one total/u);
    expect(hotel.can_confirm).toBe(false);
    expect(
      evaluateClaimStep(claim, "flights", { ...CONTEXT, returnReasons: reasons }).items.map(
        (item) => item.key,
      ),
    ).not.toContain("returned:r1");
    const acknowledged = applyClaimPatch(claim, { acknowledged: { "returned:r1": true } }, CONTEXT);
    expect(
      evaluateClaimStep(acknowledged, "hotel", { ...CONTEXT, returnReasons: reasons }).can_confirm,
    ).toBe(true);
  });
});

describe("confirming and editing", () => {
  it("refuses to confirm a step with an unresolved item", () => {
    const claim = applyClaimPatch(readyDcsClaim(), { answers: { form_signed: false } }, CONTEXT);
    const result = confirmClaimStep(claim, "documents", CONTEXT);
    expect(result.ok).toBe(false);
  });

  it("refuses to finish while an earlier step is unconfirmed", () => {
    const result = confirmClaimStep(readyDcsClaim(), "review", CONTEXT);
    expect(result.ok).toBe(false);
  });

  it("never lets a warning be accepted on a blocker", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      { answers: { form_signed: false }, acknowledged: { "rule:R1.1": true } },
      CONTEXT,
    );
    const r11 = evaluateClaimStep(claim, "documents", CONTEXT).items.find(
      (item) => item.key === "rule:R1.1",
    )!;
    expect(r11.acknowledgeable).toBe(false);
    expect(r11.resolved).toBe(false);
  });

  it("moves to the next step on confirm", () => {
    const result = confirmClaimStep(readyDcsClaim(), "funder", CONTEXT);
    expect(result.ok && result.claim.current_step).toBe("trip");
  });

  it("reopens exactly the step an edit changes, plus the review", () => {
    const finished = confirmAll(readyDcsClaim());
    const edited = applyClaimPatch(
      finished,
      { expenses: [FLIGHT, { ...HOTEL, description: "Hotel Alma, 3 nights" }] },
      CONTEXT,
    );
    expect(edited.confirmed).not.toContain("hotel");
    expect(edited.confirmed).not.toContain("review");
    expect(edited.confirmed).toContain("trip");
    expect(edited.confirmed).toContain("flights");
    expect(edited.finished_at).toBeUndefined();
  });

  it("withdraws a submission when an edit reopens a step", () => {
    const finished = {
      ...confirmAll(readyDcsClaim()),
      submission: { status: "pending" as const, submitted_at: NOW.toISOString() },
    };
    const edited = applyClaimPatch(
      finished,
      { expenses: [FLIGHT, { ...HOTEL, amount: 600 }] },
      CONTEXT,
    );
    expect(edited.submission).toBeUndefined();
  });

  it("keeps everything confirmed when only the current step moves", () => {
    const finished = confirmAll(readyDcsClaim());
    const moved = applyClaimPatch(finished, { current_step: "trip" }, CONTEXT);
    expect(moved.confirmed).toEqual(finished.confirmed);
    expect(moved.finished_at).toBe(finished.finished_at);
  });
});

describe("applyClaimPatch input handling", () => {
  it("ignores flags the member may not set and categories that do not exist", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      {
        answers: { accommodation_folio_attached: true, not_a_flag: true } as never,
        expenses: [
          { ...FLIGHT, category: "casino" } as never,
          { ...HOTEL, hotel: { facts: { paid_in_full: "yes", nonsense: true } } } as never,
          { ...HOTEL },
        ],
        acknowledged: { "something-else": true },
      },
      CONTEXT,
    );
    expect(claim.answers).not.toHaveProperty("accommodation_folio_attached");
    expect(claim.answers).not.toHaveProperty("not_a_flag");
    expect(claim.expenses).toHaveLength(1); // casino dropped, duplicate id dropped
    expect(claim.expenses[0]!.hotel!.facts).not.toHaveProperty("nonsense");
    expect(claim.acknowledged).toEqual({});
  });

  it("clears an answer with null and a justification with blank text", () => {
    const withNote = applyClaimPatch(
      readyDcsClaim(),
      { justifications: { "rule:R1.1": "note" } },
      CONTEXT,
    );
    const cleared = applyClaimPatch(
      withNote,
      { answers: { form_signed: null }, justifications: { "rule:R1.1": "  " } },
      CONTEXT,
    );
    expect(cleared.answers).not.toHaveProperty("form_signed");
    expect(cleared.justifications).toEqual({});
  });

  it("keeps the claimant's name and email from their profile", () => {
    const claim = applyClaimPatch(
      readyDcsClaim(),
      { fields: { claimant_name: "Someone Else", claimant_email: "else@example.invalid" } },
      CONTEXT,
    );
    expect(claim.fields.claimant_name).toBe("Priya Raman");
    expect(claim.fields.claimant_email).toBe("priya.raman@utoronto.ca");
  });
});

it("routes only documented payout combinations", () => {
  expect(dcsRoute("internal", "cad")).toBe("concur");
  expect(dcsRoute("internal", "USD")).toBe("cheque");
  expect(dcsRoute("internal", "EUR")).toBe("ask");
  expect(dcsRoute("external", "USD", "ca-us")).toBe("cheque");
  expect(dcsRoute("external", "CAD", "ca-us")).toBe("ask");
  expect(dcsRoute("external", "USD")).toBe("ask");
  expect(dcsRoute("external", "CAD", "outside")).toBe("wire-or-cheque");
  expect(dcsRoute("external", "EUR", "outside")).toBe("wire");
});
it("reopens review and clears obsolete wire answers on a route change", () => {
  const abroad = applyClaimPatch(
    readyDcsClaim(),
    { fields: { dcs_region: "outside", currency: "EUR" } },
    CONTEXT,
  );
  expect(abroad.answers.payment_by_wire).toBe(true);
  const changed = applyClaimPatch(
    {
      ...abroad,
      confirmed: ["claimant", "review"],
      finished_at: NOW.toISOString(),
      submission: { status: "approved", submitted_at: NOW.toISOString() },
    },
    { claimant_route: "internal", fields: { currency: "CAD" } },
    CONTEXT,
  );
  expect(changed.fields.dcs_region).toBeUndefined();
  expect(changed.answers.payment_by_wire).toBe(false);
  expect(changed.finished_at).toBeUndefined();
  expect(changed.submission).toBeUndefined();
});
