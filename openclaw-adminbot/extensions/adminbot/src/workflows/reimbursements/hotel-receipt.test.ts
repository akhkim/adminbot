// Hotel proof of stay: realistic receipts the finance office accepts and the kinds it sends back.
// The bad ones are the point. Before this module, each of them cleared R1.2 on a single tick.
import { describe, expect, it } from "vitest";
import { emptyReimbursementEvidence } from "../../contracts/reimbursement-rules.js";
import type { HotelReceiptFacts } from "../../contracts/reimbursement-steps.js";
import { checkReimbursementPackage } from "./check.js";
import { assessHotelReceipt, scanHotelReceiptText } from "./hotel-receipt.js";

const ALL_TICKED: HotelReceiptFacts = {
  issued_by_hotel: true,
  final_folio: true,
  guest_name: true,
  stay_dates: true,
  nightly_rates_itemized: true,
  taxes_shown: true,
  paid_in_full: true,
};

const GOOD_FOLIO = `HOTEL ALMA ZURICH
Bahnhofstrasse 12, 8001 Zurich, Switzerland
GUEST FOLIO / INVOICE No. 448812
Guest Name: Priya Raman
Room: 512    Arrival: 2026-11-03    Departure: 2026-11-06
Date        Description                 Amount CHF
2026-11-03  Room charge - Superior      189.00
2026-11-03  City tax                      3.50
2026-11-04  Room charge - Superior      189.00
2026-11-04  City tax                      3.50
2026-11-05  Room charge - Superior      189.00
2026-11-05  City tax                      3.50
VAT 3.8% included                        21.04
Total                                   577.50
2026-11-06  Payment Visa ****4421      -577.50
Balance Due                               0.00`;

const GOOD_FOLIO_MONTH_NAMES = `The Westin Harbour Castle
Folio
Guest: Daniel Okafor
Arrival: Oct 14, 2026   Departure: Oct 16, 2026
Oct 14, 2026  Room Rate          249.00 CAD
Oct 14, 2026  Ontario HST 13%     32.37
Oct 14, 2026  Municipal Accommodation Tax 6%  14.94
Oct 15, 2026  Room Rate          249.00 CAD
Oct 15, 2026  Ontario HST 13%     32.37
Oct 15, 2026  Municipal Accommodation Tax 6%  14.94
Payment - Mastercard            -592.62
Balance: 0.00
Source: Expedia`;

const BOOKING_CONFIRMATION = `Booking.com
Your booking is confirmed!
Hotel Alma Zurich
Check-in: Tue 3 Nov 2026 (from 15:00)
Check-out: Fri 6 Nov 2026 (until 11:00)
Guest name: Priya Raman
3 nights, 1 room: CHF 567.00
Taxes and charges: CHF 10.50
Pay at the property. Free cancellation until 1 November.`;

const EXPEDIA_RECEIPT = `Expedia Itinerary # 7312849901
Thanks for your booking
Hotel Alma Zurich, 3 nights
Check-in Nov 3, 2026  Check-out Nov 6, 2026
Room price 567.00
Taxes & fees 10.50
Total paid CHF 577.50 Visa ending 4421`;

const LUMP_SUM_FOLIO = `HOTEL ALMA ZURICH
Invoice 448812
Guest Name: Priya Raman
Arrival: 2026-11-03   Departure: 2026-11-06
Accommodation 3 nights              567.00
City tax                             10.50
Payment Visa                       -577.50
Balance Due                           0.00`;

const BALANCE_OWING_FOLIO = `HOTEL ALMA ZURICH
Guest Folio (interim)
Guest Name: Priya Raman
Arrival: 2026-11-03   Departure: 2026-11-06
2026-11-03  Room charge   189.00
2026-11-04  Room charge   189.00
2026-11-05  Room charge   189.00
City tax                   10.50
Deposit Visa             -189.00
Balance Due               388.50`;

const MISSING_NIGHT_FOLIO = `HOTEL ALMA ZURICH
Guest Folio
Guest Name: Priya Raman
Arrival: 2026-11-03   Departure: 2026-11-06
2026-11-03  Room charge   189.00
2026-11-04  Room charge   189.00
City tax                   10.50
Payment Visa             -388.50
Balance Due                 0.00`;

const CARD_STATEMENT = `RBC Avion Visa Infinite
Statement period Oct 20 - Nov 19, 2026
Card ending in 4421
Transaction date  Posting date  Description            Amount
Nov 06            Nov 07        HOTEL ALMA ZURICH CH   431.88
New balance 1,204.55   Minimum payment 10.00`;

describe("scanHotelReceiptText", () => {
  it("reads every element off a real check-out folio", () => {
    const scan = scanHotelReceiptText(GOOD_FOLIO);
    expect(scan.problems).toEqual({});
    expect(scan.found).toMatchObject({
      final_folio: true,
      guest_name: true,
      stay_dates: true,
      nightly_rates_itemized: true,
      taxes_shown: true,
      paid_in_full: true,
    });
  });

  it("accepts a folio that names the booking channel", () => {
    // "Source: Expedia" on the hotel's own folio is not an Expedia receipt.
    const scan = scanHotelReceiptText(GOOD_FOLIO_MONTH_NAMES);
    expect(scan.problems).toEqual({});
    expect(scan.found.nightly_rates_itemized).toBe(true);
    expect(scan.found.paid_in_full).toBe(true);
  });

  it("rejects a Booking.com confirmation", () => {
    const scan = scanHotelReceiptText(BOOKING_CONFIRMATION);
    expect(scan.problems.issued_by_hotel).toMatch(/Booking\.com/u);
    expect(scan.problems.final_folio).toMatch(/booking confirmation/u);
    expect(scan.problems.nightly_rates_itemized).toMatch(/one total/u);
  });

  it("rejects an Expedia receipt even though it says paid", () => {
    const scan = scanHotelReceiptText(EXPEDIA_RECEIPT);
    expect(scan.problems.issued_by_hotel).toMatch(/Expedia/u);
    expect(scan.problems.final_folio).toBeDefined();
  });

  it("rejects one total for the whole stay", () => {
    expect(scanHotelReceiptText(LUMP_SUM_FOLIO).problems.nightly_rates_itemized).toMatch(
      /one total/u,
    );
  });

  it("rejects a folio with a balance still owing", () => {
    expect(scanHotelReceiptText(BALANCE_OWING_FOLIO).problems.paid_in_full).toMatch(/388\.50/u);
  });

  it("rejects a folio missing a night", () => {
    expect(scanHotelReceiptText(MISSING_NIGHT_FOLIO).problems.nightly_rates_itemized).toMatch(
      /2 room charge\(s\) for a 3-night stay/u,
    );
  });

  it("rejects a card statement", () => {
    expect(scanHotelReceiptText(CARD_STATEMENT).problems.final_folio).toMatch(/card statement/u);
  });

  it("reads European decimals in the balance", () => {
    const scan = scanHotelReceiptText(
      GOOD_FOLIO.replace("Balance Due                               0.00", "Saldo 0,00"),
    );
    expect(scan.problems.paid_in_full).toBeUndefined();
    const owing = scanHotelReceiptText(
      GOOD_FOLIO.replace("Balance Due                               0.00", "Saldo 1.234,56"),
    );
    expect(owing.problems.paid_in_full).toMatch(/1\.234,56/u);
  });
});

describe("assessHotelReceipt", () => {
  it("passes a good folio on its text alone", () => {
    const fromText = assessHotelReceipt({ facts: { issued_by_hotel: true }, text: GOOD_FOLIO });
    expect(fromText.passes).toBe(true);
  });

  it("fails when nothing is ticked and no text is given", () => {
    const assessment = assessHotelReceipt({});
    expect(assessment.passes).toBe(false);
    expect(assessment.elements.every((element) => !element.shown)).toBe(true);
  });

  it("passes on ticks alone when every element is ticked", () => {
    expect(assessHotelReceipt({ facts: ALL_TICKED }).passes).toBe(true);
  });

  it.each([
    ["Booking.com confirmation", BOOKING_CONFIRMATION],
    ["Expedia receipt", EXPEDIA_RECEIPT],
    ["lump-sum folio", LUMP_SUM_FOLIO],
    ["folio with a balance owing", BALANCE_OWING_FOLIO],
    ["folio missing a night", MISSING_NIGHT_FOLIO],
    ["card statement", CARD_STATEMENT],
  ])("a pasted %s fails however every box was ticked", (_name, text) => {
    const assessment = assessHotelReceipt({ facts: ALL_TICKED, text });
    expect(assessment.passes).toBe(false);
    expect(assessment.elements.some((element) => element.problem)).toBe(true);
  });

  it("documents the gap it closes: R1.2 alone passes on the single flag", () => {
    // The rule check accepts any receipt once the flag is set. The step flow sets the flag only
    // from assessHotelReceipt, which is why the bad receipts above no longer get through.
    const check = checkReimbursementPackage({
      funder: "DCS",
      evidence: {
        ...emptyReimbursementEvidence(),
        claims_accommodation: true,
        accommodation_folio_attached: true,
      },
    });
    expect(check.blockers.map((finding) => finding.rule_id)).not.toContain("R1.2");
  });
});
