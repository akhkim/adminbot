import { describe, expect, it } from "vitest";
import { planAlumniContacts } from "../../scripts/adminbot-import-member-sheet.js";

const header = ["AdminBot ID", "Name", "Correspondence email", "Calendar email", "WhatsApp"];
const roster = [
  { id: "alum-1", name: "Ada Example", member_type: "alumni", correspondence_email: "" },
  { id: "full-1", name: "Grace Example", member_type: "full", correspondence_email: "" },
];

describe("alumni contact import planner", () => {
  it("fills blank alumni contacts by stable ID and does not change membership or access", () => {
    const result = planAlumniContacts(
      [
        {
          "AdminBot ID": "alum-1",
          Name: "Ada Example",
          "Correspondence email": "ada@example.org",
          "Calendar email": "ada@gmail.com",
          WhatsApp: "+1 555 0100",
        },
      ],
      header,
      roster,
    );
    expect(result.plans).toEqual([
      {
        id: "alum-1",
        name: "Ada Example",
        patch: {
          correspondence_email: "ada@example.org",
          calendar_email: "ada@gmail.com",
          whatsapp: "+1 555 0100",
        },
      },
    ]);
  });

  it("skips nonalumni, mismatched identities, and keeps existing contact values", () => {
    const result = planAlumniContacts(
      [
        {
          "AdminBot ID": "full-1",
          Name: "Grace Example",
          "Correspondence email": "grace@example.org",
        },
        {
          "AdminBot ID": "alum-1",
          Name: "Wrong Person",
          "Correspondence email": "wrong@example.org",
        },
      ],
      header,
      roster,
    );
    expect(result.plans).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(
      planAlumniContacts(
        [
          {
            "AdminBot ID": "alum-1",
            Name: "Ada Example",
            "Correspondence email": "new@example.org",
          },
        ],
        header,
        [{ ...roster[0], correspondence_email: "old@example.org" }],
      ).conflicts,
    ).toHaveLength(1);
  });

  it("rejects duplicate IDs", () => {
    const row = { "AdminBot ID": "alum-1", Name: "Ada Example" };
    expect(() => planAlumniContacts([row, row], header, roster)).toThrow(/duplicate AdminBot ID/u);
  });
});
