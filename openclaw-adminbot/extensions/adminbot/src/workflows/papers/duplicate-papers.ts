// Which paper records look like the same paper filed twice.
//
// Pure: the service hands in the records and their slots and decides whom to ask. Nothing here
// merges anything. A pair it reports only becomes a question to an author, and the author's
// "same" is what merges, so a false match costs one email, never a record.

import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import { adminBotArxivId } from "../../contracts/paper-artifact-links.js";
import type { AdminBotPaperSlotRecord } from "../../contracts/paper-slots.js";
import { isSamePerson, toFirstLast } from "../../contracts/person-names.js";
import { normalizedTitle, paperForumIds } from "./openreview-paper-sync.js";

export type LikelyDuplicateReason = "same_forum" | "same_arxiv" | "same_title" | "similar_title";

export type LikelyDuplicatePair = {
  /** The older record: the one a "same" keeps. */
  survivor_id: string;
  duplicate_id: string;
  reason: LikelyDuplicateReason;
};

export type DuplicateCandidate = {
  paper: AdminBotPaperRecord;
  slots: readonly AdminBotPaperSlotRecord[];
};

/** Below this Jaccard overlap of title words, two titles are two papers. */
export const similarTitleThreshold = 0.8;
/** A title this short says too little for word overlap to mean anything. */
const minimumTitleWords = 4;

/**
 * Every likely duplicate, each record named as a duplicate at most once.
 *
 * Strongest evidence first: one OpenReview forum or one arXiv id is one paper whatever the titles
 * say; an identical title (case and punctuation aside) nearly always is; a close title counts only
 * when the two records also share an author, since two lab papers in one line of work often share
 * most of their words.
 *
 * The older record survives, so a pair is named the same way on every pass and its question is
 * asked once. A record matching several older ones is paired with the oldest: once that merge is
 * done the others are pairs of the survivor and are found on the next pass.
 */
export function likelyDuplicatePapers(
  candidates: readonly DuplicateCandidate[],
): LikelyDuplicatePair[] {
  const ordered = candidates
    .map((candidate) => ({
      ...candidate,
      forums: paperForumIds(candidate.paper, candidate.slots),
      arxiv: arxivIds(candidate),
      title: normalizedTitle(candidate.paper.title),
      words: titleWords(candidate.paper.title),
    }))
    .toSorted(
      (left, right) =>
        left.paper.created_at.localeCompare(right.paper.created_at) ||
        left.paper.id.localeCompare(right.paper.id),
    );
  const pairs: LikelyDuplicatePair[] = [];
  for (const [index, later] of ordered.entries()) {
    for (const earlier of ordered.slice(0, index)) {
      const reason = duplicateReason(earlier, later);
      if (reason) {
        pairs.push({ survivor_id: earlier.paper.id, duplicate_id: later.paper.id, reason });
        break;
      }
    }
  }
  return pairs;
}

type Indexed = DuplicateCandidate & {
  forums: Set<string>;
  arxiv: Set<string>;
  title: string;
  words: Set<string>;
};

function duplicateReason(left: Indexed, right: Indexed): LikelyDuplicateReason | undefined {
  if (overlaps(left.forums, right.forums)) {
    return "same_forum";
  }
  if (overlaps(left.arxiv, right.arxiv)) {
    return "same_arxiv";
  }
  if (left.title && left.title === right.title) {
    return "same_title";
  }
  if (
    left.words.size >= minimumTitleWords &&
    right.words.size >= minimumTitleWords &&
    jaccard(left.words, right.words) >= similarTitleThreshold &&
    shareAnAuthor(left.paper, right.paper)
  ) {
    return "similar_title";
  }
  return undefined;
}

/** arXiv ids without their version: v1 and v3 of one preprint are one paper. */
function arxivIds({ paper, slots }: DuplicateCandidate): Set<string> {
  const links = [...slots.map((row) => row.url), ...Object.values(paper.artifacts ?? {})];
  const ids = new Set<string>();
  for (const link of links) {
    const id = typeof link === "string" ? adminBotArxivId(link) : undefined;
    if (id) {
      ids.add(id.replace(/v\d+$/u, ""));
    }
  }
  return ids;
}

function titleWords(title: string | undefined): Set<string> {
  return new Set(
    String(title ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter((word) => word.length > 1),
  );
}

function jaccard(left: Set<string>, right: Set<string>): number {
  let shared = 0;
  for (const word of left) {
    if (right.has(word)) {
      shared += 1;
    }
  }
  return shared / (left.size + right.size - shared);
}

function overlaps(left: Set<string>, right: Set<string>): boolean {
  for (const value of left) {
    if (right.has(value)) {
      return true;
    }
  }
  return false;
}

function shareAnAuthor(left: AdminBotPaperRecord, right: AdminBotPaperRecord): boolean {
  return (left.authors ?? []).some((author) =>
    (right.authors ?? []).some((other) => isSamePerson(author, toFirstLast(other))),
  );
}
