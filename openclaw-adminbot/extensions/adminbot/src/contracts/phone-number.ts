/**
 * Cleans a phone number (WhatsApp, in practice) into the one shape the roster keeps: "+<code> <rest>".
 *
 * Every rule here undoes a mistake found in the roster in December 2026, which is why each is
 * narrow rather than a general phone parser:
 *  - stray quotes from a spreadsheet paste (`+41 792666659"`, `"+91 8288…`);
 *  - the "(+49)" and "0049" spellings of a country code;
 *  - a country code entered twice, once in the profile's country box and again in the number box
 *    (`+33 00-33-6-…`, `+91 +91 8288…`).
 *
 * It never guesses a country code for a number that has none: "650 555 0100" stays as typed, and
 * {@link phoneNumberProblem} reports it so a person can fix it.
 */
export function normalizePhoneNumber(raw: string): string {
  let value = raw
    // Invisible direction and zero-width marks a number picks up when copied out of a contact card.
    .replace(/[​-‏‪-‮⁠-⁩﻿]/g, "")
    // Non-breaking and typographic hyphens and dashes read as an ordinary "-".
    .replace(/[‐-―−]/g, "-")
    .replace(/["'‘’“”]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!value) {
    return "";
  }
  // "(+49)151…", "(+49) 151…", "(0049) 151…" -> "+49 151…"
  value = value.replace(/^\(\s*(?:\+|00)(\d{1,4})\s*\)\s*/, "+$1 ");
  // "0049 151…", "00-33-6…" -> "+49 151…", "+33-6…". Two zeros then a digit is the international
  // prefix, not a local 0.
  value = value.replace(/^00[\s.-]*(?=\d)/, "+");
  // "+33 00-33-6…", "+91 +91 8288…", "+44 (+44) 7…": the same code twice, keep one.
  value = value.replace(/^\+(\d{1,4})[\s.-]*\(?\s*(?:\+|00)[\s.-]*\1\s*\)?[\s.-]*/, "+$1 ");
  // "+82 010 3000 0000", "+49 0151…": the local trunk "0" typed after the country code, which
  // breaks dialling from abroad. Only when a space or dash marks where the code ends, and never for
  // the countries that keep the 0 in international form (Italy, San Marino, Vatican, Côte d'Ivoire).
  value = value.replace(/^\+(\d{1,4})([\s.-]+)\(?0\)?[\s.-]*(?=\d)/, (whole, code: string, gap: string) =>
    KEEPS_TRUNK_ZERO.has(code) ? whole : `+${code}${gap}`,
  );
  return value.replace(/[\s.-]+$/, "").trim();
}

const KEEPS_TRUNK_ZERO = new Set(["39", "378", "379", "225"]);

/** Why a stored number cannot be dialled as it stands, or undefined when it looks usable. */
export type PhoneNumberProblem = "too_short" | "no_country_code" | "wrong_length";

/**
 * Seven digits is below every real mobile number with its country code, and catches what the
 * roster actually held: a placeholder ("+1 11111") and a number a spreadsheet evaluated as a sum
 * ("+1-914-208-6566" -> "-7687").
 */
const MIN_PHONE_DIGITS = 7;

export function phoneNumberProblem(value: string): PhoneNumberProblem | undefined {
  const normalized = normalizePhoneNumber(value);
  if (!normalized) {
    return undefined;
  }
  if (normalized.replace(/\D/g, "").length < MIN_PHONE_DIGITS) {
    return "too_short";
  }
  if (!normalized.startsWith("+")) {
    return "no_country_code";
  }
  // Canada and the US: every number is exactly ten digits after the +1 ("+1 64730018" lost two).
  if (/^\+1(?:[\s.()-]|\d)/.test(normalized) && normalized.replace(/\D/g, "").length !== 11) {
    return "wrong_length";
  }
  return undefined;
}
