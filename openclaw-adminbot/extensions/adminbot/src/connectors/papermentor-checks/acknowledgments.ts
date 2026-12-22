// The lab's acknowledgment rules, checked against an uploaded paper.
//
// The table is Zhijing's: the conditional comments inside \ifarxiv in her ACL template on Overleaf
// (project 651088b50c557b707c11135b, acl.tex), mirrored verbatim by the Overleaf-hosted PaperMentor
// that #661 removed. Each funder row carries the condition under which a paper must thank it; the
// resources sentence and the PaperMentor/AdminBot thanks are on every paper.
//
// A funder row's condition is a topic ("causality", "multi-agent"), and a topic is matched here by
// keywords in the title and abstract only -- the related-work section names every topic in the
// field. A keyword match is evidence, not a verdict, so each finding names the words it matched
// and the author decides. The replacement text is assembled from the table verbatim; nothing in it
// is generated.
import type { LabCheckFinding } from "./lab-check-types.js";
import { plainText, withoutDisabledBlocks, type PaperSource } from "./tex-source.js";

export type AcknowledgmentRow = {
  id: string;
  /** Who must be thanked, for the report. */
  label: string;
  /** When the row applies, as the template states it. */
  condition: string;
  /** The clause, verbatim from the template (LaTeX). */
  text: string;
  /** Words that show the clause is already in the paper's acknowledgments. */
  present: RegExp;
};

/** The funder rows, in template order. Each `text` completes "supported ...". */
export const ACKNOWLEDGMENT_FUNDERS: readonly (AcknowledgmentRow & { topic?: RegExp })[] = [
  {
    id: "tuebingen",
    label: "BMBF Tübingen AI Center and the ML Cluster of Excellence",
    condition: "Zhijing Jin is an author with a Max Planck Institute or Tübingen affiliation",
    text: 'by the German Federal Ministry of Education and Research (BMBF): T\\"{u}bingen AI Center, FKZ: 01IS18039B; by the Machine Learning Cluster of Excellence, EXC number 2064/1 -- Project number 390727645',
    present: /01IS18039B|390727645/u,
  },
  {
    id: "nserc",
    label: "NSERC Discovery Grant",
    condition: "causality research",
    text: "by NSERC Discovery Grant RGPIN-2025-06491",
    present: /RGPIN-2025-06491/u,
    topic: /\bcausal(?:ity)?\b|\bcounterfactual/iu,
  },
  {
    id: "acceleration_consortium",
    label: "Acceleration Consortium",
    condition: "causality research, or AI for science",
    text: "by the University of Toronto's Acceleration Consortium, which receives funding from the Canada First Research Excellence Fund (CFREF)",
    present: /Acceleration Consortium/iu,
    topic:
      /\bcausal(?:ity)?\b|\bcounterfactual|AI for science|scientific discovery|\bchemistry\b|\bmaterials? (?:science|discovery)\b|drug discovery/iu,
  },
  {
    id: "frontier_model_forum",
    label: "Frontier Model Forum and AI Safety Fund",
    condition: "multi-agent or sanctioning research",
    text: "by the Frontier Model Forum and AI Safety Fund",
    present: /Frontier Model Forum/iu,
    topic: /\bmulti-?agents?\b|\bsanction/iu,
  },
  {
    id: "coefficient_giving",
    label: "Coefficient Giving",
    condition: "AI safety work",
    text: "by Coefficient Giving",
    present: /Coefficient Giving/iu,
    topic:
      /\bAI safety\b|\b(?:mis)?alignment\b|\bjailbreak|\bred[- ]teaming\b|\bdecepti(?:on|ve)\b|reward hacking|\bsafety\b/iu,
  },
  {
    id: "schmidt_sciences",
    label: "Schmidt Sciences",
    condition: "mechanistic interpretability or test data contamination",
    text: "by Schmidt Sciences",
    present: /Schmidt Sciences/iu,
    topic:
      /mechanistic interpretab|sparse autoencoder|activation patching|steering vector|\bcircuits?\b|contaminat/iu,
  },
  {
    id: "caisi_catalyst",
    label: "CAISI Catalyst Award at CIFAR",
    condition: "multicultural awareness of LLMs",
    text: "by the Canadian AI Safety Institute Research Program at CIFAR through a Catalyst Award",
    present: /Catalyst Award/iu,
    topic: /\bmulti-?cultural|\bcross-?cultural|\bcultur(?:e|es|al|ally)\b/iu,
  },
  {
    id: "sff",
    label: "Survival and Flourishing Fund",
    condition: "democracy or power concentration",
    text: "by the Survival and Flourishing Fund",
    present: /Survival and Flourishing Fund/iu,
    topic: /\bdemocra|power concentration|concentration of power|\belections?\b/iu,
  },
  {
    id: "cooperative_ai",
    label: "Cooperative AI Foundation and CAISI at CIFAR",
    condition: "multi-agent research",
    text: "by the Cooperative AI Foundation; by the Canadian AI Safety Institute Research Program at CIFAR",
    present: /Cooperative AI Foundation/iu,
    topic: /\bmulti-?agents?\b/iu,
  },
];

/** Rows every arXiv version carries, whatever its topic. */
export const ACKNOWLEDGMENT_ALWAYS: readonly AcknowledgmentRow[] = [
  {
    id: "resources",
    label: "compute and resources (Alliance, Ontario, Swiss AI, CIFAR, Vector)",
    condition: "every paper",
    text: "Resources used in preparing this research project were provided, in part, by the Digital Research Alliance of Canada; the Province of Ontario; the Swiss AI Compute grants; the Government of Canada through CIFAR; and companies sponsoring the Vector Institute.",
    present: /Digital Research Alliance/iu,
  },
  {
    id: "papermentor",
    label: "PaperMentor",
    condition: "every paper",
    text: "We thank Jiarui Liu, Andrew Kim, and the other key developers of PaperMentor \\cite{liu-etal-2026-papermentor}, who developed the tool that provided mentorship and valuable suggestions to polish this paper after the first draft by the authors.",
    present: /PaperMentor/iu,
  },
  {
    id: "adminbot",
    label: "AdminBot",
    condition: "every paper",
    text: "We further acknowledge the crucial work of AdminBot \\cite{adminbot} for administrative support that streamlined our research workflow.",
    present: /AdminBot/iu,
  },
];

/**
 * MARS (the mentored research stream external collaborators join through). The template has no
 * row for it yet; Zhijing added the rule on 2026-12-16. Its wording is a placeholder until she
 * fixes it, so the finding says so.
 */
export const ACKNOWLEDGMENT_MARS: AcknowledgmentRow = {
  id: "mars",
  label: "MARS program",
  condition: "an author joined through the MARS program",
  text: "Part of this work was carried out through the MARS research program.",
  present: /\bMARS\b/u,
};

const BIB_ENTRIES: Record<string, string> = {
  "liu-etal-2026-papermentor": `@inproceedings{liu-etal-2026-papermentor,
  title={{PaperMentor}: {A} Human-Centered Multi-Agent Writing Tutor for {AI} Research Papers in {O}verleaf},
  author={Jiarui Liu and Terry Jingchen Zhang and Ryan Faulkner and Xuanqiang Angelo Huang and Vil{\\'e}m Zouhar and Dominik Glandorf and Isabel Dahlgren and Rishit Dagli and Yuen Chen and Felix Leeb and Van Q. Truong and Punya Syon Pandey and Yves Bicker and Suvajit Majumder and Wenyuan Jiang and Zeju Qiu and Sankalan Pal Chowdhury and Mrinmaya Sachan and Bernhard Sch{\\"o}lkopf and Mona T. Diab and Zhijing Jin},
  booktitle={ACL 2026 System Demonstration Track},
  year={2026},
  url={https://drive.google.com/file/d/1W9w2cE5TrsDEzgGdSEVBu4BGSCe3NBtB/}
}`,
  adminbot: `@article{adminbot,
  author = {Andrew Kim and Angelo Huang and Arth Singh and Aryan Amit Barsainyan and Ayush Nangia and Bernhard Sch{\\"o}lkopf and Damiano Amatruda and Emilia Wi{\\'s}nios and Felix Hu and Gopal Dev and Joeun Yook and Luke Zhang and Yang Yang Zhang and Yara Allam and Zaryab Muhammad Akram and Zhijing Jin},
  title  = {{AdminBot}: Multi-Agent LLM Pipeline for Intelligent Academic Laboratory Workflow Management},
  note   = {Manuscript in preparation},
  year   = {2026}
}`,
};

export type AcknowledgmentReport = {
  findings: LabCheckFinding[];
  /** The full acknowledgments section the template gives this paper, or undefined when nothing is missing. */
  replacement?: string;
  /** BibTeX entries the replacement cites that the paper's .bib lacks. */
  missingBib: string[];
};

// Instructions and placeholders the venue templates ship in their acknowledgments section.
const TEMPLATE_TEXT: readonly RegExp[] = [
  /unnumbered (?:first|second|third)[- ]level headings? for the acknowledge?ments/iu,
  /do not include acknowledge?ments in the initial version/iu,
  /all acknowledge?ments(?:, including those to funding agencies,)? go at the end of the paper/iu,
  /\[(?:your |the )?(?:funding agency|funder|grant (?:number|no\.?|id)|names?|organi[sz]ation)\]/iu,
  /\b(?:TODO|TBD|FIXME|XXX+)\b/u,
  /\blorem ipsum\b/iu,
];

/**
 * Text in the acknowledgments that shows by itself it does not belong. A topic funder whose
 * keywords are absent is not flagged: the keywords are evidence that a funder applies, and their
 * absence says nothing (the authors may hold that grant).
 */
function checkIrrelevant(paper: PaperSource, tuebingenApplies: boolean): LabCheckFinding[] {
  const ack = withoutDisabledBlocks(paper.acknowledgments ?? "");
  const text = plainText(ack);
  const findings: LabCheckFinding[] = [];
  const leftover = TEMPLATE_TEXT.map((pattern) => pattern.exec(text)?.[0]).find(Boolean);
  if (leftover) {
    findings.push({
      id: "ack.template_text",
      severity: "suggestion",
      title: "Acknowledgments: template text left in",
      detail: `The section still has "${leftover}". Remove the template's own text.`,
    });
  }
  if (!tuebingenApplies) {
    findings.push({
      id: "ack.tuebingen_not_applicable",
      severity: "suggestion",
      title: `Acknowledgments: ${ACKNOWLEDGMENT_FUNDERS[0].label} may not apply`,
      detail:
        "The section thanks the Tübingen grants, but Zhijing Jin is not an author and no Max Planck Institute or Tübingen affiliation is listed. Remove the clause unless an author was funded by them.",
    });
  }
  const repeated = repeatedSentence(ack);
  if (repeated) {
    findings.push({
      id: "ack.duplicate_sentence",
      severity: "suggestion",
      title: "Acknowledgments: repeated sentence",
      detail: `This sentence appears more than once: "${repeated}"`,
    });
  }
  return findings;
}

function repeatedSentence(ack: string): string | undefined {
  // The two sides of a switch may share a sentence; only one of them prints.
  if (/\\else\b/u.test(ack)) {
    return undefined;
  }
  const seen = new Set<string>();
  for (const sentence of plainText(ack).split(/(?<=[.!?])\s+/u)) {
    const key = sentence
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
    // Shorter pieces are abbreviations and fragments ("Prof.", "et al."), not sentences.
    if (key.split(" ").length < 5) {
      continue;
    }
    if (seen.has(key)) {
      return sentence;
    }
    seen.add(key);
  }
  return undefined;
}

/** Whether the paper thanks the Tübingen grants with nobody on it who could hold them. */
function thanksTuebingenWithoutAuthor(ack: string, outsideAck: string): boolean {
  if (!ACKNOWLEDGMENT_FUNDERS[0].present.test(ack) || !/\\(?:icml)?author\b/u.test(outsideAck)) {
    return false;
  }
  // T\"{u}bingen and T{\"u}bingen both read "Tubingen" once accents and braces are gone.
  const plain = outsideAck.replace(/\\"|[{}]/gu, "").replace(/[\s~]+/gu, " ");
  return !/Zhijing Jin|Max[- ]Planck|\bMPI\b|T(?:ü|u|ue)bingen/iu.test(plain);
}

/** What the paper's acknowledgments lack or wrongly keep against the template, and the fix. */
export function checkAcknowledgments(paper: PaperSource): AcknowledgmentReport {
  // A double-blind submission hides its acknowledgments; the template prints them only \ifarxiv.
  if (paper.anonymous) {
    return { findings: [], missingBib: [] };
  }
  const ack = paper.acknowledgments ?? "";
  const topicText = plainText(`${titleOf(paper.text)}\n${paper.abstract}`);
  const front = plainText(paper.frontMatter);
  const zhijingAtMpi =
    /Zhijing\s+Jin/iu.test(front) && /Max Planck|\bMPI\b|T(?:ü|u|ue)bingen/iu.test(front);
  // MARS is named outside the acknowledgments when a MARS scholar is an author (affiliation, \thanks).
  const outsideAck = paper.acknowledgments
    ? paper.text.replace(paper.acknowledgments, "")
    : paper.text;
  const marsAuthor =
    /\bMARS\b/u.test(plainText(paper.frontMatter)) ||
    /\bMARS (?:program|scholar|stream)/iu.test(outsideAck);

  const required: { row: AcknowledgmentRow; why: string }[] = [];
  for (const row of ACKNOWLEDGMENT_FUNDERS) {
    if (row.id === "tuebingen") {
      if (zhijingAtMpi) {
        required.push({ row, why: "Zhijing Jin is listed with an MPI/Tübingen affiliation" });
      }
      continue;
    }
    const match = row.topic?.exec(topicText);
    if (match) {
      required.push({ row, why: `title/abstract mentions "${match[0]}" (${row.condition})` });
    }
  }
  for (const row of ACKNOWLEDGMENT_ALWAYS) {
    required.push({ row, why: "required on every paper" });
  }
  if (marsAuthor) {
    required.push({
      row: ACKNOWLEDGMENT_MARS,
      why: "the paper names MARS outside the acknowledgments",
    });
  }

  const tuebingenApplies = !thanksTuebingenWithoutAuthor(ack, outsideAck);
  const ackPlain = plainText(ack);
  const missing = required.filter(
    ({ row }) => !row.present.test(ackPlain) && !row.present.test(ack),
  );
  const findings: LabCheckFinding[] = [];
  if (!paper.acknowledgments) {
    findings.push({
      id: "ack.section_missing",
      severity: "fail",
      title: "No acknowledgments section",
      detail:
        "The arXiv version needs the lab acknowledgments. The full section for this paper is in the replacement text below.",
    });
  }
  for (const { row, why } of missing) {
    findings.push({
      id: `ack.${row.id}`,
      severity: "fail",
      title: `Acknowledgments: missing ${row.label}`,
      detail:
        row.id === "mars"
          ? `${why}. The exact MARS wording is not in the lab template yet; confirm it with Zhijing.`
          : `${why}.`,
    });
  }

  findings.push(...checkIrrelevant(paper, tuebingenApplies));

  const missingBib = Object.keys(BIB_ENTRIES)
    .filter((key) => !new RegExp(`@\\w+\\s*\\{\\s*${escapeRegExp(key)}\\s*,`, "u").test(paper.bib))
    .map((key) => BIB_ENTRIES[key]);
  if (!missing.length && paper.acknowledgments) {
    return { findings, missingBib };
  }
  // The replacement keeps every funder the paper already thanks plus every one it must, except
  // one just reported as not applying.
  const funders = ACKNOWLEDGMENT_FUNDERS.filter(
    (row) =>
      required.some((entry) => entry.row.id === row.id) ||
      (row.present.test(ack) && (row.id !== "tuebingen" || tuebingenApplies)),
  );
  return {
    findings,
    replacement: replacementSection(funders, marsAuthor, /\\newif\s*\\ifarxiv\b/u.test(paper.text)),
    missingBib,
  };
}

/** The acknowledgments section the template assembles for these funders. */
export function replacementSection(
  funders: readonly AcknowledgmentRow[],
  mars: boolean,
  /** The paper defines the template's \ifarxiv switch, so the section can sit inside it. */
  ifArxiv = false,
): string {
  const chosen = new Set(funders.map((row) => row.id));
  const clauses = funders.map((row) =>
    // The template drops CAISI from the Cooperative AI row when the Catalyst row already names it.
    row.id === "cooperative_ai" && chosen.has("caisi_catalyst")
      ? "by the Cooperative AI Foundation"
      : row.text,
  );
  const sentences = [
    clauses.length
      ? `This material is based in part upon work supported ${clauses.join("; ")}.`
      : "",
    ACKNOWLEDGMENT_ALWAYS[0].text,
    mars ? ACKNOWLEDGMENT_MARS.text : "",
    `${ACKNOWLEDGMENT_ALWAYS[1].text} ${ACKNOWLEDGMENT_ALWAYS[2].text}`,
  ].filter(Boolean);
  const section = `\\section*{Acknowledgments}\n${sentences.join("\n")}`;
  return ifArxiv ? `\\ifarxiv\n${section}\n\\fi` : section;
}

function titleOf(text: string): string {
  return /\\title\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/u.exec(text)?.[1] ?? "";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
