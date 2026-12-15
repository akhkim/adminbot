import { describe, expect, it } from "vitest";
import { normalizePhoneNumber, phoneNumberProblem } from "./phone-number.js";

// Synthetic numbers in the shapes the roster held, not the members' real ones.
describe("normalizePhoneNumber", () => {
  it.each([
    ['+41 700000000"', "+41 700000000"],
    ['+91 "+91 9000000000', "+91 9000000000"],
    ["+33 00-33-6-00-00-00-00", "+33 6-00-00-00-00"],
    ["+44 +44 7000 000000", "+44 7000 000000"],
    ["(+49)15100000000", "+49 15100000000"],
    ["(+49) 151 0000 0000", "+49 151 0000 0000"],
    ["0049 151 0000 0000", "+49 151 0000 0000"],
    ["  +1-555-010-0100  ", "+1-555-010-0100"],
    ["“+86 13000000000”", "+86 13000000000"],
    ["00-33-6-00-00-00-00", "+33-6-00-00-00-00"],
    ["+1 ‪+1 (555) 010‑0100‬", "+1 (555) 010-0100"],
    ["+1​ 555 010 0100", "+1 555 010 0100"],
    ["+82 010 3000 0000", "+82 10 3000 0000"],
    ["+49 (0) 151 0000 0000", "+49 151 0000 0000"],
    ["+39 06 0000 0000", "+39 06 0000 0000"],
    ["+4500000000", "+4500000000"],
  ])("cleans %j to %j", (raw, expected) => {
    expect(normalizePhoneNumber(raw)).toBe(expected);
  });

  it("leaves a number with no country code as typed rather than guessing one", () => {
    expect(normalizePhoneNumber("650 555 0100")).toBe("650 555 0100");
    expect(normalizePhoneNumber("0151 0000 0000")).toBe("0151 0000 0000");
  });

  it("does not drop a real number that merely starts with the same digits as its code", () => {
    expect(normalizePhoneNumber("+1 1555 010 0100")).toBe("+1 1555 010 0100");
    expect(normalizePhoneNumber("+33 33 00 00 00 00")).toBe("+33 33 00 00 00 00");
  });

  it("is idempotent", () => {
    const once = normalizePhoneNumber("+33 00-33-6-00-00-00-00");
    expect(normalizePhoneNumber(once)).toBe(once);
  });

  it("returns empty for blank input", () => {
    expect(normalizePhoneNumber('  " ')).toBe("");
  });
});

describe("phoneNumberProblem", () => {
  it("flags a placeholder and a spreadsheet-evaluated number as too short", () => {
    expect(phoneNumberProblem("+1 11111")).toBe("too_short");
    expect(phoneNumberProblem("-7687")).toBe("too_short");
  });

  it("flags a number with no country code", () => {
    expect(phoneNumberProblem("650 555 0100")).toBe("no_country_code");
  });

  it("flags a +1 number that is not ten digits after the code", () => {
    expect(phoneNumberProblem("+1 64700000")).toBe("wrong_length");
    expect(phoneNumberProblem("+1 (555) 010-0100")).toBeUndefined();
  });

  it("accepts a full international number, including after cleaning", () => {
    expect(phoneNumberProblem("+41 700000000")).toBeUndefined();
    expect(phoneNumberProblem("(+49)15100000000")).toBeUndefined();
    expect(phoneNumberProblem("")).toBeUndefined();
  });
});
