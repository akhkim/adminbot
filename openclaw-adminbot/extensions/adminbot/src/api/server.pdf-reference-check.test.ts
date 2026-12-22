import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReferenceCheckError, type ReferenceProgress } from "../connectors/reference-check.js";
import { GptZeroScanError } from "../connectors/reference-scan.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { createAdminBotMockService } from "./server.js";

const token = "synthetic-service-token";
const instances: ReturnType<typeof createAdminBotMockService>[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const instance of instances.splice(0)) {
    if (instance.server.listening) {
      await new Promise<void>((resolve) => {
        instance.server.close(() => resolve());
      });
    }
    instance.close();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function setup(databasePath?: string, gptEnabled = true) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adminbot-reference-scans-"));
  dirs.push(dir);
  const scanPdf = vi.fn(
    async (
      _bytes: Uint8Array,
      _signal?: AbortSignal,
      _progress?: (event: ReferenceProgress) => void,
    ) => ({
      findings: [
        {
          citation: "Synthetic citation",
          status: "not_found" as const,
          explanation: "Synthetic finding",
        },
      ],
    }),
  );
  const scanGptZero = vi.fn(async (_bytes: Uint8Array) => ({
    provider_scan_id: "synthetic-scan",
    response_version: 1,
    citation_count: 3,
    uncertain_count: 1,
    findings: [],
  }));
  const db = databasePath ?? path.join(dir, "adminbot.sqlite");
  const app = createAdminBotMockService({
    databasePath: db,
    serviceToken: token,
    sensitiveInfoPath: path.join(dir, "sensitive.md"),
    pdfReferenceChecker: scanPdf,
    referenceScanDependencies: {
      readPdf: async () => {
        throw new Error("Manual checks must not read OpenReview");
      },
      scanPdf: gptEnabled ? scanGptZero : undefined,
    },
    calendarInviteRunner: async () => {},
  });
  instances.push(app);
  const base = await app.listen(0);
  const address = app.server.address();
  if (!address || typeof address === "string") {
    throw new Error("no listening address");
  }
  const url = base.replace(":0", `:${address.port}`);
  return { app, url, db, scanPdf, scanGptZero };
}

function session(
  app: Awaited<ReturnType<typeof setup>>["app"],
  level: "admin" | "member" | "trial" | "external_collaborator" = "admin",
  memberId = `upload-${level}`,
) {
  const sessionToken = `${memberId}-session`;
  app.service.upsertLabMember(
    withCompleteProfile({
      id: memberId,
      name: "Synthetic User",
      privilege_level: level,
    }),
  );
  app.store.saveSession({
    member_id: memberId,
    token_hash: createHash("sha256").update(sessionToken).digest("hex"),
    created_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  return { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/pdf" };
}

describe("ad hoc PDF checks", () => {
  const endpoint = "/reference-check/pdf?consent=query-reference-databases";
  const pdf = "%PDF-synthetic-upload";

  const pdfHash = createHash("sha256").update(pdf).digest("hex");

  it("requires consent for ARR and routes it to the local PDF checker", async () => {
    const { app, url, scanPdf, scanGptZero } = await setup();
    const options = { method: "POST", headers: session(app), body: pdf };
    expect((await fetch(url + "/reference-check/pdf?preflight=arr", options)).status).toBe(400);
    expect(scanPdf).not.toHaveBeenCalled();
    expect((await fetch(url + endpoint + "&preflight=arr", options)).status).toBe(200);
    expect(scanPdf).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, {
      arr: true,
    });
    expect(scanGptZero).not.toHaveBeenCalled();
  });

  // The PDF, the proposal and the findings stay request-scoped. What reaches the ledger is only
  // the fact of the check: one row per upload, naming the checker, the hash and the outcome.
  it("checks the same PDF twice, auditing each check but persisting no PDF or proposal", async () => {
    const { app, url, scanPdf } = await setup();
    const headers = session(app);
    const saveProposal = vi.spyOn(app.store, "saveProposal");
    const audit = vi.spyOn(app.store, "recordAudit");
    for (let i = 0; i < 2; i++) {
      const response = await fetch(url + endpoint, { method: "POST", headers, body: pdf });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect((await response.json()).findings).toHaveLength(1);
    }
    expect(scanPdf).toHaveBeenCalledTimes(2);
    expect(Buffer.from(scanPdf.mock.calls[0]?.[0] ?? []).toString()).toBe(pdf);
    expect(saveProposal).not.toHaveBeenCalled();
    expect(
      audit.mock.calls.filter(([event]) => /proposal|execution/u.test(event.type)),
    ).toHaveLength(0);
    const checks = audit.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === "reference_check.pdf_checked");
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatchObject({
      actor: "upload-admin",
      details: { checker: "references-validation", pdf_sha256: pdfHash, outcome: "completed" },
    });
    expect(JSON.stringify(checks)).not.toContain("Synthetic citation");
  });

  it("routes repeated GPTZero uploads only to GPTZero, auditing each upload but no proposal", async () => {
    const { app, url, scanPdf, scanGptZero } = await setup();
    const headers = session(app);
    const saveProposal = vi.spyOn(app.store, "saveProposal");
    const audit = vi.spyOn(app.store, "recordAudit");
    const target = url + "/reference-check/pdf?checker=gptzero&consent=upload-to-gptzero";
    for (let i = 0; i < 2; i++) {
      const response = await fetch(target, { method: "POST", headers, body: pdf });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        checker: "gptzero",
        citation_count: 3,
        uncertain_count: 1,
        findings: [],
      });
    }
    expect(scanGptZero).toHaveBeenCalledTimes(2);
    expect(Buffer.from(scanGptZero.mock.calls[0][0]).toString()).toBe(pdf);
    expect(scanPdf).not.toHaveBeenCalled();
    expect(saveProposal).not.toHaveBeenCalled();
    expect(
      audit.mock.calls.filter(([event]) => /proposal|execution/u.test(event.type)),
    ).toHaveLength(0);
    scanGptZero.mockRejectedValueOnce(new GptZeroScanError(403));
    const failed = await fetch(target, { method: "POST", headers, body: pdf });
    expect(failed.status).toBe(502);
    expect((await failed.json()).error.message).toContain("HTTP 403");
    expect(scanPdf).not.toHaveBeenCalled();
    // A failed upload still left the building, so it is audited too.
    const checks = audit.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === "reference_check.pdf_checked");
    expect(checks.map((event) => event.details?.outcome)).toEqual([
      "completed",
      "completed",
      "failed",
    ]);
    expect(checks.every((event) => event.details?.checker === "gptzero")).toBe(true);
  });

  it("rejects unknown checkers, mismatched consent and missing GPTZero configuration", async () => {
    const { app, url, scanPdf, scanGptZero } = await setup(undefined, false);
    const headers = session(app);
    for (const [query, status] of [
      ["checker=unknown&consent=query-reference-databases", 400],
      ["checker=gptzero&consent=query-reference-databases", 400],
      ["checker=references-validation&consent=upload-to-gptzero", 400],
      ["checker=gptzero&consent=upload-to-gptzero", 503],
    ] as const) {
      expect(
        (await fetch(url + "/reference-check/pdf?" + query, { method: "POST", headers, body: pdf }))
          .status,
      ).toBe(status);
    }
    expect(scanPdf).not.toHaveBeenCalled();
    expect(scanGptZero).not.toHaveBeenCalled();
    expect(
      (
        await fetch(url + endpoint + "&checker=references-validation", {
          method: "POST",
          headers,
          body: pdf,
        })
      ).status,
    ).toBe(200);
    expect(scanPdf).toHaveBeenCalledOnce();
  });

  it("streams findings before completion and reports errors after headers without leaking details", async () => {
    const { app, url, scanPdf } = await setup();
    const headers = { ...session(app), Accept: "application/x-ndjson" };
    const saveProposal = vi.spyOn(app.store, "saveProposal");
    const finding = {
      citation: "Early citation",
      status: "not_found" as const,
      explanation: "Not found",
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    scanPdf.mockImplementationOnce(async (_bytes, _signal, progress) => {
      progress?.({ completed: 0, total: 2 });
      progress?.({ completed: 1, total: 2, finding });
      await gate;
      throw new Error("private manuscript provider details");
    });
    const response = await fetch(url + endpoint, { method: "POST", headers, body: pdf });
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const reader = response.body!.getReader();
    let output = "";
    try {
      while (!output.includes("Early citation")) {
        const chunk = await reader.read();
        expect(chunk.done).toBe(false);
        output += new TextDecoder().decode(chunk.value);
      }
      expect(output).not.toContain('"type":"complete"');
    } finally {
      release();
    }
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      output += new TextDecoder().decode(chunk.value);
    }
    expect(output).toContain('"type":"error"');
    expect(output).not.toContain("private manuscript");
    expect(saveProposal).not.toHaveBeenCalled();
    const retry = await fetch(url + endpoint, { method: "POST", headers, body: pdf });
    expect(await retry.text()).toContain('"type":"complete"');
  });

  it("allows members to check PDFs with either provider", async () => {
    const { app, url, scanPdf, scanGptZero } = await setup();
    const headers = session(app, "member");
    for (const target of [
      endpoint,
      "/reference-check/pdf?checker=gptzero&consent=upload-to-gptzero",
    ]) {
      expect((await fetch(url + target, { method: "POST", headers, body: pdf })).status).toBe(200);
    }
    expect(scanPdf).toHaveBeenCalledTimes(1);
    expect(scanGptZero).toHaveBeenCalledTimes(1);
    expect((await fetch(url + "/openreview/citation-checks", { headers })).status).toBe(403);
  });

  it("rejects anonymous, trial member, external collaborator, service-token and unapproved uploads", async () => {
    const { app, url, scanPdf } = await setup();
    for (const [headers, status] of [
      [{ "Content-Type": "application/pdf" }, 401],
      [session(app, "trial"), 403],
      [session(app, "external_collaborator"), 403],
      [{ Authorization: `Bearer ${token}`, "Content-Type": "application/pdf" }, 403],
    ] as const) {
      expect((await fetch(url + endpoint, { method: "POST", headers, body: pdf })).status).toBe(
        status,
      );
    }
    expect(
      (
        await fetch(url + "/reference-check/pdf", {
          method: "POST",
          headers: session(app),
          body: pdf,
        })
      ).status,
    ).toBe(400);
    expect(scanPdf).not.toHaveBeenCalled();
  });

  it("rejects invalid, oversized and cross-origin uploads before scanning", async () => {
    const { app, url, scanPdf } = await setup();
    const headers = session(app);
    for (const body of ["", "not a pdf"]) {
      expect((await fetch(url + endpoint, { method: "POST", headers, body })).status).toBe(415);
    }
    expect(
      (
        await fetch(url + endpoint, {
          method: "POST",
          headers: { ...headers, "Content-Type": "text/plain" },
          body: pdf,
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await fetch(url + endpoint, {
          method: "POST",
          headers,
          body: new Uint8Array(20 * 1024 * 1024 + 1),
        })
      ).status,
    ).toBe(413);
    expect(
      (
        await fetch(url + endpoint, {
          method: "POST",
          headers: { ...headers, Origin: "https://untrusted.example" },
          body: pdf,
        })
      ).status,
    ).toBe(403);
    expect(scanPdf).not.toHaveBeenCalled();
  });

  it("does not leak provider failures and permits retry after failure", async () => {
    const { app, url, scanPdf } = await setup();
    const headers = session(app);
    scanPdf.mockRejectedValueOnce(new Error("private provider payload"));
    const failed = await fetch(url + endpoint, { method: "POST", headers, body: pdf });
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("private provider payload");
    scanPdf.mockRejectedValueOnce(new ReferenceCheckError("No bibliography found."));
    const unreadable = await fetch(url + endpoint, { method: "POST", headers, body: pdf });
    expect(unreadable.status).toBe(422);
    expect(await unreadable.json()).toEqual({ error: { message: "No bibliography found." } });
    expect((await fetch(url + endpoint, { method: "POST", headers, body: pdf })).status).toBe(200);
  });

  it("rejects simultaneous checks by the same user and permits retry after completion", async () => {
    const { app, url, scanPdf } = await setup();
    const headers = session(app);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const value = await scanPdf(Buffer.from(pdf));
    scanPdf.mockClear();
    scanPdf.mockImplementationOnce(async () => {
      await gate;
      return value;
    });
    const first = fetch(url + endpoint, { method: "POST", headers, body: pdf });
    await vi.waitFor(() => expect(scanPdf).toHaveBeenCalledOnce());
    try {
      expect((await fetch(url + endpoint, { method: "POST", headers, body: pdf })).status).toBe(
        429,
      );
    } finally {
      release();
    }
    expect((await first).status).toBe(200);
    expect((await fetch(url + endpoint, { method: "POST", headers, body: pdf })).status).toBe(200);
  });
  it("shares five slots across users and providers and recovers a slot after failure", async () => {
    const { app, url, scanPdf, scanGptZero } = await setup();
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const failed = new Promise<never>((_resolve, reject) => {
      fail = reject;
    });
    scanPdf.mockImplementation(async () => {
      await gate;
      return { findings: [] };
    });
    scanGptZero.mockImplementationOnce(() => failed);
    const headers = Array.from({ length: 6 }, (_, i) => session(app, "member", `parallel-${i}`));
    const send = (index: number, target = endpoint) =>
      fetch(url + target, {
        method: "POST",
        headers: headers[index],
        body: pdf,
      });
    const running = [
      send(0),
      send(1),
      send(2),
      send(3),
      send(4, "/reference-check/pdf?checker=gptzero&consent=upload-to-gptzero"),
    ];
    try {
      await vi.waitFor(() => {
        expect(scanPdf).toHaveBeenCalledTimes(4);
        expect(scanGptZero).toHaveBeenCalledOnce();
      });
      const full = await send(5);
      expect(full.status).toBe(429);
      expect((await full.json()).error.message).toContain("All five");
      fail(new Error("Synthetic failure"));
      expect((await running[4]).status).toBe(502);
      running.push(send(5));
      await vi.waitFor(() => expect(scanPdf).toHaveBeenCalledTimes(5));
      finish();
      expect((await Promise.all(running)).map((r) => r.status)).toEqual([
        200, 200, 200, 200, 502, 200,
      ]);
    } finally {
      finish();
      fail(new Error("Test cleanup"));
      await Promise.allSettled(running);
    }
  });

  it("releases the user's slot after cancelled work stops", async () => {
    const { app, url, scanPdf } = await setup();
    const headers = session(app, "member");
    let stopped = false;
    scanPdf.mockImplementationOnce(
      (_bytes, signal) =>
        new Promise((_resolve, reject) => {
          signal!.addEventListener(
            "abort",
            () => {
              stopped = true;
              reject(new Error("Cancelled"));
            },
            { once: true },
          );
        }),
    );
    const controller = new AbortController();
    const request = fetch(url + endpoint, {
      method: "POST",
      headers,
      body: pdf,
      signal: controller.signal,
    });
    const rejected = expect(request).rejects.toThrow();
    try {
      await vi.waitFor(() => expect(scanPdf).toHaveBeenCalledOnce());
    } finally {
      controller.abort();
    }
    await rejected;
    await vi.waitFor(() => expect(stopped).toBe(true));
    expect((await fetch(url + endpoint, { method: "POST", headers, body: pdf })).status).toBe(200);
  });
});
