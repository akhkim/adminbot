// Whether the source loads the template of the venue the paper is recorded at: last year's ICLR
// style on an ICLR paper, or another conference's style left over from an earlier submission.
//
// Silence is the default. The check speaks only when the source loads exactly one venue style it
// knows and the paper record names one conference it knows, because a wrong "wrong template" on a
// correct paper costs more trust than a missed one.
import type { RecordedVenue } from "./accepted-papers.js";
import type { LabCheckFinding } from "./lab-check-types.js";
import { withoutDisabledBlocks, type PaperSource } from "./tex-source.js";

type VenueStyle = {
  /** Conference names, lower-cased, as `normalizeVenue` spells a record's venue. */
  venues: RegExp;
  /** The style's file name; the group is its year, when the file carries one. */
  file: RegExp;
};

const VENUE_STYLES: readonly VenueStyle[] = [
  { venues: /^iclr$/u, file: /^iclr(\d{4})_conference$/u },
  { venues: /^(?:neurips|nips)$/u, file: /^(?:neurips|nips)(?:_data)?_(\d{4})$/u },
  { venues: /^icml$/u, file: /^icml(\d{4})$/u },
  { venues: /^colm$/u, file: /^colm(\d{4})_conference$/u },
  { venues: /^aaai$/u, file: /^aaai(\d{4}|\d{2})$/u },
  // The ARR venues share acl.sty, which has no year; a few past conferences shipped a dated copy.
  {
    venues: /^(?:(?:acl|emnlp|naacl|eacl|aacl|ijcnlp|ijcnlp-aacl|aacl-ijcnlp)|arr\b.*)$/u,
    file: /^(?:acl|emnlp|naacl|eacl|aacl)(\d{4})?$/u,
  },
];

type LoadedStyle = { name: string; style: VenueStyle; year: string };

export function checkVenueTemplate(
  paper: PaperSource,
  recorded: RecordedVenue | undefined,
): LabCheckFinding[] {
  const family = recorded?.venue.family.toLowerCase() ?? "";
  const expected = VENUE_STYLES.find(({ venues }) => venues.test(family));
  if (!recorded || !expected || recorded.venue.track === "workshop") {
    return [];
  }
  const loaded = loadedVenueStyles(paper.text);
  // Two styles means a switch (\ifarxiv ... \else ...) this reader does not evaluate.
  if (new Set(loaded.map(({ name }) => name)).size !== 1) {
    return [];
  }
  const { name, style, year } = loaded[0];
  const wanted = recorded.venue.year;
  const outdated = style === expected && year !== "" && wanted !== "" && year !== wanted;
  if (style === expected && !outdated) {
    return [];
  }
  const venue = `${recorded.venue.family} ${wanted}`.trim();
  return [
    {
      id: "template.venue_mismatch",
      // An acceptance is settled; a target can be a record nobody updated after a resubmission.
      severity: recorded.accepted ? "fail" : "suggestion",
      title: `${outdated ? "Template from another year" : "Another venue's template"}: ${name}`,
      detail: recorded.accepted
        ? `AdminBot records this paper as accepted at ${venue}, but the source loads ${name}. Switch to the official ${venue} template.`
        : `AdminBot records this paper as aimed at ${venue}, but the source loads ${name}. Switch to the official ${venue} template, or update the paper's venue in AdminBot if it has changed.`,
    },
  ];
}

/** The known venue styles the preamble loads in a mode that belongs to the venue. */
function loadedVenueStyles(text: string): LoadedStyle[] {
  const active = withoutDisabledBlocks(text);
  const documentAt = active.search(/\\begin\s*\{document\}/u);
  const preamble = documentAt >= 0 ? active.slice(0, documentAt) : active;
  const arxivBuild = /\\arxivtrue\b/u.test(preamble);
  const loaded: LoadedStyle[] = [];
  for (const match of preamble.matchAll(
    /\\(?:usepackage|RequirePackage|documentclass)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/gu,
  )) {
    const options = match[1] ?? "";
    // [preprint] prints no venue, and is how many arXiv versions are typeset wherever they go.
    if (/\bpreprint\b/u.test(options)) {
      continue;
    }
    for (const entry of match[2].split(",")) {
      const name = entry.trim().split("/").at(-1) ?? "";
      for (const style of VENUE_STYLES) {
        const file = style.file.exec(name.toLowerCase());
        if (!file) {
          continue;
        }
        // Outside review mode acl.sty names no venue, and the lab's arXiv template is built on it.
        if (name === "acl" && arxivBuild && !/\breview\b/u.test(options)) {
          continue;
        }
        const year = file[1] ?? "";
        loaded.push({ name, style, year: year.length === 2 ? `20${year}` : year });
      }
    }
  }
  return loaded;
}
