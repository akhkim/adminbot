import { describe, expect, it } from "vitest";
import { normalizeSheetValue, whatsappRepair } from "../../scripts/adminbot-import-member-sheet.js";

// Synthetic numbers in the broken shapes the roster held in December 2026.
describe("member-sheet import: WhatsApp", () => {
  it("drops a sheet cell that is a placeholder or a spreadsheet-evaluated sum", () => {
    expect(normalizeSheetValue("whatsapp", "-7687")).toBeUndefined();
    expect(normalizeSheetValue("whatsapp", "+1 11111")).toBeUndefined();
    expect(normalizeSheetValue("whatsapp", "(+49)15100000000")).toBe("+49 15100000000");
  });

  it.each([
    ["-7687", "+1-555-010-0100", "+1-555-010-0100"],
    ["+1 11111", "+1 555 010 0100", "+1 555 010 0100"],
    ["+33 00-33-6-00-00-00-00", "+33 6 00 00 00 00", "+33 6 00 00 00 00"],
    ['+91 "+91 9000000000', "+91 9000000000", "+91 9000000000"],
    ['+41 700000000"', "+41 700000000", "+41 700000000"],
    ["650 555 0100", "+1 650 555 0100", "+1 650 555 0100"],
  ])("replaces broken roster %j with the sheet's clean %j", (roster, sheet, expected) => {
    expect(whatsappRepair(roster, sheet)).toBe(expected);
  });

  it("keeps a well-formed roster number even when the old list disagrees", () => {
    expect(whatsappRepair("+44 7000 000001", "+44 7000 000000")).toBeUndefined();
  });

  it("never replaces a broken number with another broken one", () => {
    expect(whatsappRepair("-7687", "-7687")).toBeUndefined();
    expect(whatsappRepair("+1 11111", "650 555 0100")).toBeUndefined();
  });
});
