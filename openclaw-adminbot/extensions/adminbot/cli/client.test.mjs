import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { run } from "./adminbot.mjs";
import { aliases } from "./aliases.mjs";
import {
  callOperation,
  createAdminBotClient,
  document,
  operations,
  userAgent,
  validateInput,
} from "./client.mjs";

async function invoke(args, options = {}) {
  let out = "",
    err = "";
  const code = await run(args, {
    env: {},
    stdin: Readable.from([]),
    stdout: {
      write: (value) => {
        out += String(value);
      },
    },
    stderr: {
      write: (value) => {
        err += String(value);
      },
    },
    ...options,
  });
  return { code, out, err };
}
async function service(t, handler) {
  const server = createServer((req, res) => {
    void (async () => {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
      }
      res.setHeader("content-type", "application/json");
      handler(req, res, raw ? JSON.parse(raw) : undefined);
    })().catch(() => {
      res.destroy(new Error("HTTP fixture failed"));
    });
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}
const input = (body) => Readable.from([JSON.stringify(body)]);

await test("every OpenAPI operation is discoverable and every alias resolves to the contract", async () => {
  const result = await invoke(["operations"]);
  assert.equal(result.code, 0);
  const listed = JSON.parse(result.out);
  assert.equal(
    listed.length,
    Object.values(document.paths).reduce(
      (count, methods) => count + Object.keys(methods).length,
      0,
    ),
  );
  const commandByOperation = new Map(listed.map((entry) => [entry.operationId, entry.command]));
  assert.equal(commandByOperation.get("post-calendar-events"), "calendar events create");
  assert.equal(commandByOperation.get("post-calendar-events-by-events-id"), "calendar events edit");
  assert.ok(Object.keys(operations).length > 200);
  for (const alias of Object.values(aliases)) {
    assert.ok(operations[alias.operation]);
  }
  assert.equal(JSON.parse((await invoke(["schema"])).out).openapi, "3.1.1");
});

await test("a formerly unmapped operation works through the same generic engine", async (t) => {
  const received = [];
  const baseUrl = await service(t, (req, res, body) => {
    received.push({ path: req.url, method: req.method, body });
    res.end('{"items":[]}');
  });
  const result = await invoke(["call", "get-badges"], {
    env: { ADMINBOT_URL: baseUrl, ADMINBOT_TOKEN: "test" },
  });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(received, [{ path: "/badges", method: "GET", body: undefined }]);
});

await test("task/work/progress flags serialize without handwritten endpoint implementations", async (t) => {
  const received = [];
  const url = await service(t, (req, res, body) => {
    received.push({ path: req.url, method: req.method, body });
    res.end("{}");
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "member" };
  for (const args of [
    [
      "papers",
      "add-external",
      "paper/1",
      "--name",
      "Example Author",
      "--email",
      "author@example.test",
      "--twitter",
      "@example",
      "--linkedin-url",
      "https://www.linkedin.com/in/example",
    ],
    ["tasks", "update", "paper/1", "fixes_merged", "--done"],
    ["tasks", "update", "paper/1", "fixes_merged", "--pending"],
    ["work", "update", "paper-1", "--note", "Finished experiments"],
    ["papers", "progress", "paper-1", "--step", "overleaf_writing"],
  ]) {
    assert.equal((await invoke(args, { env })).code, 0, args.join(" "));
  }
  assert.deepEqual(received, [
    {
      path: "/papers/paper%2F1/external-author",
      method: "PATCH",
      body: {
        name: "Example Author",
        email: "author@example.test",
        twitter: "@example",
        linkedin_url: "https://www.linkedin.com/in/example",
      },
    },
    { path: "/papers/paper%2F1/slots/fixes_merged", method: "PUT", body: { done: true } },
    { path: "/papers/paper%2F1/slots/fixes_merged", method: "PUT", body: { done: false } },
    {
      path: "/papers/paper-1/weekly-updates",
      method: "POST",
      body: { body: "Finished experiments" },
    },
    {
      path: "/papers/paper-1/progress",
      method: "PATCH",
      body: { current_step: "overleaf_writing" },
    },
  ]);
});

await test("OpenAPI enums/required fields reject invalid inputs before transport", async () => {
  for (const args of [
    ["papers", "progress", "p1", "--step", "invented"],
    ["proposals", "approve", "a1"],
    ["tasks", "update", "..", "fixes_merged", "--done"],
    ["tasks", "update", "p1", "fixes_merged", "--done", "--no-done"],
    ["work", "update", "p1", "--file", "-", "--note", "mixed"],
    ["papers", "list", "--url", "http://remote.example.test"],
    ["work", "update", "p1", "--set", "__proto__.polluted=true"],
  ]) {
    const result = await invoke(args, {
      env: { ADMINBOT_TOKEN: "test" },
      stdin: input({ body: "x" }),
      fetchImpl: () => assert.fail("must not request"),
    });
    assert.equal(result.code, 2, result.err);
    assert.equal(result.out, "");
  }
});

await test("profile admissions sends only plain text results without printing the member record", async (t) => {
  const writes = [];
  const url = await service(t, (req, res, body) => {
    writes.push([req.method, req.url, body]);
    res.end(JSON.stringify({ name: "Private", ...body }));
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" };
  const args = ["profile", "admissions", "example"];
  const stdin = () => Readable.from(["Example PhD offer\n"]);
  const ok = await invoke(args, { env, stdin: stdin() });
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(JSON.parse(ok.out), { submitted: true });
  assert.notEqual((await invoke(args, { env })).code, 0);
  assert.notEqual((await invoke([...args, "--name", "Other"], { env, stdin: stdin() })).code, 0);
  assert.deepEqual(writes, [
    ["PUT", "/lab/members/example", { admission_results: "Example PhD offer" }],
  ]);
});

await test("generic SDK validates the same schemas and public endpoints omit auth", async (t) => {
  await assert.rejects(
    callOperation("patch-papers-by-papers-id-progress", {
      token: "test",
      path: { papers_id: "p1" },
      body: { current_step: "invented" },
      fetchImpl: () => assert.fail("must not request"),
    }),
    { code: "INVALID_INPUT" },
  );
  const baseUrl = await service(t, (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    res.end('{"items":[]}');
  });
  await callOperation("get-deadlines", { baseUrl, token: "secret" });
});

await test("a refusal carries the service's own reason, and a 400 exits as an input error", async (t) => {
  const url = await service(t, (_req, res) => {
    res.statusCode = 400;
    res.end('{"error":{"message":"current_step must be one of the paper steps"}}');
  });
  const result = await invoke(["papers", "progress", "p1", "--step", "overleaf_writing"], {
    env: { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" },
  });
  assert.equal(result.code, 2, result.err);
  const { error } = JSON.parse(result.err);
  assert.equal(error.status, 400);
  assert.match(error.message, /current_step must be one of the paper steps/u);
});

await test("a refusal without a reason still says something, bounded", async () => {
  await assert.rejects(
    callOperation("get-deadlines", {
      baseUrl: "http://127.0.0.1:1",
      fetchImpl: async () =>
        new Response("x".repeat(10), { status: 500, headers: { "content-type": "text/plain" } }),
    }),
    { code: "SERVICE_ERROR", status: 500, message: /check permissions, policy, and input/u },
  );
});

await test("every error is one JSON envelope an agent can act on", async (t) => {
  const env = (url) => ({ ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" });
  const failing = (status, body, headers = {}) =>
    service(t, (_req, res) => {
      res.statusCode = status;
      for (const [name, value] of Object.entries(headers)) {
        res.setHeader(name, value);
      }
      res.end(JSON.stringify(body));
    });
  const errorOf = (result) => {
    assert.equal(result.out, "");
    const { error } = JSON.parse(result.err);
    assert.equal(error.exit_code, result.code);
    assert.equal(typeof error.retryable, "boolean");
    return error;
  };

  const forbidden = errorOf(
    await invoke(["papers", "list"], {
      env: env(await failing(403, { error: { code: "FORBIDDEN", message: "admins only" } })),
    }),
  );
  assert.equal(forbidden.code, "SERVICE_ERROR");
  assert.equal(forbidden.exit_code, 3);
  assert.equal(forbidden.hint, "adminbot whoami");
  assert.equal(forbidden.details.server_code, "FORBIDDEN");
  assert.match(forbidden.details.request, /^GET \//u);

  const limited = errorOf(
    await invoke(["papers", "list"], {
      env: env(await failing(429, { error: { message: "slow down" } }, { "retry-after": "7" })),
    }),
  );
  assert.equal(limited.retryable, true);
  assert.equal(limited.details.retry_after_seconds, 7);
  assert.match(limited.hint, /wait 7s/u);

  // A failed write may still have landed: never advertise it as safe to repeat.
  const crashed = errorOf(
    await invoke(["papers", "progress", "p1", "--step", "overleaf_writing"], {
      env: env(await failing(500, { error: { message: "boom" } })),
    }),
  );
  assert.equal(crashed.retryable, false);
  assert.equal(crashed.details.may_have_applied, true);
  assert.equal(crashed.operation, "patch-papers-by-papers-id-progress");

  const slow = await service(t, () => {});
  const timeout = errorOf(await invoke(["papers", "list", "--timeout", "50"], { env: env(slow) }));
  assert.equal(timeout.code, "CONNECTION_ERROR");
  assert.equal(timeout.details.reason, "TIMEOUT");
  assert.equal(timeout.retryable, true);
  assert.match(timeout.hint, /--timeout 200/u);

  const typo = errorOf(await invoke(["papers", "progress", "p1", "--stepp", "x"]));
  assert.equal(typo.code, "INVALID_ARGUMENTS");
  assert.deepEqual(typo.details.suggestions, ["--step"]);
  assert.ok(typo.details.valid_flags.includes("--step"));

  const unknown = errorOf(await invoke(["call", "get-deadline"]));
  assert.equal(unknown.code, "UNKNOWN_OPERATION");
  assert.equal(unknown.details.suggestions[0], "get-deadlines");
  assert.equal(unknown.hint, "adminbot call get-deadlines --help");

  const invalid = errorOf(
    await invoke(["papers", "progress", "p1", "--step", "invented"], {
      env: env("http://127.0.0.1:9"),
    }),
  );
  assert.equal(invalid.details.problems[0].field, "body.current_step");
  assert.ok(invalid.details.problems[0].allowed.includes("overleaf_writing"));
});

await test("--version prints the version, and a bare flag says where flags go", async () => {
  const version = await invoke(["--version"]);
  assert.equal(version.code, 0);
  assert.match(version.out, /^adminbot \d+\.\d+\.\d+\n$/u);
  const stray = await invoke(["--verbose"]);
  assert.equal(stray.code, 2);
  const { error } = JSON.parse(stray.err);
  assert.match(error.message, /--verbose is not a top-level option/u);
  assert.equal(error.hint, "adminbot --help");
});

await test("successful production commands show a release notice once without changing JSON output", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "pilot-cli-update-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const env = {
    ADMINBOT_TOKEN: "test",
    ADMINBOT_UPDATE_STATE_FILE: join(folder, "update-check.json"),
  };
  let releaseCalls = 0;
  const fetchImpl = async (request) => {
    if (typeof request !== "string") {
      return Response.json({ member: { id: "test" } });
    }
    releaseCalls += 1;
    return Response.json([
      {
        tag_name: "adminbot-cli-v99.0.0",
        html_url: "https://github.com/akhkim/adminbot/releases/tag/adminbot-cli-v99.0.0",
        assets: [
          {
            name: "adminbot-cli-99.0.0.tgz",
            browser_download_url:
              "https://github.com/akhkim/adminbot/releases/download/adminbot-cli-v99.0.0/adminbot-cli-99.0.0.tgz",
          },
        ],
      },
    ]);
  };
  const opts = { env, fetchImpl, installKind: "package" };
  const first = await invoke(["whoami"], opts);
  assert.equal(first.code, 0, first.err);
  assert.equal(JSON.parse(first.out).member.id, "test");
  assert.match(first.err, /AdminBot CLI 99\.0\.0 is available/u);
  const second = await invoke(["whoami"], opts);
  assert.equal(second.code, 0, second.err);
  assert.equal(second.err, "");
  assert.equal(releaseCalls, 1);
  const manual = await invoke(["update", "check"], opts);
  assert.equal(manual.code, 0);
  assert.match(
    manual.out,
    /Changes: https:\/\/github\.com\/akhkim\/adminbot\/releases\/tag\/adminbot-cli-v99\.0\.0/u,
  );
});

await test("adminbot update installs only the verified release, and source checkouts are told to git pull", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "pilot-cli-update-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const env = { ADMINBOT_UPDATE_STATE_FILE: join(folder, "update-check.json") };
  const url =
    "https://github.com/akhkim/adminbot/releases/download/adminbot-cli-v99.0.0/adminbot-cli-99.0.0.tgz";
  const fetchImpl = async () =>
    Response.json([
      {
        tag_name: "adminbot-cli-v99.0.0",
        html_url: "https://github.com/akhkim/adminbot/releases/tag/adminbot-cli-v99.0.0",
        assets: [{ name: "adminbot-cli-99.0.0.tgz", browser_download_url: url }],
      },
    ]);
  const calls = [];
  const spawnWith = (code) => (command, args) => {
    calls.push([command, ...args]);
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("close", code));
    return child;
  };
  const installed = await invoke(["update"], {
    env,
    fetchImpl,
    installKind: "package",
    spawnImpl: spawnWith(0),
  });
  assert.equal(installed.code, 0, installed.err);
  assert.match(installed.out, /AdminBot CLI 99\.0\.0 installed/u);
  assert.deepEqual(calls.at(-1).slice(1), ["install", "--global", url]);
  const failed = await invoke(["update"], {
    env,
    fetchImpl,
    installKind: "package",
    spawnImpl: spawnWith(1),
  });
  assert.equal(failed.code, 1);
  assert.equal(JSON.parse(failed.err).error.hint, `npm install --global ${url}`);
  const checkOnly = calls.length;
  const checked = await invoke(["update", "check"], {
    env,
    fetchImpl,
    installKind: "package",
    spawnImpl: spawnWith(0),
  });
  assert.equal(checked.code, 0);
  assert.equal(calls.length, checkOnly);
  const source = await invoke(["update"], { env, fetchImpl, installKind: "source" });
  assert.equal(source.code, 0);
  assert.match(source.out, /source checkout/u);
  assert.equal(calls.length, checkOnly);
  const usage = await invoke(["update", "now"], { env, fetchImpl, installKind: "package" });
  assert.equal(usage.code, 2);
});

await test("input errors come before sign-in, and logout without a login succeeds", async () => {
  const offline = { ADMINBOT_URL: "http://127.0.0.1:9", ADMINBOT_TOKEN: "" };
  const bad = await invoke(["papers", "progress", "p1", "--step", "invented"], { env: offline });
  assert.equal(bad.code, 2);
  assert.equal(JSON.parse(bad.err).error.code, "INVALID_INPUT");
  const out = await invoke(["logout"], { env: offline });
  assert.equal(out.code, 0);
  assert.equal(JSON.parse(out.out).authenticated, false);
  assert.match((await invoke(["help"])).out, /^AdminBot CLI/u);
});

await test("header parameters are read from the headers, not the query", async (t) => {
  const seen = [];
  const baseUrl = await service(t, (req, res) => {
    seen.push({ url: req.url, key: req.headers["idempotency-key"] });
    res.end("{}");
  });
  await callOperation("post-deadline-proposals", {
    baseUrl,
    token: "test",
    header: { "idempotency-key": "once" },
    body: {},
  }).catch(() => {});
  assert.equal(seen.at(-1)?.key, "once");
  assert.ok(!seen.at(-1)?.url.includes("idempotency"));
});

await test("a nested --set may share a top-level field's name without being a duplicate", async (t) => {
  const received = [];
  const url = await service(t, (_req, res, body) => {
    received.push(body);
    res.end("{}");
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" };
  const result = await invoke(
    [
      "proposals",
      "create",
      "--type",
      "email.send",
      "--summary",
      "Synthetic draft",
      "--set",
      "proposed_payload.summary=nested",
    ],
    { env },
  );
  assert.equal(result.code, 0, result.err);
  assert.equal(received.at(-1).summary, "Synthetic draft");
  assert.equal(received.at(-1).proposed_payload.summary, "nested");
  const twice = await invoke(
    ["proposals", "create", "--set", "proposed_payload.to=a", "--set", "proposed_payload.to=b"],
    { env },
  );
  assert.equal(twice.code, 2);
  assert.match(twice.err, /Duplicate body field/u);
});

await test("input files, nested --set, query parameters and dry-run overrides use OpenAPI", async (t) => {
  const received = [];
  const url = await service(t, (req, res, body) => {
    received.push({ path: req.url, body });
    res.end("{}");
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" };
  const proposal = {
    type: "email.send",
    summary: "Synthetic draft",
    proposed_payload: { to: "member@example.test", body: "Test" },
    dry_run: false,
  };
  assert.equal(
    (await invoke(["proposals", "create", "--file", "-"], { env, stdin: input(proposal) })).code,
    0,
  );
  assert.equal(received.at(-1).body.dry_run, true);
  assert.equal(
    (
      await invoke(
        [
          "proposals",
          "create",
          "--type",
          "email.send",
          "--summary",
          "Synthetic draft",
          "--set",
          "proposed_payload.to=member@example.test",
        ],
        { env },
      )
    ).code,
    0,
  );
  assert.equal(received.at(-1).body.proposed_payload.to, "member@example.test");
  assert.equal(
    (await invoke(["proposals", "execute", "a1", "--live", "--idempotency-key", "once"], { env }))
      .code,
    0,
  );
  assert.deepEqual(received.at(-1).body, { idempotency_key: "once", dry_run: false });
  assert.equal((await invoke(["call", "get-proposals-pending", "--limit", "5"], { env })).code, 0);
  assert.equal(received.at(-1).path, "/proposals/pending?limit=5");
});

await test("login stores an origin-bound private session, token overrides work, logout revokes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "adminbot-api-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const credentials = join(dir, "config/credentials.json");
  const requests = [];
  const url = await service(t, (req, res, body) => {
    requests.push({ path: req.url, auth: req.headers.authorization, body });
    res.end(
      JSON.stringify(
        req.url === "/auth/login"
          ? { session_token: "synthetic-session", expires_at: "2099-01-01T00:00:00Z" }
          : {},
      ),
    );
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_CREDENTIALS_FILE: credentials };
  const login = await invoke(
    ["auth", "login", "--email", "member@example.test", "--password-stdin"],
    { env, stdin: Readable.from(["synthetic-password\n"]) },
  );
  assert.equal(login.code, 0, login.err);
  assert.ok(!login.out.includes("synthetic-session") && !login.out.includes("synthetic-password"));
  assert.equal((await stat(credentials)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(credentials, "utf8")).url, url);
  assert.equal((await invoke(["auth", "whoami"], { env })).code, 0);
  assert.equal(requests.at(-1).auth, "Bearer synthetic-session");
  assert.equal((await invoke(["auth", "whoami", "--url", "http://127.0.0.1:1"], { env })).code, 3);
  assert.equal(
    (await invoke(["auth", "whoami"], { env: { ...env, ADMINBOT_TOKEN: "override" } })).code,
    0,
  );
  assert.equal(requests.at(-1).auth, "Bearer override");
  assert.equal((await invoke(["auth", "logout"], { env })).code, 0);
  assert.equal(requests.at(-1).path, "/auth/logout");
  await assert.rejects(readFile(credentials), { code: "ENOENT" });
});

await test("HTTP failures remain nonzero and redirects never receive credentials", async (t) => {
  for (const status of [401, 403, 409, 503]) {
    const url = await service(t, (_req, res) => {
      res.statusCode = status;
      res.end(`{"error":{"message":"refused: ${"r".repeat(800)}"}}`);
    });
    const result = await invoke(["papers", "list"], {
      env: { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" },
    });
    assert.equal(result.code, status === 409 ? 4 : status === 503 ? 1 : 3);
    // The service's reason is the caller's to read -- on stderr, as JSON, and bounded -- and
    // never on stdout, where a script would take it for a result.
    assert.equal(result.out, "");
    const { error } = JSON.parse(result.err);
    assert.match(error.message, /^AdminBot rejected the request: refused: r+$/u);
    assert.ok(error.message.length < 600);
  }
  let forwarded = 0;
  const target = await service(t, (_req, res) => {
    forwarded++;
    res.end("{}");
  });
  const url = await service(t, (_req, res) => {
    res.statusCode = 302;
    res.setHeader("location", target);
    res.end("{}");
  });
  assert.equal(
    (await invoke(["papers", "list"], { env: { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" } })).code,
    1,
  );
  assert.equal(forwarded, 0);
});

const FAKE_TOKEN = `abt_${"A".repeat(43)}_0badc0de`;
async function deviceService(t, polls) {
  const seen = [];
  const baseUrl = await service(t, (req, res, body) => {
    seen.push({ path: req.url, authorization: req.headers.authorization, body });
    if (req.url === "/auth/device/start") {
      res.end(
        JSON.stringify({
          device_code: "d".repeat(43),
          user_code: "BCDF-GHJK",
          verification_uri: "http://127.0.0.1/profile",
          verification_uri_complete: "http://127.0.0.1/profile?cliLogin=BCDF-GHJK",
          expires_in: 600,
          interval: 1,
        }),
      );
    } else if (req.url === "/auth/device/poll") {
      const next = polls.shift();
      if (typeof next === "number") {
        res.statusCode = next;
        res.end("{}");
      } else {
        res.end(JSON.stringify(next));
      }
    } else if (req.url === "/auth/session") {
      res.end('{"member":{"id":"admin-a"}}');
    } else if (req.url === "/auth/logout") {
      res.end("{}");
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  return { baseUrl, seen };
}
const approved = {
  status: "approved",
  token: FAKE_TOKEN,
  member: { id: "admin-a" },
  api_token: {
    id: `tok_${"0".repeat(20)}`,
    name: "laptop",
    expires_at: "2099-01-01T00:00:00.000Z",
  },
};

await test("auth login through the browser saves the token privately and never prints it", async (t) => {
  const { baseUrl, seen } = await deviceService(t, [{ status: "authorization_pending" }, approved]);
  const dir = await mkdtemp(join(tmpdir(), "adminbot-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const credentials = join(dir, "credentials.json");
  const env = { ADMINBOT_CREDENTIALS_FILE: credentials, ADMINBOT_KEYCHAIN: "0" };

  const login = await invoke(
    ["auth", "login", "--url", baseUrl, "--no-browser", "--name", "laptop", "--days", "7"],
    { env },
  );
  assert.equal(login.code, 0, login.err);
  assert.ok(login.err.includes("BCDF-GHJK"));
  assert.ok(!login.out.includes(FAKE_TOKEN) && !login.err.includes(FAKE_TOKEN));
  assert.equal(JSON.parse(login.out).api_token.id, approved.api_token.id);
  assert.deepEqual(seen[0].body, { name: "laptop", expires_in_days: 7 });
  assert.equal(seen[0].authorization, undefined);
  assert.equal((await stat(credentials)).mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(credentials, "utf8"));
  assert.equal(saved.kind, "api_token");
  assert.equal(saved.url, baseUrl);

  const whoami = await invoke(["auth", "whoami", "--url", baseUrl], { env });
  assert.equal(whoami.code, 0, whoami.err);
  assert.equal(seen.at(-1).authorization, `Bearer ${FAKE_TOKEN}`);

  const logout = await invoke(["auth", "logout", "--url", baseUrl], { env });
  assert.equal(logout.code, 0, logout.err);
  await assert.rejects(stat(credentials), { code: "ENOENT" });
});

await test("gh-style shortcuts: login falls back to a private file, auth token prints it, logout", async (t) => {
  const { baseUrl, seen } = await deviceService(t, [approved]);
  const dir = await mkdtemp(join(tmpdir(), "adminbot-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const credentials = join(dir, "credentials.json");
  // A keychain file that does not exist makes `security` fail, as it does inside an agent sandbox.
  const env = {
    ADMINBOT_CREDENTIALS_FILE: credentials,
    ADMINBOT_KEYCHAIN_FILE: join(dir, "missing.keychain-db"),
  };

  const login = await invoke(["login", "--url", baseUrl, "--no-browser"], { env });
  assert.equal(login.code, 0, login.err);
  assert.equal(JSON.parse(login.out).storage, "file");
  assert.deepEqual(Object.keys(seen[0].body), ["name"]);
  assert.equal((await stat(credentials)).mode & 0o777, 0o600);

  const token = await invoke(["auth", "token", "--url", baseUrl], { env });
  assert.equal(token.code, 0, token.err);
  assert.equal(token.out, `${FAKE_TOKEN}\n`);

  assert.equal((await invoke(["whoami", "--url", baseUrl], { env })).code, 0);
  assert.equal(seen.at(-1).authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal((await invoke(["logout", "--url", baseUrl], { env })).code, 0);
  const after = await invoke(["auth", "token", "--url", baseUrl], { env });
  assert.equal(after.code, 3);
  assert.equal(JSON.parse(after.err).error.hint, "adminbot login");
});

await test("auth token keeps a pilot token out of pipes and agent transcripts", async (t) => {
  const pilot = `abt_p1_${"B".repeat(43)}_0badc0de`;
  const dir = await mkdtemp(join(tmpdir(), "adminbot-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { ADMINBOT_TOKEN: pilot, ADMINBOT_CREDENTIALS_FILE: join(dir, "c.json") };
  const piped = await invoke(["auth", "token", "--reveal"], { env });
  assert.equal(piped.code, 3, piped.err);
  assert.equal(piped.out, "");
  assert.ok(!piped.err.includes(pilot));
  let out = "";
  const tty = await run(["auth", "token", "--reveal"], {
    env,
    stdin: Readable.from([]),
    stdout: { isTTY: true, write: (value) => (out += String(value)) },
    stderr: { write: () => {} },
  });
  assert.equal(tty, 0);
  assert.equal(out, `${pilot}\n`);
  const bad = await invoke(["auth", "token", "--nope"], { env });
  assert.equal(JSON.parse(bad.err).error.code, "INVALID_ARGUMENTS");
});

await test("browser login slows down when asked and stops on denial", async (t) => {
  const { deviceLogin } = await import("./login.mjs");
  const { baseUrl } = await deviceService(t, [
    { status: "slow_down" },
    { status: "authorization_pending" },
    { status: "access_denied" },
  ]);
  const dir = await mkdtemp(join(tmpdir(), "adminbot-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const waits = [];
  await assert.rejects(
    deviceLogin({
      baseUrl,
      credentials: join(dir, "credentials.json"),
      browser: false,
      timeout: 5000,
      env: { ADMINBOT_KEYCHAIN: "0" },
      stderr: { write: () => {} },
      sleep: async (ms) => {
        waits.push(ms);
      },
    }),
    { code: "ACCESS_DENIED", status: 403 },
  );
  // RFC 8628: slow_down raises the interval for every later poll, not just the next.
  assert.deepEqual(waits, [1000, 6000, 6000]);
  await assert.rejects(stat(join(dir, "credentials.json")), { code: "ENOENT" });
});

await test("browser login keeps polling through a server error", async (t) => {
  const { deviceLogin } = await import("./login.mjs");
  const { baseUrl } = await deviceService(t, [502, { status: "authorization_pending" }, approved]);
  const dir = await mkdtemp(join(tmpdir(), "adminbot-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = await deviceLogin({
    baseUrl,
    credentials: join(dir, "credentials.json"),
    browser: false,
    timeout: 5000,
    env: { ADMINBOT_KEYCHAIN: "0" },
    stderr: { write: () => {} },
    sleep: async () => {},
  });
  assert.equal(result.api_token.id, approved.api_token.id);
});

await test("login needs no enrolment flag, and the old --power-user flag is accepted but not sent", async () => {
  const bodies = [];
  const result = await invoke(["login", "--power-user", "--no-browser"], {
    fetchImpl: async (request) => {
      bodies.push(await request.json());
      return new Response(JSON.stringify({ device_code: "sample", user_code: "BCDF-GHJK" }));
    },
  });
  assert.equal(bodies[0].token_role, undefined);
  assert.doesNotMatch(result.err, /Unknown login option|restricted CLI sign-in/u);
  const plain = await invoke(["login", "--no-browser"], {
    fetchImpl: async (request) => {
      assert.equal((await request.json()).token_role, undefined);
      return new Response(JSON.stringify({ device_code: "sample", user_code: "BCDF-GHJK" }));
    },
  });
  assert.doesNotMatch(plain.err, /Unknown login option|restricted CLI sign-in/u);
});

await test("browser login refuses unknown flags and redacts tokens from errors", async () => {
  const bad = await invoke(["auth", "login", "--password", FAKE_TOKEN]);
  assert.equal(bad.code, 2);
  assert.ok(!bad.err.includes(FAKE_TOKEN));
  const days = await invoke(["auth", "login", "--days", "366"]);
  assert.equal(days.code, 2);
  assert.match(days.err, /--days/u);
});

test("skill install copies the agent skill and replaces only an earlier copy", async () => {
  const home = await mkdtemp(join(tmpdir(), "adminbot-skill-"));
  try {
    await mkdir(join(home, ".claude"));
    await mkdir(join(home, ".codex", "skills"), { recursive: true });
    await symlink(join(home, "elsewhere"), join(home, ".codex", "skills", "adminbot-cli"));
    const first = await invoke(["skill", "install"], { env: { HOME: home } });
    assert.equal(first.code, 0, first.err);
    for (const agent of [".claude", ".codex"]) {
      const skill = await readFile(join(home, agent, "skills", "adminbot-cli", "SKILL.md"), "utf8");
      assert.match(skill, /^name: adminbot-cli$/mu);
      assert.match(
        await readFile(join(home, agent, "skills", "adminbot-cli", "pages.md"), "utf8"),
        /post-guidebook-ask/u,
      );
    }
    assert.equal((await invoke(["skill", "install"], { env: { HOME: home } })).code, 0);
    await writeFile(
      join(home, ".claude", "skills", "adminbot-cli", "SKILL.md"),
      "---\nname: mine\n---\n",
    );
    const clash = await invoke(["skill", "install"], { env: { HOME: home } });
    assert.equal(clash.code, 2);
    assert.match(clash.err, /SKILL_CONFLICT/u);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("the skill's page index lists every operation", async () => {
  const pages = await readFile(new URL("./skill/pages.md", import.meta.url), "utf8");
  for (const operationId of Object.keys(operations)) {
    assert.ok(pages.includes(`\`${operationId}\``), operationId);
  }
});

await test("pilot permissions show commands and PaperMentor uploads the original ZIP bytes", async (t) => {
  const env = { ADMINBOT_TOKEN: "synthetic", ADMINBOT_URL: "http://127.0.0.1:8765" };
  const permissions = await invoke(["permissions"], {
    env,
    fetchImpl: async () =>
      Response.json({ member: { privilege_level: "member" }, operations: ["get-my-projects"] }),
  });
  assert.equal(permissions.code, 0, permissions.err);
  assert.equal(JSON.parse(permissions.out).operations[0].command, "adminbot call get-my-projects");
  const folder = await mkdtemp(join(tmpdir(), "pilot-cli-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "paper.zip");
  const bytes = Buffer.from([80, 75, 3, 4, 0, 255]);
  await writeFile(file, bytes);
  const upload = await invoke(
    [
      "call",
      "post-papermentor-reviews",
      "--file",
      file,
      "--consent",
      "send-draft-to-model-provider",
    ],
    {
      env,
      fetchImpl: async (request) => {
        assert.equal(request.headers.get("content-type"), "application/zip");
        assert.deepEqual(Buffer.from(await request.arrayBuffer()), bytes);
        return Response.json({ accepted: true }, { status: 202 });
      },
    },
  );
  assert.equal(upload.code, 0, upload.err);
});

await test("every request names the CLI and its version in the User-Agent", async () => {
  const version = JSON.parse(
    await readFile(new URL("./package.json", import.meta.url), "utf8"),
  ).version;
  assert.equal(userAgent, `adminbot-cli/${version}`);
  let seen;
  await callOperation("get-auth-session", {
    token: "abt_sample",
    fetchImpl: async (request) => {
      seen = request.headers.get("user-agent");
      return new Response("{}", { headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal(seen, userAgent);
});

await test("an SDK caller's headers reach the server as openapi-fetch merges them, under the CLI User-Agent", async () => {
  const sent = async (headers, callHeaders) => {
    let seen;
    const client = createAdminBotClient({
      headers,
      fetch: async (request) => {
        seen = request.headers;
        return new Response("{}", { headers: { "Content-Type": "application/json" } });
      },
    });
    await client.GET("/auth/session", callHeaders ? { headers: callHeaders } : {});
    return seen;
  };
  // Every form keeps the caller's auth, and none can replace the CLI User-Agent.
  for (const headers of [
    new Headers({ Authorization: "Bearer abt_sample", "User-Agent": "curl/8" }),
    [
      ["Authorization", "Bearer abt_sample"],
      ["User-Agent", "curl/8"],
    ],
    { Authorization: "Bearer abt_sample", "User-Agent": "curl/8" },
  ]) {
    const seen = await sent(headers);
    assert.equal(seen.get("authorization"), "Bearer abt_sample");
    assert.equal(seen.get("user-agent"), userAgent);
  }
  // Nor can a header passed on a single call.
  assert.equal((await sent({}, { "User-Agent": "curl/8" })).get("user-agent"), userAgent);
  // undefined is skipped and null removes the header, never the strings "undefined" or "null".
  const blanks = await sent(
    { Authorization: "Bearer abt_sample", "X-Trace": undefined, "X-Empty": null },
    { Authorization: null },
  );
  assert.equal(blanks.has("x-trace"), false);
  assert.equal(blanks.has("x-empty"), false);
  assert.equal(blanks.has("authorization"), false);
  // The same goes for pairs: a null or undefined value is skipped, the other pairs are kept.
  const blankPairs = await sent([
    ["Authorization", "Bearer abt_sample"],
    ["X-Empty", null],
    ["X-Trace", undefined],
  ]);
  assert.equal(blankPairs.get("authorization"), "Bearer abt_sample");
  assert.equal(blankPairs.has("x-empty"), false);
  assert.equal(blankPairs.has("x-trace"), false);
  // An array value, and a name repeated in pairs, send every value.
  assert.equal(
    (await sent({ Accept: ["application/json", "text/plain"] })).get("accept"),
    "application/json, text/plain",
  );
  assert.equal(
    (
      await sent([
        ["Accept", "application/json"],
        ["Accept", "text/plain"],
      ])
    ).get("accept"),
    "application/json, text/plain",
  );
  // No headers at all is fine too.
  assert.equal((await sent(undefined)).get("user-agent"), userAgent);
});

await test("announcements preview by default, schedule with --live and guard replacements", async (t) => {
  const calls = [];
  const url = await service(t, (req, res, body) => {
    calls.push([req.method, req.url, body]);
    res.end("{}");
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" };
  const args = [
    "announcements",
    "publish",
    "--message",
    "Save your work",
    "--show-at",
    "2030-01-10T12:00:00Z",
    "--expires-at",
    "2030-01-11T12:00:00Z",
  ];
  for (const command of [
    ["announcements", "show"],
    args,
    [...args, "--live"],
    ["announcements", "publish", "--clear", "--expected-revision", "abc", "--live"],
  ]) {
    const result = await invoke(command, { env });
    assert.equal(result.code, 0, result.err);
  }
  assert.deepEqual(calls[0].slice(0, 2), ["GET", "/announcements"]);
  assert.deepEqual(calls[1], [
    "POST",
    "/announcements",
    { message: "Save your work", show_at: args[5], expires_at: args[7], dry_run: true },
  ]);
  assert.equal(calls[2][2].dry_run, false);
  assert.deepEqual(calls[3][2], { clear: true, expected_revision: "abc", dry_run: false });
});

await test("shows one sanitized terminal announcement per phase without changing stdout", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "notice-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let phase = "soon";
  const url = await service(t, (_req, res) => {
    res.setHeader(
      "X-AdminBot-Announcement",
      Buffer.from(JSON.stringify({ phase, message: "Save checkpoints\n\u001b[31m" })).toString(
        "base64url",
      ),
    );
    res.end('{"projects":[]}');
  });
  const env = {
    ADMINBOT_URL: url,
    ADMINBOT_TOKEN: "test",
    ADMINBOT_CREDENTIALS_FILE: join(dir, "session"),
  };
  const lines = [];
  const stderr = { isTTY: true, write: (line) => lines.push(line) };
  const read = () => invoke(["my", "projects"], { env, stderr });
  const silent = await invoke(["my", "projects"], { env });
  assert.equal(silent.err, "");
  assert.deepEqual(JSON.parse((await read()).out), { projects: [] });
  await read();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /within 24 hours/u);
  assert.equal(lines[0].includes("\u001b"), false);
  assert.equal(lines[0].trim().includes("\n"), false);
  phase = "restored";
  await read();
  assert.equal(lines.length, 2);
  assert.match(lines[1], /Service restored/u);
});

test("calendar accepts a description-only edit without a partial reschedule", () => {
  const operation = operations["post-calendar-events-by-events-id"];
  const check = (body) => validateInput(operation, { path: { events_id: "series" }, body });
  check({ description: "Check in: https://example.org/m/fixture" });
  check({ description: "Keep notes", location: "", calendar_id: "primary" });
  check({ summary: "Meeting", start: "2026-01-07T10:00:00Z", end: "2026-01-07T11:00:00Z" });
  for (const patch of [
    {},
    { description: "  " },
    { description: "hi", start: "now" },
    { description: "hi", attendees: [] },
  ]) {
    assert.throws(() => check(patch), /API contract/);
  }
});

await test("mail outreach groups only incoming candidates and omits bodies and addresses", async (t) => {
  const url = await service(t, (req, res) => {
    assert.equal(req.method, "GET");
    assert.match(req.url, /^\/email\/threads\?/u);
    const messages = [
      "Newsletter",
      "LinkedIn post",
      "Paper announcement",
      "Confidential newsletter",
      "OpenReview paper announcement",
      "Newsletter",
      "Invitation: Social media",
    ].map((subject, i) => ({
      subject,
      id: String(i),
      body: "secret",
      from: "person@example.org",
      from_us: i === 5,
    }));
    res.end(
      JSON.stringify({
        member_id: "ada",
        threads: [{ id: "t", messages: [...messages, messages[0]] }],
      }),
    );
  });
  const r = await invoke(["mail", "outreach", "--member", "ada", "--fresh", "1", "--url", url], {
    env: { ADMINBOT_TOKEN: "test" },
  });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    Object.values(JSON.parse(r.out).groups).map((a) => a.length),
    [1, 1, 1],
  );
  assert.doesNotMatch(r.out, /secret|example.org|OpenReview|Confidential/u);
});
await test("mail review preserves pagination and excludes resolved mail", async (t) => {
  const url = await service(t, (req, res) => {
    assert.equal(req.method, "GET");
    res.end(
      JSON.stringify({
        next_offset: 5,
        reviews: [{ subject: "Example newsletter", message_id: "m" }],
        recent_resolutions: [{ subject: "old newsletter", message_id: "old" }],
      }),
    );
  });
  const r = await invoke(["mail", "review", "--url", url], { env: { ADMINBOT_TOKEN: "test" } });
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).next_offset, 5);
  assert.doesNotMatch(r.out, /old newsletter/u);
});

await test("paper credits preserve order and omit private fields and superseded drafts", async (t) => {
  const requests = [];
  const url = await service(t, (req, res) => {
    requests.push([req.method, req.url]);
    res.end(
      JSON.stringify({
        paper: {
          id: "p1",
          title: "Study",
          authors: ["Lee", "Alex", "Lee", "private@example.org"],
          author_links: [
            { name: "Alex", twitter: "https://x.com/Example", email: "private@example.org" },
            { name: "Lee", twitter: "ambiguous" },
          ],
          venue_decision: "accepted",
          accepted_venue: "Example",
          accepted_year: 2027,
        },
        drafts: [
          {
            status: "draft",
            platform: "x",
            x_thread: { stage: "acceptance" },
            body: "private text",
          },
          { status: "superseded", platform: "x" },
        ],
        missing_acceptance_details: ["presentation type"],
      }),
    );
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" };
  const result = await invoke(["papers", "authors", "p1"], { env });
  assert.equal(result.code, 0, result.err);
  const data = JSON.parse(result.out);
  assert.deepEqual(
    data.credits.map((c) => c.name),
    ["Lee", "Alex", "Lee", null],
  );
  assert.deepEqual(
    data.credits.map((c) => c.paper_x_handle),
    [null, "@Example", null, null],
  );
  assert.deepEqual(data.social_drafts, [{ status: "draft", platform: "x", stage: "acceptance" }]);
  assert.deepEqual(data.missing_acceptance_details, ["presentation type"]);
  assert.doesNotMatch(result.out, /private/);
  assert.deepEqual(requests, [["GET", "/papers/p1/slots"]]);
  const raw = await invoke(["tasks", "list", "p1"], { env });
  assert.equal(JSON.parse(raw.out).drafts.length, 2);
});

await test("conference follow-ups only request read views and omit recipients", async (t) => {
  const requests = [];
  const url = await service(t, (req, res) => {
    const u = new URL(req.url, "http://localhost");
    requests.push([req.method, u.pathname, u.searchParams.get("venue")]);
    res.end(
      JSON.stringify({
        venues: [{ label: "Example 2027", accepted: 1, pending: 2 }],
        venue: u.searchParams.get("venue"),
        paper_count: 1,
        papers: [{ id: "p1", title: "Study", summary: "private summary" }],
        drafts: [
          {
            stage: "acceptance",
            channel: "email",
            sendable: false,
            needs_edit: true,
            paper_ids: ["p1"],
            body: "private",
            to: ["private@example.org"],
          },
        ],
      }),
    );
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" };
  const list = await invoke(["papers", "follow-ups"], { env });
  assert.deepEqual(JSON.parse(list.out), {
    venues: [{ label: "Example 2027", accepted: 1, pending: 2 }],
  });
  const result = await invoke(["papers", "follow-ups", "--venue", "Example 2027"], { env });
  assert.equal(result.code, 0, result.err);
  assert.doesNotMatch(result.out, /private/);
  const data = JSON.parse(result.out);
  assert.equal(data.papers[0].has_summary, true);
  assert.equal(data.outreach[0].needs_edit, true);
  assert.equal(data.outreach[0].sendable, false);
  assert.deepEqual(requests, [
    ["GET", "/papers/outreach", null],
    ["GET", "/papers/outreach", "Example 2027"],
  ]);
});

await test("paper views respect server permission errors", async (t) => {
  const url = await service(t, (_req, res) => {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: { code: "FORBIDDEN", message: "restricted" } }));
  });
  for (const args of [
    ["papers", "authors", "p1"],
    ["papers", "follow-ups"],
  ]) {
    const result = await invoke(args, { env: { ADMINBOT_URL: url, ADMINBOT_TOKEN: "member" } });
    assert.equal(result.code, 3, result.err);
    assert.equal(result.out, "");
  }
});

await test("conference plan uses current evidence and private contact data only on opt-in", async (t) => {
  const requests = [];
  const url = await service(t, (req, res) => {
    requests.push(req.method + " " + req.url);
    const path = req.url.split("?")[0];
    const replies = {
      "/papers/outreach": {
        venue: "Example 2027",
        paper_count: 1,
        papers: [{ id: "p1", title: "Paper", summary: "ready" }],
        drafts: [],
      },
      "/papers/slot-overview": {
        papers: [
          {
            paper_id: "p1",
            required_count: 4,
            provided_count: 2,
            missing_slots: ["x_draft", "slides"],
          },
        ],
      },
      "/lab/members": {
        members: [
          {
            id: "lee",
            twitter_url: "https://x.com/Lee",
            email: "lee@example.org",
            calendar_email: "drive@example.org",
          },
          { id: "other", email: "unrelated@example.org" },
        ],
      },
      "/papers/p1/slots": {
        paper: {
          id: "p1",
          title: "Paper",
          venue_decision: "accept",
          authors: ["Lee", "Chen"],
          author_links: [{ name: "Lee", member_id: "lee" }, { name: "Chen" }],
        },
        drafts: [{ platform: "x", status: "draft", body: "private body" }],
        missing_acceptance_details: ["presentation type"],
      },
    };
    res.end(JSON.stringify(replies[path]));
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "test" };
  const args = ["papers", "plan", "--venue", "Example 2027"];
  const result = await invoke(args, { env });
  assert.equal(result.code, 0, result.err);
  const data = JSON.parse(result.out).papers[0];
  assert.deepEqual(data.progress.actionable, ["slides"]);
  assert.deepEqual(data.progress.review_saved_drafts, ["x"]);
  assert.equal(data.progress.percent, 50);
  assert.equal(data.credits[0].x_handle, "@Lee");
  assert.equal(data.follow_up_drafts.length, 1);
  assert.equal(data.follow_up_drafts[0].recipient_member_id, "lee");
  assert.doesNotMatch(result.out, /example.org|private body/);
  const detailed = await invoke([...args, "--contacts"], { env });
  assert.match(detailed.out, /drive@example.org/);
  assert.doesNotMatch(detailed.out, /unrelated/);
  assert.ok(requests.every((s) => s.startsWith("GET ") && !s.includes("contacts")));
  const next = await invoke([...args, "--offset", "15"], { env });
  assert.deepEqual(JSON.parse(next.out).papers, []);
});
await test("a denied conference read never fetches the directory", async (t) => {
  let count = 0;
  const url = await service(t, (_req, res) => {
    count++;
    res.statusCode = 403;
    res.end(JSON.stringify({ error: { message: "forbidden" } }));
  });
  const env = { ADMINBOT_URL: url, ADMINBOT_TOKEN: "member" };
  assert.equal((await invoke(["papers", "plan"], { env })).code, 2);
  assert.equal(
    (await invoke(["papers", "plan", "--venue", "Example 2027", "--contacts"], { env })).code,
    3,
  );
  assert.equal(count, 1);
});
