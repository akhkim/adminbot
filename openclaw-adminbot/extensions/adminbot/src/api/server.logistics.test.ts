// The logistics routes over real HTTP: who the wire lets in, and what it refuses.
//
// A sibling of server.test.ts rather than more of it -- that file is already the longest test in
// the extension. The harness below is deliberately its own: these tests need one member, one
// colleague and one admin with real session tokens, and nothing else server.test.ts sets up.
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotLogisticsRequestInput } from "../contracts/actions.js";
import type { AdminBotDriveProbe } from "../contracts/drive-links.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import type { CallSheetSource } from "./call-sheet-config.js";
import { createAdminBotMockService } from "./server.js";

// The Google Form itself is never reached from a test: the route is what is under test here, and
// the connector's own mapping is covered in connectors/signature-form.test.ts.
const submitSignatureForm = vi.hoisted(() =>
  vi.fn(
    async (_input: unknown): Promise<{ ok: true } | { ok: false; error: string }> => ({
      ok: true,
    }),
  ),
);
vi.mock("../connectors/signature-form.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../connectors/signature-form.js")>()),
  submitSignatureForm,
}));

const SERVICE_TOKEN = "test-service-token";
const PASSWORD = "correcthorse";

const running: {
  mock: ReturnType<typeof createAdminBotMockService>;
  cleanup: string;
}[] = [];

afterEach(async () => {
  while (running.length > 0) {
    const entry = running.pop();
    if (!entry) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      entry.mock.server.close((error) => (error ? reject(error) : resolve()));
    });
    entry.mock.close();
    await rm(entry.cleanup, { force: true });
  }
});

type Lab = {
  mock: ReturnType<typeof createAdminBotMockService>;
  baseUrl: string;
  /** Session tokens, by member id. */
  tokens: Record<string, string>;
};

/**
 * @param callSheet Turns the automatic call-sheet push on, with a stub workbook. Left out, the
 * push is off: it probes a doc-prep link over the network and reads a real spreadsheet, and these
 * tests are about who the wire lets in.
 */
async function startLab(
  callSheet?: CallSheetSource,
  driveProbe?: AdminBotDriveProbe,
): Promise<Lab> {
  const sensitiveInfoPath = path.join(
    os.tmpdir(),
    `adminbot-logistics-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
  );
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    sensitiveInfoPath,
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    dcsRosterRecorder: async () => ({
      username: "stub@cs.toronto.edu",
      password: "stub",
      candidates: ["stub@cs.toronto.edu"],
    }),
    autoQueueMeetingRequests: Boolean(callSheet),
    ...(driveProbe ? { driveProbe } : {}),
    ...(callSheet ? { callSheet } : {}),
  });
  await new Promise<void>((resolve, reject) => {
    mock.server.once("error", reject);
    mock.server.listen(0, "127.0.0.1", () => {
      mock.server.off("error", reject);
      resolve();
    });
  });
  const address = mock.server.address();
  if (!address || typeof address === "string") {
    throw new Error("missing mock service address");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  running.push({ mock, cleanup: sensitiveInfoPath });

  const tokens: Record<string, string> = {};
  for (const [id, privilege] of [
    ["ada", "member"],
    ["grace", "member"],
    ["zhijing", "admin"],
  ] as const) {
    const seeded = mock.service.upsertLabMember(
      withCompleteProfile({
        id,
        name: id,
        email: `${id}@cs.toronto.edu`,
        privilege_level: privilege,
      }),
    );
    if (!seeded.ok) {
      throw new Error(seeded.error.message);
    }
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        member_id: id,
        email: `${id}@cs.toronto.edu`,
        password: PASSWORD,
      }),
    });
    const pending = await fetch(`${baseUrl}/auth/registrations?status=pending`, {
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    const registrations = (
      (await pending.json()) as {
        registrations: { id: string; member_id?: string }[];
      }
    ).registrations;
    const claim = registrations.find((entry) => entry.member_id === id);
    if (!claim) {
      throw new Error(`no pending claim for ${id}`);
    }
    const approved = await mock.auth.approveRegistration(claim.id, "test-admin");
    if (!approved.ok) {
      throw new Error(approved.error.message);
    }
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `${id}@cs.toronto.edu`,
        password: PASSWORD,
      }),
    });
    tokens[id] = ((await login.json()) as { session_token: string }).session_token;
  }
  return { mock, baseUrl, tokens };
}

describe("Drive links in letter documents", () => {
  it("refuses a recommendation-letter folder AdminBot cannot open", async () => {
    const probe = vi.fn<AdminBotDriveProbe>(async () => ({ status: "missing" }));
    const lab = await startLab(undefined, probe);
    const url = "https://drive.google.com/file/d/1PdF9xAbCdEfGhIjKlMnOpQrStUv/view";
    const unauthenticated = await fetch(`${lab.baseUrl}/drive/check-edit-access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    expect(unauthenticated.status).toBe(401);
    const checked = await fetch(`${lab.baseUrl}/drive/check-edit-access`, {
      method: "POST",
      headers: asMember(lab, "ada", { "Content-Type": "application/json" }),
      body: JSON.stringify({ url }),
    });
    expect(checked.status).toBe(200);
    expect(await checked.json()).toMatchObject({ status: "inaccessible" });
    const letter = await submit(lab, "ada", {
      ...LETTERS,
      drive_folder_url: "https://drive.google.com/drive/folders/1PdF9xAbCdEfGhIjKlMnOpQrStUv",
    });
    expect(letter.status).toBe(422);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("accepts a recommendation-letter folder AdminBot can only view", async () => {
    const lab = await startLab(undefined, async () => ({ status: "found", canEdit: false }));
    const letter = await submit(lab, "ada", {
      ...LETTERS,
      drive_folder_url: "https://drive.google.com/drive/folders/1PdF9xAbCdEfGhIjKlMnOpQrStUv",
    });
    expect(letter.status).toBe(201);
  });

  it("keeps letter submission available when the Drive checker is offline", async () => {
    const lab = await startLab(undefined, async () => ({
      status: "unreadable",
      reason: "offline",
    }));
    const letter = await submit(lab, "ada", {
      ...LETTERS,
      drive_folder_url: "https://drive.google.com/drive/folders/1PdF9xAbCdEfGhIjKlMnOpQrStUv",
    });
    expect(letter.status).toBe(201);
  });
});

function asMember(lab: Lab, memberId: string, extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${lab.tokens[memberId]}`, ...extra };
}

async function submit(
  lab: Lab,
  memberId: string,
  body: AdminBotLogisticsRequestInput,
): Promise<{ status: number; request: { id: string; status: string } }> {
  const res = await fetch(`${lab.baseUrl}/logistics/requests`, {
    method: "POST",
    headers: asMember(lab, memberId, { "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    request: (await res.json()) as { id: string; status: string },
  };
}

const LETTERS: AdminBotLogisticsRequestInput = {
  kind: "recommendation_letters",
  schools: [{ school: "MIT", letter_deadline: "2026-12-01", deadline_timezone: "UTC" }],
};

const MEETING: AdminBotLogisticsRequestInput = {
  kind: "book_meeting",
  meetings: [
    {
      purpose: "thesis check-in",
      preferred_time: "2026-09-01T14:00",
      timezone: "UTC",
    },
  ],
};

describe("logistics request routes", () => {
  it("refuses everyone without a member session, including the service principal", async () => {
    const lab = await startLab();
    const anonymous = await fetch(`${lab.baseUrl}/logistics/requests`);
    expect(anonymous.status).toBe(401);
    const asService = await fetch(`${lab.baseUrl}/logistics/requests`, {
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    // A request is signed by whoever sent it, and the service principal is nobody in particular.
    expect(asService.status).toBe(401);
  });

  it("stores a submitted request and hands it back to its member", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    expect(submitted.status).toBe(201);
    expect(submitted.request.status).toBe("submitted");

    const mine = await fetch(`${lab.baseUrl}/logistics/requests`, {
      headers: asMember(lab, "ada"),
    });
    const body = (await mine.json()) as {
      requests: { id: string; member_id: string }[];
    };
    expect(body.requests.map((entry) => entry.id)).toEqual([submitted.request.id]);
    expect(body.requests[0]?.member_id).toBe("ada");
  });

  it("lists the queue's columns and leaves the rest to opening the request", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", {
      kind: "recommendation_letters",
      schools: [
        {
          school: "MIT",
          program: "PhD CS",
          letter_deadline: "2026-12-01",
          deadline_timezone: "UTC",
        },
      ],
      facts: [{ project: "Paper A", contribution: "Ran every experiment." }],
    });
    const listed = (await (
      await fetch(`${lab.baseUrl}/logistics/requests`, { headers: asMember(lab, "zhijing") })
    ).json()) as { requests: Record<string, unknown>[] };
    expect(listed.requests[0]).not.toHaveProperty("facts");
    expect(listed.requests[0]?.schools).toEqual([
      { school: "MIT", letter_deadline: "2026-12-01", deadline_timezone: "UTC" },
    ]);

    const opened = (await (
      await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}`, {
        headers: asMember(lab, "zhijing"),
      })
    ).json()) as { facts?: unknown[]; schools?: { program?: string }[] };
    expect(opened.facts).toHaveLength(1);
    expect(opened.schools?.[0]?.program).toBe("PhD CS");
  });

  it("shows an admin the lab's queue and a member only their own", async () => {
    const lab = await startLab();
    await submit(lab, "ada", LETTERS);
    await submit(lab, "grace", MEETING);

    const asAda = await fetch(`${lab.baseUrl}/logistics/requests`, {
      headers: asMember(lab, "ada"),
    });
    expect(((await asAda.json()) as { requests: unknown[] }).requests).toHaveLength(1);

    const asAdmin = await fetch(`${lab.baseUrl}/logistics/requests`, {
      headers: asMember(lab, "zhijing"),
    });
    expect(((await asAdmin.json()) as { requests: unknown[] }).requests).toHaveLength(2);
  });

  it("keeps one member out of another's request, with the same answer a bad id gets", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    const peek = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}`, {
      headers: asMember(lab, "grace"),
    });
    expect(peek.status).toBe(404);
    const asAdmin = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}`, {
      headers: asMember(lab, "zhijing"),
    });
    expect(asAdmin.status).toBe(200);
  });

  it("lets the lab answer a request, and refuses to let a member answer their own", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    const url = `${lab.baseUrl}/logistics/requests/${submitted.request.id}/status`;

    const byMember = await fetch(url, {
      method: "PUT",
      headers: asMember(lab, "ada", { "Content-Type": "application/json" }),
      body: JSON.stringify({ status: "completed" }),
    });
    expect(byMember.status).toBe(403);

    const byAdmin = await fetch(url, {
      method: "PUT",
      headers: asMember(lab, "zhijing", { "Content-Type": "application/json" }),
      body: JSON.stringify({
        status: "completed",
        resolution_note: "signed and returned",
      }),
    });
    expect(byAdmin.status).toBe(200);
    await expect(byAdmin.json()).resolves.toMatchObject({
      status: "completed",
      resolution_note: "signed and returned",
      decided_by: "zhijing",
    });
  });

  it("rejects a status the queue does not have", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    const res = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}/status`, {
      method: "PUT",
      headers: asMember(lab, "zhijing", {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ status: "nearly-done" }),
    });
    expect(res.status).toBe(400);
  });

  it("lets the requester withdraw, and nobody else", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    const url = `${lab.baseUrl}/logistics/requests/${submitted.request.id}/withdraw`;
    expect((await fetch(url, { method: "POST", headers: asMember(lab, "grace") })).status).toBe(
      404,
    );
    const mine = await fetch(url, {
      method: "POST",
      headers: asMember(lab, "ada"),
    });
    expect(mine.status).toBe(200);
    await expect(mine.json()).resolves.toMatchObject({ status: "withdrawn" });
  });

  it("lets the requester say their letter went in and take it back, and nobody else", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    const url = `${lab.baseUrl}/logistics/requests/${submitted.request.id}/confirm-submitted`;
    expect((await fetch(url, { method: "POST", headers: asMember(lab, "grace") })).status).toBe(
      404,
    );
    const mine = await fetch(url, { method: "POST", headers: asMember(lab, "ada") });
    expect(mine.status).toBe(200);
    await expect(mine.json()).resolves.toMatchObject({
      status: "completed",
      confirmed_by: "ada",
      confirmed_via: "member",
    });

    const undo = await fetch(`${url}/undo`, { method: "POST", headers: asMember(lab, "ada") });
    expect(undo.status).toBe(200);
    const reopened = (await undo.json()) as Record<string, unknown>;
    expect(reopened.status).toBe("submitted");
    expect(reopened.confirmed_by).toBeUndefined();
  });

  it("lets an admin delete a request, and refuses the requester", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    const url = `${lab.baseUrl}/logistics/requests/${submitted.request.id}`;
    expect((await fetch(url, { method: "DELETE", headers: asMember(lab, "ada") })).status).toBe(
      403,
    );
    const removed = await fetch(url, { method: "DELETE", headers: asMember(lab, "zhijing") });
    expect(removed.status).toBe(200);
    await expect(removed.json()).resolves.toEqual({ deleted: true, id: submitted.request.id });
    expect((await fetch(url, { headers: asMember(lab, "zhijing") })).status).toBe(404);
  });

  it("lets a member correct a request nobody has picked up", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", LETTERS);
    const res = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}`, {
      method: "PUT",
      headers: asMember(lab, "ada", { "Content-Type": "application/json" }),
      body: JSON.stringify({
        kind: "recommendation_letters",
        schools: [
          {
            school: "Berkeley",
            letter_deadline: "2026-10-01",
            deadline_timezone: "UTC",
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      deadline_at: "2026-10-01T23:59:00.000Z",
    });
  });

  it("carries a document's bytes on the read that opens one request, and not in the list", async () => {
    const lab = await startLab();
    const data = Buffer.from("%PDF-1.4 signed here").toString("base64");
    const submitted = await submit(lab, "ada", {
      kind: "document_signature",
      documents: [{ name: "form.pdf", size: 0, data_base64: data }],
    });
    expect(submitted.status).toBe(201);

    const list = await fetch(`${lab.baseUrl}/logistics/requests`, {
      headers: asMember(lab, "ada"),
    });
    const listed = (
      (await list.json()) as {
        requests: { documents?: { data_base64?: string }[] }[];
      }
    ).requests;
    // The list row does not name the files at all: they are drawn only on the opened request.
    expect(listed[0]).not.toHaveProperty("documents");

    const opened = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}`, {
      headers: asMember(lab, "ada"),
    });
    await expect(opened.json()).resolves.toMatchObject({
      documents: [{ name: "form.pdf", data_base64: data }],
    });
  });

  it("refuses a body past the wire cap while it is still arriving", async () => {
    const lab = await startLab();
    // Comfortably past the 28MB ceiling, sent as one string so the cap has to catch it mid-read.
    const oversized = "A".repeat(30 * 1024 * 1024);
    const res = await fetch(`${lab.baseUrl}/logistics/requests`, {
      method: "POST",
      headers: asMember(lab, "ada", { "Content-Type": "application/json" }),
      body: JSON.stringify({
        kind: "document_signature",
        documents: [{ name: "huge.pdf", size: 0, data_base64: oversized }],
      }),
    });
    expect(res.status).toBe(413);
  });

  it("404s an unknown path under the logistics prefix rather than falling through", async () => {
    const lab = await startLab();
    const res = await fetch(`${lab.baseUrl}/logistics/requests/abc/nonsense`, {
      headers: asMember(lab, "ada"),
    });
    expect(res.status).toBe(404);
  });
});

// The route-table split forwarded only /logistics/requests to the logistics handler, so this path
// fell through to the router's 404 and the tab showed "not found" on every submission.
describe("POST /logistics/signature-form", () => {
  const body = {
    drive_url: "https://drive.google.com/file/d/synthetic-document-id/view",
    deadline: "2026-11-06",
    context: "A synthetic letter to sign.",
    // Ignored: the form's name and email come from the roster, never from the page.
    name: "somebody else",
    email: "somebody-else@example.test",
  };

  it("files a member's request with the roster's name and email, not ones the page sends", async () => {
    submitSignatureForm.mockClear();
    const lab = await startLab();
    const res = await fetch(`${lab.baseUrl}/logistics/signature-form`, {
      method: "POST",
      headers: { ...asMember(lab, "ada"), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      submitted: true,
      request_id: expect.stringMatching(/^logreq_/u),
    });
    expect(submitSignatureForm).toHaveBeenCalledTimes(1);
    expect(submitSignatureForm.mock.calls[0]?.[0]).toEqual({
      name: "ada",
      driveUrl: body.drive_url,
      deadline: body.deadline,
      context: body.context,
      email: "ada@cs.toronto.edu",
    });
  });

  // The handler answers 502; the wire sends it as 500 so Cloudflare does not swap in its own page
  // and hide the reason (see wireStatus in server.http.ts).
  it("reports a form failure with the reason", async () => {
    submitSignatureForm.mockClear();
    submitSignatureForm.mockResolvedValueOnce({ ok: false, error: "the form answered 500" });
    const lab = await startLab();
    const res = await fetch(`${lab.baseUrl}/logistics/signature-form`, {
      method: "POST",
      headers: { ...asMember(lab, "ada"), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { message: "the form answered 500" } });
  });

  // The form only takes signed-in responses: the member gets the form with their answers in it.
  it("hands back a prefilled form when Google wants the member signed in", async () => {
    submitSignatureForm.mockClear();
    submitSignatureForm.mockResolvedValueOnce({
      ok: false,
      error: "the lab's signature form only accepts signed-in responses",
      prefillUrl: "https://docs.google.com/forms/d/e/synthetic/viewform?usp=pp_url",
    });
    const lab = await startLab();
    const res = await fetch(`${lab.baseUrl}/logistics/signature-form`, {
      method: "POST",
      headers: { ...asMember(lab, "ada"), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      submitted: false,
      sign_in_required: true,
      prefill_url: "https://docs.google.com/forms/d/e/synthetic/viewform?usp=pp_url",
      request_id: expect.stringMatching(/^logreq_/u),
    });
  });

  // The form's responses sheet is invisible to AdminBot, so the submission is also kept as a
  // signature request: that is what the queue and the professor's digest read.
  it("keeps the submission as one open signature request with its link and deadline", async () => {
    submitSignatureForm.mockClear();
    const lab = await startLab();
    const send = async () =>
      (await (
        await fetch(`${lab.baseUrl}/logistics/signature-form`, {
          method: "POST",
          headers: { ...asMember(lab, "ada"), "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json()) as { request_id: string };
    const first = await send();
    // Pressed again for the same document: the open request answers, no second one is queued.
    expect((await send()).request_id).toBe(first.request_id);
    const queue = (await (
      await fetch(`${lab.baseUrl}/logistics/requests`, { headers: asMember(lab, "zhijing") })
    ).json()) as { requests: Array<{ id: string; kind: string; deadline_at?: string }> };
    const rows = queue.requests.filter((row) => row.kind === "document_signature");
    expect(rows.map((row) => row.id)).toEqual([first.request_id]);
    // End of the typed day, anywhere on Earth.
    expect(rows[0]?.deadline_at).toBe("2026-11-07T11:59:00.000Z");
    const opened = (await (
      await fetch(`${lab.baseUrl}/logistics/requests/${first.request_id}`, {
        headers: asMember(lab, "zhijing"),
      })
    ).json()) as Record<string, unknown>;
    expect(opened).toMatchObject({
      member_id: "ada",
      status: "submitted",
      document_url: body.drive_url,
      signature_deadline: body.deadline,
      description: body.context,
    });
  });

  it("refuses a caller without a member session, including the service principal", async () => {
    submitSignatureForm.mockClear();
    const lab = await startLab();
    for (const headers of [{}, { Authorization: `Bearer ${SERVICE_TOKEN}` }]) {
      const res = await fetch(`${lab.baseUrl}/logistics/signature-form`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(401);
    }
    expect(submitSignatureForm).not.toHaveBeenCalled();
  });
});

// A request filed with a deadline inside the urgent window tells the head professor once. The mail
// itself is the service's (service.urgent-signature.test.ts); here the wire decides what the member
// is told and that a notice failing never undoes the filing.
describe("POST /logistics/signature-form with an urgent deadline", () => {
  function dayFromNow(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  }
  const form = (deadline: string) => ({
    drive_url: "https://drive.google.com/file/d/synthetic-urgent-id/view",
    deadline,
    context: "A synthetic letter to sign.",
  });
  async function file(lab: Lab, body: unknown) {
    const res = await fetch(`${lab.baseUrl}/logistics/signature-form`, {
      method: "POST",
      headers: { ...asMember(lab, "ada"), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }
  function headProfessor(lab: Lab) {
    lab.mock.service.updateSettings({ head_professor_member_id: "zhijing" } as never);
    return vi
      .spyOn(lab.mock.service, "execute")
      .mockResolvedValue({ ok: true, status: 200, payload: {} } as never);
  }

  it("mails the head professor once, however many times the button is pressed", async () => {
    submitSignatureForm.mockClear();
    const lab = await startLab();
    const execute = headProfessor(lab);
    const first = await file(lab, form(dayFromNow(1)));
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ submitted: true, urgent_notified: true });
    const again = await file(lab, form(dayFromNow(1)));
    expect(again.json.request_id).toBe(first.json.request_id);
    expect(again.json.urgent_notified).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("stays quiet for a deadline outside the window", async () => {
    submitSignatureForm.mockClear();
    const lab = await startLab();
    const execute = headProfessor(lab);
    const far = await file(lab, form(dayFromNow(20)));
    expect(far.json.urgent_notified).toBeUndefined();
    expect(far.json.urgent_notice_error).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  });

  it("reports a notice that could not go out without failing the filing", async () => {
    submitSignatureForm.mockClear();
    const lab = await startLab();
    // No head professor configured: the notice fails closed with a 409 inside the service.
    const res = await file(lab, form(dayFromNow(1)));
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      submitted: true,
      request_id: expect.stringMatching(/^logreq_/u),
      urgent_notice_error: expect.stringContaining("no head professor"),
    });
    expect(res.json.urgent_notified).toBeUndefined();
  });
});

describe("POST /logistics/urgent-signatures/run", () => {
  it("refuses a member session and previews for the service token", async () => {
    const lab = await startLab();
    const url = `${lab.baseUrl}/logistics/urgent-signatures/run`;
    expect((await fetch(url, { method: "POST", headers: asMember(lab, "ada") })).status).toBe(403);
    expect(
      (await fetch(`${url}?send=true`, { method: "POST", headers: asMember(lab, "ada") })).status,
    ).toBe(403);
    expect((await fetch(url, { method: "POST" })).status).toBe(401);

    const byCron = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    expect(byCron.status).toBe(200);
    expect(await byCron.json()).toEqual({ dry_run: true, notified: [] });
  });

  it("answers 409 when something is due and no head professor is configured", async () => {
    submitSignatureForm.mockClear();
    const lab = await startLab();
    await fetch(`${lab.baseUrl}/logistics/signature-form`, {
      method: "POST",
      headers: { ...asMember(lab, "ada"), "Content-Type": "application/json" },
      body: JSON.stringify({
        drive_url: "https://drive.google.com/file/d/synthetic-sweep-id/view",
        deadline: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        context: "x",
      }),
    });
    const res = await fetch(`${lab.baseUrl}/logistics/urgent-signatures/run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    expect(res.status).toBe(409);
  });
});

describe("returning a signed document", () => {
  const SIGNATURE: AdminBotLogisticsRequestInput = {
    kind: "document_signature",
    documents: [
      {
        name: "form.pdf",
        size: 0,
        content_type: "application/pdf",
        data_base64: Buffer.from("%PDF-1.4 sign here").toString("base64"),
      },
    ],
    description: "Visa letter",
  };
  const SIGNED = {
    name: "form-signed.pdf",
    size: 0,
    content_type: "application/pdf",
    data_base64: Buffer.from("%PDF-1.4 signed").toString("base64"),
  };

  it("is admin-only: the member who asked cannot close their own request", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", SIGNATURE);
    const res = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}/signed`, {
      method: "POST",
      headers: asMember(lab, "ada", { "Content-Type": "application/json" }),
      body: JSON.stringify({ documents: [SIGNED] }),
    });
    expect(res.status).toBe(403);
  });

  it("refuses an upload with no readable file in it", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", SIGNATURE);
    const res = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}/signed`, {
      method: "POST",
      headers: asMember(lab, "zhijing", { "Content-Type": "application/json" }),
      body: JSON.stringify({ documents: [] }),
    });
    expect(res.status).toBe(400);
  });

  it("404s for a request that is not there", async () => {
    const lab = await startLab();
    const res = await fetch(`${lab.baseUrl}/logistics/requests/logreq_nope/signed`, {
      method: "POST",
      headers: asMember(lab, "zhijing", { "Content-Type": "application/json" }),
      body: JSON.stringify({ documents: [SIGNED] }),
    });
    expect(res.status).toBe(404);
  });

  it("refuses an upload past the wire cap while it is still arriving", async () => {
    const lab = await startLab();
    const submitted = await submit(lab, "ada", SIGNATURE);
    const res = await fetch(`${lab.baseUrl}/logistics/requests/${submitted.request.id}/signed`, {
      method: "POST",
      headers: asMember(lab, "zhijing", { "Content-Type": "application/json" }),
      body: JSON.stringify({
        documents: [{ ...SIGNED, data_base64: "A".repeat(30 * 1024 * 1024) }],
      }),
    });
    expect(res.status).toBe(413);
  });
});

// A meeting request is answered by a row on Zhijing's call sheet, so submitting one proposes that
// row rather than waiting for somebody to remember to push the queue.
describe("the call-sheet row a meeting request proposes for itself", () => {
  const CALL_GRID: string[][] = [
    [
      "Name",
      "What topics do you want to go through?",
      "Your current city (or time range flexible for you tto receive calls)",
      "Doc prep of all the questions (before the call)",
      'Have you messaged Zhijing a "hello" on whatsapp?',
      "min_length of the call possible",
      "until when is it ok to make this call?",
      "time you entered this call request",
    ],
    ["", "", "", "", "", "", "", ""],
    ["Finished calls", "", "", "", "", "", "", ""],
  ];

  function callSheet(): CallSheetSource {
    return {
      spreadsheetId: "1ZqdaRze",
      tab: "Whatsapp call requests",
      read: async () => CALL_GRID,
    };
  }

  // A placeholder link never reaches the network (parseDocPrepLink settles it), so this asserts the
  // wiring without a doc-prep probe: the request is stored, and the answer explains the refusal.
  it("tells the member when the doc prep link is still a placeholder", async () => {
    const lab = await startLab(callSheet());
    const res = await fetch(`${lab.baseUrl}/logistics/requests`, {
      method: "POST",
      headers: asMember(lab, "ada", { "Content-Type": "application/json" }),
      body: JSON.stringify({
        kind: "book_meeting",
        meetings: [{ purpose: "thesis check-in", doc_prep_url: "TODO" }],
      } satisfies AdminBotLogisticsRequestInput),
    });
    // 201, the same status the service answered before this hook existed.
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      id: string;
      kind: string;
      call_sheet?: { queued: boolean; message: string };
    };
    // The request is saved either way -- the push decorates this response, it never decides it.
    expect(body.id).toBeTruthy();
    expect(body.kind).toBe("book_meeting");
    expect(body.call_sheet?.queued).toBe(false);
    expect(body.call_sheet?.message).not.toBe("");
  });

  // Every other kind goes nowhere near the call sheet.
  it("says nothing about the call sheet on a request of another kind", async () => {
    const lab = await startLab(callSheet());
    const res = await fetch(`${lab.baseUrl}/logistics/requests`, {
      method: "POST",
      headers: asMember(lab, "ada", { "Content-Type": "application/json" }),
      body: JSON.stringify(LETTERS),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { kind?: string; call_sheet?: unknown };
    expect(body.kind).toBe("recommendation_letters");
    expect(body.call_sheet).toBeUndefined();
  });
});

describe("POST /logistics/rec-letter-reminders/run", () => {
  // The wire half of the letter-deadline sweep. What it sends is unit-tested against a clock in
  // service.rec-letter-reminders.test.ts; what matters here is that a member session cannot make
  // AdminBot mail the head professor, and that the cron's service token can.
  it("refuses a member session and answers the service token", async () => {
    const lab = await startLab();
    const byMember = await fetch(`${lab.baseUrl}/logistics/rec-letter-reminders/run`, {
      method: "POST",
      headers: asMember(lab, "ada"),
    });
    expect(byMember.status).toBe(403);

    const byCron = await fetch(`${lab.baseUrl}/logistics/rec-letter-reminders/run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    // Nothing is due in this lab, so the pass is quiet rather than refusing for want of a head
    // professor: the recipient is only resolved on a morning with something to say.
    expect(byCron.status).toBe(200);
    expect((await byCron.json()) as { reminded: unknown[] }).toEqual({ reminded: [] });
  });
});

describe("POST /logistics/rec-letter-overdue/run", () => {
  // The wire half of the after-deadline sweep; what it sends is tested in
  // service.rec-letter-overdue.test.ts. Here: a member session cannot make AdminBot mail students,
  // the cron token can, and it is off unless the host turns it on.
  it("refuses a member session, and is off for the service token by default", async () => {
    const lab = await startLab();
    const url = `${lab.baseUrl}/logistics/rec-letter-overdue/run`;
    expect((await fetch(url, { method: "POST", headers: asMember(lab, "ada") })).status).toBe(403);

    const byCron = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    expect(byCron.status).toBe(200);
    await expect(byCron.json()).resolves.toMatchObject({ outcome: "disabled" });

    const preview = await fetch(`${url}?dry_run=1`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({ outcome: "nothing_due" });
  });
});

describe("GET /logistics/requests paging", () => {
  type Page = {
    requests: { id: string; status: string; member_name: string; schools?: { school: string }[] }[];
    total: number;
    next_cursor?: string;
  };
  const list = async (
    lab: Lab,
    who: string,
    query = "",
  ): Promise<{ status: number; body: Page }> => {
    const res = await fetch(`${lab.baseUrl}/logistics/requests${query}`, {
      headers: asMember(lab, who),
    });
    return { status: res.status, body: (await res.json()) as Page };
  };
  const letterFor = (school: string): AdminBotLogisticsRequestInput => ({
    kind: "recommendation_letters",
    schools: [{ school, letter_deadline: "2026-12-01", deadline_timezone: "UTC" }],
  });

  it("sends one page of twenty, open first, with the total and a cursor for the rest", async () => {
    const lab = await startLab();
    const ids: string[] = [];
    for (let index = 0; index < 24; index += 1) {
      ids.push(
        (await submit(lab, index % 2 ? "ada" : "grace", letterFor(`School ${index}`))).request.id,
      );
    }
    // The three oldest are finished; with everything included they still sort after every open one.
    for (const id of ids.slice(0, 3)) {
      await fetch(`${lab.baseUrl}/logistics/requests/${id}/status`, {
        method: "PUT",
        headers: asMember(lab, "zhijing", { "Content-Type": "application/json" }),
        body: JSON.stringify({ status: "completed" }),
      });
    }

    const first = await list(lab, "zhijing");
    expect(first.status).toBe(200);
    expect(first.body.requests).toHaveLength(20);
    expect(first.body.total).toBe(24);
    expect(first.body.next_cursor).toMatch(/^20~/u);
    expect(first.body.requests.every((row) => row.status === "submitted")).toBe(true);

    const rest = await list(
      lab,
      "zhijing",
      `?cursor=${encodeURIComponent(first.body.next_cursor ?? "")}`,
    );
    expect(rest.body.requests.map((row) => row.status)).toEqual([
      "submitted",
      "completed",
      "completed",
      "completed",
    ]);
    expect(rest.body.next_cursor).toBeUndefined();
    const seen = new Set([...first.body.requests, ...rest.body.requests].map((row) => row.id));
    expect(seen.size).toBe(24);

    // The open filter's total is the open count, whatever page is drawn.
    const open = await list(lab, "zhijing", "?status=open&limit=5");
    expect(open.body.total).toBe(21);
    expect(open.body.requests).toHaveLength(5);

    // A member still reads only their own, paged the same way.
    const mine = await list(lab, "ada");
    expect(mine.body.total).toBe(12);
    expect(new Set(mine.body.requests.map((row) => row.member_name))).toEqual(new Set(["ada"]));
  });

  it("does not skip a request when one on the page already shown is settled", async () => {
    const lab = await startLab();
    for (let index = 0; index < 6; index += 1) {
      await submit(lab, "ada", letterFor(`School ${index}`));
    }
    const first = await list(lab, "zhijing", "?status=open&limit=3");
    // The admin finishes one of the three on screen; it leaves the open queue.
    await fetch(`${lab.baseUrl}/logistics/requests/${first.body.requests[0]!.id}/status`, {
      method: "PUT",
      headers: asMember(lab, "zhijing", { "Content-Type": "application/json" }),
      body: JSON.stringify({ status: "completed" }),
    });
    const cursor = encodeURIComponent(first.body.next_cursor ?? "");
    const rest = await list(lab, "zhijing", `?status=open&limit=3&cursor=${cursor}`);
    const shown = new Set([...first.body.requests, ...rest.body.requests].map((row) => row.id));
    expect(shown.size).toBe(6);
    expect(rest.body.next_cursor).toBeUndefined();
  });

  it("searches the whole queue before cutting the page", async () => {
    const lab = await startLab();
    await submit(lab, "ada", letterFor("Oldest University"));
    for (let index = 0; index < 22; index += 1) {
      await submit(lab, "grace", letterFor(`School ${index}`));
    }
    const found = await list(lab, "zhijing", "?q=oldest");
    expect(found.body.total).toBe(1);
    expect(found.body.requests[0]?.schools?.[0]?.school).toBe("Oldest University");
    const byUser = await list(lab, "zhijing", "?sort=user&dir=asc&limit=1");
    expect(byUser.body.requests[0]?.member_name).toBe("ada");
  });

  it("refuses a page past the ceiling or a filter it does not know", async () => {
    const lab = await startLab();
    for (const query of [
      "?limit=51",
      "?limit=0",
      "?cursor=abc",
      "?status=lost",
      "?sort=size",
      "?kind=x",
    ]) {
      const res = await list(lab, "zhijing", query);
      expect(res.status, query).toBe(400);
    }
    expect((await list(lab, "zhijing", "?limit=50")).status).toBe(200);
  });
});
