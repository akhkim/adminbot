import { describe, expect, it } from "vitest";
import {
  parseRaListCommentIntent,
  raListApplicantAt,
  raListApplicants,
  raListColumns,
  raListCommentRow,
} from "./ra-list-intake.js";

// The form's real headers, in its order; the cells below are synthetic.
const HEADER = [
  "Timestamp",
  "Email Address",
  "CV link",
  "Full Name",
  "Preferred name",
  "Google Drive account (email)",
  "Personal website",
  "Google Scholar",
  "Nationality",
  "Which city are you in?",
  "GitHub",
  "Target schools",
  "PhD application deadline",
  "Research topics",
  "Start date",
  "End date",
  "Hours per week",
  "Additional info",
  "Settle-down cities",
];

function row(values: Partial<Record<string, string>>): string[] {
  return HEADER.map((header) => values[header] ?? "");
}

const ADA = row({
  Timestamp: "2026-12-01 10:00:00",
  "Email Address": "Ada@Example.org",
  "CV link": "https://example.org/cv.pdf",
  "Full Name": "Ada Example",
  "Preferred name": "Ada",
  "Google Drive account (email)": "ada.drive@example.org",
  "Personal website": "https://ada.example.org",
  "Google Scholar": "not yet",
  "Which city are you in?": "Toronto",
  GitHub: "https://github.com/ada-example",
  "Research topics": "interpretability, safety\nagents",
  "Hours per week": "20",
});

describe("raListColumns", () => {
  it("reads the form's address column, not the Drive account one, for email", () => {
    const columns = raListColumns(HEADER);
    expect(columns.email).toBe(1);
    expect(columns.name).toBe(3);
    expect(columns.preferred_name).toBe(4);
    expect(columns.current_city).toBe(9);
  });

  it("finds columns by header after the form moved them", () => {
    const moved = ["Full Name", "Hours per week", "Email Address"];
    expect(raListColumns(moved)).toMatchObject({ name: 0, hours_per_week: 1, email: 2 });
  });
});

describe("raListApplicantAt", () => {
  it("reads a row into a prefilled applicant", () => {
    const read = raListApplicantAt([HEADER, ADA], 2);
    expect(read).toEqual({
      ok: true,
      applicant: {
        sheet_row: 2,
        name: "Ada Example",
        email: "ada@example.org",
        preferred_name: "Ada",
        personal_website: "https://ada.example.org",
        github_url: "https://github.com/ada-example",
        cv_url: "https://example.org/cv.pdf",
        current_city: "Toronto",
        research_topics: ["interpretability", "safety", "agents"],
        hours_per_week: 20,
        submitted_at: "2026-12-01 10:00:00",
      },
    });
  });

  it("drops a link field that is not a link", () => {
    const read = raListApplicantAt([HEADER, ADA], 2);
    expect(read.ok && read.applicant.scholar_url).toBeUndefined();
  });

  it("refuses the header, a missing row, and rows without a name or address", () => {
    const noName = row({ "Email Address": "x@example.org" });
    const badEmail = row({ "Full Name": "X", "Email Address": "not an address" });
    const rows = [HEADER, noName, badEmail];
    expect(raListApplicantAt(rows, 1).ok).toBe(false);
    expect(raListApplicantAt(rows, 9).ok).toBe(false);
    expect(raListApplicantAt(rows, 2)).toEqual({ ok: false, reason: "row 2 has no name" });
    expect(raListApplicantAt(rows, 3)).toEqual({
      ok: false,
      reason: "row 3 has no usable email address",
    });
  });

  it("ignores hours outside a working week", () => {
    const read = raListApplicantAt(
      [HEADER, row({ "Full Name": "B", "Email Address": "b@example.org", "Hours per week": "200" })],
      2,
    );
    expect(read.ok && read.applicant.hours_per_week).toBeUndefined();
  });
});

describe("raListApplicants", () => {
  it("lists every usable row with its sheet row number", () => {
    const applicants = raListApplicants([HEADER, row({}), ADA]);
    expect(applicants.map((applicant) => applicant.sheet_row)).toEqual([3]);
  });
});

describe("parseRaListCommentIntent", () => {
  it.each([
    ["onboard him", { kind: "onboard", member_type: "full" }],
    ["Onboard as full member please", { kind: "onboard", member_type: "full" }],
    ["onboard her as an interviewee", { kind: "onboard", member_type: "interviewee" }],
    ["add him as acquaintance", { kind: "onboard", member_type: "acquaintance" }],
    ["bring them in, own pace", { kind: "onboard", member_type: "own-pace-advisee" }],
    ["onboard as minor coauthor", { kind: "onboard", member_type: "coauthor-minor" }],
    ["offboard", { kind: "offboard" }],
    ["please move her to alumni", { kind: "offboard" }],
  ])("reads %j", (text, intent) => {
    expect(parseRaListCommentIntent(text)).toEqual(intent);
  });

  it("reads nothing into an ordinary comment", () => {
    expect(parseRaListCommentIntent("nice CV, ask about hours")).toBeUndefined();
    expect(parseRaListCommentIntent("is this the same person as row 12?")).toBeUndefined();
  });
});

describe("raListCommentRow", () => {
  it("turns a cell anchor into the sheet row", () => {
    expect(raListCommentRow('{"type":"workbook-range","r":13,"c":3}')).toBe(14);
    expect(raListCommentRow("Sheet1!R14C4")).toBe(14);
  });

  it("gives no row for a file comment or an unknown anchor", () => {
    expect(raListCommentRow(undefined)).toBeUndefined();
    expect(raListCommentRow("kix.abc123")).toBeUndefined();
  });
});
