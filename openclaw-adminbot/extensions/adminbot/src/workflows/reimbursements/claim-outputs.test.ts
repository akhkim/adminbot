// What a claim produces for people: the justification notes, the email draft, the approved-example
// upload checks and the admin usage funnel.
import { describe, expect, it } from "vitest";
import type {
  ReimbursementClaim,
  ReimbursementUsageEvent,
} from "../../contracts/reimbursement-steps.js";
import {
  validateApprovedExampleUpload,
  validateFinanceEmail,
  validateReturnReason,
} from "./approved-examples.js";
import { GMAIL_URL_LIMIT, MAILTO_URL_LIMIT, buildReimbursementEmailDraft } from "./gmail-draft.js";
import { collectJustifications, formatJustifications } from "./justifications.js";
import { applyClaimPatch, evaluateClaim, newReimbursementClaim } from "./steps.js";
import { buildReimbursementUsageReport } from "./usage.js";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const CONTEXT = { now: NOW };

function claimWithHotelNote(): ReimbursementClaim {
  return applyClaimPatch(
    newReimbursementClaim({ id: "c1", memberId: "m1", now: NOW }),
    {
      funder: "DCS",
      fields: {
        claimant_name: "Priya Raman",
        claimant_email: "priya.raman@utoronto.ca",
        trip_title: "Causal NLP workshop",
        trip_location: "Zurich",
        trip_dates: "2026-11-02 to 2026-11-06",
      },
      expenses: [
        {
          id: "h1",
          category: "hotel",
          date: "2026-11-06",
          description: "Hotel Alma",
          amount: 577.5,
          currency: "CHF",
          receipt_name: "02-hotel-folio.pdf",
          receipt_shows_amount_and_date: true,
          hotel: { facts: { issued_by_hotel: true } },
        },
        {
          id: "f1",
          category: "flights",
          date: "2026-10-01",
          description: "YYZ-ZRH",
          amount: 1180.4,
          currency: "CAD",
          receipt_name: "01-flight.pdf",
          receipt_shows_amount_and_date: true,
        },
      ],
      justifications: {
        "rule:R1.1": "Signing in person on Monday; please mail any cheque to the lab.",
        // A folio has to be fixed, not explained: the hotel can always issue one.
        "receipt:h1:folio": "The hotel only issues a combined invoice.",
        // A note on a passing check is not collected.
        "receipt:f1:amount": "stale note",
      },
    },
    CONTEXT,
  );
}

describe("justifications", () => {
  it("collects only notes on checks that still fail", () => {
    const entries = collectJustifications(evaluateClaim(claimWithHotelNote(), CONTEXT));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ key: "rule:R1.1", rule_id: "R1.1" });
    expect(formatJustifications(entries)).toMatch(/mail any cheque to the lab/u);
    expect(formatJustifications(entries)).not.toMatch(/combined invoice/u);
    expect(formatJustifications([])).toBe("");
  });
});

describe("email draft", () => {
  it("builds a Gmail compose link and a mailto fallback to the configured address", () => {
    const claim = claimWithHotelNote();
    const draft = buildReimbursementEmailDraft({
      claim,
      evaluations: evaluateClaim(claim, CONTEXT),
      financeEmail: "finance@example.edu",
    });
    const gmail = new URL(draft.gmail_url);
    expect(gmail.origin + gmail.pathname).toBe("https://mail.google.com/mail/");
    expect(gmail.searchParams.get("view")).toBe("cm");
    expect(gmail.searchParams.get("fs")).toBe("1");
    expect(gmail.searchParams.get("to")).toBe("finance@example.edu");
    expect(gmail.searchParams.get("su")).toMatch(/Priya Raman - Causal NLP workshop/u);
    const body = gmail.searchParams.get("body")!;
    expect(body).toMatch(/1\. 02-hotel-folio\.pdf\n2\. 01-flight\.pdf/u);
    expect(body).toMatch(/mail any cheque to the lab/u);
    expect(body).toMatch(/577\.50 CHF \+ 1180\.40 CAD/u);
    expect(draft.mailto_url.startsWith("mailto:finance%40example.edu?subject=")).toBe(true);
    expect(draft.shortened).toBe(false);
  });

  it("leaves the recipient blank when none is configured", () => {
    const claim = claimWithHotelNote();
    const draft = buildReimbursementEmailDraft({
      claim,
      evaluations: evaluateClaim(claim, CONTEXT),
      financeEmail: "",
    });
    expect(new URL(draft.gmail_url).searchParams.get("to")).toBe("");
  });

  it("identifies the chosen overseas payment and signed form without mixing the currencies", () => {
    const claim = claimWithHotelNote();
    claim.claimant_route = "external";
    claim.fields.dcs_region = "outside";
    claim.fields.currency = "USD";
    for (const wire of [true, false]) {
      claim.answers.payment_by_wire = wire;
      const draft = buildReimbursementEmailDraft({ claim, evaluations: [], financeEmail: "" });
      expect(draft.body).toContain(
        wire ? "Payment method: wire transfer" : "Payment method: cheque",
      );
      expect(draft.body).toContain("Requested currency: USD");
      expect(draft.attachments[0]).toBe("Signed DCS Expense Form");
      expect(draft.body).toContain("577.50 CHF + 1180.40 CAD");
    }
  });
  it("keeps unrelated claim details out of long delegate requests", () => {
    const claim = claimWithHotelNote();
    claim.claimant_route = "internal";
    claim.fields.currency = "CAD";
    claim.fields.concur_report_reference = "TEST-123";
    claim.fields.purpose = "Research ".repeat(400);
    const draft = buildReimbursementEmailDraft({ claim, evaluations: [], financeEmail: "" });
    expect(draft.subject).toContain("TEST-123");
    expect(draft.shortened).toBe(true);
    expect(draft.summary).toContain(claim.fields.purpose);
    expect(draft.summary).not.toContain("Mailing address");
    expect(draft.attachments).toEqual(["reimbursement-summary.txt"]);
  });
  it("is deterministic", () => {
    const claim = claimWithHotelNote();
    const make = () =>
      buildReimbursementEmailDraft({
        claim,
        evaluations: evaluateClaim(claim, CONTEXT),
        financeEmail: "finance@example.edu",
      });
    expect(make()).toEqual(make());
  });

  it("shortens the body and says the summary is attached when the link would be too long", () => {
    const base = claimWithHotelNote();
    const many = applyClaimPatch(
      base,
      {
        expenses: Array.from({ length: 40 }, (_, index) => ({
          id: `t${index}`,
          category: "transport" as const,
          date: "2026-11-04",
          description: `Taxi from the venue to the hotel, evening ${index}`,
          amount: 24.5,
          currency: "CHF",
          receipt_name: `taxi-${String(index).padStart(2, "0")}.pdf`,
          receipt_shows_amount_and_date: true,
        })),
      },
      CONTEXT,
    );
    const draft = buildReimbursementEmailDraft({
      claim: many,
      evaluations: evaluateClaim(many, CONTEXT),
      financeEmail: "finance@example.edu",
    });
    expect(draft.shortened).toBe(true);
    expect(draft.body).toMatch(/full summary.*is attached as reimbursement-summary\.txt/u);
    expect(draft.summary).toMatch(/taxi-39\.pdf/u);
    expect(draft.attachments.at(-1)).toBe("reimbursement-summary.txt");
    expect(draft.gmail_url.length).toBeLessThanOrEqual(GMAIL_URL_LIMIT);
    expect(draft.mailto_url.length).toBeLessThanOrEqual(MAILTO_URL_LIMIT);
  });
});

describe("approved example uploads", () => {
  const pdf = Buffer.from("%PDF-1.7\n%fake but well-formed header\n").toString("base64");

  it("accepts a PDF whose bytes match its type and cleans the file name", () => {
    const result = validateApprovedExampleUpload({
      category: "hotel",
      title: " Accepted folio, Zurich ",
      note: "Itemized nights, zero balance",
      filename: "../../etc/folio<1>.pdf",
      content_type: "application/pdf",
      data: pdf,
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.filename).toBe("folio_1_.pdf");
    expect(result.ok && result.value.title).toBe("Accepted folio, Zurich");
  });

  it("rejects a file whose bytes do not match the declared type", () => {
    const result = validateApprovedExampleUpload({
      category: "hotel",
      title: "Folio",
      filename: "folio.png",
      content_type: "image/png",
      data: pdf,
    });
    expect(result).toEqual({ ok: false, error: "The file is not a PNG." });
  });

  it("rejects unknown categories, types and oversized files", () => {
    expect(validateApprovedExampleUpload({ category: "casino" }).ok).toBe(false);
    expect(
      validateApprovedExampleUpload({
        category: "meals",
        title: "x",
        content_type: "text/html",
        data: pdf,
      }).ok,
    ).toBe(false);
    const huge = Buffer.concat([Buffer.from("%PDF"), Buffer.alloc(5 * 1024 * 1024)]).toString(
      "base64",
    );
    expect(
      validateApprovedExampleUpload({
        category: "meals",
        title: "x",
        content_type: "application/pdf",
        data: huge,
      }),
    ).toEqual({ ok: false, error: "The file is over 5 MB." });
  });

  it("checks returned reasons and the finance address", () => {
    expect(validateReturnReason({ category: "hotel", reason: " One total for the stay " })).toEqual(
      {
        ok: true,
        value: { category: "hotel", reason: "One total for the stay" },
      },
    );
    expect(validateReturnReason({ category: "hotel", reason: "" }).ok).toBe(false);
    expect(validateFinanceEmail("")).toEqual({ ok: true, value: "" });
    expect(validateFinanceEmail("a@b.ca, c@d.ca").ok).toBe(false);
  });
});

describe("usage report", () => {
  const event = (
    member: string,
    claim: string,
    kind: ReimbursementUsageEvent["kind"],
    step: ReimbursementUsageEvent["step"],
    at: string,
  ): ReimbursementUsageEvent => ({
    member_id: member,
    member_name: member.toUpperCase(),
    claim_id: claim,
    kind,
    ...(step ? { step } : {}),
    at,
  });

  it("counts claims reaching each step, finishes and drafts per member", () => {
    const report = buildReimbursementUsageReport([
      event("a", "c1", "claim_started", undefined, "2026-11-01T10:00:00Z"),
      event("a", "c1", "step_reached", "trip", "2026-11-01T10:01:00Z"),
      event("a", "c1", "step_reached", "hotel", "2026-11-01T10:05:00Z"),
      event("b", "c2", "claim_started", undefined, "2026-11-02T10:00:00Z"),
      event("b", "c2", "step_reached", "review", "2026-11-02T10:30:00Z"),
      event("b", "c2", "draft_opened", "review", "2026-11-02T10:31:00Z"),
      event("b", "c2", "claim_finished", "review", "2026-11-02T10:32:00Z"),
      event("c", "c3", "claim_started", undefined, "2026-11-03T09:00:00Z"),
    ]);
    expect(report.claims_started).toBe(3);
    expect(report.claims_finished).toBe(1);
    expect(report.drafts_opened).toBe(1);
    expect(report.funnel.map((row) => row.claims)).toEqual([3, 2, 2, 2, 2, 1, 1, 1, 1, 1]);
    expect(report.members.map((row) => row.member_id)).toEqual(["c", "b", "a"]);
    const a = report.members.find((row) => row.member_id === "a")!;
    expect(a).toMatchObject({ claims_started: 1, claims_finished: 0, furthest_step: "hotel" });
    const b = report.members.find((row) => row.member_id === "b")!;
    expect(b).toMatchObject({ claims_finished: 1, drafts_opened: 1 });
    expect(b.furthest_step).toBeUndefined();
  });

  it("is empty with no events", () => {
    const report = buildReimbursementUsageReport([]);
    expect(report.members).toEqual([]);
    expect(report.funnel.every((row) => row.claims === 0)).toBe(true);
  });
});
