// The PaperMentor lab checks: the lab's own rules for a paper, run on the uploaded zip's LaTeX
// source by AdminBot itself.
//
// The model review (papermentor-pdf) reads the paper for writing quality and is paid per token;
// these rules are fixed and checkable, so they run here, cost nothing, and still run when the model
// review fails. They never edit the paper: an upload is not linked to an Overleaf project AdminBot
// may write to, so every fix comes back as the exact LaTeX to paste.
import type { AcceptedVenueLookup } from "./accepted-papers.js";
import { checkAcknowledgments } from "./acknowledgments.js";
import { checkAffiliationOrder } from "./affiliation-order.js";
import type { LabCheckFinding } from "./lab-check-types.js";
import { checkRestrictedOrgs, type RestrictedOrg } from "./restricted-orgs.js";
import { checkStructure } from "./structure.js";
import { paperSource } from "./tex-source.js";
import { checkVenueTemplate } from "./venue-template.js";
import { zipTextSources } from "./zip-sources.js";

export type { LabCheckFinding, LabCheckSeverity } from "./lab-check-types.js";

export type LabCheckReport =
  | {
      status: "checked";
      /** The paper's \title, plain, for matching it to a paper record. */
      title: string;
      anonymous: boolean;
      findings: LabCheckFinding[];
      /** The acknowledgments section the lab template gives this paper, when the current one falls short. */
      acknowledgments?: string;
      /** BibTeX entries the acknowledgments cite that the paper's .bib lacks. */
      missing_bib: string[];
    }
  | { status: "no_source"; message: string };

export type LabCheckOptions = {
  /** The venue a paper of this title is recorded as accepted at, if any. */
  acceptedVenueFor?: AcceptedVenueLookup;
  restrictedOrgs?: readonly RestrictedOrg[];
};

export function runLabChecks(zip: Buffer, options: LabCheckOptions = {}): LabCheckReport {
  const sources = zipTextSources(zip);
  const paper = sources && paperSource(sources.files);
  if (!paper) {
    return {
      status: "no_source",
      message: sources
        ? "No .tex file with \\documentclass in the zip; the lab checks need the LaTeX source."
        : "The upload could not be read as a zip.",
    };
  }
  const title = plainTitle(paper.text);
  const acks = checkAcknowledgments(paper);
  const findings = [
    ...checkRestrictedOrgs(paper, options.restrictedOrgs),
    ...checkStructure(paper, {
      acceptedVenue: title ? options.acceptedVenueFor?.(title) : undefined,
    }),
    ...checkVenueTemplate(
      paper,
      title ? options.acceptedVenueFor?.recordedVenueFor?.(title) : undefined,
    ),
    ...checkAffiliationOrder(paper),
    ...acks.findings,
  ].toSorted((a, b) => Number(a.severity !== "fail") - Number(b.severity !== "fail"));
  return {
    status: "checked",
    title,
    anonymous: paper.anonymous,
    findings,
    ...(acks.replacement ? { acknowledgments: acks.replacement } : {}),
    missing_bib: acks.missingBib,
  };
}

/** Counts for the review card and the notification. */
export function labCheckSummary(report: LabCheckReport): { fail: number; suggestion: number } {
  const findings = report.status === "checked" ? report.findings : [];
  return {
    fail: findings.filter((finding) => finding.severity === "fail").length,
    suggestion: findings.filter((finding) => finding.severity === "suggestion").length,
  };
}

/** The report as markdown, the downloadable lab-checks file. */
export function labCheckMarkdown(report: LabCheckReport): string {
  if (report.status !== "checked") {
    return `# Lab checks\n\n${report.message}\n`;
  }
  const lines = [`# Lab checks${report.title ? `: ${report.title}` : ""}`, ""];
  if (report.anonymous) {
    lines.push(
      "This source is set up for double-blind review, so the checks that need names (acknowledgments, code link, affiliations, preprint header, table size) were skipped.",
      "",
    );
  }
  if (!report.findings.length) {
    lines.push("Every lab rule passes.", "");
  }
  for (const [severity, heading] of [
    ["fail", "Must fix"],
    ["suggestion", "Suggestions"],
  ] as const) {
    const group = report.findings.filter((finding) => finding.severity === severity);
    if (!group.length) {
      continue;
    }
    lines.push(`## ${heading}`, "");
    for (const finding of group) {
      lines.push(`- **${finding.title}.** ${finding.detail}`);
      if (finding.replacement) {
        lines.push(
          "",
          "  ```latex",
          ...finding.replacement.split("\n").map((line) => `  ${line}`),
          "  ```",
        );
      }
    }
    lines.push("");
  }
  if (report.acknowledgments) {
    lines.push(
      "## Acknowledgments to paste",
      "",
      "Assembled verbatim from the lab's ACL template. Replace the current acknowledgments with it and keep any thanks of your own after the first sentence.",
      "",
      "```latex",
      report.acknowledgments,
      "```",
      "",
    );
  }
  if (report.missing_bib.length) {
    lines.push("## BibTeX to add", "", "```bibtex", report.missing_bib.join("\n\n"), "```", "");
  }
  return `${lines.join("\n")}`;
}

function plainTitle(text: string): string {
  const raw =
    /\\title\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/u.exec(text)?.[1] ?? "";
  return raw
    .replace(/\\\\/gu, " ")
    .replace(/\\[a-zA-Z@]+\*?/gu, " ")
    .replace(/[{}~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}
