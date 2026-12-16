import { describe, expect, it } from "vitest";
import type { AdminBotLogisticsRequest } from "../../contracts/actions.js";
import {
  resolveUrgentSignatureLeadDays,
  storedSignatureLedgerSubject,
  storedSignatureNotice,
  storedSignaturesDue,
} from "./urgent-signature.js";

const NOW = new Date("2026-12-09T09:00:00Z");

function request(overrides: Partial<AdminBotLogisticsRequest>): AdminBotLogisticsRequest {
  return {
    id: "logreq_1",
    kind: "document_signature",
    member_id: "ada",
    member_name: "Ada Lovelace",
    status: "submitted",
    documents: [],
    deadline_at: "2026-12-12T11:59:00.000Z",
    ...overrides,
  } as AdminBotLogisticsRequest;
}

describe("storedSignaturesDue", () => {
  it("keeps open signature requests due inside the window, soonest first", () => {
    const due = storedSignaturesDue(
      [
        request({ id: "b", deadline_at: "2026-12-12T11:59:00.000Z" }),
        request({ id: "a", deadline_at: "2026-12-10T11:59:00.000Z" }),
      ],
      NOW,
    );
    expect(due.map((entry) => [entry.request_id, entry.days_until])).toEqual([
      ["a", 1],
      ["b", 3],
    ]);
  });

  it("drops what is too far out, past, undated, settled, or another kind", () => {
    const none = storedSignaturesDue(
      [
        request({ id: "far", deadline_at: "2026-12-20T11:59:00.000Z" }),
        request({ id: "past", deadline_at: "2026-12-08T11:59:00.000Z" }),
        request({ id: "undated", deadline_at: undefined }),
        request({ id: "junk", deadline_at: "soon" }),
        request({ id: "done", status: "completed" }),
        request({ id: "no", status: "declined" }),
        request({ id: "gone", status: "withdrawn" }),
        request({ id: "letters", kind: "recommendation_letters" }),
      ],
      NOW,
    );
    expect(none).toEqual([]);
  });

  it("honours a custom window", () => {
    const late = request({ deadline_at: "2026-12-14T11:59:00.000Z" });
    expect(storedSignaturesDue([late], NOW)).toEqual([]);
    expect(storedSignaturesDue([late], NOW, 6)).toHaveLength(1);
  });

  it("keys the say-once ledger on the request and its deadline", () => {
    const [a] = storedSignaturesDue([request({})], NOW);
    const [moved] = storedSignaturesDue(
      [request({ deadline_at: "2026-12-11T11:59:00.000Z" })],
      NOW,
    );
    expect(storedSignatureLedgerSubject(a!)).not.toBe(storedSignatureLedgerSubject(moved!));
  });
});

describe("storedSignatureNotice", () => {
  it("names the member for one request and counts for several", () => {
    const [one] = storedSignaturesDue(
      [request({ document_url: "https://drive.google.com/x" })],
      NOW,
    );
    const single = storedSignatureNotice([one!], "https://adminbot.example");
    expect(single.subject).toBe("Signature needed from Ada Lovelace: due in 3 days");
    expect(single.body).toContain("https://drive.google.com/x");
    expect(single.body).toContain("https://adminbot.example");
    const many = storedSignaturesDue([request({ id: "a" }), request({ id: "b" })], NOW);
    expect(storedSignatureNotice(many).subject).toBe("2 signature requests are waiting");
  });
});

describe("resolveUrgentSignatureLeadDays", () => {
  it("defaults to 3 and rejects junk", () => {
    expect(resolveUrgentSignatureLeadDays({})).toBe(3);
    expect(resolveUrgentSignatureLeadDays({ ADMINBOT_URGENT_SIGNATURE_DAYS: "5" })).toBe(5);
    expect(resolveUrgentSignatureLeadDays({ ADMINBOT_URGENT_SIGNATURE_DAYS: "999" })).toBe(3);
    expect(resolveUrgentSignatureLeadDays({ ADMINBOT_URGENT_SIGNATURE_DAYS: "x" })).toBe(3);
  });
});
