// Affiliation superscripts are numbered 1, 2, 3, ... in the order they first appear in the author
// list. The rule matches checkAffiliationOrder in the Overleaf PaperMentor (jiarui-liu/overleaf#18),
// so a paper gets the same answer in both places. This reader also understands a mark with a symbol
// attached ("1*") and leaves out numbers that mark a note, not an affiliation.
import type { LabCheckFinding } from "./lab-check-types.js";
import {
  commandArguments,
  textBeforeFirstSection,
  withoutCommands,
  withoutDisabledBlocks,
  type PaperSource,
} from "./tex-source.js";

// \textsuperscript{1,2}, $^{1,*}$, $^1$.
const SUPERSCRIPT = /\\textsuperscript\s*\{([^}]*)\}|\^\s*\{([^}]*)\}|\^\s*(\d)/gu;

// What follows the number where a note is spelled out: "$^3$Equal contribution".
const NOTE_LEGEND =
  /^(?:equal(?:ly)?\b|(?:these|the|both) authors\b|co-?first\b|joint(?:ly)? (?:first|lead|senior|contribut)|correspond|contributed\b|work (?:was )?done\b)/iu;

export function checkAffiliationOrder(paper: PaperSource): LabCheckFinding[] {
  if (paper.anonymous) {
    return [];
  }
  const text = withoutDisabledBlocks(paper.text);
  const authors = withoutCommands(commandArguments(text, "author").join("\n"), [
    "thanks",
    "footnote",
    "footnotetext",
    "footnotemark",
  ]);
  const notes = noteNumbers(textBeforeFirstSection(text));
  const seen: number[] = [];
  let wrong: { expected: number; found: number } | undefined;
  for (const match of authors.matchAll(SUPERSCRIPT)) {
    for (const number of marks(match)) {
      if (seen.includes(number) || notes.has(number)) {
        continue;
      }
      let expected = 1;
      while (seen.includes(expected) || notes.has(expected)) {
        expected += 1;
      }
      if (number !== expected) {
        wrong ??= { expected, found: number };
      }
      seen.push(number);
    }
  }
  if (seen.length < 2 || !wrong) {
    return [];
  }
  return [
    {
      id: "authors.affiliation_order",
      severity: "suggestion",
      title: "Affiliation numbers are out of order",
      detail: `Number affiliations 1, 2, 3, ... in the order they first appear in the author list. Here affiliation ${wrong.found} appears where ${wrong.expected} is expected (order of first appearance: ${seen.join(", ")}).`,
    },
  ];
}

/** The numbers in one superscript, with any symbols attached to them ("1*", "\dagger 2") dropped. */
function marks(match: RegExpMatchArray): number[] {
  return (match[1] ?? match[2] ?? match[3])
    .split(/[,;\s]+/u)
    .map((mark) => mark.replace(/\\[a-zA-Z]+/gu, "").replace(/[*†‡§¶${}\\]/gu, ""))
    .filter((mark) => /^\d+$/u.test(mark))
    .map(Number);
}

/** Numbers the front matter spells out as a note, e.g. an equal-contribution mark. */
function noteNumbers(front: string): Set<number> {
  const notes = new Set<number>();
  for (const match of front.matchAll(SUPERSCRIPT)) {
    const after = front
      .slice(match.index + match[0].length, match.index + match[0].length + 80)
      .replace(/\\[a-zA-Z]+\*?/gu, " ")
      .replace(/^[^\p{L}^]+/u, "");
    if (NOTE_LEGEND.test(after)) {
      marks(match).forEach((number) => notes.add(number));
    }
  }
  return notes;
}
