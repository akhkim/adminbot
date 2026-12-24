#!/usr/bin/env node
import { createHash } from "node:crypto";
import { realpath, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { aliases } from "./aliases.mjs";
import { argumentModel, commandWords, parseOperationArgs } from "./arguments.mjs";
import { clearSession, forgetSavedSecret, saveSession, sessionToken } from "./auth.mjs";
import {
  ApiError,
  bodyFields,
  callOperation,
  validateInput,
  document,
  operations,
  serviceOrigin,
  suggest,
} from "./client.mjs";
import { deviceLogin } from "./login.mjs";
import { outreachMail } from "./outreach-mail.mjs";
import { conferencePlan, paperView } from "./paper-views.mjs";
import { installSkill } from "./skill.mjs";
import {
  checkForCliUpdate,
  cliInstallKind,
  cliUpdateNotice,
  cliUpdateStateFile,
  installCliUpdate,
  markCliUpdateNotified,
} from "./updates.mjs";

const commandIndex = new Map();
for (const operation of Object.values(operations)) {
  const words = commandWords(operation);
  commandIndex.set(words, commandIndex.has(words) ? null : { operation: operation.operationId });
}
for (const [words, alias] of Object.entries(aliases)) {
  if (!operations[alias.operation]) {
    throw new Error(`Convenience alias references a missing OpenAPI operation: ${words}`);
  }
  commandIndex.set(words, alias);
}
function reportedCommand(operation) {
  const generated = commandWords(operation);
  if (commandIndex.get(generated)?.operation === operation.operationId) {
    return generated;
  }
  // A convenience alias can resolve a collision without changing the inferred command rules.
  return (
    Object.keys(aliases).find((name) => aliases[name].operation === operation.operationId) ??
    generated
  );
}
const help = `AdminBot CLI — commands derived from OpenAPI (${Object.keys(operations).length} operations)

adminbot permissions                         Show your role, scope and commands
adminbot announcements show                  Current website notice and revision (maintainer)
adminbot announcements publish               Preview website and #jinesis-active copy (maintainer)
                                             --live publishes to website and CLI, --clear removes it
                                             Slack text is for manual posting only
adminbot operations                          List API operations and generated commands
adminbot schema [OPERATION_ID]                Show OpenAPI, or one operation's contract
adminbot call OPERATION_ID [flags]            Call any documented operation
adminbot <generated command> [IDs] [flags]    Same API with readable command names
adminbot <command> --help                     Show generated parameters and flags
adminbot skill install                        Install the agent skill for Claude Code and Codex
adminbot update                               Install the newest CLI release
adminbot update check                         Check for a newer CLI release

Sign-in (type the code in the browser, like gh):
  adminbot login                              Approve access in your browser
  adminbot login --no-browser                 Print the link instead of opening it (agents, SSH)
  adminbot login --insecure-storage           Keep the token in the credentials file, not the Keychain
  adminbot whoami                             Who you are signed in as (also: auth status)
  adminbot auth token [--reveal]              Print the token (--reveal, terminal only)
  adminbot logout                             Revoke this machine's token

Examples:
  adminbot my projects
  adminbot profile admissions MEMBER_ID < results.txt
  adminbot my notes PAPER_ID
  adminbot papers list
  adminbot papers add-external PAPER_ID --name "Example Author" --email author@example.test
  adminbot papers plan --venue "Example 2027"
  adminbot papers authors PAPER_ID
  adminbot papers follow-ups --venue "Example 2027"
  adminbot work update PAPER_ID --note "Finished experiments"
  adminbot tasks update PAPER_ID fixes_merged --done
  adminbot papers progress PAPER_ID --step overleaf_writing
  adminbot mail outreach --member MEMBER_ID --fresh 1
  adminbot mail review --limit 50
  adminbot auth tokens list

Input fields become --kebab-case flags; arrays accept repeated flags.
Nested/dynamic fields: --set FIELD.PATH=VALUE; dynamic query: --query NAME=VALUE. Optional JSON: --file PATH or --file -.
Booleans: --done / --no-done. Dry-run operations need --live for real execution.
Global options (after the command): --url ORIGIN, --timeout MS, --output PATH, --json, --help.
adminbot --version prints the CLI version.
Default: ${document.servers[0].url}; ADMINBOT_URL overrides it.
Auth: saved login (macOS Keychain, else a private file) or ADMINBOT_TOKEN; never put secrets in argv.
Exit codes: 0 success, 1 service/network, 2 input, 3 auth/permission, 4 conflict.

Errors go to stderr as one JSON line (stdout stays empty):
  {"error":{"code":"…","message":"what went wrong and why","exit_code":2,"retryable":false,
            "hint":"the next command to run","operation":"…","status":403,"details":{…}}}
  retryable: true means the same command may simply be repeated. details may hold
  suggestions, valid_flags, missing, problems (field/problem/allowed), the server's
  server_code, retry_after_seconds, and may_have_applied (a write that may have
  happened: re-read before repeating).
`;
async function stdinText(stream) {
  if (stream.isTTY) {
    throw new ApiError(
      "INPUT_REQUIRED",
      "This reads from stdin, but stdin is a terminal; pipe the input in (e.g. `cat body.json | adminbot … --file -`) or pass --file PATH",
    );
  }
  let raw = "";
  for await (const chunk of stream) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 1024 * 1024) {
      throw new ApiError(
        "INPUT_TOO_LARGE",
        "stdin input is over the 1 MiB limit; send a smaller body or split the change into several calls",
      );
    }
  }
  return raw;
}
function operationHelp(operation, alias) {
  if (alias.view === "plan") {
    return 'adminbot papers plan --venue "Example 2027" [--contacts] [--offset N]\nAdmin or maintainer. Reads up to 15 accepted papers per page. Includes contact gaps and unsent drafts. Add --contacts only for a private address review.\n';
  }
  if (alias.view === "authors") {
    return "adminbot papers authors PAPER_ID\nRead ordered credits, social draft statuses and missing acceptance details for a paper you can access.\n";
  }
  if (alias.view === "follow-ups") {
    return 'adminbot papers follow-ups [--venue "Example 2027"]\nList conferences or inspect outreach readiness for one venue (admin or maintainer). Read only.\n';
  }
  if (alias.admissions) {
    return "adminbot profile admissions MEMBER_ID < results.txt\nReplace your private admission results with one result per line. Visible to you and lab admins.\n";
  }
  const model = argumentModel(operation, alias);
  return `${operation.operationId}: ${operation.summary}\n${(operation.parameters ?? [])
    .filter((parameter) => parameter.in === "path")
    .map((parameter) => `<${parameter.name}>`)
    .join(" ")}\n${Object.entries(model.bindings)
    .map(
      ([flag, field]) =>
        `  --${flag}  ${field.location}.${field.field}${field.required ? " (required)" : ""}${field.schema.enum ? `: ${field.schema.enum.join(", ")}` : ""}`,
    )
    .join(
      "\n",
    )}\n${operation.requestBody?.content["application/zip"] ? "Supply the ZIP archive with --file PATH. Use --consent send-draft-to-model-provider only after the author consents." : "Use --file PATH or --set FIELD=VALUE for nested fields."}\n`;
}
function unknownOperation(name) {
  const suggestions = suggest(name, Object.keys(operations));
  return new ApiError(
    "UNKNOWN_OPERATION",
    name
      ? `No operation named ${JSON.stringify(name)}${suggestions.length ? `. Did you mean ${suggestions.join(" or ")}?` : ""}`
      : "Name an operation ID, e.g. adminbot call get-deadlines",
    undefined,
    {
      hint: suggestions[0]
        ? `adminbot call ${suggestions[0]} --help`
        : "adminbot operations | grep WORD",
      details: { suggestions },
    },
  );
}
function findCommand(argv) {
  if (argv[0] === "call") {
    if (!operations[argv[1]]) {
      throw unknownOperation(argv[1]);
    }
    return { alias: { operation: argv[1] }, args: argv.slice(2) };
  }
  if (operations[argv[0]]) {
    // `adminbot get-deadlines` is a common slip for `adminbot call get-deadlines`.
    return { alias: { operation: argv[0] }, args: argv.slice(1) };
  }
  for (let length = argv.length; length > 0; length--) {
    const alias = commandIndex.get(argv.slice(0, length).join(" "));
    if (alias) {
      return { alias, args: argv.slice(length) };
    }
  }
  const typed = argv.filter((arg) => !arg.startsWith("-")).join(" ");
  if (!typed) {
    throw new ApiError(
      "UNKNOWN_COMMAND",
      `${argv[0]} is not a top-level option. The only top-level options are --help and --version; every other flag goes after a command (adminbot COMMAND --flag)`,
      undefined,
      { hint: "adminbot --help" },
    );
  }
  const suggestions = suggest(typed, [
    ...[...commandIndex.keys()].filter((words) => commandIndex.get(words)),
    ...Object.keys(operations),
  ]);
  throw new ApiError(
    "UNKNOWN_COMMAND",
    `No command matches ${JSON.stringify(typed)}${suggestions.length ? `. Did you mean: ${suggestions.join(", ")}?` : "."} Every operation also runs as adminbot call OPERATION_ID.`,
    undefined,
    {
      hint: suggestions[0]
        ? `adminbot ${operations[suggestions[0]] ? "call " : ""}${suggestions[0]} --help`
        : "adminbot operations | grep WORD",
      details: { suggestions },
    },
  );
}

const LOGIN_USAGE =
  "Usage: adminbot login [--name NAME] [--days 1-365] [--no-browser] [--insecure-storage] [--url ORIGIN] [--timeout MS]";
// gh-style shortcuts: `adminbot login` is `adminbot auth login`, and so on.
const TOP_LEVEL = { login: "login", logout: "logout", whoami: "whoami" };

/** `auth login` without --email or --file: the browser handshake that issues a personal API token. */
function deviceLoginArgs(argv) {
  if (argv[0] !== "auth" || argv[1] !== "login") {
    return undefined;
  }
  const args = argv.slice(2);
  if (
    args.some((arg) =>
      ["--email", "--file", "--password-stdin", "--help", "-h"].includes(arg.split("=")[0]),
    )
  ) {
    return undefined;
  }
  const options = { browser: true, insecureStorage: false };
  for (let index = 0; index < args.length; index++) {
    const [flag, inline] = args[index].split(/[=](.*)/su);
    // Old scripts pass --power-user; every login now gets the same role-scoped token.
    if (flag === "--power-user" && inline === undefined) {
      continue;
    }
    if (flag === "--no-browser" && inline === undefined) {
      options.browser = false;
      continue;
    }
    if (flag === "--insecure-storage" && inline === undefined) {
      options.insecureStorage = true;
      continue;
    }
    if (!["--name", "--days", "--url", "--timeout"].includes(flag)) {
      // Name the flag but never echo a value: someone may have pasted a password or token.
      throw new ApiError(
        "INVALID_ARGUMENTS",
        `${flag.startsWith("-") ? `Unknown login option ${flag.slice(0, 40)}` : "Unexpected value"}. ${LOGIN_USAGE}. Login never takes a password: you approve in the browser.`,
        undefined,
        { hint: "adminbot login --no-browser" },
      );
    }
    const value = inline ?? args[++index];
    if (value === undefined) {
      throw new ApiError("INVALID_ARGUMENTS", `${flag} needs a value. ${LOGIN_USAGE}`);
    }
    options[flag.slice(2)] = value;
  }
  if (options.days !== undefined) {
    options.days = Number(options.days);
    if (!Number.isSafeInteger(options.days) || options.days < 1 || options.days > 365) {
      throw new ApiError(
        "INVALID_ARGUMENTS",
        "--days must be a whole number from 1 to 365; leave it out for a token that lasts until revoked or unused for 90 days",
      );
    }
  }
  return options;
}
function requestTimeout(value) {
  const timeout = Number(value ?? 30000);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300000) {
    throw new ApiError(
      "INVALID_ARGUMENTS",
      "--timeout is in milliseconds and must be a whole number from 1 to 300000 (default 30000)",
    );
  }
  return timeout;
}
// A token pasted into a flag or echoed back by a proxy must not reach a terminal log or an agent
// transcript through an error message.
const redact = (text) => text.replace(/abt_[A-Za-z0-9_-]{8,}/gu, "abt_[REDACTED]");
// The next command to run, for a person or an agent reading the error, when the error itself
// did not name one.
function hintFor(code, status, operationId) {
  if (["AUTH_REQUIRED", "SESSION_EXPIRED", "LOGIN_EXPIRED"].includes(code) || status === 401) {
    return "adminbot login";
  }
  if (code === "UNKNOWN_COMMAND" || code === "UNKNOWN_OPERATION") {
    return "adminbot operations";
  }
  if (["INVALID_INPUT", "INVALID_ARGUMENTS"].includes(code) && operationId) {
    return `adminbot call ${operationId} --help`;
  }
  if (status === 409) {
    return "re-read the record, then decide";
  }
  return undefined;
}
function exitCode(code, status) {
  // The service refusing the input is an input error, the same as the CLI refusing it.
  if ([401, 403].includes(status) || ["AUTH_REQUIRED", "ACCESS_DENIED"].includes(code)) {
    return 3;
  }
  if (status === 409) {
    return 4;
  }
  if (status === 400 || status === 422) {
    return 2;
  }
  return status ||
    [
      "CONNECTION_ERROR",
      "INVALID_RESPONSE",
      "SERVICE_ERROR",
      "KEYCHAIN_ERROR",
      "LOCAL_FILE_ERROR",
      "CLI_ERROR",
      "UPDATE_FAILED",
    ].includes(code)
    ? 1
    : 2;
}
// Unexpected exceptions keep their real cause: an agent can act on "EACCES: permission denied,
// open '/x'" but not on "something failed".
function unexpected(error) {
  if (error?.syscall || /^E[A-Z]+$/u.test(error?.code ?? "")) {
    return new ApiError(
      "LOCAL_FILE_ERROR",
      `${error.syscall ?? "file operation"} failed: ${error.message}`,
      undefined,
      {
        hint:
          error.code === "ENOENT"
            ? "check the path exists"
            : error.code === "EACCES" || error.code === "EPERM"
              ? "check the file's permissions"
              : undefined,
        details: { system_code: error.code, ...(error.path ? { path: error.path } : {}) },
      },
    );
  }
  return new ApiError(
    "CLI_ERROR",
    `Unexpected ${error?.name ?? "error"}: ${String(error?.message ?? error).slice(0, 300)}. This is a CLI bug; report the command that caused it.`,
  );
}

// Keep stdout machine-readable, even when the command is piped. Persist only a digest.
async function displayAnnouncement(encoded, baseUrl, credentials, stderr) {
  const labels = {
    announcement: "Lab announcement",
    planned: "Planned maintenance",
    soon: "Maintenance within 24 hours",
    window: "Scheduled maintenance window",
    ongoing: "Maintenance in progress",
    restored: "Service restored",
  };
  try {
    const { phase, message } = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!Object.hasOwn(labels, phase) || typeof message !== "string" || message.length > 320)
      return;
    const text = message.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
    if (!text) return;
    const file = credentials + ".announcement";
    const digest = createHash("sha256").update(baseUrl).update(encoded).digest("hex");
    const last = await readFile(file, "utf8").catch(() => "");
    if (last === JSON.stringify({ digest })) return;
    stderr.write(`AdminBot · ${labels[phase]} · ${text}\n`);
    await saveSession(file, { digest });
  } catch {
    // Broken metadata or a read-only config directory cannot turn a successful write into a retry.
  }
}

export async function run(
  rawArgv,
  {
    env = process.env,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = globalThis.fetch,
    spawnImpl,
    installKind,
  } = {},
) {
  let operationId;
  try {
    const argv = Object.hasOwn(TOP_LEVEL, rawArgv[0] ?? "")
      ? ["auth", TOP_LEVEL[rawArgv[0]], ...rawArgv.slice(1)]
      : rawArgv;
    if (!argv.length || ["--help", "-h", "help"].includes(argv[0])) {
      stdout.write(help);
      return 0;
    }
    if (["--version", "-V", "version"].includes(argv[0])) {
      const { version } = JSON.parse(
        await readFile(new URL("package.json", import.meta.url), "utf8"),
      );
      stdout.write(`adminbot ${version}\n`);
      return 0;
    }
    if (argv[0] === "update") {
      const checkOnly = argv[1] === "check";
      if (argv.length > 2 || (argv.length === 2 && !checkOnly)) {
        throw new ApiError("INVALID_ARGUMENTS", "Usage: adminbot update [check]");
      }
      const { version } = JSON.parse(
        await readFile(new URL("package.json", import.meta.url), "utf8"),
      );
      if ((installKind ?? (await cliInstallKind())) === "source") {
        stdout.write(
          `This AdminBot CLI (${version}) runs from a source checkout, not a release package.\n` +
            "Update it with git pull in that checkout, or install the release package from\n" +
            "https://github.com/akhkim/adminbot/releases to get update notices.\n",
        );
        return 0;
      }
      const result = await checkForCliUpdate({
        currentVersion: version,
        fetchImpl,
        stateFile: cliUpdateStateFile(env),
        force: true,
      });
      if (!result.update) {
        stdout.write(
          result.unavailable
            ? "Could not check GitHub releases right now.\n"
            : `AdminBot CLI ${version} is current.\n`,
        );
        return result.unavailable ? 1 : 0;
      }
      stdout.write(cliUpdateNotice(result.update, version));
      if (checkOnly) {
        return 0;
      }
      stdout.write(`Installing AdminBot CLI ${result.update.version}...\n`);
      const code = await installCliUpdate(result.update, spawnImpl ? { spawnImpl } : {});
      if (code !== 0) {
        throw new ApiError(
          "UPDATE_FAILED",
          `npm could not install AdminBot CLI ${result.update.version} (exit ${code})`,
          undefined,
          { hint: `npm install --global ${result.update.url}` },
        );
      }
      stdout.write(`AdminBot CLI ${result.update.version} installed.\n`);
      return 0;
    }
    if (argv[0] === "schema") {
      if (argv.length > 2) {
        throw new ApiError("INVALID_ARGUMENTS", "Usage: adminbot schema [OPERATION_ID]");
      }
      if (argv[1] && !operations[argv[1]]) {
        throw unknownOperation(argv[1]);
      }
      stdout.write(
        `${JSON.stringify(argv[1] ? { ...operations[argv[1]], components: document.components } : document, null, 2)}\n`,
      );
      return 0;
    }
    if (argv[0] === "skill") {
      if (argv.length !== 2 || argv[1] !== "install") {
        throw new ApiError(
          "INVALID_ARGUMENTS",
          "Usage: adminbot skill install (copies the agent skill into ~/.claude/skills and ~/.codex/skills)",
        );
      }
      stdout.write(`${JSON.stringify(await installSkill(env), null, 2)}\n`);
      return 0;
    }
    if (argv[0] === "operations") {
      if (argv.slice(1).some((arg) => arg !== "--json")) {
        throw new ApiError(
          "INVALID_ARGUMENTS",
          "Usage: adminbot operations [--json]; it takes no filter, so pipe it: adminbot operations | grep WORD",
        );
      }
      stdout.write(
        `${JSON.stringify(
          Object.values(operations).map((operation) => ({
            operationId: operation.operationId,
            command: reportedCommand(operation),
            method: operation.method.toUpperCase(),
            path: operation.path,
          })),
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    const credentials =
      env.ADMINBOT_CREDENTIALS_FILE ?? join(homedir(), ".config", "adminbot", "credentials.json");
    const browserLogin = deviceLoginArgs(argv);
    if (browserLogin) {
      const result = await deviceLogin({
        baseUrl: serviceOrigin(browserLogin.url ?? env.ADMINBOT_URL ?? document.servers[0].url),
        credentials,
        name: browserLogin.name,
        days: browserLogin.days,
        browser: browserLogin.browser,
        timeout: requestTimeout(browserLogin.timeout),
        env: browserLogin.insecureStorage ? { ...env, ADMINBOT_KEYCHAIN: "0" } : env,
        stderr,
        fetchImpl,
      });
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    if (argv[0] === "auth" && argv[1] === "token") {
      // Like `gh auth token`: for handing the saved login to another tool, never for a transcript.
      const usage = "Usage: adminbot auth token [--url ORIGIN] [--reveal]";
      let url;
      let reveal = false;
      for (let i = 2; i < argv.length; i += 1) {
        const [flag, inline] = argv[i].split(/[=](.*)/su);
        if (flag === "--reveal" && inline === undefined) {
          reveal = true;
        } else if (flag === "--url" && url === undefined) {
          url = inline ?? argv[++i];
          if (!url) {
            throw new ApiError("INVALID_ARGUMENTS", usage);
          }
        } else {
          throw new ApiError("INVALID_ARGUMENTS", usage);
        }
      }
      const origin = serviceOrigin(url ?? env.ADMINBOT_URL ?? document.servers[0].url);
      const saved = await sessionToken(credentials, origin, env.ADMINBOT_TOKEN, env);
      if (!saved) {
        throw new ApiError(
          "AUTH_REQUIRED",
          `Not signed in to ${origin}: no saved login and ADMINBOT_TOKEN is unset`,
          401,
        );
      }
      // A CLI token is printed only to a person at a terminal who asks for it. Agents
      // run with stdout piped into their transcript, so this keeps the secret out of it; the CLI
      // itself never needs the token printed to use it.
      if (saved.startsWith("abt_p1_") && !(reveal && stdout.isTTY)) {
        throw new ApiError(
          "ACCESS_DENIED",
          "Not printing a CLI token. The adminbot command uses it for you. To see it yourself, run `adminbot auth token --reveal` in a terminal",
          403,
        );
      }
      stdout.write(`${saved}\n`);
      return 0;
    }
    const { alias, args } = findCommand(argv);
    const operation = operations[alias.operation];
    operationId = operation.operationId;
    if (args.includes("--help") || args.includes("-h")) {
      if (alias.mailQueue) stdout.write("Private outreach subject matches only. Read-only.\n");
      stdout.write(operationHelp(operation, alias));
      if (operationId === "post-announcements") {
        stdout.write(
          "Maintainers only. Preview by default. Add --live to apply. Slack copy is returned unsent.\n" +
            "Provide --message, --show-at and --expires-at with time zones. For planned maintenance, add --phase planned and optionally --starts-at.\n" +
            "Replace or --clear using --expected-revision from adminbot announcements show.\n",
        );
      }
      return 0;
    }
    const parsed = parseOperationArgs(operation, alias, args);
    const { values } = parsed;
    if (
      alias.view === "plan" &&
      (!parsed.query.venue?.trim() ||
        !/^\d+$/.test(values.offset ?? "0") ||
        !Number.isSafeInteger(Number(values.offset ?? 0)))
    ) {
      throw new ApiError(
        "INVALID_ARGUMENTS",
        "Supply --venue and an optional nonnegative integer --offset.",
      );
    }
    const baseUrl = serviceOrigin(values.url ?? env.ADMINBOT_URL ?? document.servers[0].url);
    const timeout = requestTimeout(values.timeout);
    let body = parsed.body;
    if (alias.admissions) {
      if (values.file || Object.keys(body ?? {}).length) {
        throw new ApiError("INVALID_ARGUMENTS", "Use only MEMBER_ID and plain text on stdin.");
      }
      const results = (await stdinText(stdin)).trim();
      if (!results) throw new ApiError("INPUT_REQUIRED", "Provide at least one result on stdin.");
      body = { admission_results: results };
    }
    if (operation.requestBody?.content["application/zip"]) {
      if (!values.file || values.file === "-") {
        throw new ApiError("INPUT_REQUIRED", "Pass the ZIP file with --file PATH");
      }
      try {
        body = await readFile(values.file);
      } catch {
        throw new ApiError("INVALID_INPUT", "Unable to read the ZIP file supplied with --file");
      }
    } else if (values.file) {
      try {
        body = JSON.parse(
          values.file === "-" ? await stdinText(stdin) : await readFile(values.file, "utf8"),
        );
      } catch (error) {
        if (error instanceof ApiError) {
          throw error;
        }
        const source = values.file === "-" ? "stdin" : values.file;
        throw new ApiError(
          "INVALID_INPUT",
          error instanceof SyntaxError
            ? `--file ${source} is not valid JSON: ${error.message}`
            : `Cannot read --file ${source}: ${error.code === "ENOENT" ? "no such file" : (error.code ?? error.message)}`,
          undefined,
          { hint: `adminbot schema ${operationId}`, details: { file: source } },
        );
      }
    }
    if (operation.requestBody && Object.hasOwn(bodyFields(operation), "dry_run")) {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new ApiError(
          "INVALID_INPUT",
          `The request body must be a JSON object ({...}), not ${Array.isArray(body) ? "an array" : body === null ? "null" : typeof body}`,
        );
      }
      body = { ...body, dry_run: values.live !== true };
    }
    const login = operation.operationId === "post-auth-login";
    if (login && !values.file) {
      if (!values["password-stdin"] || !body.email?.trim()) {
        throw new ApiError(
          "INPUT_REQUIRED",
          "Password login needs --email ADDRESS --password-stdin with the password piped in. Prefer the browser login, which needs no password.",
          undefined,
          { hint: "adminbot login" },
        );
      }
      body.password = (await stdinText(stdin)).replace(/\r?\n$/u, "");
      if (!body.password) {
        throw new ApiError("INPUT_REQUIRED", "The password piped on stdin is empty");
      }
    }
    validateInput(operation, { ...parsed, body });
    const token =
      operation.security?.length === 0
        ? undefined
        : await sessionToken(credentials, baseUrl, env.ADMINBOT_TOKEN, env);
    const requiresAuth =
      (operation.security ?? document.security).length > 0 &&
      (operation.security ?? document.security).every(
        (requirement) => Object.keys(requirement).length > 0,
      );
    if (operation.operationId === "post-auth-logout" && !token) {
      // Nothing to revoke: logging out is already done, which is what the caller wanted.
      stdout.write(
        `${JSON.stringify({ authenticated: false, note: `No saved login for ${baseUrl}` }, null, 2)}\n`,
      );
      return 0;
    }
    if (requiresAuth && !token) {
      throw new ApiError(
        "AUTH_REQUIRED",
        `${operationId} needs a signed-in caller, but there is no saved login for ${baseUrl} and ADMINBOT_TOKEN is unset. Sign in with one browser click (agents: add --no-browser and show the user the link).`,
        401,
      );
    }
    let announcement;
    let result = await callOperation(operation.operationId, {
      onAnnouncement: (value) => {
        announcement = value;
      },
      baseUrl,
      token,
      path: parsed.path,
      query: parsed.query,
      header: parsed.header,
      body,
      timeout,
      fetchImpl,
    });
    if (
      announcement &&
      stderr.isTTY &&
      env.ADMINBOT_NO_ANNOUNCEMENTS !== "1" &&
      operation.path !== "/announcements"
    ) {
      await displayAnnouncement(announcement, baseUrl, credentials, stderr);
    }
    if (alias.view === "plan") {
      result = await conferencePlan(result, values, (id, path) =>
        callOperation(id, { baseUrl, token, path, timeout, fetchImpl }),
      );
    } else if (alias.view) result = paperView(alias.view, result);
    if (argv[0] === "permissions") {
      if (!Array.isArray(result?.operations)) {
        throw new ApiError(
          "LOGIN_REQUIRED",
          "To inspect your permissions, sign in with adminbot login first (an ADMINBOT_TOKEN from an older server has no scope list).",
        );
      }
      result = {
        ...result,
        operations: result.operations.map((id) => ({
          id,
          command: `adminbot call ${id}`,
          ...(operations[id]
            ? { method: operations[id].method.toUpperCase(), path: operations[id].path }
            : {}),
        })),
      };
    }
    if (login) {
      if (typeof result?.session_token !== "string" || typeof result?.expires_at !== "string") {
        throw new ApiError(
          "INVALID_RESPONSE",
          "The login answer had no session_token/expires_at; the server may be older than this CLI or not AdminBot",
        );
      }
      await forgetSavedSecret(credentials, env);
      await saveSession(credentials, {
        url: baseUrl,
        token: result.session_token,
        expires_at: result.expires_at,
      });
      result = { authenticated: true, expires_at: result.expires_at };
    }
    if (operation.operationId === "post-auth-logout") {
      await clearSession(credentials, baseUrl, token, env);
      result = { authenticated: false };
    }
    if (alias.admissions) {
      result = { submitted: true };
    }
    if (alias.mailQueue) result = outreachMail(result, alias.mailQueue);
    if (values.output) {
      await writeFile(
        values.output,
        Buffer.isBuffer(result)
          ? result
          : typeof result === "string"
            ? result
            : `${JSON.stringify(result, null, 2)}\n`,
        { mode: 0o600 },
      );
    } else if (Buffer.isBuffer(result)) {
      throw new ApiError(
        "OUTPUT_REQUIRED",
        `${operationId} returned a binary file, which is never written to the terminal; repeat with --output PATH`,
        undefined,
        { hint: `adminbot ${argv.join(" ")} --output ./${operationId}.bin` },
      );
    } else {
      stdout.write(typeof result === "string" ? result : `${JSON.stringify(result, null, 2)}\n`);
    }
    if (
      baseUrl === "https://admin.safe.eu" &&
      env.ADMINBOT_NO_UPDATE_CHECK !== "1" &&
      (installKind ?? (await cliInstallKind())) === "package"
    ) {
      const { version } = JSON.parse(
        await readFile(new URL("package.json", import.meta.url), "utf8"),
      );
      const stateFile = cliUpdateStateFile(env);
      const updateCheck = await checkForCliUpdate({
        currentVersion: version,
        fetchImpl,
        stateFile,
      });
      if (updateCheck.notify) {
        stderr.write(cliUpdateNotice(updateCheck.update, version));
        await markCliUpdateNotified(stateFile, updateCheck.update.version);
      }
    }
    return 0;
  } catch (caught) {
    const error = caught instanceof ApiError ? caught : unexpected(caught);
    const { code, status, details } = error;
    const exit = exitCode(code, status);
    const hint = error.hint ?? hintFor(code, status, operationId);
    stderr.write(
      `${redact(
        JSON.stringify({
          error: {
            code,
            message: error.message,
            exit_code: exit,
            retryable: error.retryable ?? false,
            ...(hint ? { hint } : {}),
            ...(operationId ? { operation: operationId } : {}),
            ...(status ? { status } : {}),
            ...(details && Object.keys(details).length ? { details } : {}),
          },
        }),
      )}\n`,
    );
    return exit;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  process.exitCode = await run(process.argv.slice(2));
}
