// What a good receipt contains, per category. Shown next to every failing receipt check, and on
// each expense step above any approved examples. Browser-safe: the page imports it.
import type { ReimbursementExpenseCategory } from "../../contracts/reimbursement-steps.js";

/** What finance looks for on each kind of receipt. Shown next to every failing receipt check. */
export const GOOD_RECEIPT_GUIDANCE: Record<ReimbursementExpenseCategory, readonly string[]> = {
  flights: [
    "The airline's or rail operator's itinerary receipt, with your name",
    "The fare paid, taxes and the payment method",
    "Proof you travelled: boarding passes or the e-ticket with the flown segments",
  ],
  hotel: [
    "The hotel's own check-out folio, not a booking confirmation or a Booking.com / Expedia receipt",
    "Your name, and the check-in and check-out dates",
    "Each night's room rate on its own line, and the taxes",
    "A payment line and a zero balance",
  ],
  transport: [
    "One receipt per ride or ticket, with the date and amount",
    "Where from and where to, for taxis and rideshares",
    "For mileage: the route and the distance",
  ],
  meals: [
    "The itemized receipt, not only the card slip",
    "The names of everyone who ate, written on or attached to the receipt",
    "No alcohol unless the funder allows it",
  ],
  registration: [
    "The registration confirmation with your name and the event",
    "Proof of payment: a receipt or invoice marked paid",
  ],
};
