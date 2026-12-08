// The step-by-step reimbursement prep over HTTP: a member's own claim from start to the email link,
// who may see whose claim, who may change the library, and what the usage log counts.
import { afterEach, describe, expect, it } from "vitest";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { hashPassword } from "../workflows/identity/auth.js";
import { createAdminBotMockService } from "./server.js";

const PASSWORD = "synthetic-password-1";
const PASSWORD_HASH = hashPassword(PASSWORD);
const running: Array<ReturnType<typeof createAdminBotMockService>> = [];

afterEach(async () => {
  for (const mock of running.splice(0)) {
    await new Promise<void>((resolve) => {
      mock.server.close(() => resolve());
    });
    mock.close();
  }
});

async function start() {
  const mock = createAdminBotMockService({ serviceToken: "test-service-token" });
  running.push(mock);
  await new Promise<void>((resolve) => {
    mock.server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = mock.server.address() as { port: number };
  for (const [id, level] of [
    ["admin-a", "admin"],
    ["plain-b", "member"],
    ["plain-c", "member"],
  ] as const) {
    mock.store.saveLabMember(
      withCompleteProfile({
        id,
        name: `Test ${id}`,
        email: `${id}@example.invalid`,
        privilege_level: level,
        access: [],
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      }),
    );
    mock.store.saveCredential({
      member_id: id,
      email: `${id}@example.invalid`,
      password_scrypt: PASSWORD_HASH,
      claimed_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    });
  }
  const baseUrl = `http://127.0.0.1:${port}`;
  const sessions = Object.fromEntries(
    await Promise.all(
      ["admin-a", "plain-b", "plain-c"].map(async (id) => [id, await signIn(baseUrl, id)] as const),
    ),
  );
  return { baseUrl, sessions };
}

async function call(
  baseUrl: string,
  method: string,
  path: string,
  options: { bearer?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.bearer) {
    headers.Authorization = `Bearer ${options.bearer}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    return {
      status: response.status,
      headers: response.headers,
      body: {},
      bytes: await response.arrayBuffer(),
    };
  }
  const text = await response.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return {
    status: response.status,
    headers: response.headers,
    body: (text ? JSON.parse(text) : {}) as any,
  };
}

async function signIn(baseUrl: string, id: string): Promise<string> {
  const login = await call(baseUrl, "POST", "/auth/login", {
    body: { email: `${id}@example.invalid`, password: PASSWORD },
  });
  expect(login.status).toBe(200);
  return login.body.session_token as string;
}

const PDF = Buffer.from("%PDF-1.7\nsynthetic accepted folio\n").toString("base64");

describe("reimbursement prep over HTTP", () => {
  it("walks a member's claim, keeps it private, and counts the use", async () => {
    const { baseUrl, sessions } = await start();
    const member = sessions["plain-b"]!;

    const created = await call(baseUrl, "POST", "/reimbursement-claims", { bearer: member });
    expect(created.status).toBe(201);
    const id = created.body.claim.id as string;
    expect(created.body.claim.fields.claimant_email).toBe("plain-b@example.invalid");
    expect(created.body.claim.current_step).toBe("funder");

    // The funder step refuses "Is this correct?" until a funder is chosen.
    const refused = await call(
      baseUrl,
      "POST",
      `/reimbursement-claims/${id}/steps/funder/confirm`,
      {
        bearer: member,
      },
    );
    expect(refused.status).toBe(200);
    expect(refused.body.confirmed).toBe(false);
    expect(refused.body.view.claim.confirmed).toEqual([]);

    const patched = await call(baseUrl, "PUT", `/reimbursement-claims/${id}`, {
      bearer: member,
      body: { funder: "DCS", answers: { grant_restricted: false } },
    });
    expect(patched.status).toBe(200);
    const confirmed = await call(
      baseUrl,
      "POST",
      `/reimbursement-claims/${id}/steps/funder/confirm`,
      {
        bearer: member,
      },
    );
    expect(confirmed.body.confirmed).toBe(true);
    expect(confirmed.body.view.claim.current_step).toBe("trip");

    // Somebody else's claim does not exist as far as another member can tell.
    const other = sessions["plain-c"]!;
    expect(
      (await call(baseUrl, "GET", `/reimbursement-claims/${id}`, { bearer: other })).status,
    ).toBe(404);
    expect(
      (await call(baseUrl, "PUT", `/reimbursement-claims/${id}`, { bearer: other, body: {} }))
        .status,
    ).toBe(404);

    const opened = await call(baseUrl, "POST", `/reimbursement-claims/${id}/draft-opened`, {
      bearer: member,
    });
    expect(opened.body).toEqual({ recorded: true });

    // An unfinished claim cannot go to the admin queue, and only an admin decides on one.
    expect(
      (await call(baseUrl, "POST", `/reimbursement-claims/${id}/submit`, { bearer: member }))
        .status,
    ).toBe(409);
    expect(
      (
        await call(baseUrl, "POST", `/reimbursement-claims/${id}/decision`, {
          bearer: member,
          body: { decision: "approve" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(baseUrl, "POST", `/reimbursement-claims/${id}/decision`, {
          bearer: sessions["admin-a"],
          body: { decision: "approve" },
        })
      ).status,
    ).toBe(404);

    const list = await call(baseUrl, "GET", "/reimbursement-claims", { bearer: member });
    expect(list.body.claims).toHaveLength(1);
    expect(list.body.finance_email_set).toBe(false);
    expect(list.body.admin).toBe(false);

    expect((await call(baseUrl, "GET", "/reimbursement-usage", { bearer: member })).status).toBe(
      403,
    );
    const usage = await call(baseUrl, "GET", "/reimbursement-usage", {
      bearer: sessions["admin-a"],
    });
    expect(usage.status).toBe(200);
    expect(usage.body.claims_started).toBe(1);
    expect(usage.body.drafts_opened).toBe(1);
    expect(usage.body.funnel.slice(0, 3).map((row: { claims: number }) => row.claims)).toEqual([
      1, 1, 0,
    ]);
    expect(usage.body.members[0]).toMatchObject({ member_id: "plain-b", furthest_step: "trip" });
  });

  it("lets only an admin change the library, and shows it to every member", async () => {
    const { baseUrl, sessions } = await start();
    const admin = sessions["admin-a"]!;
    const member = sessions["plain-b"]!;
    const upload = {
      category: "hotel",
      title: "Accepted folio",
      filename: "folio.pdf",
      content_type: "application/pdf",
      data: PDF,
    };

    expect(
      (
        await call(baseUrl, "POST", "/reimbursement-library/examples", {
          bearer: member,
          body: upload,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(baseUrl, "POST", "/reimbursement-library/examples", {
          bearer: "test-service-token",
          body: upload,
        })
      ).status,
    ).toBe(403);
    const stored = await call(baseUrl, "POST", "/reimbursement-library/examples", {
      bearer: admin,
      body: upload,
    });
    expect(stored.status).toBe(201);
    expect(stored.body).toMatchObject({
      category: "hotel",
      size_bytes: Buffer.from(PDF, "base64").length,
    });

    const file = await call(
      baseUrl,
      "GET",
      `/reimbursement-library/examples/${stored.body.id}/file`,
      {
        bearer: member,
      },
    );
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(file.bytes!).toString("base64")).toBe(PDF);

    const reason = await call(baseUrl, "POST", "/reimbursement-library/return-reasons", {
      bearer: admin,
      body: { category: "hotel", reason: "Folio showed one total for the stay" },
    });
    expect(reason.status).toBe(201);
    expect(
      (
        await call(baseUrl, "PUT", "/reimbursement-library/config", {
          bearer: admin,
          body: { finance_email: "a@b.ca, c@d.ca" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(baseUrl, "PUT", "/reimbursement-library/config", {
          bearer: admin,
          body: { finance_email: "finance@example.invalid" },
        })
      ).status,
    ).toBe(200);

    // A member's hotel step now carries the returned reason, and the draft is addressed.
    const claim = await call(baseUrl, "POST", "/reimbursement-claims", { bearer: member });
    const hotel = claim.body.evaluations.find(
      (evaluation: { step: string }) => evaluation.step === "hotel",
    );
    expect(
      hotel.items.some((item: { key: string }) => item.key === `returned:${reason.body.id}`),
    ).toBe(true);
    expect(claim.body.examples).toHaveLength(1);
    expect(claim.body.draft.to).toBe("finance@example.invalid");

    expect(
      (
        await call(baseUrl, "DELETE", `/reimbursement-library/examples/${stored.body.id}`, {
          bearer: member,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(baseUrl, "DELETE", `/reimbursement-library/examples/${stored.body.id}`, {
          bearer: admin,
        })
      ).status,
    ).toBe(200);
    const library = await call(baseUrl, "GET", "/reimbursement-library", { bearer: member });
    expect(library.body.examples).toEqual([]);
    expect(library.body.config.finance_email).toBe("finance@example.invalid");
  });
});
