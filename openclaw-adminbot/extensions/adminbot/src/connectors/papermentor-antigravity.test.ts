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

async function review(over: {
  prepare?: unknown;
  models?: { code: number; stdout: string };
  answer?: unknown;
  failBuild?: boolean;
}) {
  const calls: Call[] = [];
  let saved: Record<string, unknown> | undefined;
  const reply = (value: unknown, code = 0) => ({ code, stdout: `${JSON.stringify(value)}\n` });
  const spawn: PaperMentorSpawn = async (...call) => {
    calls.push(call);
    const [command, args, { cwd }] = call;
    if (command === "agy") {
      if (args[0] === "models") {
        return over.models ?? { code: 0, stdout: "gemini-4-neon-low\ngemini-4-neon-high\n" };
      }
      return reply(args[0] === "conversations" ? {} : (over.answer ?? ANSWER));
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
    env: ENV,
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
    expect(calls.find(([, args]) => args[0] === "conversations")![1]).toEqual([
      "conversations",
      "clean",
      "--yes",
      CONVERSATION,
    ]);
  });

  it("gives agy read-only access to its own folder, and no secret", async () => {
    const { calls } = await review({});
    const [, args, options] = calls.find(([, a]) => a[0] === "--print")!;
    const { deny } = JSON.parse(args[args.indexOf("--settings") + 1]!).permissions;
    expect(deny).toEqual(
      expect.arrayContaining(["command(*)", "write_file(*)", "read_url(*)", "mcp(*)"]),
    );
    expect(args).toContain("--sandbox");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(path.basename(options.cwd)).toBe("antigravity");
    expect(Object.keys(options.env).toSorted()).toEqual(["HOME", "LANG", "PATH", "TMPDIR"]);
    expect(options.env.HOME).toBe("/synthetic/home/.local/share/jinesis-adminbot/antigravity");
    for (const call of calls) {
      expect(JSON.stringify(call[2].env)).not.toContain("synthetic-");
    }
  });

  it("still returns the review when the PDF does not build", async () => {
    const { calls, upload } = await review({ failBuild: true });
    expect(upload).toMatchObject({ status: "reviewed", pdf: false });
    expect(calls.filter(([, args]) => args[0] === "--print")).toHaveLength(1);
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

  it("rejects a zip with no paper before calling agy", async () => {
    const { calls, upload } = await review({
      prepare: { error: { message: "Could not find root .tex file with \\documentclass" } },
    });
    expect(upload.status).toBe("rejected");
    expect(calls).toHaveLength(1);
  });

  it("is off unless a member is named, whatever other provider is configured", () => {
    const pdfDir = tmp();
    fs.mkdirSync(path.join(pdfDir, "bin"));
    fs.writeFileSync(path.join(pdfDir, "bin", "papermentor.mjs"), "");
    const env = {
      ...ENV,
      ADMINBOT_PAPERMENTOR_PDF_DIR: pdfDir,
      ADMINBOT_PAPERMENTOR_WORK_DIR: tmp(),
    };
    expect(paperMentorUploadReviewerFromEnv(env)?.onlyMemberId).toBe("ada");
    expect(
      paperMentorUploadReviewerFromEnv({ ...env, ADMINBOT_PAPERMENTOR_MEMBER_ID: " " }),
    ).toBeUndefined();
    expect(reviewerEnv(ENV)).toMatchObject({ OPENROUTER_API_KEY: "", OPENAI_API_KEY: "" });
  });
});
