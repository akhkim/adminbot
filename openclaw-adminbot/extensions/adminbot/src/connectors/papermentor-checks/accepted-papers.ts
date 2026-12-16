// Which venue, if any, AdminBot records a paper as accepted at -- found by the paper's title, since
// an upload names no paper record. The header check (structure.ts) allows an acceptance line only
// for a paper this finds.
import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import { acceptedVenueOf } from "../../workflows/papers/publication-list.js";

/** A lookup from a paper's title to its accepted venue, over the given records. */
export function acceptedVenueByTitle(
  papers: readonly AdminBotPaperRecord[],
): (title: string) => string | undefined {
  const byTitle = new Map<string, string>();
  for (const paper of papers) {
    const venue = acceptedVenueOf(paper);
    const key = titleKey(paper.title ?? "");
    if (venue && key) {
      byTitle.set(key, venue);
    }
  }
  return (title) => byTitle.get(titleKey(title));
}

/** Letters and digits only, lower-cased: LaTeX braces, dashes and spacing do not split a match. */
function titleKey(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
