// The automatic announcement drafts end to end: written, sent for sign-off, and never approved or
// posted without a person.
import { describe, expect, it } from "vitest";
import { AdminBotMemoryStore } from "../persistence/memory.js";
import {
  AUTO_SOCIAL_MAX_FAILURES,
  type AutoSocialConfig,
} from "../workflows/papers/auto-social.js";
import type { AutoSocialWriters } from "./service.auto-social.js";
import { AdminBotService } from "./service.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

const CONFIG: AutoSocialConfig = {
  enabled: true,
  configured: true,
  windowDays: 45,
  papersPerRun: 2,
  arxivOnly: false,
};
const HOUR = 60 * 60 * 1000;
const TITLE = "Counting Causes in Language Models";

// The arXiv ID carries the paper's date, so it has to follow the clock the service writes with.
const today = new Date();
const thisMonth = `${String(today.getUTCFullYear() % 100)}${String(today.getUTCMonth() + 1).padStart(2, "0")}`;

function lab(options: { reachable?: boolean; papers?: number } = {}) {
  const store = new AdminBotMemoryStore();
  const service = new AdminBotService(store);
  for (const [id, name] of [
    ["ada", "Ada Lovelace"],
    ["grace", "Grace Hopper"],
  ]) {
    unwrap(
      service.upsertLabMember({
        id,
        name,
        privilege_level: "member",
        receives_nudges: options.reachable !== false,
        slack_user_id: `U-${id}`,
      } as never),
    );
  }
  for (let index = 1; index <= (options.papers ?? 1); index += 1) {
    unwrap(
      service.upsertPaper({
        id: `p${index}`,
        title: TITLE,
        authors: ["Ada Lovelace", "Grace Hopper"],
        artifacts: { arxiv_url: `https://arxiv.org/abs/${thisMonth}.0000${index}` },
      } as never),
    );
  }
  const calls: string[] = [];
  const state = { issues: [] as string[], pdfTitle: TITLE, fail: false, during: () => {} };
  const source = () => ({ title: state.pdfTitle, authors: [], abstract: "Evidence." });
  const run = (platform: string) => {
    calls.push(platform);
    if (state.fail) {
      throw new Error("model unavailable");
    }
    state.during();
  };
  const writers: AutoSocialWriters = {
    readArxivPdfBase64: async () => "YXJ4aXY=",
    draftLinkedInPost: async () => {
      run("linkedin");
      return {
        paper: source(),
        text: "New paper!",
        model: "test/model",
        issues: state.issues,
        authors: [],
      };
    },
    draftXPost: async () => {
      run("x");
      return {
        paper: source(),
        posts: [{ text: "1/2 Question" }, { text: "2/2 Finding" }],
        model: "test/model",
        issues: state.issues,
        authors: [],
      };
    },
  };
  const sweep = async (
    config: Partial<AutoSocialConfig> = {},
    extra: { hoursLater?: number; dryRun?: boolean } = {},
  ) =>
    unwrap(
      await service.sweepAutoSocialDrafts(
        writers,
        "service",
        { ...CONFIG, ...config },
        {
          nowIso: new Date(today.getTime() + (extra.hoursLater ?? 0) * HOUR).toISOString(),
          ...(extra.dryRun ? { dryRun: true } : {}),
        },
      ),
    );
  return { store, service, calls, state, sweep };
}

describe("automatic announcement drafts", () => {
  it("writes both drafts and asks every author, the first one included", async () => {
    const { store, sweep, calls } = lab();
    const result = await sweep();
    expect(result.items.map((item) => [item.platform, item.outcome, item.asked])).toEqual([
      ["linkedin", "circulated", ["ada", "grace"]],
      ["x", "circulated", ["ada", "grace"]],
    ]);
    const drafts = store.listSocialDrafts("p1");
    expect(drafts.map((draft) => draft.status)).toEqual(["circulated", "circulated"]);
    // A second pass finds them and writes nothing.
    expect((await sweep({}, { hoursLater: 1 })).outcome).toBe("nothing_due");
    expect(calls).toEqual(["linkedin", "x"]);
  });

  it("holds the draft, unapproved, when no author can be asked", async () => {
    const { store, sweep } = lab({ reachable: false });
    const result = await sweep();
    expect(result.items.map((item) => item.outcome)).toEqual(["held", "held"]);
    expect(store.listSocialDrafts("p1").map((draft) => draft.status)).toEqual(["draft", "draft"]);
  });

  it("holds a flagged draft and one written from another paper's PDF", async () => {
    const flagged = lab();
    flagged.state.issues = ["Names a number the abstract does not."];
    expect((await flagged.sweep()).items[0]).toMatchObject({
      outcome: "held",
      reasons: ["Names a number the abstract does not."],
    });
    const wrong = lab();
    wrong.state.pdfTitle = "Protein Folding at Scale";
    expect((await wrong.sweep()).items[0]?.outcome).toBe("held");
  });

  it("keeps the draft a person saved while the model was writing", async () => {
    const { store, service, state, sweep } = lab();
    let saved = false;
    state.during = () => {
      if (!saved) {
        saved = true;
        unwrap(
          service.saveSocialDraft({
            paperId: "p1",
            platform: "linkedin",
            body: "Mine",
            memberId: "ada",
          } as never),
        );
      }
    };
    const result = await sweep();
    expect(result.items[0]).toMatchObject({ platform: "linkedin", outcome: "skipped" });
    const linkedin = store.listSocialDrafts("p1").filter((draft) => draft.platform === "linkedin");
    expect(linkedin.map((draft) => draft.body)).toEqual(["Mine"]);
  });

  it("retries a failure the next day and gives up after five", async () => {
    const { store, state, sweep, calls } = lab();
    state.fail = true;
    expect((await sweep()).items.map((item) => item.outcome)).toEqual(["failed", "failed"]);
    expect((await sweep({}, { hoursLater: 1 })).outcome).toBe("nothing_due");
    for (let day = 1; day <= AUTO_SOCIAL_MAX_FAILURES + 1; day += 1) {
      await sweep({}, { hoursLater: day * 24 });
    }
    expect(calls).toHaveLength(AUTO_SOCIAL_MAX_FAILURES * 2);
    expect(store.listSocialDrafts("p1")).toEqual([]);
  });

  it("writes up a few papers per run and reports the rest", async () => {
    const { sweep } = lab({ papers: 3 });
    const first = await sweep();
    expect(new Set(first.items.map((item) => item.paper_id)).size).toBe(2);
    expect(first.remaining_papers).toBe(1);
    const second = await sweep();
    expect(second.items).toHaveLength(2);
    expect(second.remaining_papers).toBe(0);
  });

  it("previews, stays off, and waits for a key without calling the model or saving", async () => {
    const { store, sweep, calls } = lab();
    const preview = await sweep({ configured: false }, { dryRun: true });
    expect(preview.outcome).toBe("preview");
    expect(preview.items.map((item) => item.outcome)).toEqual(["would_draft", "would_draft"]);
    expect((await sweep({ enabled: false })).outcome).toBe("disabled");
    expect((await sweep({ configured: false })).outcome).toBe("not_configured");
    expect(calls).toEqual([]);
    expect(store.listSocialDrafts("p1")).toEqual([]);
    expect(store.listNudgeLedger("auto_social_draft")).toEqual([]);
  });
});
