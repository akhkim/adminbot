// Which papers AdminBot should write announcement drafts for by itself, and which of the drafts it
// wrote are fit to send round for sign-off.
//
// Pure. The clock, the PDF download, the model and every write are in kernel/service.auto-social.ts.
import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import type { AdminBotSocialDraftRecord } from "../../contracts/paper-cycle.js";
import {
  isAdminBotPaperSlotSettled,
  type AdminBotPaperSlot,
  type AdminBotPaperSlotRecord,
} from "../../contracts/paper-slots.js";
import { resolvePaperPdfSource, type PaperPdfSource } from "./paper-pdf-source.js";
import { isPaperClosed, isPaperDormant, paperSlotRows, passedPaperSlots } from "./paper-slots.js";

export type AutoSocialPlatform = "linkedin" | "x";
export const autoSocialPlatforms: readonly AutoSocialPlatform[] = ["linkedin", "x"];

export type AutoSocialConfig = {
  enabled: boolean;
  /** False when the model key is missing. Checked first, so a bad deploy uses up no attempts. */
  configured: boolean;
  /** How recently the PDF must have appeared. Keeps the lab's back catalog out. */
  windowDays: number;
  /** Papers written up per run. */
  papersPerRun: number;
  /** Only read PDFs that are already public. */
  arxivOnly: boolean;
};

export const autoSocialDefaults = { windowDays: 45, papersPerRun: 2 } as const;

/** Failed attempts per paper and platform before AdminBot leaves the draft to the author. */
export const AUTO_SOCIAL_MAX_FAILURES = 5;
export const AUTO_SOCIAL_RETRY_MS = 20 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export function resolveAutoSocialConfig(
  env: Readonly<Record<string, string | undefined>>,
): AutoSocialConfig {
  const int = (name: string, fallback: number, max: number): number => {
    const raw = env[name]?.trim() ?? "";
    const value = /^\d+$/u.test(raw) ? Number(raw) : fallback;
    return value >= 1 && value <= max ? value : fallback;
  };
  return {
    enabled: env.ADMINBOT_AUTO_SOCIAL_ENABLED?.trim() !== "0",
    configured: Boolean(env.OPENROUTER_API_KEY?.trim()),
    windowDays: int("ADMINBOT_AUTO_SOCIAL_WINDOW_DAYS", autoSocialDefaults.windowDays, 365),
    papersPerRun: int("ADMINBOT_AUTO_SOCIAL_PAPERS_PER_RUN", autoSocialDefaults.papersPerRun, 10),
    arxivOnly: env.ADMINBOT_AUTO_SOCIAL_ARXIV_ONLY?.trim() === "1",
  };
}

/**
 * The end of the month an arXiv ID was issued in. The ID is the only date that cannot be wrong: a
 * link imported onto the card yesterday may be for a paper announced three years ago.
 */
function arxivMonthEnd(id: string): number | undefined {
  const match = /^(\d{2})(\d{2})\./u.exec(id);
  const month = Number(match?.[2]);
  return match && month >= 1 && month <= 12
    ? Date.UTC(2000 + Number(match[1]), month, 1)
    : undefined;
}

export type AutoSocialTask = {
  platform: AutoSocialPlatform;
  source: Exclude<PaperPdfSource, { kind: "none" }>;
  /** The public link the post should carry, when there is one. */
  url?: string;
};

/**
 * The drafts this paper is due. A platform with any draft at all, even a replaced one, is left
 * alone: somebody has already taken that post on.
 */
export function autoSocialTasks(
  paper: AdminBotPaperRecord,
  stored: AdminBotPaperSlotRecord[],
  drafts: AdminBotSocialDraftRecord[],
  now: Date,
  config: Pick<AutoSocialConfig, "windowDays" | "arxivOnly">,
): AutoSocialTask[] {
  if (isPaperDormant(paper, now) || isPaperClosed(paper)) {
    return [];
  }
  const rows = new Map(paperSlotRows(paper.id, stored, drafts).map((row) => [row.slot, row]));
  const passed = passedPaperSlots(rows);
  const settled = (slot: AdminBotPaperSlot) =>
    passed.has(slot) || isAdminBotPaperSlotSettled(rows.get(slot)?.status ?? "missing");

  // A link the card refused is not a PDF.
  const usable = stored.filter((row) => row.status === "provided");
  const artifacts = paper.artifacts ?? {};
  const arxiv = resolvePaperPdfSource(usable, true, artifacts);
  const url = arxiv.kind === "arxiv" ? arxiv.url : undefined;
  // Either link means the PDF is ready: the card asks for the Drive copy of the exact PDF the
  // authors will post, and counts "PDF ready" as passed once it is there.
  const readyAt =
    arxiv.kind === "arxiv"
      ? arxivMonthEnd(arxiv.id)
      : Date.parse(usable.find((row) => row.slot === "drive_pdf_arxiv")?.provided_at ?? "");
  // Undated is treated as old: guessing wrong here announces a paper from years ago.
  if (!readyAt || now.getTime() - readyAt > config.windowDays * DAY_MS) {
    return [];
  }

  const tasks: AutoSocialTask[] = [];
  for (const platform of autoSocialPlatforms) {
    if (
      drafts.some((draft) => draft.platform === platform) ||
      settled(`${platform}_draft`) ||
      settled(`${platform}_post`) ||
      settled("social_final")
    ) {
      continue;
    }
    const source = resolvePaperPdfSource(usable, platform === "x" || config.arxivOnly, artifacts);
    if (source.kind === "none" || (config.arxivOnly && source.kind !== "arxiv")) {
      continue;
    }
    tasks.push({ platform, source, ...(url ? { url } : {}) });
  }
  return tasks;
}

function titleWords(title: string): Set<string> {
  return new Set(title.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
}

/**
 * Why a draft AdminBot wrote should wait for the author instead of going to coauthors. Titles are
 * compared loosely because papers get renamed; no shared wording at all means the wrong file.
 */
export function autoSocialHoldReasons(params: {
  cardTitle: string;
  pdfTitle: string;
  issues: readonly string[];
}): string[] {
  const reasons = params.issues.filter(
    // Nobody's handle on file is normal, and the post then names the author in full.
    (issue) => !issue.startsWith("Confirm X credit for "),
  );
  const card = titleWords(params.cardTitle);
  const pdf = titleWords(params.pdfTitle);
  const shared = [...card].filter((word) => pdf.has(word)).length;
  if (shared * 3 < Math.min(card.size, pdf.size) || pdf.size === 0) {
    reasons.push("the PDF's title does not match the paper card");
  }
  return reasons;
}
