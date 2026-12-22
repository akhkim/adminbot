// The lab's structural rules for an arXiv version, read from the LaTeX source (Zhijing, 2026-12-16):
//
// - the header says Preprint, and never claims an acceptance AdminBot has no record of;
// - a page break separates the references from the appendix;
// - the teaser figure sits at the top of page 1 or 2 ([t]) -- a suggestion;
// - the code link is in the paper, and Zhijing carries her MPI affiliation;
// - tables are not shrunk, since an arXiv version has no page limit -- a suggestion.
//
// A double-blind submission is exempt from the rules that only make sense once names are public
// (code link, affiliation, preprint header, full-size tables).
import type { LabCheckFinding } from "./lab-check-types.js";
import {
  commandArguments,
  plainText,
  textBeforeFirstSection,
  type PaperSource,
} from "./tex-source.js";

/** Kept in step with the affiliation the Overleaf author-block edit writes (workflows/papers/overleaf-editing.ts). */
export const ZHIJING_MPI_AFFILIATION =
  "Max Planck Institute for Intelligent Systems, Tübingen, Germany";

export type StructureContext = {
  /** The venue AdminBot records this paper as accepted at, when it has one. */
  acceptedVenue?: string;
};

export function checkStructure(
  paper: PaperSource,
  context: StructureContext = {},
): LabCheckFinding[] {
  return [
    ...checkHeader(paper, context),
    ...checkAppendixBreak(paper),
    ...checkTeaserFigure(paper),
    ...checkCodeLink(paper),
    ...checkPiAffiliation(paper),
    ...checkShrunkTables(paper),
  ];
}

// Each venue style prints an acceptance line in its camera-ready mode.
const CAMERA_READY_STYLE: readonly { pattern: RegExp; prints: string }[] = [
  {
    pattern: /\\usepackage\s*\[[^\]]*\bfinal\b[^\]]*\]\s*\{neurips_\d+\}/u,
    prints: "the NeurIPS conference line ([final])",
  },
  {
    pattern: /\\usepackage\s*\[[^\]]*\baccepted\b[^\]]*\]\s*\{icml\d+\}/u,
    prints: '"Proceedings of the ... ICML" ([accepted])',
  },
  {
    pattern: /\\iclrfinalcopy\b/u,
    prints: '"Published as a conference paper at ICLR" (\\iclrfinalcopy)',
  },
];

const ACCEPTANCE_WORDS =
  /\b(?:accepted (?:at|to|in|by|for)|to appear (?:at|in)|published (?:as a conference paper )?(?:at|in)|camera[- ]ready)\b/iu;
const UNDER_REVIEW_WORDS = /\b(?:under review|submitted to)\b/iu;

function checkHeader(paper: PaperSource, { acceptedVenue }: StructureContext): LabCheckFinding[] {
  if (paper.anonymous) {
    return [];
  }
  const findings: LabCheckFinding[] = [];
  const front = plainText(paper.frontMatter);
  const headers = headerText(paper.text);
  const claim =
    CAMERA_READY_STYLE.find(({ pattern }) => pattern.test(paper.text))?.prints ??
    ACCEPTANCE_WORDS.exec(`${front} ${headers}`)?.[0];
  if (claim && !acceptedVenue) {
    findings.push({
      id: "header.claims_acceptance",
      severity: "fail",
      title: "Header claims an acceptance AdminBot has no record of",
      detail: `The paper prints ${/^"|the /u.test(claim) ? claim : `"${claim}"`}, but the paper is not recorded as accepted. Use the preprint header until the decision is in.`,
      replacement: "Preprint, " + new Date().getUTCFullYear() + ".",
    });
  }
  const underReview = UNDER_REVIEW_WORDS.exec(`${front} ${headers}`);
  if (underReview) {
    findings.push({
      id: "header.under_review",
      severity: "fail",
      title: `Header says "${underReview[0]}"`,
      detail:
        'An arXiv version says only "Preprint, YEAR." -- never which venue it is under review at.',
      replacement: "Preprint, " + new Date().getUTCFullYear() + ".",
    });
  }
  const preprint =
    /\bpreprint\b/iu.test(`${front} ${headers}`) ||
    /\\usepackage\s*\[[^\]]*\bpreprint\b/u.test(paper.text);
  if (!claim && !underReview && !preprint && !acceptedVenue) {
    findings.push({
      id: "header.no_preprint",
      severity: "suggestion",
      title: "No preprint marker",
      detail:
        'Mark the arXiv version as a preprint, e.g. a footnote or header reading "Preprint, YEAR."',
    });
  }
  return findings;
}

/** Text of the running-header and footnote commands, where an acceptance line usually lives. */
function headerText(text: string): string {
  const parts: string[] = [];
  for (const match of text.matchAll(
    /\\(?:fancyhead|lhead|chead|rhead|fancyfoot|lfoot|cfoot|rfoot|markboth|markright|thanks|footnotetext)\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gu,
  )) {
    parts.push(match[1]);
  }
  return plainText(parts.join(" "));
}

function checkAppendixBreak(paper: PaperSource): LabCheckFinding[] {
  if (paper.bibliographyAt < 0 || paper.appendixAt < paper.bibliographyAt) {
    return [];
  }
  const between = paper.text.slice(paper.bibliographyAt, paper.appendixAt);
  if (/\\(?:clearpage|newpage|cleardoublepage|pagebreak)\b/u.test(between)) {
    return [];
  }
  return [
    {
      id: "layout.appendix_break",
      severity: "fail",
      title: "Appendix starts on the references' page",
      detail: "Put a page break after the references so the appendix starts on a new page.",
      replacement: "\\clearpage\n\\appendix",
    },
  ];
}

function checkTeaserFigure(paper: PaperSource): LabCheckFinding[] {
  const body = paper.text.slice(Math.max(0, paper.text.search(/\\begin\s*\{document\}/u)));
  const figure = /\\begin\s*\{(figure\*?)\}\s*(?:\[([^\]]*)\])?/u.exec(body);
  if (!figure) {
    return [];
  }
  const sectionsBefore = [...body.slice(0, figure.index).matchAll(/\\section\*?\s*\{/gu)].length;
  const placement = figure[2] ?? "";
  // A teaser lives in the introduction: before the second \section.
  if (sectionsBefore <= 1 && /t/u.test(placement)) {
    return [];
  }
  return [
    {
      id: "layout.teaser_figure",
      severity: "suggestion",
      title: "Teaser figure placement",
      detail:
        sectionsBefore > 1
          ? "The first figure comes after the introduction. Consider a teaser figure at the top of page 1 or 2."
          : `The first figure is placed [${placement || "default"}]. Put the teaser at the top of page 1 or 2.`,
      replacement: `\\begin{${figure[1]}}[t]`,
    },
  ];
}

const CODE_LINK = /github\.com|gitlab\.com|huggingface\.co|bitbucket\.org|codeberg\.org/iu;

/**
 * What is on page 1 whatever the layout: the title and author blocks, and the document up to its
 * first section. A footnote in the introduction may be on page 1 too, but the source cannot say.
 */
function firstPageText(paper: PaperSource): string {
  const front = textBeforeFirstSection(paper.text);
  const documentAt = front.search(/\\begin\s*\{document\}/u);
  return [
    ...commandArguments(paper.text, "title"),
    ...commandArguments(paper.text, "author"),
    documentAt >= 0 ? front.slice(documentAt) : "",
    paper.abstract,
  ].join("\n");
}

function checkCodeLink(paper: PaperSource): LabCheckFinding[] {
  if (paper.anonymous) {
    return [];
  }
  if (CODE_LINK.test(firstPageText(paper))) {
    return [];
  }
  if (CODE_LINK.test(paper.text)) {
    return [
      {
        id: "links.code_not_in_abstract",
        severity: "suggestion",
        title: "Code link is not in the abstract",
        detail:
          "Put the code link in a footnote at the end of the abstract, where readers look for it.",
        replacement:
          "\\footnote{Our code and data are available at \\url{https://github.com/...}.}",
      },
    ];
  }
  return [
    {
      id: "links.code_missing",
      severity: "fail",
      title: "No code link",
      detail:
        "The paper links no GitHub (or other code) repository. Add one in a footnote at the end of the abstract.",
      replacement: "\\footnote{Our code and data are available at \\url{https://github.com/...}.}",
    },
  ];
}

function checkPiAffiliation(paper: PaperSource): LabCheckFinding[] {
  const front = plainText(paper.frontMatter);
  if (paper.anonymous || !/Zhijing\s+Jin/iu.test(front)) {
    return [];
  }
  if (/Max Planck Institute for Intelligent Systems/iu.test(front)) {
    return [];
  }
  return [
    {
      id: "authors.pi_affiliation",
      severity: "fail",
      title: "Zhijing Jin is missing her MPI affiliation",
      detail: "Zhijing's affiliations include the Max Planck Institute for Intelligent Systems.",
      replacement: ZHIJING_MPI_AFFILIATION,
    },
  ];
}

const SHRINK =
  /\\resizebox\s*\{|\\scalebox\s*\{\s*0?\.\d|\\adjustbox\s*\{[^}]*width|\\(?:scriptsize|tiny|footnotesize)\b/u;

function checkShrunkTables(paper: PaperSource): LabCheckFinding[] {
  if (paper.anonymous) {
    return [];
  }
  const tables = [...paper.text.matchAll(/\\begin\s*\{(table\*?)\}([\s\S]*?)\\end\s*\{\1\}/gu)];
  const shrunk = tables.filter((table) => SHRINK.test(table[2])).length;
  if (!shrunk) {
    return [];
  }
  return [
    {
      id: "layout.shrunk_tables",
      severity: "suggestion",
      title: `Shrunk tables (${shrunk} of ${tables.length})`,
      detail:
        "An arXiv version has no page limit: drop \\resizebox/\\scalebox and \\scriptsize/\\tiny so tables print at the body font size, splitting wide ones if needed.",
    },
  ];
}
