import { describe, expect, it } from "vitest";
import { joinPhoneNumber, splitPhoneNumber } from "./phone-country-codes.ts";

// Synthetic numbers in the shapes that reached the roster through this control.
describe("profile phone control", () => {
  it("opens a doubled-code number with the code in the country box, once", () => {
    expect(splitPhoneNumber("+33 00-33-6-00-00-00-00")).toEqual({
      dial: "+33",
      local: "6-00-00-00-00",
    });
    expect(splitPhoneNumber('+91 "+91 9000000000')).toEqual({ dial: "+91", local: "9000000000" });
    expect(splitPhoneNumber("(+49)15100000000")).toEqual({ dial: "+49", local: "15100000000" });
  });

  it("does not prefix the picked code onto a number typed with its own code", () => {
    expect(joinPhoneNumber("+91", "+91 9000000000")).toBe("+91 9000000000");
    expect(joinPhoneNumber("+33", "0033 6 00 00 00 00")).toBe("+33 6 00 00 00 00");
  });

  it("strips a pasted quote", () => {
    expect(joinPhoneNumber("+41", '700000000"')).toBe("+41 700000000");
  });

  it("round-trips a clean number unchanged", () => {
    const { dial, local } = splitPhoneNumber("+1 555 010 0100");
    expect(joinPhoneNumber(dial, local)).toBe("+1 555 010 0100");
  });
});
