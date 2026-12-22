// The gaps raised in the lab meeting: a stale or wrong venue template, acknowledgments that do not
// belong to the paper, affiliation numbers out of order, and where on page 1 the code link counts.
import { describe, expect, it } from "vitest";
import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import { acceptedVenueByTitle } from "./accepted-papers.js";
import { runLabChecks } from "./index.js";
import { GOOD_BIB, goodPaper, makeZip } from "./lab-checks.test-helpers.js";

const TITLE = "Measuring Things in Language Models";

function record(fields: Partial<AdminBotPaperRecord>): AdminBotPaperRecord {
  return { id: "p1", title: TITLE, ...fields } as AdminBotPaperRecord;
}

function check(main: string, papers: AdminBotPaperRecord[] = []) {
  const report = runLabChecks(makeZip({ "main.tex": main, "refs.bib": GOOD_BIB }), {
    acceptedVenueFor: acceptedVenueByTitle(papers),
  });
  if (report.status !== "checked") {
    throw new Error(report.message);
  }
  return report;
}

function find(main: string, id: string, papers: AdminBotPaperRecord[] = []) {
  return check(main, papers).findings.find((finding) => finding.id === id);
}

describe("venue template", () => {
  const template = (preamble: string, ...papers: Partial<AdminBotPaperRecord>[]) =>
    find(goodPaper({ preamble }), "template.venue_mismatch", papers.map(record));

  it("fails last year's style for an accepted paper", () => {
    const finding = template("\\usepackage{iclr2026_conference,times}\\iclrfinalcopy", {
      accepted_venue: "ICLR 2027",
    });
    expect(finding).toMatchObject({ severity: "fail" });
    expect(finding!.title).toContain("iclr2026_conference");
    expect(finding!.detail).toContain("ICLR 2027");
  });

  it("only suggests for a target venue, which the record may have out of date", () => {
    expect(template("\\usepackage{iclr2026_conference}", { venue: "ICLR 2027" })).toMatchObject({
      severity: "suggestion",
    });
  });

  it("flags another venue's style", () => {
    for (const style of [
      "\\usepackage[final]{neurips_2026}",
      "\\usepackage[accepted]{icml2026}",
      "\\usepackage[review]{acl}",
      "\\usepackage{styles/aaai2027}",
    ]) {
      expect(template(style, { venue: "ICLR 2027" }), style).toBeDefined();
    }
  });

  it("takes the year from the record when the venue text has none", () => {
    const style = "\\usepackage[accepted]{icml2026}";
    expect(template(style, { accepted_venue: "ICML", accepted_year: 2026 })).toBeUndefined();
    expect(template(style, { accepted_venue: "ICML", accepted_year: 2027 })).toBeDefined();
    expect(template(style, { accepted_venue: "ICML" })).toBeUndefined();
  });

  it("prefers the accepted venue to the target", () => {
    expect(
      template("\\usepackage{iclr2027_conference}", {
        accepted_venue: "ICLR 2027",
        venue: "NeurIPS 2026",
      }),
    ).toBeUndefined();
  });

  it("accepts the unversioned acl style for every ARR venue", () => {
    for (const venue of [
      "ACL 2027",
      "EMNLP 2026",
      "NAACL 2027",
      "EACL 2027",
      "AACL 2026",
      "Findings of EMNLP 2026",
      "EMNLP ARR Commitment",
      "ARR May 2026",
    ]) {
      expect(template("\\usepackage[review]{acl}", { venue }), venue).toBeUndefined();
    }
    expect(template("\\usepackage{EMNLP2023}", { venue: "EMNLP 2026" })).toBeDefined();
    expect(template("\\usepackage[review]{acl}", { venue: "NeurIPS 2026" })).toBeDefined();
  });

  it("ignores styles LaTeX does not load", () => {
    for (const preamble of [
      "% \\usepackage{iclr2026_conference}",
      "% \\usepackage{iclr2026_conference}\n\\usepackage{iclr2027_conference}",
      "\\iffalse\n\\usepackage{iclr2026_conference}\n\\fi",
      "\\begin{comment}\n\\usepackage{iclr2026_conference}\n\\end{comment}",
    ]) {
      expect(template(preamble, { venue: "ICLR 2027" }), preamble).toBeUndefined();
    }
  });

  it("leaves arXiv and preprint builds alone", () => {
    for (const preamble of [
      "",
      "\\usepackage{arxiv}",
      "\\usepackage[preprint]{neurips_2025}",
      // acl.sty names no venue, and the lab's own arXiv template is built on it.
      "\\usepackage{acl}",
    ]) {
      expect(template(preamble, { accepted_venue: "ICLR 2027" }), preamble).toBeUndefined();
    }
  });

  it("stays silent when the venue or the style is not known for certain", () => {
    const old = "\\usepackage{iclr2026_conference}";
    expect(template(old)).toBeUndefined();
    expect(template(old, {})).toBeUndefined();
    expect(template(old, { venue: "Nature" })).toBeUndefined();
    expect(template(old, { venue: "ICLR 2027 Workshop on Agents" })).toBeUndefined();
    expect(template(old, { venue: "ICLR 2027", venue_decision: "reject" })).toBeUndefined();
    expect(template(old, { accepted_venue: "ICLR 2027", accepted_year: 2026 })).toBeUndefined();
    expect(template(old, { venue: "ICLR 2027" }, { venue: "ICML 2027" })).toBeUndefined();
    expect(template("\\usepackage{cvpr}", { venue: "ICLR 2027" })).toBeUndefined();
    expect(
      template(
        "\\ifarxiv\\usepackage[final]{neurips_2026}\\else\\usepackage{iclr2026_conference}\\fi",
        { venue: "ICLR 2027" },
      ),
    ).toBeUndefined();
  });
});

describe("acknowledgments that do not apply", () => {
  const LAB =
    "We thank the Digital Research Alliance of Canada, PaperMentor \\cite{liu-etal-2026-papermentor} and AdminBot \\cite{adminbot}.";
  const TUEBINGEN = 'Supported by the T\\"{u}bingen AI Center, FKZ: 01IS18039B.';
  const NO_MPI = "\\author{Ada Lovelace\\\\University of Toronto\\thanks{Preprint.}}";

  it("suggests removing template text left in the section", () => {
    for (const leftover of [
      "Use unnumbered first level headings for the acknowledgments.",
      "\\textbf{Do not} include acknowledgements in the initial version of the paper.",
      "Supported by [funding agency].",
      "TODO: add funders.",
    ]) {
      expect(
        find(goodPaper({ ack: `${TUEBINGEN} ${LAB} ${leftover}` }), "ack.template_text"),
        leftover,
      ).toMatchObject({ severity: "suggestion" });
    }
  });

  it("suggests removing the Tübingen grants when no author is there, and drops them from the paste text", () => {
    const report = check(goodPaper({ authors: NO_MPI, ack: `${TUEBINGEN} We thank Bob.` }));
    expect(report.findings.find((f) => f.id === "ack.tuebingen_not_applicable")).toMatchObject({
      severity: "suggestion",
    });
    expect(report.acknowledgments).toBeDefined();
    expect(report.acknowledgments).not.toContain("01IS18039B");
  });

  it("keeps the Tübingen grants for any MPI or Tübingen author, and for Zhijing", () => {
    for (const author of [
      'Ada Lovelace\\\\University of T\\"{u}bingen',
      'Ada Lovelace\\\\Universit{\\"a}t T{\\"u}bingen',
      "Ada Lovelace\\\\MPI-IS",
      "Zhijing Jin\\\\University of Toronto",
    ]) {
      expect(
        find(
          goodPaper({ authors: `\\author{${author}}`, ack: `${TUEBINGEN} ${LAB}` }),
          "ack.tuebingen_not_applicable",
        ),
        author,
      ).toBeUndefined();
    }
  });

  it("does not judge a topic funder by missing keywords", () => {
    const report = check(
      goodPaper({ ack: `${TUEBINGEN} ${LAB} Supported by Schmidt Sciences and by our friends.` }),
    );
    expect(report.findings).toEqual([]);
  });

  it("suggests removing a repeated sentence, but not one repeated across \\else", () => {
    const thanks = "We thank Bob Smith for many helpful comments.";
    const repeated = find(
      goodPaper({ ack: `${TUEBINGEN} ${thanks} ${LAB}\n${thanks}` }),
      "ack.duplicate_sentence",
    );
    expect(repeated).toMatchObject({ severity: "suggestion" });
    expect(repeated!.detail).toContain("Bob Smith");
    expect(
      find(
        goodPaper({ ack: `${TUEBINGEN} ${LAB} \\ifdraft ${thanks} \\else ${thanks} \\fi` }),
        "ack.duplicate_sentence",
      ),
    ).toBeUndefined();
  });
});

describe("affiliation numbers", () => {
  const order = (authors: string, preamble = "") =>
    find(goodPaper({ authors, preamble }), "authors.affiliation_order");

  it("accepts numbers in order of first appearance", () => {
    expect(
      order(
        "\\author{Alice$^{1,2}$ \\quad Bob$^{2}$ \\quad Carol$^{3}$\\\\\n$^1$ETH \\quad $^2$MPI \\quad $^3$Toronto}",
      ),
    ).toBeUndefined();
  });

  it("suggests renumbering when a number is skipped or the first is not 1", () => {
    const finding = order(
      "\\author{\nAlice\\textsuperscript{1} Bob\\textsuperscript{3} Carol\\textsuperscript{2}\n}",
    );
    expect(finding).toMatchObject({ severity: "suggestion" });
    expect(finding!.detail).toContain("affiliation 3 appears where 2 is expected");
    expect(finding!.detail).toContain("1, 3, 2");
    expect(order("\\author{Alice$^2$ Bob$^1$}")).toBeDefined();
  });

  it("ignores symbol marks and a single affiliation", () => {
    expect(order("\\author{Alice$^{1,*}$ Bob$^{1,\\dagger}$}")).toBeUndefined();
    expect(order("\\author{Alice$^{2}$ Bob$^{2}$}")).toBeUndefined();
  });

  it("reads a number with a symbol attached", () => {
    expect(
      order("\\author{Alice$^{1*}$ Bob$^{2\\dagger}$ Carol\\textsuperscript{\\rm 3}}"),
    ).toBeUndefined();
    expect(order("\\author{Alice$^{1*}$ Bob$^{3\\dagger}$ Carol$^{2}$}")).toBeDefined();
  });

  it("does not count numbers that mark a note rather than an affiliation", () => {
    for (const authors of [
      "\\author{Alice$^{1,3}$ Bob$^{2,3}$\\\\ $^1$ETH $^2$MPI\\\\ $^3$Equal contribution}",
      "\\author{Alice$^{1,2}$ Bob$^{1,3}$\\\\ $^{1}$ These authors contributed equally. $^2$ETH $^3$MPI}",
      "\\author{Alice$^{1}$\\thanks{Improves $R^2$ and $x^{5}$.} Bob$^{2}$\\footnotemark[4]}",
      "\\author{Alice$^{1}$\\textsuperscript{\\footnotemark[7]} Bob$^{2}$}",
    ]) {
      expect(order(authors), authors).toBeUndefined();
    }
  });

  it("reads only the author block, and not a commented-out line", () => {
    expect(
      order("\\author{Alice$^1$ Bob$^2$}", "\\newcommand{\\cube}{x^3}\\newcommand{\\sq}{x^2}"),
    ).toBeUndefined();
    expect(order("\\author{\n% Zed$^{4}$\nAlice$^1$ Bob$^2$}")).toBeUndefined();
  });
});

describe("code link on page 1", () => {
  const LINK = "\\url{https://github.com/x/y}";
  const abstract = "We measure things.";
  const links = (main: string) =>
    check(main)
      .findings.map((finding) => finding.id)
      .filter((id) => id.startsWith("links."));

  it("accepts a link in the title or author block, or before the first section", () => {
    expect(
      links(goodPaper({ abstract, authors: `\\author{Ada\\thanks{Preprint. Code: ${LINK}}}` })),
    ).toEqual([]);
    expect(links(goodPaper({ abstract, authors: `\\author{Ada\\\\ Code: ${LINK}}` }))).toEqual([]);
    expect(
      links(goodPaper({ abstract }).replace("\\maketitle", `\\maketitle\n\\footnotetext{${LINK}}`)),
    ).toEqual([]);
  });

  it("still suggests page 1 for a link in the body or only defined as a macro", () => {
    expect(links(goodPaper({ abstract, body: `Footnote.\\footnote{${LINK}}` }))).toEqual([
      "links.code_not_in_abstract",
    ]);
    expect(links(goodPaper({ abstract, preamble: `\\newcommand{\\repo}{${LINK}}` }))).toEqual([
      "links.code_not_in_abstract",
    ]);
  });
});
