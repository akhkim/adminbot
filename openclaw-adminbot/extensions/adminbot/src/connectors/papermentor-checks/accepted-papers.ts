// What AdminBot's paper records say about an uploaded paper's venue -- found by the paper's title,
// since an upload names no paper record. The header check (structure.ts) allows an acceptance line
// only for a paper this finds accepted; the template check (venue-template.ts) compares the loaded
// style with the recorded venue.
import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import { acceptedVenueOf } from "../../workflows/papers/publication-list.js";
import {
  normalizeVenue,
  venueGroupLabel,
  type NormalizedVenue,
} from "../../workflows/papers/venue-normalize.js";

export type RecordedVenue = {
  venue: NormalizedVenue;
  /** The paper was accepted there; otherwise it is only aimed there. */
  accepted: boolean;
};

/**
 * The accepted venue of a title. `recordedVenueFor` rides on the same function, rather than being
 * a second option, so every caller that supplies the acceptance lookup supplies both.
 */
export type AcceptedVenueLookup = ((title: string) => string | undefined) & {
  /** The accepted venue, else the target; undefined when the records do not agree on one. */
  recordedVenueFor?: (title: string) => RecordedVenue | undefined;
};

/** A lookup from a paper's title to its accepted venue, over the given records. */
export function acceptedVenueByTitle(papers: readonly AdminBotPaperRecord[]): AcceptedVenueLookup {
  const accepted = new Map<string, string>();
  const byTitle = new Map<string, AdminBotPaperRecord[]>();
  for (const paper of papers) {
    const key = titleKey(paper.title ?? "");
    if (!key) {
      continue;
    }
    byTitle.set(key, [...(byTitle.get(key) ?? []), paper]);
    const venue = acceptedVenueOf(paper);
    if (venue) {
      accepted.set(key, venue);
    }
  }
  return Object.assign((title: string) => accepted.get(titleKey(title)), {
    recordedVenueFor: (title: string) => recordedVenue(byTitle.get(titleKey(title)) ?? []),
  });
}

/** The one venue the records of a paper agree on. */
function recordedVenue(papers: readonly AdminBotPaperRecord[]): RecordedVenue | undefined {
  const accepted = papers.filter((paper) => acceptedVenueOf(paper));
  // A rejected paper's `venue` is where it was turned down, not where it is going.
  const relevant = accepted.length
    ? accepted
    : papers.filter((paper) => paper.venue?.trim() && paper.venue_decision !== "reject");
  const venues = relevant.map((paper) =>
    accepted.length
      ? normalizeVenue(acceptedVenueOf(paper), paper.accepted_year)
      : normalizeVenue(paper.venue),
  );
  const [venue] = venues;
  if (!venue || new Set(venues.map((entry) => entry && venueGroupLabel(entry))).size > 1) {
    return undefined;
  }
  // "ICLR 2027" beside accepted_year 2026: one of the two is wrong, and nothing says which.
  const yearsDisagree = accepted.some(
    (paper) => paper.accepted_year && venue.year && String(paper.accepted_year) !== venue.year,
  );
  return yearsDisagree ? undefined : { venue, accepted: accepted.length > 0 };
}

/** Letters and digits only, lower-cased: LaTeX braces, dashes and spacing do not split a match. */
function titleKey(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
