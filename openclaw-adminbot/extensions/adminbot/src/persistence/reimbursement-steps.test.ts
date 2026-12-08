// The reimbursement prep store keeps the same records on SQLite as in memory.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { newReimbursementClaim } from "../workflows/reimbursements/steps.js";
import { createReimbursementStepsStore } from "./reimbursement-steps.js";

describe.each([
  ["memory", () => createReimbursementStepsStore()],
  ["sqlite", () => createReimbursementStepsStore(new DatabaseSync(":memory:"))],
])("reimbursement steps store (%s)", (_name, make) => {
  it("keeps claims per member, newest first", () => {
    const store = make();
    const older = newReimbursementClaim({
      id: "rc_1",
      memberId: "m1",
      now: new Date("2026-11-01T00:00:00Z"),
    });
    const newer = newReimbursementClaim({
      id: "rc_2",
      memberId: "m1",
      now: new Date("2026-11-02T00:00:00Z"),
    });
    store.saveClaim(older);
    store.saveClaim(newer);
    store.saveClaim(newReimbursementClaim({ id: "rc_3", memberId: "m2", now: new Date() }));
    expect(store.listClaims("m1").map((claim) => claim.id)).toEqual(["rc_2", "rc_1"]);
    store.saveClaim({ ...older, funder: "DCS", updated_at: "2026-11-03T00:00:00.000Z" });
    expect(store.getClaim("rc_1")?.funder).toBe("DCS");
    expect(store.listClaims("m1")[0]!.id).toBe("rc_1");
    store.deleteClaim("rc_1");
    expect(store.getClaim("rc_1")).toBeUndefined();
  });

  it("lists every member's pending submissions, oldest first", () => {
    const store = make();
    const base = (id: string, memberId: string) =>
      newReimbursementClaim({ id, memberId, now: new Date("2026-11-01T00:00:00Z") });
    store.saveClaim({
      ...base("rc_late", "m1"),
      submission: { status: "pending", submitted_at: "2026-11-05T00:00:00.000Z" },
    });
    store.saveClaim({
      ...base("rc_early", "m2"),
      submission: { status: "pending", submitted_at: "2026-11-04T00:00:00.000Z" },
    });
    store.saveClaim({
      ...base("rc_done", "m2"),
      submission: { status: "approved", submitted_at: "2026-11-03T00:00:00.000Z" },
    });
    store.saveClaim(base("rc_draft", "m1"));
    expect(store.listPendingClaims().map((claim) => claim.id)).toEqual(["rc_early", "rc_late"]);
  });

  it("keeps example files apart from their metadata", () => {
    const store = make();
    const bytes = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
    store.saveExample(
      {
        id: "rx_1",
        category: "hotel",
        title: "Folio",
        filename: "folio.pdf",
        content_type: "application/pdf",
        size_bytes: bytes.length,
        uploaded_by: "Admin",
        uploaded_at: "2026-11-01T00:00:00.000Z",
      },
      bytes,
    );
    expect(store.listExamples().map((example) => example.id)).toEqual(["rx_1"]);
    expect([...store.exampleFile("rx_1")!]).toEqual([...bytes]);
    expect(store.deleteExample("rx_1")).toBe(true);
    expect(store.exampleFile("rx_1")).toBeUndefined();
    expect(store.deleteExample("rx_1")).toBe(false);
  });

  it("keeps reasons, the finance address and events in order", () => {
    const store = make();
    expect(store.config()).toEqual({ finance_email: "" });
    store.saveConfig({ finance_email: "finance@example.invalid" });
    expect(store.config().finance_email).toBe("finance@example.invalid");
    store.saveReturnReason({
      id: "rr_1",
      category: "hotel",
      reason: "No folio",
      recorded_by: "A",
      recorded_at: "2026-11-01T00:00:00Z",
    });
    expect(store.listReturnReasons()).toHaveLength(1);
    expect(store.deleteReturnReason("rr_1")).toBe(true);
    for (const kind of ["claim_started", "draft_opened"] as const) {
      store.recordEvent({
        member_id: "m1",
        member_name: "M",
        claim_id: "rc_1",
        kind,
        at: "2026-11-01T00:00:00Z",
      });
    }
    expect(store.listEvents().map((event) => event.kind)).toEqual([
      "claim_started",
      "draft_opened",
    ]);
  });
});
