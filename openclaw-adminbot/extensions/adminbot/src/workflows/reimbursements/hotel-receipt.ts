// Hotel proof of stay (R1.2), element by element.
//
// The rule check passes on one flag, `accommodation_folio_attached`. That flag is the problem: a
// booking confirmation, an Expedia receipt or a folio with a balance still owing all got the same
// tick, and those are exactly the hotel receipts the finance office sends back. So the step flow
// never sets the flag directly. It asks for each thing a folio must show and sets the flag only
// when every hotel line shows all of them.
//
// When the member pastes the receipt's text, a deterministic scanner reads it too. The scanner can
// only take a tick away, never add a pass the member did not claim on an element it cannot read:
// a pasted booking confirmation fails "final folio" however the box was ticked. No model is
// involved; the reimbursement LLM is off, and a check that guesses is not a check.
import type { HotelReceiptFacts } from "../../contracts/reimbursement-steps.js";

export type HotelReceiptElement = keyof HotelReceiptFacts;

/** What a hotel receipt must show, in the order the step lists it. */
export const HOTEL_RECEIPT_ELEMENTS: ReadonlyArray<{
  key: HotelReceiptElement;
  label: string;
  /** What to do when the receipt does not show it. */
  remedy: string;
}> = [
  {
    key: "issued_by_hotel",
    label: "Issued by the hotel itself",
    remedy:
      "Ask the front desk to email the folio. A Booking.com, Expedia or travel-agent receipt is not proof of stay.",
  },
  {
    key: "final_folio",
    label: "The check-out folio, not a booking confirmation",
    remedy:
      "A confirmation shows the room was booked, not that you stayed. Ask the hotel for the final folio.",
  },
  {
    key: "guest_name",
    label: "Your name as the guest",
    remedy: "Ask the hotel to reissue the folio with your name on it.",
  },
  {
    key: "stay_dates",
    label: "Check-in and check-out dates",
    remedy: "The folio must show the arrival and departure dates.",
  },
  {
    key: "nightly_rates_itemized",
    label: "Each night's rate on its own line",
    remedy:
      "One total for the whole stay is sent back. Ask the hotel for the itemized folio with one line per night.",
  },
  {
    key: "taxes_shown",
    label: "Taxes shown",
    remedy: "The folio must show the taxes and fees charged.",
  },
  {
    key: "paid_in_full",
    label: "Paid in full, with a zero balance",
    remedy:
      "A folio with a balance still owing, or only a deposit paid, is not proof of payment. Ask for the folio after check-out.",
  },
];

export type HotelReceiptScan = {
  /** Elements the text positively shows. */
  found: HotelReceiptFacts;
  /** Elements the text shows are wrong, with why. These override a member's tick. */
  problems: Partial<Record<HotelReceiptElement, string>>;
};

export type HotelReceiptAssessment = {
  elements: Array<{
    key: HotelReceiptElement;
    label: string;
    remedy: string;
    shown: boolean;
    /** Set when the pasted text contradicts the element. */
    problem?: string;
  }>;
  passes: boolean;
};

const THIRD_PARTY =
  /\b(booking\.com|expedia|hotels\.com|agoda|airbnb|trip\.com|priceline|hotwire|orbitz|travelocity|egencia|navan|kayak|lastminute\.com|trivago)\b/iu;
const CONFIRMATION =
  /\b(booking confirmation|reservation confirmation|your (booking|reservation|stay) is confirmed|thank(s| you) for (booking|your (booking|reservation))|pay at the (hotel|property)|free cancellation|cancellation policy|reservation details)\b/iu;
const CARD_STATEMENT =
  /\b(statement (period|date|balance)|card ending in|minimum payment|new balance|posting date)\b/iu;
const FOLIO = /\b(folio|guest (bill|invoice|statement)|invoice|check[- ]?out|departure)\b/iu;
const TAX =
  /\b(tax|taxes|hst|gst|pst|qst|vat|tva|iva|mwst|occupancy|tourism (levy|tax|fee)|city tax|municipal accommodation)\b/iu;
const GUEST_NAME = /^\s*(guest( name)?|name|guest\(s\))\s*[:#-]\s*\S{2,}/imu;

const MONTH = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE_SOURCE = `(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}|\\d{1,2}[ -]${MONTH}[ -,]*\\d{2,4}|${MONTH} \\d{1,2},? \\d{4})`;
const DATE = new RegExp(DATE_SOURCE, "iu");
const ARRIVAL = new RegExp(`\\b(arrival|arrive[sd]?|check[- ]?in)\\b[^\\n]*?${DATE_SOURCE}`, "iu");
const DEPARTURE = new RegExp(
  `\\b(departure|depart[sd]?|check[- ]?out)\\b[^\\n]*?${DATE_SOURCE}`,
  "iu",
);
const ROOM_LINE = /\b(room|accommodation|lodging|nightly|night|rate|chambre|zimmer)\b/iu;
const LUMP_SUM = /\b(\d+)\s*(nights?|nuits?|nächte)\b/iu;
const MONEY = /(\d{1,3}(?:[ ,.]\d{3})*[.,]\d{2})\b/u;
const BALANCE =
  /\b(balance( due)?|amount due|outstanding|solde|saldo)\b[^\n\d]*(-?\(?\d[\d ,.]*\)?)/iu;
const PAYMENT =
  /\b(payment|paid|visa|mastercard|master card|amex|american express|debit|credit card)\b/iu;
const DEPOSIT_ONLY = /\b(deposit|prepayment|advance payment)\b/iu;

function amountValue(raw: string): number {
  const cleaned = raw.replace(/[()\s]/gu, "");
  // "1.234,56" and "1,234.56" both read as 1234.56: the last separator is the decimal point.
  const lastSep = Math.max(cleaned.lastIndexOf("."), cleaned.lastIndexOf(","));
  if (lastSep === -1) {
    return Math.abs(Number(cleaned));
  }
  const whole = cleaned.slice(0, lastSep).replace(/[.,]/gu, "");
  return Math.abs(Number(`${whole}.${cleaned.slice(lastSep + 1)}`));
}

function isoDay(raw: string): number | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(raw.trim());
  if (iso) {
    return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) / 86_400_000;
  }
  const parsed = Date.parse(raw);
  // Only month-name dates reach Date.parse; numeric d/m vs m/d is ambiguous, so no night count.
  return Number.isNaN(parsed) || /^\d/u.test(raw.trim()) === /[/.]/u.test(raw)
    ? undefined
    : Math.round(parsed / 86_400_000);
}

/** Read a pasted receipt. Deterministic: the same text always gives the same answer. */
export function scanHotelReceiptText(text: string): HotelReceiptScan {
  const found: HotelReceiptFacts = {};
  const problems: HotelReceiptScan["problems"] = {};
  const lines = text.split(/\r?\n/u);
  const looksLikeFolio = FOLIO.test(text) && BALANCE.test(text);

  const thirdParty = THIRD_PARTY.exec(text);
  // A real folio often names the channel the room was booked through ("Source: Expedia"). Only a
  // document with no folio shape is treated as the third party's own receipt.
  if (thirdParty && !looksLikeFolio) {
    problems.issued_by_hotel = `Issued by ${thirdParty[1]}, not by the hotel.`;
  }
  if (CARD_STATEMENT.test(text) && !looksLikeFolio) {
    problems.final_folio = "This is a card statement. It shows a charge, not the stay.";
  } else if (CONFIRMATION.test(text) && !looksLikeFolio) {
    problems.final_folio =
      "This is a booking confirmation. It shows the room was booked, not that you stayed and paid.";
  } else if (looksLikeFolio) {
    found.final_folio = true;
  }

  if (GUEST_NAME.test(text)) {
    found.guest_name = true;
  }

  const arrival = ARRIVAL.exec(text);
  const departure = DEPARTURE.exec(text);
  if (arrival && departure) {
    found.stay_dates = true;
  }

  const roomLines = lines.filter(
    (line) => DATE.test(line) && ROOM_LINE.test(line) && MONEY.test(line),
  );
  const lumpSum = lines.find((line) => LUMP_SUM.test(line) && MONEY.test(line) && !DATE.test(line));
  const arrivalDay = arrival ? isoDay(arrival[2]!) : undefined;
  const departureDay = departure ? isoDay(departure[2]!) : undefined;
  const nights =
    arrivalDay !== undefined && departureDay !== undefined && departureDay > arrivalDay
      ? departureDay - arrivalDay
      : undefined;
  if (roomLines.length === 0 && lumpSum) {
    problems.nightly_rates_itemized = `Shows one total ("${lumpSum.trim()}") instead of a line per night.`;
  } else if (nights !== undefined && roomLines.length > 0 && roomLines.length < nights) {
    problems.nightly_rates_itemized = `Lists ${roomLines.length} room charge(s) for a ${nights}-night stay.`;
  } else if (roomLines.length > 0) {
    found.nightly_rates_itemized = true;
  }

  if (TAX.test(text)) {
    found.taxes_shown = true;
  }

  const balance = BALANCE.exec(text);
  if (balance) {
    const owing = amountValue(balance[3]!);
    if (Number.isFinite(owing) && owing > 0.004) {
      problems.paid_in_full = `Shows a balance of ${balance[3]!.trim()} still owing.`;
    } else if (PAYMENT.test(text)) {
      found.paid_in_full = true;
    }
  } else if (DEPOSIT_ONLY.test(text) && !PAYMENT.test(text.replace(DEPOSIT_ONLY, ""))) {
    problems.paid_in_full = "Shows a deposit only, not payment in full.";
  }
  return { found, problems };
}

/**
 * Whether one hotel receipt is proof of stay. An element counts when the member ticked it or the
 * pasted text shows it, and the pasted text does not contradict it.
 */
export function assessHotelReceipt(input: {
  facts?: HotelReceiptFacts;
  text?: string;
}): HotelReceiptAssessment {
  const facts = input.facts ?? {};
  const scan = input.text?.trim() ? scanHotelReceiptText(input.text) : { found: {}, problems: {} };
  const elements = HOTEL_RECEIPT_ELEMENTS.map(({ key, label, remedy }) => {
    const problem = scan.problems[key];
    const shown = !problem && (facts[key] === true || scan.found[key] === true);
    const element: HotelReceiptAssessment["elements"][number] = { key, label, remedy, shown };
    if (problem) {
      element.problem = problem;
    }
    return element;
  });
  return { elements, passes: elements.every((element) => element.shown) };
}
