// The review `agy` does, with `agy` and papermentor-pdf faked: what each is asked for, what the
// child may touch, and that nothing falls back to a paid provider.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPaperMentorUploadReviewer,
  paperMentorUploadReviewerFromEnv,
  reviewerEnv,
  type PaperMentorSpawn,
} from "./papermentor-uploads.js";

const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic")]);
const CONVERSATION = "055a398f-db14-4c5f-abbb-1bf03f8120a7";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adminbot-antigravity-"));
  dirs.push(dir);
  return dir;
}

const ENV = {
  HOME: "/synthetic/home",
  PATH: "/usr/bin",
  ADMINBOT_PAPERMENTOR_PROVIDER: "antigravity",
  ADMINBOT_PAPERMENTOR_MEMBER_ID: "ada",
  ADMINBOT_PAPERMENTOR_MODEL: "vendor/left-over-model",
  OPENROUTER_API_KEY: "synthetic-or",
  GEMINI_API_KEY: "synthetic-gemini",
  LLM_GATEWAY_URL: "https://gateway.invalid",
  LLM_GATEWAY_TOKEN: "synthetic-gateway",
  SLACK_BOT_TOKEN: "synthetic-slack",
};
const ANSWER = {
  conversation_id: CONVERSATION,
  status: "SUCCESS",
  structured_output: {
    paper_type: "dataset",
    comments: [
      { highlight_text: "We beat all", comment: "Say by\nhow much.", severity: "critical" },
      { highlight_text: " ", comment: "No passage.", severity: "warning" },
      { highlight_text: "x", comment: "Bad severity.", severity: "fatal" },
    ],
  },
};

type Call = Parameters<PaperMentorSpawn>;

/** A host with `agy` on its PATH and, unless told otherwise, signed in. */
function host(signedOut = false, files = ["antigravity-cli/antigravity-oauth-token"]) {
  const home = tmp();
  fs.writeFileSync(path.join(home, "agy"), "");
  const gemini = path.join(home, ".local/share/jinesis-adminbot/antigravity/.gemini");
  fs.mkdirSync(path.join(gemini, "antigravity-cli"), { recursive: true });
  for (const file of signedOut ? [] : files) {
    fs.writeFileSync(path.join(gemini, file), "synthetic");
  }
  return { ...ENV, HOME: home, PATH: home };
}

async function review(over: {
  prepare?: unknown;
  models?: { code: number; stdout: string };
  answer?: unknown;
  failBuild?: boolean;
  sandbox?: number;
  signedOut?: boolean;
  signIn?: string[];
}) {
  const calls: Call[] = [];
  let saved: Record<string, unknown> | undefined;
  const reply = (value: unknown, code = 0) => ({ code, stdout: `${JSON.stringify(value)}\n` });
  const spawn: PaperMentorSpawn = async (...call) => {
    calls.push(call);
    const [command, args, { cwd }] = call;
    if (command === "bwrap") {
      // The mount names /opt/agy too; the command names it last, after the sandbox arguments.
      const start = args.lastIndexOf("/opt/agy");
      if (args.at(-1) === "/usr/bin/true") {
        return { code: over.sandbox ?? 0, stdout: "" };
      }
      if (args[start + 1] === "models") {
        return over.models ?? { code: 0, stdout: "gemini-4-neon-low\ngemini-4-neon-high\n" };
      }
      return reply(over.answer ?? ANSWER);
    }
    if (args[0] === "--input-type=module") {
      if (args.length === 6) {
        const bad = over.prepare !== undefined;
        return calls.length === 1
          ? reply(
              over.prepare ?? { paperDir: path.join(cwd, "paper"), root: "main.tex" },
              bad ? 1 : 0,
            )
          : ((saved = JSON.parse(fs.readFileSync(args[5]!, "utf8"))), reply({ placed: 1 }));
      }
      throw new Error("unexpected bridge call");
    }
    if (over.failBuild && args.includes("tectonic")) {
      return reply({ error: { message: "LaTeX failed", reviewSaved: false } }, 1);
    }
    const commented = path.join(cwd, "paper.commented.zip");
    fs.writeFileSync(commented, ZIP);
    return reply({ comments: 1, bySeverity: { critical: 1 }, commentedZip: commented });
  };
  const reviewer = createPaperMentorUploadReviewer({
    pdfDir: "/synthetic/papermentor",
    workRoot: tmp(),
    env: host(over.signedOut, over.signIn),
    node: "node",
    spawn,
  });
  const submitted = reviewer.submit({ requested_by: "ada", label: "paper.zip", zip: ZIP });
  await reviewer.idle();
  const upload = submitted.ok ? reviewer.upload(submitted.upload.id)! : undefined;
  return { calls, saved, upload: upload!, reviewer };
}

describe("a review by Antigravity", () => {
  it("has agy review the paper and papermentor place the comments, with no model call", async () => {
    const { calls, saved, upload } = await review({});
    expect(upload).toMatchObject({ status: "reviewed", comments: 1, files: ["commented_zip"] });
    expect(saved).toMatchObject({
      model: "gemini-4-neon-high",
      venue: "arxiv",
      classification: { paperType: "dataset" },
    });
    expect(saved!.comments).toEqual([
      {
        highlightText: "We beat all",
        comment: "Say by how much.",
        severity: "critical",
        category: "review",
        agentName: "Antigravity",
      },
    ]);
    const papermentor = calls.filter(([, args]) => args[0]?.endsWith("papermentor.mjs"));
    expect(papermentor.map(([, args]) => args[1])).toEqual(["annotate"]);
  });

  it("runs agy only inside a sandbox holding the paper, the programs and its sign-in", async () => {
    const { calls } = await review({});
    const agy = calls.filter(([command]) => command === "bwrap");
    // The sandbox check, the model list and the review.
    expect(agy).toHaveLength(3);
    const [, args, options] = agy.at(-1)!;
    const mounted = args.flatMap((arg, i) =>
      ["--bind", "--ro-bind", "--ro-bind-try"].includes(arg) ? [[args[i + 1], args[i + 2]]] : [],
    );
    const inside = mounted.map(([, target]) => target);
    expect(inside.filter((target) => !target.startsWith("/etc/"))).toEqual([
      "/usr",
      "/opt/agy",
      "/agy/.gemini/antigravity-cli/antigravity-oauth-token",
      "/review",
    ]);
    expect(mounted.find(([, target]) => target === "/review")![0]).toBe(options.cwd);
    expect(args).toEqual(expect.arrayContaining(["--unshare-all", "--clearenv"]));
    // A bus of its own, for every command: the host's would be a way out of the sandbox.
    for (const [, command] of agy) {
      const bus = command.indexOf("/usr/bin/dbus-run-session");
      expect(command[bus + 1]).toBe("--");
      expect(["/usr/bin/true", "/opt/agy"]).toContain(command[bus + 2]);
    }
    expect(inside).not.toContain("/etc");
    expect(mounted.find(([, target]) => target === "/etc/passwd")![0]).not.toBe("/etc/passwd");
    const { deny } = JSON.parse(args[args.indexOf("--settings") + 1]).permissions;
    expect(deny).toEqual(
      expect.arrayContaining([
        "command(*)",
        "write_file(*)",
        "read_url(*)",
        "mcp(*)",
        "read_file(/agy)",
        "read_file(/proc)",
      ]),
    );
    expect(args).toContain("--sandbox");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(Object.keys(options.env)).toEqual(["PATH"]);
    for (const call of calls) {
      expect(JSON.stringify([call[1], call[2].env])).not.toContain("synthetic-");
    }
  });

  it("still returns the review when the PDF does not build", async () => {
    const { calls, upload } = await review({ failBuild: true });
    expect(upload).toMatchObject({ status: "reviewed", pdf: false });
    expect(calls.filter(([, args]) => args.includes("--print"))).toHaveLength(1);
  });

  it.each([
    ["signed out", { models: { code: 1, stdout: "" } }, /not signed in/u],
    ["without the model", { models: { code: 0, stdout: "gemini-3-helium" } }, /does not offer/u],
    [
      "out of quota",
      { answer: { status: "ERROR", error: "Quota exceeded: SECRET" } },
      /quota is used up/u,
    ],
    ["cut short", { answer: { status: "ERROR", error: "SECRET" } }, /did not finish/u],
  ])("fails in plain words when agy is %s, and runs nothing else", async (_name, over, message) => {
    const { calls, upload } = await review(over);
    expect(upload).toMatchObject({ status: "failed", files: [] });
    expect(upload.message).toMatch(message);
    expect(upload.message).not.toContain("SECRET");
    expect(calls.some(([, args]) => args[0]?.endsWith("papermentor.mjs"))).toBe(false);
  });

  it("mounts the sign-in files a newer agy writes", async () => {
    const signIn = [
      "antigravity-cli/antigravity-oauth-token-unified",
      "antigravity-unified-session",
    ];
    const { calls, upload } = await review({ signIn });
    expect(upload.status).toBe("reviewed");
    const args = calls.find(([, a]) => a.includes("--print"))![1];
    expect(args.filter((_arg, i) => args[i - 2] === "--bind")).toEqual(
      signIn.map((file) => `/agy/.gemini/${file}`),
    );
  });

  it.each([
    ["the sandbox cannot start", { sandbox: 1 }, /sandbox could not start/u],
    ["nobody is signed in", { signedOut: true }, /not installed or not signed in/u],
  ])("sends nothing to agy when %s", async (_name, over, message) => {
    const { calls, upload } = await review(over);
    expect(upload).toMatchObject({ status: "failed", files: [] });
    expect(upload.message).toMatch(message);
    expect(calls.some(([, args]) => args.includes("--print") || args.includes("models"))).toBe(
      false,
    );
  });

  it("rejects a zip with no paper before calling agy", async () => {
    const { calls, upload } = await review({
      prepare: { error: { message: "Could not find root .tex file with \\documentclass" } },
    });
    expect(upload.status).toBe("rejected");
    expect(calls).toHaveLength(1);
  });

  it("is open to every full member unless one is named, and never falls back to a paid key", () => {
    const pdfDir = tmp();
    fs.mkdirSync(path.join(pdfDir, "bin"));
    fs.writeFileSync(path.join(pdfDir, "bin", "papermentor.mjs"), "");
    const env = {
      ...ENV,
      ADMINBOT_PAPERMENTOR_PDF_DIR: pdfDir,
      ADMINBOT_PAPERMENTOR_WORK_DIR: tmp(),
    };
    expect(paperMentorUploadReviewerFromEnv(env)?.onlyMemberId).toBe("ada");
    const shared = paperMentorUploadReviewerFromEnv({
      ...env,
      ADMINBOT_PAPERMENTOR_MEMBER_ID: " ",
    });
    expect(shared?.onlyMemberId).toBeUndefined();
    expect(shared?.modelProvider).toBe("Google, through the lab's Antigravity plan");
    expect(reviewerEnv(ENV)).toMatchObject({ OPENROUTER_API_KEY: "", OPENAI_API_KEY: "" });
  });
});
