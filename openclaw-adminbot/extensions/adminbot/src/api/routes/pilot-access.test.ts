import { describe, expect, it } from "vitest";
import { pilotOperation } from "./pilot-access.js";

describe("CLI pilot tokens", () => {
  it("keep a member token to their own records: no messaging other people, no paid model calls", () => {
    for (const [path, method] of [
      ["/events/say-hi", "POST"],
      ["/lab-sharing/invites", "POST"],
      ["/lab-sharing/ask", "POST"],
      ["/guidebook/ask", "POST"],
      ["/papers/linkedin-draft", "POST"],
      ["/papers/x-draft", "POST"],
      ["/profile-photo/polish", "POST"],
      ["/papermentor/reviews", "POST"],
      ["/venue-papers/search", "POST"],
      ["/reimbursements/submit", "POST"],
    ]) {
      expect(pilotOperation(path, method, false), `${method} ${path}`).toBeUndefined();
    }
  });

  it("let a member reach the practice, snooze, claim-read, own-claim-step and sharing routes", () => {
    for (const [path, method] of [
      ["/me/practice", "GET"],
      ["/me/practice", "PUT"],
      ["/nudges/snooze", "POST"],
      ["/reimbursement-claims", "GET"],
      ["/reimbursement-claims/c1", "GET"],
      ["/reimbursement-claims/c1", "PUT"],
      ["/reimbursement-claims/c1/steps/s1/confirm", "POST"],
      ["/reference-check/pdf", "POST"],
      ["/lab-sharing/status", "PUT"],
    ]) {
      expect(pilotOperation(path, method, false), `${method} ${path}`).toBeDefined();
    }
    // Filing, deleting and paid or model-backed actions stay on the website.
    for (const [path, method] of [
      ["/reimbursement-claims", "POST"],
      ["/reimbursement-claims/c1", "DELETE"],
      ["/reimbursement-claims/c1/submit", "POST"],
      ["/reimbursement-claims/c1/decision", "POST"],
      ["/privacy/tasks", "POST"],
    ]) {
      expect(pilotOperation(path, method, false), `${method} ${path}`).toBeUndefined();
    }
  });

  it("let a token list and revoke its owner's tokens, but not mint, revoke all or pair", () => {
    for (const admin of [false, true]) {
      expect(pilotOperation("/auth/api-tokens", "GET", admin)).toBeDefined();
      expect(pilotOperation("/auth/api-tokens/tok_1", "DELETE", admin)).toBeDefined();
      for (const [path, method] of [
        ["/auth/api-tokens", "POST"],
        ["/auth/api-tokens/revoke-all", "POST"],
        ["/auth/pair-device", "POST"],
        ["/auth/device/approve", "POST"],
      ]) {
        expect(pilotOperation(path, method, admin), `${method} ${path}`).toBeUndefined();
      }
    }
  });

  it("still let a member read and edit their own work", () => {
    for (const [path, method] of [
      ["/lab-sharing/invites", "GET"],
      ["/papermentor/reviews", "GET"],
      ["/papers/p1/weekly-updates", "POST"],
      ["/lab/members/roster", "GET"],
    ]) {
      expect(pilotOperation(path, method, false), `${method} ${path}`).toBeDefined();
    }
  });
});
