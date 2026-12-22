import { describe, expect, it } from "vitest";
import { labCheckMarkdown, labCheckSummary, runLabChecks, type LabCheckReport } from "./index.js";
import { GOOD_BIB, goodPaper, makeZip } from "./lab-checks.test-helpers.js";
import { parseRestrictedOrgs, RESTRICTED_ORGS } from "./restricted-orgs.js";
import { isAnonymousSubmission, paperSource, stripComments } from "./tex-source.js";
import { zipTextSources } from "./zip-sources.js";

function check(main: string, extra: Record<string, string> = {}, options = {}) {
  const report = runLabChecks(
    makeZip({ "main.tex": main, "refs.bib": GOOD_BIB, ...extra }),
    options,
  );
  if (report.status !== "checked") {
    throw new Error(report.message);
  }
  return report;
}

function ids(report: Extract<LabCheckReport, { status: "checked" }>): string[] {
  return report.findings.map((finding) => finding.id);
}

describe("zip sources", () => {
  it("reads deflated and stored .tex/.bib entries and skips everything else", () => {
    for (const deflate of [true, false]) {
      const sources = zipTextSources(
        makeZip(
          {
            "paper/main.tex": "\\documentclass{article}",
            "refs.bib": "@misc{a,}",
            "fig.png": "png",
            "__MACOSX/main.tex": "x",
            "../evil.tex": "x",
            ".hidden/a.tex": "x",
          },
          { deflate },
        ),
      );
      expect([...sources!.files.keys()].toSorted()).toEqual(["paper/main.tex", "refs.bib"]);
      expect(sources!.files.get("paper/main.tex")).toBe("\\documentclass{article}");
    }
  });

  it("returns undefined for bytes that are not a zip", () => {
    expect(zipTextSources(Buffer.from("not a zip at all, just text"))).toBeUndefined();
  });

  it("stops a file at the inflate cap instead of filling memory", () => {
    const zip = makeZip({ "main.tex": "a".repeat(10_000) });
    const sources = zipTextSources(zip, {
      maxFileBytes: 100_000,
      maxTotalBytes: 1_000,
      maxFiles: 10,
    });
    expect(sources!.files.size).toBe(0);
  });

  it("reports no_source when the zip has no LaTeX root", () => {
    expect(runLabChecks(makeZip({ "notes.tex": "hello" })).status).toBe("no_source");
    expect(runLabChecks(Buffer.from("junk")).status).toBe("no_source");
  });
});

describe("tex source", () => {
  it("strips comments but keeps escaped percent signs", () => {
    expect(stripComments("50\\% done % a comment\n% whole line")).toBe("50\\% done \n");
  });

  it("inlines \\input files and prefers main.tex as the root", () => {
    const paper = paperSource(
      new Map([
        ["other.tex", "\\documentclass{article}"],
        ["main.tex", "\\documentclass{article}\n\\input{sections/ack}"],
        ["sections/ack.tex", "\\section*{Acknowledgments}\nThanks."],
      ]),
    );
    expect(paper!.root).toBe("main.tex");
    expect(paper!.acknowledgments).toContain("Thanks.");
  });

  it("recognises double-blind setups", () => {
    expect(isAnonymousSubmission("\\usepackage[review]{acl}")).toBe(true);
    expect(isAnonymousSubmission("\\usepackage{neurips_2025}")).toBe(true);
    expect(isAnonymousSubmission("\\usepackage[preprint]{neurips_2025}")).toBe(false);
    expect(isAnonymousSubmission("\\usepackage{icml2026}")).toBe(true);
    expect(isAnonymousSubmission("\\usepackage[accepted]{icml2026}")).toBe(false);
    expect(isAnonymousSubmission("\\usepackage{iclr2026_conference}")).toBe(true);
    expect(isAnonymousSubmission("\\usepackage{iclr2026_conference,times}")).toBe(true);
    expect(isAnonymousSubmission("\\usepackage{iclr2026_conference}\\iclrfinalcopy")).toBe(false);
    expect(isAnonymousSubmission("\\author{Anonymous}")).toBe(true);
    expect(isAnonymousSubmission("\\usepackage{acl}")).toBe(false);
  });
});

describe("lab checks", () => {
  it("passes a paper that follows every rule", () => {
    const report = check(goodPaper());
    expect(report.findings).toEqual([]);
    expect(report.acknowledgments).toBeUndefined();
    expect(report.missing_bib).toEqual([]);
    expect(report.title).toBe("Measuring Things in Language Models");
    expect(labCheckMarkdown(report)).toContain("Every lab rule passes.");
  });

  describe("1. acknowledgments", () => {
    it("names each funder the paper's topic requires and gives the template text", () => {
      const report = check(
        goodPaper({
          abstract:
            "We study causal reasoning in multi-agent systems.\\footnote{Code: \\url{https://github.com/x/y}.}",
        }),
      );
      expect(ids(report)).toEqual(
        expect.arrayContaining([
          "ack.nserc",
          "ack.acceleration_consortium",
          "ack.frontier_model_forum",
          "ack.cooperative_ai",
        ]),
      );
      expect(report.findings.find((f) => f.id === "ack.nserc")!.detail).toContain('"causal"');
      expect(report.acknowledgments).toContain("by NSERC Discovery Grant RGPIN-2025-06491");
      expect(report.acknowledgments).toContain(
        "by the Cooperative AI Foundation; by the Canadian AI Safety Institute Research Program at CIFAR",
      );
      // The paper already thanks Tübingen; the replacement keeps it.
      expect(report.acknowledgments).toContain("01IS18039B");
      expect(report.acknowledgments).toMatch(/^\\ifarxiv\n\\section\*\{Acknowledgments\}/u);
    });

    it("drops CAISI from the Cooperative AI clause when the Catalyst Award is thanked too", () => {
      const report = check(
        goodPaper({
          abstract: "Multicultural multi-agent debate.\\footnote{\\url{https://github.com/x/y}}",
        }),
      );
      expect(report.acknowledgments).toContain("by the Cooperative AI Foundation.");
      expect(report.acknowledgments).not.toContain(
        "Cooperative AI Foundation; by the Canadian AI Safety Institute",
      );
      expect(report.acknowledgments).toContain("through a Catalyst Award");
    });

    it("always requires PaperMentor, AdminBot and the resources sentence", () => {
      const report = check(goodPaper({ ack: "We thank our friends. 01IS18039B" }));
      expect(ids(report)).toEqual(
        expect.arrayContaining(["ack.resources", "ack.papermentor", "ack.adminbot"]),
      );
      expect(report.acknowledgments).toContain("PaperMentor \\cite{liu-etal-2026-papermentor}");
      expect(report.acknowledgments).toContain("AdminBot \\cite{adminbot}");
    });

    it("requires the Tübingen grants only when Zhijing is listed at MPI", () => {
      const ack =
        "Digital Research Alliance of Canada. PaperMentor \\cite{liu-etal-2026-papermentor} and AdminBot \\cite{adminbot}.";
      expect(ids(check(goodPaper({ ack })))).toContain("ack.tuebingen");
      expect(
        ids(
          check(
            goodPaper({
              ack,
              authors: "\\author{Ada Lovelace\\\\University of Toronto\\thanks{Preprint.}}",
            }),
          ),
        ),
      ).not.toContain("ack.tuebingen");
    });

    it("flags a missing section and missing BibTeX entries", () => {
      const main = goodPaper().replace(
        /\\ifarxiv\n\\section\*\{Acknowledgments\}[\s\S]*?\\fi\n/u,
        "",
      );
      const report = runLabChecks(makeZip({ "main.tex": main, "refs.bib": "@misc{other,}" }));
      if (report.status !== "checked") throw new Error("unexpected");
      expect(ids(report)).toContain("ack.section_missing");
      expect(report.missing_bib.join("\n")).toContain("@inproceedings{liu-etal-2026-papermentor,");
      expect(report.missing_bib.join("\n")).toContain("@article{adminbot,");
    });

    it("asks for MARS when an author joined through MARS", () => {
      const report = check(
        goodPaper({
          authors:
            "\\author{Ada Lovelace\\thanks{Work done as a MARS scholar. Preprint.} \\and Zhijing Jin\\\\Max Planck Institute for Intelligent Systems}",
        }),
      );
      expect(report.findings.find((f) => f.id === "ack.mars")!.detail).toContain(
        "confirm it with Zhijing",
      );
      expect(report.acknowledgments).toContain("MARS");
    });

    it("skips acknowledgments for a double-blind submission", () => {
      const report = check(goodPaper({ preamble: "\\usepackage[review]{acl}", ack: "Nothing." }));
      expect(report.anonymous).toBe(true);
      expect(ids(report).filter((id) => id.startsWith("ack."))).toEqual([]);
    });
  });

  describe("2. header", () => {
    it("fails an acceptance claim AdminBot has no record of", () => {
      const report = check(
        goodPaper({ authors: "\\author{Ada Lovelace\\thanks{Accepted at ACL 2026.}}" }),
      );
      expect(ids(report)).toContain("header.claims_acceptance");
    });

    it("fails a camera-ready venue style", () => {
      expect(ids(check(goodPaper({ preamble: "\\usepackage[final]{neurips_2025}" })))).toContain(
        "header.claims_acceptance",
      );
      expect(
        ids(check(goodPaper({ preamble: "\\usepackage{iclr2026_conference}\\iclrfinalcopy" }))),
      ).toContain("header.claims_acceptance");
    });

    it("allows the claim when the paper is recorded as accepted", () => {
      const report = check(
        goodPaper({ authors: "\\author{Ada Lovelace\\thanks{Accepted at ACL 2026.}}" }),
        {},
        {
          acceptedVenueFor: (title: string) =>
            title.startsWith("Measuring") ? "ACL 2026" : undefined,
        },
      );
      expect(ids(report)).not.toContain("header.claims_acceptance");
    });

    it('fails "Under review" and suggests a preprint marker when there is none', () => {
      expect(
        ids(check(goodPaper({ authors: "\\author{Ada\\thanks{Under review at ICML.}}" }))),
      ).toContain("header.under_review");
      const plain = check(goodPaper({ authors: "\\author{Ada Lovelace}" }));
      expect(plain.findings.find((f) => f.id === "header.no_preprint")!.severity).toBe(
        "suggestion",
      );
    });

    it("does not read a commented-out acceptance line", () => {
      const report = check(
        goodPaper({
          authors: "\\author{Ada\\thanks{Preprint.}} % \\thanks{Accepted at ACL 2026.}",
        }),
      );
      expect(ids(report)).not.toContain("header.claims_acceptance");
    });
  });

  it("3. fails an appendix that follows the references without a page break", () => {
    const report = check(goodPaper({ tail: "\\appendix\n\\section{More}" }));
    const finding = report.findings.find((f) => f.id === "layout.appendix_break")!;
    expect(finding.severity).toBe("fail");
    expect(finding.replacement).toBe("\\clearpage\n\\appendix");
    expect(ids(check(goodPaper({ tail: "\\newpage\\appendix" })))).not.toContain(
      "layout.appendix_break",
    );
  });

  it("4. suggests a [t] teaser figure", () => {
    const main = goodPaper().replace("\\begin{figure}[t]", "\\begin{figure}[h]");
    const finding = check(main).findings.find((f) => f.id === "layout.teaser_figure")!;
    expect(finding.severity).toBe("suggestion");
    expect(finding.replacement).toBe("\\begin{figure}[t]");
  });

  describe("5. code link and PI affiliation", () => {
    it("fails a paper with no code link and suggests the abstract for one elsewhere", () => {
      expect(ids(check(goodPaper({ abstract: "We measure things." })))).toContain(
        "links.code_missing",
      );
      const elsewhere = check(
        goodPaper({ abstract: "We measure things.", body: "See \\url{https://github.com/x/y}." }),
      );
      expect(elsewhere.findings.find((f) => f.id === "links.code_not_in_abstract")!.severity).toBe(
        "suggestion",
      );
    });

    it("fails Zhijing without her MPI affiliation", () => {
      const report = check(
        goodPaper({ authors: "\\author{Zhijing Jin\\\\University of Toronto\\thanks{Preprint.}}" }),
      );
      const finding = report.findings.find((f) => f.id === "authors.pi_affiliation")!;
      expect(finding.replacement).toBe(
        "Max Planck Institute for Intelligent Systems, Tübingen, Germany",
      );
    });
  });

  it("6. suggests full-size tables in an arXiv version", () => {
    const main = goodPaper().replace(
      "\\begin{tabular}{cc}a&b\\end{tabular}",
      "\\resizebox{\\linewidth}{!}{\\begin{tabular}{cc}a&b\\end{tabular}}",
    );
    const finding = check(main).findings.find((f) => f.id === "layout.shrunk_tables")!;
    expect(finding.severity).toBe("suggestion");
    expect(finding.title).toBe("Shrunk tables (1 of 1)");
  });

  describe("7. restricted organizations", () => {
    it("ships the lab's list in the documented shape, with its match notes read", () => {
      expect(RESTRICTED_ORGS.length).toBeGreaterThan(100);
      for (const org of RESTRICTED_ORGS) {
        expect(["block", "review"]).toContain(org.severity);
        expect(org.source_url).toMatch(/^https:\/\//u);
      }
      const byName = new Map(RESTRICTED_ORGS.map((org) => [org.name, org]));
      expect(byName.get("Baidu, Inc.")?.severity).toBe("review");
      expect(byName.get("Tianjin University")?.match).toEqual({ exact: true });
      expect(byName.get("Pasteur Institute of Iran")?.match).toEqual({
        exact: false,
        context: ["Iran"],
        contextNames: ["Pasteur Institute", "Institute Pasteur"],
      });
      expect(byName.get("National Defense University")?.match).toEqual({
        exact: false,
        context: ["China", "PLA"],
      });
      // Every match note on the list is either understood or adds nothing.
      for (const org of RESTRICTED_ORGS.filter((o) => o.match_note)) {
        const understood = org.match.exact || !!org.match.context;
        expect(understood || /do not confuse/iu.test(org.match_note!)).toBe(true);
      }
    });

    it("matches whole names only, honouring exact-match and context notes", () => {
      const affiliation = (where: string) =>
        check(
          goodPaper({
            authors: `\\author{Ada Lovelace\\\\${where} \\and Zhijing Jin\\\\Max Planck Institute for Intelligent Systems\\thanks{Preprint.}}`,
          }),
        );
      const restricted = (where: string) =>
        ids(affiliation(where)).filter(
          (id) => id.startsWith("restricted.") && id !== "restricted.country_review",
        );
      expect(restricted("Tianjin University, Tianjin, China")).toEqual([
        "restricted.tianjin_university",
      ]);
      expect(restricted("Tianjin University of Technology, Tianjin, China")).toEqual([]);
      expect(restricted("Institut Pasteur, Paris, France")).toEqual([]);
      expect(restricted("Pasteur Institute, Paris, France")).toEqual([]);
      expect(restricted("Pasteur Institute, Tehran, Iran")).toEqual([
        "restricted.pasteur_institute_of_iran",
      ]);
      expect(restricted("National Defense University, Washington, DC, USA")).toEqual([]);
      expect(restricted("MSU, East Lansing, MI, USA")).toEqual([]);
      expect(restricted("Baidu Research, Beijing, China")).toEqual(["restricted.baidu_inc"]);
      const baidu = affiliation("Baidu Research").findings.find(
        (f) => f.id === "restricted.baidu_inc",
      )!;
      expect(baidu.severity).toBe("suggestion");
      expect(baidu.detail).toContain("not a request to remove");
    });

    it("asks for a review of an unlisted affiliation in a flagged country", () => {
      const report = check(
        goodPaper({
          authors:
            "\\author{Ada Lovelace\\\\Some University, Hangzhou, China \\and Zhijing Jin\\\\Max Planck Institute for Intelligent Systems\\thanks{Preprint.}}",
        }),
      );
      const finding = report.findings.find((f) => f.id === "restricted.country_review")!;
      expect(finding).toMatchObject({ severity: "suggestion", title: "Affiliation in China" });
      expect(ids(check(goodPaper()))).not.toContain("restricted.country_review");
    });

    it("fails an author affiliation on the list, matched by alias", () => {
      const report = check(
        goodPaper({
          authors:
            "\\author{Ada Lovelace\\\\Beijing University of Aeronautics and Astronautics \\and Zhijing Jin\\\\Max Planck Institute for Intelligent Systems\\thanks{Preprint.}}",
        }),
      );
      const finding = report.findings.find((f) => f.id === "restricted.beihang_university")!;
      expect(finding.severity).toBe("fail");
      expect(finding.title).toContain("author affiliations");
      expect(report.findings[0].severity).toBe("fail");
    });

    it("matches acronyms only as capitalised words and ignores the references", () => {
      const orgs = parseRestrictedOrgs([
        { name: "Harbin Institute of Technology", aliases: ["HIT"], severity: "review" },
      ]);
      const quiet = check(
        goodPaper({ body: "This was a hit. Harbin Institute of Technology \\cite{x}." }),
        {},
        {
          restrictedOrgs: orgs,
        },
      );
      expect(ids(quiet).filter((id) => id.startsWith("restricted."))).toEqual([]);
      const loud = check(
        goodPaper({
          ack: "Funded by HIT, Harbin, China. Digital Research Alliance 01IS18039B PaperMentor AdminBot",
        }),
        {},
        { restrictedOrgs: orgs },
      );
      const finding = loud.findings.find(
        (f) => f.id === "restricted.harbin_institute_of_technology",
      )!;
      expect(finding.severity).toBe("suggestion");
      expect(finding.title).toContain("acknowledgments");
    });

    it("parses a bare array or an object and drops rows without a name", () => {
      expect(parseRestrictedOrgs([{ name: "X" }, { aliases: ["Y"] }])).toHaveLength(1);
      expect(parseRestrictedOrgs({ organizations: [{ name: "X" }] })).toHaveLength(1);
      expect(parseRestrictedOrgs("nope")).toEqual([]);
    });
  });

  it("renders the report as markdown with the paste-ready text", () => {
    const report = check(goodPaper({ abstract: "Causal things.", ack: "Thanks." }));
    const markdown = labCheckMarkdown(report);
    expect(markdown).toContain("## Must fix");
    expect(markdown).toContain("## Acknowledgments to paste");
    expect(markdown).toContain("```latex");
    expect(labCheckSummary(report).fail).toBeGreaterThan(0);
    expect(labCheckSummary({ status: "no_source", message: "x" })).toEqual({
      fail: 0,
      suggestion: 0,
    });
  });
});
