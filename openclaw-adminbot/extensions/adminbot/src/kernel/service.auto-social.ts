// Writes the X and LinkedIn announcement drafts for a paper whose PDF has just become available,
// and sends them to its coauthors for sign-off.
//
// It messages nobody itself. Circulating a draft gives each coauthor an open sign-off, and the
// weekday reminder sweep (sweepPaperNudges) is what asks them. Nothing here can post: an approved
// draft is still text on the paper card that a person has to publish.
import type { LinkedInDraftRunner, XDraftRunner } from "../connectors/social-draft.js";
import { adminBotReceivesNudges, type AdminBotPaperRecord } from "../contracts/actions.js";
import type {
  AdminBotNudgeLedgerRecord,
  AdminBotSocialDraftRecord,
} from "../contracts/paper-cycle.js";
import type { AdminBotPaperSlotRecord } from "../contracts/paper-slots.js";
import {
  AUTO_SOCIAL_MAX_FAILURES,
  AUTO_SOCIAL_RETRY_MS,
  autoSocialHoldReasons,
  autoSocialTasks,
  type AutoSocialConfig,
  type AutoSocialPlatform,
  type AutoSocialTask,
} from "../workflows/papers/auto-social.js";
import { resolveConsentAudience } from "../workflows/papers/paper-slots.js";
import type { AdminBotService, AdminBotServiceResponse, AdminBotServiceStore } from "./service.js";

const DOMAIN = "auto_social_draft";
/** Not a roster member, so the first author is asked to sign off like every other coauthor. */
export const AUTO_SOCIAL_AUTHOR = "adminbot";

/** The model client has no timeout of its own, and one stuck call must not stall the pass. */
const DRAFT_TIMEOUT_MS = 150_000;
/**
 * No paper is started after this. One paper is two drafts of at most three minutes each, so a run
 * ends inside the cron job's ten minutes, which is also as long as a deploy waits for it.
 */
const RUN_BUDGET_MS = 3 * 60 * 1000;

export type AutoSocialWriters = {
  draftLinkedInPost: LinkedInDraftRunner;
  draftXPost: XDraftRunner;
  readArxivPdfBase64: (id: string) => Promise<string>;
  readDrivePdfBase64?: (fileId: string) => Promise<string>;
};

type Deps = {
  store: Pick<
    AdminBotServiceStore,
    | "getPaper"
    | "listLabMembers"
    | "listNudgeLedger"
    | "listPaperSlots"
    | "listSocialDrafts"
    | "saveNudgeLedgerEntry"
  >;
  /** Every paper with something due, from one read of each per-paper table. */
  duePapers: (
    tasksFor: (
      paper: AdminBotPaperRecord,
      slots: AdminBotPaperSlotRecord[],
      drafts: AdminBotSocialDraftRecord[],
    ) => AutoSocialTask[],
  ) => Array<{ paper: AdminBotPaperRecord; tasks: AutoSocialTask[] }>;
  saveSocialDraft: AdminBotService["saveSocialDraft"];
  circulateSocialDraft: AdminBotService["circulateSocialDraft"];
  recordAudit: (event: {
    type: "paper_social_draft.auto_swept";
    actor: string;
    details: Record<string, unknown>;
  }) => void;
};

export type AutoSocialItem = {
  paper_id: string;
  title: string;
  platform: AutoSocialPlatform;
  /**
   * "circulated": written and sent for sign-off. "held": written, waiting for the author to look.
   * "skipped": somebody got there first. "failed": tried again tomorrow.
   */
  outcome: "would_draft" | "circulated" | "held" | "skipped" | "failed";
  draft_id?: string;
  asked?: string[];
  reasons?: string[];
};

export type AutoSocialSweepResult = {
  outcome: "ran" | "preview" | "disabled" | "not_configured" | "nothing_due";
  items: AutoSocialItem[];
  /** Papers also due that this run left for the next one. */
  remaining_papers: number;
};

export async function sweepAutoSocialDrafts(
  deps: Deps,
  writers: AutoSocialWriters,
  actor: string,
  config: AutoSocialConfig,
  options: { nowIso?: string; dryRun?: boolean } = {},
): Promise<AdminBotServiceResponse<AutoSocialSweepResult>> {
  const quiet = (
    outcome: AutoSocialSweepResult["outcome"],
  ): AdminBotServiceResponse<AutoSocialSweepResult> => ({
    ok: true,
    status: 200,
    payload: { outcome, items: [], remaining_papers: 0 },
  });
  if (!config.enabled) {
    return quiet("disabled");
  }
  if (!config.configured && !options.dryRun) {
    return quiet("not_configured");
  }
  const now = new Date(options.nowIso ?? Date.now());
  const failures = new Map(
    deps.store.listNudgeLedger(DOMAIN).map((entry) => [entry.subject_id, entry]),
  );
  const canTry = (paperId: string, platform: AutoSocialPlatform) => {
    const entry = failures.get(`${paperId}:${platform}`);
    return (
      !entry ||
      (entry.nudge_count < AUTO_SOCIAL_MAX_FAILURES &&
        now.getTime() - Date.parse(entry.last_nudged_at ?? "") >= AUTO_SOCIAL_RETRY_MS)
    );
  };
  const due = deps.duePapers((paper, slots, drafts) =>
    autoSocialTasks(paper, slots, drafts, now, config).filter((task) =>
      canTry(paper.id, task.platform),
    ),
  );
  if (due.length === 0) {
    return quiet("nothing_due");
  }

  const items: AutoSocialItem[] = [];
  const startedAt = Date.now();
  let papersDone = 0;
  for (const { paper, tasks } of due.slice(0, config.papersPerRun)) {
    if (Date.now() - startedAt > RUN_BUDGET_MS) {
      break;
    }
    papersDone += 1;
    for (const task of tasks) {
      const item = { paper_id: paper.id, title: paper.title, platform: task.platform };
      if (options.dryRun) {
        items.push({ ...item, outcome: "would_draft", asked: signOffAudience(deps, paper).asked });
        continue;
      }
      try {
        items.push({ ...item, ...(await writeDraft(deps, writers, paper.id, task, now, config)) });
      } catch (error) {
        const subject = `${paper.id}:${task.platform}`;
        recordFailure(deps, subject, failures.get(subject), now);
        items.push({ ...item, outcome: "failed", reasons: [(error as Error).message] });
      }
    }
  }
  if (!options.dryRun) {
    deps.recordAudit({
      type: "paper_social_draft.auto_swept",
      actor,
      details: {
        items: items.map(({ title: _title, ...rest }) => rest),
        remaining_papers: due.length - papersDone,
      },
    });
  }
  return {
    ok: true,
    status: 200,
    payload: {
      outcome: options.dryRun ? "preview" : "ran",
      items,
      remaining_papers: due.length - papersDone,
    },
  };
}

function recordFailure(
  deps: Deps,
  subject: string,
  previous: AdminBotNudgeLedgerRecord | undefined,
  now: Date,
): void {
  deps.store.saveNudgeLedgerEntry({
    domain: DOMAIN,
    subject_id: subject,
    member_id: AUTO_SOCIAL_AUTHOR,
    last_nudged_at: now.toISOString(),
    nudge_count: (previous?.nudge_count ?? 0) + 1,
  });
}

/** Everyone whose sign-off is needed, and whether a reminder can reach at least one of them. */
function signOffAudience(deps: Deps, paper: AdminBotPaperRecord) {
  const roster = deps.store.listLabMembers();
  const asked = resolveConsentAudience({ authors: paper.authors, roster });
  const reachable = roster.some(
    (member) => asked.includes(member.id) && adminBotReceivesNudges(member),
  );
  return { asked, reachable };
}

async function readPdf(writers: AutoSocialWriters, source: AutoSocialTask["source"]) {
  if (source.kind === "arxiv") {
    return await writers.readArxivPdfBase64(source.id);
  }
  if (!writers.readDrivePdfBase64) {
    throw new Error("this deployment cannot read Drive files");
  }
  const pdf = await writers.readDrivePdfBase64(source.fileId);
  if (!pdf) {
    throw new Error("the Drive copy came back empty");
  }
  return pdf;
}

async function writeDraft(
  deps: Deps,
  writers: AutoSocialWriters,
  paperId: string,
  task: AutoSocialTask,
  now: Date,
  config: AutoSocialConfig,
): Promise<Pick<AutoSocialItem, "outcome" | "draft_id" | "asked" | "reasons">> {
  const request = {
    pdfBase64: await readPdf(writers, task.source),
    members: deps.store.listLabMembers(),
    signal: AbortSignal.timeout(DRAFT_TIMEOUT_MS),
    ...(task.url ? { url: task.url } : {}),
  };
  const written =
    task.platform === "x"
      ? await writers.draftXPost(request).then((draft) => ({
          ...draft,
          body: "",
          xThread: { stage: "arxiv", posts: draft.posts },
        }))
      : await writers.draftLinkedInPost(request).then((draft) => ({ ...draft, body: draft.text }));

  // The model takes a minute, long enough for the author to have saved their own draft or for the
  // paper to be closed. Everything from here down is synchronous, so this check holds.
  const paper = deps.store.getPaper(paperId);
  const stillDue =
    paper &&
    autoSocialTasks(
      paper,
      deps.store.listPaperSlots(paperId),
      deps.store.listSocialDrafts(paperId),
      now,
      config,
    ).some((current) => current.platform === task.platform);
  if (!paper || !stillDue) {
    return { outcome: "skipped", reasons: ["the paper changed while the draft was being written"] };
  }

  const saved = deps.saveSocialDraft({
    paperId,
    platform: task.platform,
    body: written.body,
    ...("xThread" in written ? { xThread: written.xThread } : {}),
    model: written.model,
    memberId: AUTO_SOCIAL_AUTHOR,
    privileged: true,
  });
  if (!saved.ok) {
    throw new Error(saved.error.message);
  }
  const draftId = saved.payload.draft.id;
  const reasons = autoSocialHoldReasons({
    cardTitle: paper.title,
    pdfTitle: written.paper.title,
    issues: written.issues,
  });
  // Circulating with nobody to ask approves the draft on the spot, which is right for text a person
  // wrote and wrong for text no person has read.
  if (!signOffAudience(deps, paper).reachable) {
    reasons.push("no author on this paper can be asked to sign off");
  }
  if (reasons.length > 0) {
    return { outcome: "held", draft_id: draftId, reasons };
  }
  const circulated = deps.circulateSocialDraft({
    draftId,
    memberId: AUTO_SOCIAL_AUTHOR,
    privileged: true,
  });
  if (!circulated.ok) {
    return { outcome: "held", draft_id: draftId, reasons: [circulated.error.message] };
  }
  return { outcome: "circulated", draft_id: draftId, asked: circulated.payload.asked };
}
