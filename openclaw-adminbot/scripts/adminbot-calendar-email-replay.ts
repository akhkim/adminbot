/**
 * Replays the forwarded travel confirmations in test/scripts/fixtures/adminbot-calendar-emails.ts
 * through the real calendar path, over real processes and sockets, without touching Google:
 *
 *   email → AdminBotEmailModel (HTTP, to a stub OpenAI-compatible server on an ephemeral port that
 *   answers with the recorded model reply) → calendarEventsFromRequest → GoogleClient.createEvent →
 *   `gog calendar create ...` (a stand-in gog that records its argv and creates nothing).
 *
 * It prints each event as gog received it and exits non-zero if any differs from the fixture's
 * expectation. Run: node --import tsx scripts/adminbot-calendar-email-replay.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { CALENDAR_EMAIL_FIXTURES } from "../test/scripts/fixtures/adminbot-calendar-emails.js";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "adminbot-calendar-replay-"));
const gogLog = path.join(work, "gog-calls.jsonl");
const fakeGog = path.join(work, "gog");
fs.writeFileSync(
  fakeGog,
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(gogLog)}, JSON.stringify(args) + "\\n");
const n = fs.readFileSync(${JSON.stringify(gogLog)}, "utf8").trim().split("\\n").length;
process.stdout.write(JSON.stringify({ id: "replay-" + n, status: "confirmed" }));
`,
  { mode: 0o755 },
);

// The automation resolves gog once, at import, preferring GOG_BIN when that file exists. Point it at
// the stand-in and refuse to go on unless the stand-in is what a calendar command actually runs.
process.env.GOG_BIN = fakeGog;
process.env.ADMINBOT_BOT_EMAIL = "bot@example.org";
execFileSync(fakeGog, ["probe"]);
fs.rmSync(gogLog);

const modelRequests: string[] = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
  req.on("end", () => {
    const parsed = JSON.parse(body) as {
      messages: { role: string; content: unknown }[];
      response_format?: { json_schema?: { strict?: boolean } };
    };
    const text = JSON.stringify(parsed.messages);
    const fixture = CALENDAR_EMAIL_FIXTURES.find((f) =>
      text.includes(JSON.stringify(f.email.subject).slice(1, -1)),
    );
    if (
      req.url !== "/v1/chat/completions" ||
      !fixture ||
      parsed.response_format?.json_schema?.strict !== true
    ) {
      res.writeHead(400).end("no fixture for this request");
      return;
    }
    modelRequests.push(fixture.id);
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(fixture.modelReply) } }] }),
      );
  });
});
await new Promise<void>((resolve) => {
  server.listen(0, "127.0.0.1", resolve);
});
const port = (server.address() as AddressInfo).port;
const baseUrl = `http://127.0.0.1:${port}/v1`;

const { AdminBotEmailModel } = await import("./adminbot-email-model.js");
const { GoogleClient, calendarEventsFromRequest } = await import("./adminbot-email-automation.js");
const model = new AdminBotEmailModel(fetch, { ADMINBOT_LOCAL_BASE_URL: baseUrl });
const google = new GoogleClient();

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function torontoClock(rfc3339: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(new Date(rfc3339));
}

console.log(`stub model on ${baseUrl}; stand-in gog at ${fakeGog}\n`);
let failures = 0;
let created = 0;
for (const fixture of CALENDAR_EMAIL_FIXTURES) {
  console.log(`━━ ${fixture.scenario}`);
  console.log(`   email: "${fixture.email.subject}" from ${fixture.email.from}`);
  const request = await model.calendar(fixture.email);
  const { events } = calendarEventsFromRequest(request);
  for (const [index, event] of events.entries()) {
    const before = fs.existsSync(gogLog)
      ? fs.readFileSync(gogLog, "utf8").trim().split("\n").length
      : 0;
    const result = (await google.createEvent(event, "replay-calendar")) as { id: string };
    const calls = fs.readFileSync(gogLog, "utf8").trim().split("\n");
    if (calls.length !== before + 1) {
      throw new Error("the stand-in gog did not record the create call; stopping");
    }
    created += 1;
    const args = JSON.parse(calls.at(-1)!) as string[];
    const description = flag(args, "--description") ?? "";
    const expected = fixture.expected[index];
    const firstBlock = description.split("\n\n")[0] ?? "";
    const problems: string[] = [];
    if (!expected) {
      problems.push("unexpected extra event");
    } else {
      const check = (label: string, actual: unknown, want: unknown): void => {
        if (JSON.stringify(actual) !== JSON.stringify(want)) {
          problems.push(`${label}: got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`);
        }
      };
      check("--from", flag(args, "--from"), expected.start);
      check("--to", flag(args, "--to"), expected.end);
      check("--start-timezone", flag(args, "--start-timezone"), expected.startTimeZone);
      check("--end-timezone", flag(args, "--end-timezone"), expected.endTimeZone);
      check(
        "times lines",
        expected.timesLines.length ? firstBlock.split("\n") : [],
        expected.timesLines,
      );
      check("flagged", description.includes("⚠ Please confirm the times:"), expected.flagged);
    }
    console.log(`   gog ${args.slice(0, 3).join(" ")} → ${result.id}`);
    console.log(`     --summary ${flag(args, "--summary")}`);
    console.log(`     --from ${flag(args, "--from")}  (${flag(args, "--start-timezone")})`);
    console.log(`     --to   ${flag(args, "--to")}  (${flag(args, "--end-timezone")})`);
    console.log(
      `     in Toronto: ${torontoClock(flag(args, "--from")!)} → ${torontoClock(flag(args, "--to")!)}`,
    );
    console.log("     description:");
    for (const line of description.split("\n")) {
      console.log(`       │ ${line}`);
    }
    console.log(problems.length ? `   FAIL\n     ${problems.join("\n     ")}` : "   PASS");
    failures += problems.length ? 1 : 0;
  }
  if (events.length < fixture.expected.length) {
    console.log(`   FAIL: ${fixture.expected.length - events.length} expected event(s) missing`);
    failures += 1;
  }
  console.log("");
}

server.close();
const total = CALENDAR_EMAIL_FIXTURES.reduce((sum, f) => sum + f.expected.length, 0);
console.log(
  `${created} event(s) sent to the stand-in gog from ${modelRequests.length} model call(s); ` +
    `${total - failures}/${total} as expected. Nothing was written to any real calendar.`,
);
fs.rmSync(work, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
