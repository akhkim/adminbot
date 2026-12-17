// Personal API tokens over HTTP: what a bearer `abt_` token may reach, what it may not, and the
// browser handshake behind `adminbot login`. The policy itself is tested in
// workflows/identity/api-tokens.test.ts; this file checks the routes hand it the right caller.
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
    ["maint-m", "maintainer"],
    ["plain-c", "member"],
  ] as const) {
    mock.store.saveLabMember({
      id,
      name: `Test ${id}`,
      email: `${id}@example.invalid`,
      privilege_level: level,
      access: [],
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    mock.store.saveCredential({
      member_id: id,
      email: `${id}@example.invalid`,
      password_scrypt: PASSWORD_HASH,
      claimed_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    });
  }
  return { mock, baseUrl: `http://127.0.0.1:${port}` };
}

async function call(
  baseUrl: string,
  method: string,
  path: string,
  options: { bearer?: string; cookie?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.bearer) {
    headers.Authorization = `Bearer ${options.bearer}`;
  }
  if (options.cookie) {
    headers.Cookie = options.cookie;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : {} };
}

async function signIn(baseUrl: string, id: string): Promise<string> {
  const login = await call(baseUrl, "POST", "/auth/login", {
    body: { email: `${id}@example.invalid`, password: PASSWORD },
  });
  expect(login.status).toBe(200);
  return login.body.session_token as string;
}

async function mint(baseUrl: string, session: string, name = "agent"): Promise<string> {
  const created = await call(baseUrl, "POST", "/auth/api-tokens", {
    bearer: session,
    body: { name, expires_in_days: 30 },
  });
  expect(created.status).toBe(201);
  expect(created.headers.get("cache-control")).toBe("no-store");
  return created.body.token as string;
}

describe("personal API tokens over HTTP", () => {
  it.each(["plain-c", "admin-a"])(
    "uses the current website role and project ownership for %s",
    async (id) => {
      const { baseUrl, mock } = await start();
      const admin = await signIn(baseUrl, "admin-a");
      const session = await signIn(baseUrl, id);
      mock.store.saveLabMember(withCompleteProfile(mock.store.getLabMember(id)!));
      const setRole = (bearer: string, cli_role: string) =>
        call(baseUrl, "PUT", `/lab/members/${id}`, { bearer, body: { cli_role } });
      if (id === "plain-c") {
        expect((await setRole(session, "power_user")).status).toBe(400);
      }
      // No enrolment is needed to approve a login; cli_role only picks the token format.
      const prerequest = await call(baseUrl, "POST", "/auth/device/start", {
        body: { name: "explicit pilot", token_role: "power_user" },
      });
      expect(
        (
          await call(baseUrl, "POST", "/auth/device/approve", {
            bearer: session,
            body: { user_code: prerequest.body.user_code },
          })
        ).status,
      ).toBe(200);
      expect((await setRole(admin, "power_user")).status).toBe(200);
      expect(mock.store.getLabMember(id)?.privilege_level).toBe(
        id === "admin-a" ? "admin" : "member",
      );
      const started = await call(baseUrl, "POST", "/auth/device/start", {
        body: { name: "pilot", token_role: "power_user" },
      });
      expect(started.body.token_role).toBe("power_user");
      const { user_code, device_code } = started.body;
      expect(
        (
          await call(baseUrl, "POST", "/auth/device/approve", {
            bearer: session,
            body: { user_code },
          })
        ).status,
      ).toBe(200);
      const polled = await call(baseUrl, "POST", "/auth/device/poll", { body: { device_code } });
      const bearer = polled.body.token;
      expect(polled.body.api_token.token_role).toBe("power_user");
      expect(bearer).toMatch(/^abt_p1_/u);
      expect(Date.parse(polled.body.api_token.expires_at) - Date.now()).toBeLessThanOrEqual(
        30 * 86400000,
      );
      const view = await call(baseUrl, "GET", "/auth/session", { bearer });
      // The pilot format sets only the lifetime and budget now, not a narrower scope.
      expect(view.body.token_role).toBeUndefined();
      expect(view.body).toMatchObject({
        member: { id },
        operations: expect.arrayContaining([
          "get-my-projects",
          "patch-papers-by-papers-id-progress",
          "put-lab-members-by-members-id",
        ]),
      });
      const isAdmin = id === "admin-a";
      expect(view.body.member.privilege_level).toBe(isAdmin ? "admin" : "member");
      expect(view.body.operations).toEqual(
        expect.arrayContaining([
          "get-poster-printing",
          "get-papers-by-papers-id-poster-print",
          "put-papers-by-papers-id-poster-print",
          "post-poster-printing-by-poster-printing-id-printed",
        ]),
      );
      expect(view.body.operations.includes("post-auth-password")).toBe(false);
      expect((await call(baseUrl, "GET", "/poster-printing", { bearer })).status).toBe(200);
      expect(view.body.operations).not.toContain("post-auth-device-token");
      for (const [paper, owner] of [
        ["mine", id],
        ["theirs", "other"],
      ]) {
        expect(
          mock.service.upsertPaper({
            id: paper,
            title: paper,
            authors: ["first-author", owner],
            current_step: "overleaf_writing",
          }).ok,
        ).toBe(true);
      }
      const projects = await call(baseUrl, "GET", "/my/projects", { bearer });
      expect(projects.body.projects.map((p: { paper_id: string }) => p.paper_id)).toEqual(["mine"]);
      for (const member_id of [id, "other"]) {
        mock.store.savePaperWeeklyUpdate({
          member_id,
          paper_id: "mine",
          week_start: "2026-10-05",
          body: member_id,
          created_at: "2026-10-05",
          updated_at: "2026-10-05",
        });
      }
      const history = await call(baseUrl, "GET", "/my/projects/mine/weekly-updates", { bearer });
      expect(history.body.updates.map((u: { member_id: string }) => u.member_id)).toEqual([id]);
      expect(
        (await call(baseUrl, "GET", "/my/projects/theirs/weekly-updates", { bearer })).body.updates,
      ).toEqual([]);
      expect((await call(baseUrl, "GET", "/settings", { bearer })).status).toBe(
        isAdmin ? 200 : 403,
      );
      const update = (paper: string) =>
        call(baseUrl, "PATCH", `/papers/${paper}/progress`, {
          bearer,
          body: { current_step: "overleaf_writing" },
        });
      expect((await update("mine")).status).toBe(200);
      // The website's own answer for a paper the member is not on.
      expect((await update("theirs")).status).toBe(isAdmin ? 200 : 403);
      expect(
        (
          await call(baseUrl, "POST", "/papers/mine/weekly-updates", {
            bearer,
            body: { body: "Draft revised" },
          })
        ).status,
      ).toBe(200);
      expect((await call(baseUrl, "GET", "/lab/projects", { bearer })).status).toBe(
        isAdmin ? 200 : 403,
      );
      const checklist = await call(baseUrl, "GET", "/papers/mine/slots", { bearer });
      expect(checklist.status).toBe(200);
      // A co-author's notes on a shared project, as the website shows them.
      expect(
        checklist.body.weekly_updates.some((u: { member_id: string }) => u.member_id === "other"),
      ).toBe(true);
      const created = await call(baseUrl, "PUT", "/papers/new-project", {
        bearer,
        body: { title: "New project", authors: [id] },
      });
      expect([200, 201]).toContain(created.status);
      expect((await call(baseUrl, "DELETE", "/papers/new-project", { bearer })).status).toBe(200);
      if (!isAdmin) {
        expect(
          (await call(baseUrl, "GET", "/papers/slot-overview", { bearer })).body.papers.map(
            (p: { paper_id: string }) => p.paper_id,
          ),
        ).toEqual(["mine"]);
        // The full paper list, as a member's browser gets it.
        expect(
          (await call(baseUrl, "GET", "/papers?scope=all", { bearer })).body.papers.map(
            (p: { id: string }) => p.id,
          ),
        ).toEqual(["mine", "theirs"]);
        expect((await call(baseUrl, "GET", "/papers/pi-review", { bearer })).status).toBe(403);
        expect(
          (await call(baseUrl, "PUT", "/papers/theirs", { bearer, body: { authors: [id] } }))
            .status,
        ).toBe(403);
        expect(
          (
            await call(baseUrl, "POST", "/papers/theirs/weekly-updates", {
              bearer,
              body: { body: "other project" },
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await call(baseUrl, "PUT", "/lab/members/admin-a", {
              bearer,
              body: { interests: "updated" },
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await call(baseUrl, "PUT", "/lab/members/plain-c", {
              bearer,
              body: { correspondence_email: "synthetic@example.invalid" },
            })
          ).status,
          // Their own contact address, which the profile page edits; not the sign-in email.
        ).toBe(200);
      }
      for (const path of [
        "/auth/api-tokens",
        "/auth/device/approve",
        "/auth/device-token",
        "/auth/pair-device",
      ]) {
        expect((await call(baseUrl, "POST", path, { bearer })).status, path).toBe(403);
      }
      const second = await mint(baseUrl, session);
      expect((await call(baseUrl, "POST", "/auth/logout", { bearer: second })).status).toBe(200);
      expect((await call(baseUrl, "GET", "/auth/session", { bearer: second })).status).toBe(401);
      if (isAdmin) {
        const member = mock.store.getLabMember(id)!;
        mock.store.saveLabMember({ ...member, privilege_level: "member" });
        expect((await call(baseUrl, "GET", "/settings", { bearer })).status).toBe(403);
        mock.store.saveLabMember(member);
      }
      // Clearing cli_role does not end the token: it is scoped by the web role, not the field.
      expect((await setRole(admin, "default")).status).toBe(200);
      expect((await call(baseUrl, "GET", "/auth/session", { bearer })).status).toBe(200);
    },
  );

  it("authenticates as the owner by bearer only", async () => {
    const { baseUrl } = await start();
    const token = await mint(baseUrl, await signIn(baseUrl, "admin-a"));

    const session = await call(baseUrl, "GET", "/auth/session", { bearer: token });
    expect(session.status).toBe(200);
    expect(JSON.stringify(session.body)).toContain("admin-a");

    // In a cookie it is just an unknown session.
    const cookie = await call(baseUrl, "GET", "/auth/session", {
      cookie: `adminbot_session=${token}`,
    });
    expect(JSON.stringify(cookie.body)).not.toContain("admin-a");
    expect(
      (await call(baseUrl, "GET", "/auth/api-tokens", { cookie: `adminbot_session=${token}` }))
        .status,
    ).toBe(401);

    // A token may list its owner's own tokens (never the secrets).
    const listed = await call(baseUrl, "GET", "/auth/api-tokens", { bearer: token });
    expect(listed.status).toBe(200);
    expect(listed.body.allowed).toBe(true);
    expect(listed.body.tokens).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(token);
  });

  it("keeps when somebody last used the CLI off other members' view of the roster", async () => {
    const { baseUrl, mock } = await start();
    const adminSession = await signIn(baseUrl, "admin-a");
    const token = await mint(baseUrl, adminSession);
    // Any token request stamps its owner's last_cli_at.
    expect((await call(baseUrl, "GET", "/auth/session", { bearer: token })).status).toBe(200);
    const stamped = mock.store.getLabMember("admin-a")?.last_cli_at;
    expect(stamped).toBeTruthy();

    const rowFor = (body: { members?: Array<Record<string, unknown>> }, id: string) =>
      body.members?.find((row) => row.id === id);
    // The roster is behind a complete profile for a plain member.
    mock.store.saveLabMember(withCompleteProfile(mock.store.getLabMember("plain-c")!));
    const plain = await signIn(baseUrl, "plain-c");
    for (const path of ["/lab/members", "/lab/members?view=summary"]) {
      const seen = await call(baseUrl, "GET", path, { bearer: plain });
      expect(seen.status, path).toBe(200);
      const row = rowFor(seen.body, "admin-a");
      expect(row, path).toBeDefined();
      expect(row && "last_cli_at" in row, path).toBe(false);
    }
    // An admin still sees it: it is what tells them a terminal-only member is around.
    const asAdmin = await call(baseUrl, "GET", "/lab/members", { bearer: adminSession });
    expect(rowFor(asAdmin.body, "admin-a")?.last_cli_at).toBe(stamped);
  });

  it("lets a plain member see tokens, and mints for an admin with one click", async () => {
    const { baseUrl } = await start();
    const plain = await signIn(baseUrl, "plain-c");
    expect((await call(baseUrl, "GET", "/auth/api-tokens", { bearer: plain })).body.allowed).toBe(
      true,
    );
    const admin = await signIn(baseUrl, "admin-a");
    const created = await call(baseUrl, "POST", "/auth/api-tokens", {
      bearer: admin,
      body: { name: "x" },
    });
    expect(created.status).toBe(201);
    expect(created.body.api_token.expires_at.startsWith("9999-")).toBe(true);
  });

  it("gives a maintainer's token everything their browser session can do", async () => {
    const { baseUrl, mock } = await start();
    const session = await signIn(baseUrl, "maint-m");
    const token = await mint(baseUrl, session);
    const view = await call(baseUrl, "GET", "/auth/session", { bearer: token });
    expect(view.body.token_role).toBeUndefined();
    expect(view.body.member.privilege_level).toBe("maintainer");
    expect(view.body.operations).toContain("put-settings");

    // Access rights and another member's sign-in address.
    const promoted = await call(baseUrl, "PUT", "/lab/members/plain-c", {
      bearer: token,
      body: { privilege_level: "admin" },
    });
    expect(promoted.status).toBe(200);
    expect(mock.store.getLabMember("plain-c")?.privilege_level).toBe("admin");
    const moved = await call(baseUrl, "POST", "/lab/members/plain-c/email", {
      bearer: token,
      body: { new_email: "moved@example.invalid" },
    });
    expect(moved.status).toBe(200);
    expect(mock.store.getCredentialByMemberId("plain-c")?.email).toBe("moved@example.invalid");

    // Routes that stay browser-only for an admin's token are open to a maintainer's.
    for (const [method, path] of [
      ["PUT", "/settings"],
      ["POST", "/lab/members/merge"],
      ["POST", "/lab/scheduled-member-changes"],
    ] as const) {
      const response = await call(baseUrl, method, path, { bearer: token, body: {} });
      expect(response.status, `${method} ${path}`).not.toBe(403);
    }

    // Including the credential routes.
    const child = await call(baseUrl, "POST", "/auth/api-tokens", {
      bearer: token,
      body: { name: "child" },
    });
    expect(child.status).toBe(201);
    const password = await call(baseUrl, "POST", "/auth/password", {
      bearer: token,
      body: { current_password: PASSWORD, new_password: "another-password-2" },
    });
    expect(password.status).toBe(200);
  });

  // The token is the website session by another route: for each role, the same requests get the
  // same answers, whether that is a yes or the website's own no for that role.
  it.each(["plain-c", "admin-a", "maint-m"])(
    "gives %s's token exactly what their browser session gets",
    async (id) => {
      const requests: Array<[string, string, unknown?]> = [
        ["GET", "/auth/session"],
        ["GET", "/settings"],
        ["GET", "/lab/projects"],
        ["GET", "/my/projects"],
        ["GET", "/reimbursement-claims"],
        ["PUT", "/lab/members/plain-c", { privilege_level: "admin" }],
        ["PUT", "/lab/members/plain-c", { correspondence_email: "moved@example.invalid" }],
        ["POST", "/lab/members", { name: "New Person", email: "new@example.invalid" }],
        [
          "POST",
          "/lab/scheduled-member-changes",
          { member_id: "plain-c", member_type: "adminbot-admin", effective_on: "2099-01-01" },
        ],
        ["POST", "/proposals", { type: "lab_member.enroll", summary: "x", payload: {} }],
        ["POST", "/events/say-hi", {}],
        ["POST", "/reimbursement-claims", {}],
        ["PUT", "/settings", { head_professor_member_id: "admin-a" }],
        ["POST", "/auth/api-tokens/revoke-all", {}],
      ];
      const run = async (useToken: boolean) => {
        const { baseUrl } = await start();
        const session = await signIn(baseUrl, id);
        const bearer = useToken ? await mint(baseUrl, session) : session;
        const statuses: Array<[string, string, number]> = [];
        for (const [method, path, body] of requests) {
          const response = await call(baseUrl, method, path, {
            bearer,
            ...(body === undefined ? {} : { body }),
          });
          statuses.push([method, path, response.status]);
          // Revoking every token ends the one in use; the browser keeps its session.
          if (path === "/auth/api-tokens/revoke-all") break;
        }
        return statuses;
      };
      const browser = await run(false);
      const token = await run(true);
      expect(token).toEqual(browser);
      expect(token.filter(([, , status]) => status === 403).map(([m, p]) => `${m} ${p}`)).toEqual(
        browser.filter(([, , status]) => status === 403).map(([m, p]) => `${m} ${p}`),
      );
    },
  );

  it.each(["plain-c", "admin-a"])(
    "keeps passwords, sign-in emails, view-as and minting on the website for %s's token",
    async (id) => {
      const { baseUrl, mock } = await start();
      const session = await signIn(baseUrl, id);
      const token = await mint(baseUrl, session);
      for (const [path, body] of [
        ["/auth/password", { current_password: PASSWORD, new_password: "another-password-2" }],
        ["/auth/email", { email: "new@example.invalid", password: PASSWORD }],
        ["/auth/impersonate", { member_id: "plain-c" }],
        ["/auth/api-tokens", { name: "child" }],
        ["/lab/members/plain-c/email", { new_email: "moved@example.invalid" }],
      ] as const) {
        const response = await call(baseUrl, "POST", path, { bearer: token, body });
        expect([path, response.status]).toEqual([path, 403]);
      }
      expect(mock.store.getCredentialByMemberId("plain-c")?.email).toBe("plain-c@example.invalid");
      // The same owner's browser is not affected.
      expect(
        (await call(baseUrl, "POST", "/auth/api-tokens", { bearer: session, body: { name: "b" } }))
          .status,
      ).toBe(201);
      const view = await call(baseUrl, "GET", "/auth/session", { bearer: token });
      expect(view.body.token_role).toBeUndefined();
      expect(view.body.scope).toMatch(/except passwords/u);
    },
  );

  it("refuses alumni, trial members and external collaborators a token, at login and on use", async () => {
    const { baseUrl, mock } = await start();
    const token = await mint(baseUrl, await signIn(baseUrl, "plain-c"));
    expect((await call(baseUrl, "GET", "/auth/session", { bearer: token })).status).toBe(200);
    const row = mock.store.getLabMember("plain-c")!;
    for (const change of [
      { member_type: "alumni" },
      { status: "alumni" },
      { privilege_level: "external_collaborator" },
      { privilege_level: "trial" },
    ] as const) {
      mock.store.saveLabMember({ ...row, ...change });
      // A token held from before is refused on use ...
      expect(
        (await call(baseUrl, "GET", "/auth/session", { bearer: token })).status,
        JSON.stringify(change),
      ).toBe(401);
      // ... and a fresh browser login cannot approve a new one.
      const session = await signIn(baseUrl, "plain-c");
      const started = await call(baseUrl, "POST", "/auth/device/start", { body: { name: "cli" } });
      await call(baseUrl, "POST", "/auth/device/approve", {
        bearer: session,
        body: { user_code: started.body.user_code },
      });
      const polled = await call(baseUrl, "POST", "/auth/device/poll", {
        body: { device_code: started.body.device_code },
      });
      expect(polled.body.token, JSON.stringify(change)).toBeUndefined();
    }
    mock.store.saveLabMember(row);
    expect((await call(baseUrl, "GET", "/auth/session", { bearer: token })).status).toBe(200);
  });

  it("logs out by revoking the token; a token may revoke its owner's own tokens", async () => {
    const { baseUrl } = await start();
    const session = await signIn(baseUrl, "admin-a");
    const one = await mint(baseUrl, session, "one");
    const two = await mint(baseUrl, session, "two");
    const tokens = (await call(baseUrl, "GET", "/auth/api-tokens", { bearer: session })).body
      .tokens as Array<{ id: string; name: string }>;
    const idTwo = tokens.find((t) => t.name === "two")!.id;

    expect(
      (await call(baseUrl, "DELETE", `/auth/api-tokens/${idTwo}`, { bearer: one })).status,
    ).toBe(200);
    expect((await call(baseUrl, "GET", "/auth/session", { bearer: two })).status).toBe(401);

    expect((await call(baseUrl, "POST", "/auth/logout", { bearer: one })).status).toBe(200);
    expect((await call(baseUrl, "GET", "/auth/session", { bearer: one })).status).toBe(401);
    // The browser session that minted them is untouched.
    expect((await call(baseUrl, "GET", "/auth/api-tokens", { bearer: session })).status).toBe(200);
  });

  it("answers 429 with Retry-After once a token passes its per-minute budget", async () => {
    const { baseUrl } = await start();
    const token = await mint(baseUrl, await signIn(baseUrl, "admin-a"));
    let limited: Awaited<ReturnType<typeof call>> | undefined;
    for (let batch = 0; batch < 13 && !limited; batch += 1) {
      const results = await Promise.all(
        Array.from({ length: 50 }, () =>
          call(baseUrl, "GET", "/auth/api-tokens", { bearer: token }),
        ),
      );
      limited = results.find((r) => r.status === 429);
    }
    expect(limited).toBeDefined();
    expect(Number(limited!.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("runs the adminbot login handshake end to end", async () => {
    const { baseUrl } = await start();
    const started = await call(baseUrl, "POST", "/auth/device/start", {
      body: { name: "claude-laptop", expires_in_days: 7 },
    });
    expect(started.status).toBe(200);
    const { device_code, user_code } = started.body as { device_code: string; user_code: string };
    expect(
      (await call(baseUrl, "POST", "/auth/device/poll", { body: { device_code } })).body.status,
    ).toBe("authorization_pending");

    const session = await signIn(baseUrl, "admin-a");
    const looked = await call(baseUrl, "POST", "/auth/device/lookup", {
      bearer: session,
      body: { user_code },
    });
    expect(looked.body).toMatchObject({ name: "claude-laptop", expires_in_days: 7 });
    expect(
      (
        await call(baseUrl, "POST", "/auth/device/approve", {
          bearer: session,
          body: { user_code },
        })
      ).status,
    ).toBe(200);

    // The poll interval is five seconds; wait out the slow_down window rather than mock time.
    await new Promise((resolve) => {
      setTimeout(resolve, 2600);
    });
    const polled = await call(baseUrl, "POST", "/auth/device/poll", { body: { device_code } });
    expect(polled.headers.get("cache-control")).toBe("no-store");
    expect(polled.body).toMatchObject({ status: "approved", member: { id: "admin-a" } });
    const session2 = await call(baseUrl, "GET", "/auth/session", { bearer: polled.body.token });
    expect(JSON.stringify(session2.body)).toContain("admin-a");
  });
});

describe("read-only API tokens", () => {
  async function mintReadOnly(baseUrl: string, session: string): Promise<string> {
    const created = await call(baseUrl, "POST", "/auth/api-tokens", {
      bearer: session,
      body: { name: "developer script", read_only: true },
    });
    expect(created.status).toBe(201);
    expect(created.body.api_token.read_only).toBe(true);
    return created.body.token as string;
  }

  it.each([
    ["plain-c", 403],
    ["admin-a", 200],
  ] as const)(
    "reads exactly what %s's ordinary token reads (%s on the roster)",
    async (id, rosterStatus) => {
      const { baseUrl } = await start();
      const session = await signIn(baseUrl, id);
      const ordinary = await mint(baseUrl, session);
      const token = await mintReadOnly(baseUrl, session);
      // The first token request stamps the owner's last_cli_at, which the roster then shows; read
      // once to settle it, then compare.
      await call(baseUrl, "GET", "/lab/members", { bearer: ordinary });
      for (const path of ["/lab/members", "/papers"]) {
        const viaOrdinary = await call(baseUrl, "GET", path, { bearer: ordinary });
        const viaToken = await call(baseUrl, "GET", path, { bearer: token });
        expect(viaToken.status, path).toBe(viaOrdinary.status);
        expect(viaToken.body, path).toEqual(viaOrdinary.body);
      }
      expect((await call(baseUrl, "GET", "/lab/members", { bearer: token })).status).toBe(
        rosterStatus,
      );
      const whoami = await call(baseUrl, "GET", "/auth/session", { bearer: token });
      expect(whoami.body.read_only).toBe(true);
      const listed = await call(baseUrl, "GET", "/auth/api-tokens", { bearer: session });
      expect(
        listed.body.tokens.map((row: { read_only?: boolean }) => row.read_only ?? false).toSorted(),
      ).toEqual([false, true]);
    },
  );

  it("refuses every write, the token routes included, and changes nothing", async () => {
    const { baseUrl, mock } = await start();
    const session = await signIn(baseUrl, "admin-a");
    const token = await mintReadOnly(baseUrl, session);
    const before = mock.store.getLabMember("plain-c");
    const tokenId = (await call(baseUrl, "GET", "/auth/api-tokens", { bearer: session })).body
      .tokens[0].id as string;
    const attempts = [
      ["PUT", "/lab/members/plain-c", { cli_role: "power_user" }],
      ["PATCH", "/lab/members/plain-c", { name: "Renamed" }],
      ["POST", "/auth/api-tokens", { name: "escalate" }],
      ["DELETE", `/auth/api-tokens/${tokenId}`, undefined],
      ["POST", "/auth/api-tokens/revoke-all", undefined],
      ["POST", "/auth/password", { current_password: PASSWORD, new_password: "x".repeat(20) }],
    ] as const;
    for (const [method, path, body] of attempts) {
      const refused = await call(baseUrl, method, path, {
        bearer: token,
        ...(body ? { body } : {}),
      });
      expect(refused.status, `${method} ${path}`).toBe(403);
      expect(refused.body.error.message).toContain("read-only");
    }
    expect(mock.store.getLabMember("plain-c")).toEqual(before);
    // Still alive: none of the refused calls revoked it.
    expect((await call(baseUrl, "GET", "/lab/members", { bearer: token })).status).toBe(200);
  });

  it("holds a maintainer's read-only token to reads as well", async () => {
    const { baseUrl } = await start();
    const session = await signIn(baseUrl, "maint-m");
    const token = await mintReadOnly(baseUrl, session);
    const minted = await call(baseUrl, "POST", "/auth/api-tokens", {
      bearer: token,
      body: { name: "from a read-only token" },
    });
    expect(minted.status).toBe(403);
    expect((await call(baseUrl, "GET", "/lab/members", { bearer: token })).status).toBe(200);
  });

  it("refuses a read_only flag that is not a boolean", async () => {
    const { baseUrl } = await start();
    const session = await signIn(baseUrl, "admin-a");
    const created = await call(baseUrl, "POST", "/auth/api-tokens", {
      bearer: session,
      body: { name: "ambiguous", read_only: "yes" },
    });
    expect(created.status).toBe(400);
  });
});
