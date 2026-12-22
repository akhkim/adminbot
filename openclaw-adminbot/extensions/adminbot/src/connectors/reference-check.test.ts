import { describe, expect, it, vi } from "vitest";
import {
  cooldownFor,
  dblpSearchWords,
  lookupContext,
  referenceFetch,
} from "./reference-check.http.js";
import {
  type ReferenceFinding,
  createPdfReferenceChecker,
  createReferenceListChecker,
  extractPdfFullText,
  extractPdfMainText,
  extractPdfReferences,
  mainTextBeforeReferences,
  wholeDocumentText,
  NO_TEXT_LAYER,
  requiredDatabasesPausedUntil,
} from "./reference-check.js";
import { referencePdf, referencePdfPages } from "./reference-check.test-helpers.js";

const citation =
  "Lovelace, A. (2024). Testing synthetic reference matching. Journal of Tests. https://doi.org/10.1234/synthetic";
const record = {
  title: ["Testing synthetic reference matching"],
  author: [{ family: "Lovelace", given: "Ada" }],
  published: { "date-parts": [[2024]] },
  "container-title": ["Journal of Tests"],
  DOI: "10.1234/synthetic",
  URL: "https://doi.org/10.1234/synthetic",
  type: "journal-article",
};
const signal = () => new AbortController().signal;
const emptyDatabase = (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "export.arxiv.org") {
    return new Response('<feed xmlns="http://www.w3.org/2005/Atom"></feed>');
  }
  const value =
    url.hostname === "api.crossref.org"
      ? { message: { items: [] } }
      : url.hostname === "api.openalex.org"
        ? { results: [] }
        : url.hostname === "dblp.org" || url.hostname === "dblp.uni-trier.de"
          ? { result: { hits: { "@total": "0" } } }
          : { data: [] };
  return Response.json(value);
};

describe("References-Validation integration", () => {
  it("extracts a real PDF bibliography and excludes manuscript text and appendix", async () => {
    const pdf = referencePdf([
      "Private manuscript text",
      "References",
      `[1] ${citation}`,
      "[2] Doe, J. (2023). A second synthetic reference.",
      "Appendix A: Supplementary details",
      "Private appendix",
    ]);
    const refs = await extractPdfReferences(pdf);
    expect(refs).toHaveLength(2);
    expect(refs[0]).toContain("Testing synthetic reference matching");
    expect(refs.join(" ")).not.toContain("Private");
  });

  it("gives the AI-text score the prose before the last References heading", async () => {
    const pdf = referencePdfPages([
      ["Introduction", "We study synthetic reference matching in depth."],
      ["References", `[1] ${citation}`, "[2] Doe, J. (2023). A second synthetic reference."],
    ]);
    const text = await extractPdfMainText(pdf);
    expect(text).toContain("We study synthetic reference matching in depth.");
    expect(text).not.toContain("Journal of Tests");
    expect(text).not.toContain("second synthetic reference");
  });

  it("strips review-mode line numbers from the scored prose", () => {
    const text = [
      "001 Introduction",
      "002 We study synthetic reference matching.",
      "003 More prose about the method.",
      "004 References",
      "005 [1] Lovelace, A. (2024). Testing synthetic reference matching.",
      "006 [2] Doe, J. (2023). A second synthetic reference.",
      "007 [3] Roe, R. (2022). A third synthetic reference.",
    ].join("\n");
    expect(mainTextBeforeReferences(text)).toBe(
      "Introduction\nWe study synthetic reference matching.\nMore prose about the method.",
    );
  });

  // The AI-text score reads the whole document -- what Pangram's website scores -- so the
  // bibliography and anything after it stay, and only the margin numbers go.
  it("keeps the whole document for the AI-text score", async () => {
    const pdf = referencePdfPages([
      ["We study synthetic reference matching in depth."],
      ["References", `[1] ${citation}`, "[2] Doe, J. (2023). A second synthetic reference."],
      ["A Appendix", "Prompt template used for every model."],
    ]);
    const text = await extractPdfFullText(pdf);
    expect(text).toContain("We study synthetic reference matching in depth.");
    expect(text).toContain("second synthetic reference");
    expect(text).toContain("Prompt template used for every model.");
  });

  it("strips the ICLR margin-number column from the whole document", () => {
    const column = Array.from({ length: 8 }, (_, i) => String(i).padStart(3, "0"));
    expect(wholeDocumentText([...column, "Title", "Body text."].join("\n"))).toBe(
      "Title\nBody text.",
    );
  });

  it("reads a bibliography that starts after page 20", async () => {
    // clawpdf stops at page 20 unless asked for more; long papers lost their references.
    const body = Array.from({ length: 22 }, (_, i) => [`Synthetic manuscript page ${i + 1}`]);
    const pdf = referencePdfPages([
      ...body,
      ["References", `[1] ${citation}`, "[2] Doe, J. (2023). A second synthetic reference."],
    ]);
    const refs = await extractPdfReferences(pdf);
    expect(refs).toHaveLength(2);
  });

  it.each([
    ["[1]", "[2]"],
    ["[1] ", "[2] "],
    ["(1)", "(2)"],
    ["(1) ", "(2) "],
    ["1. ", "2. "],
  ])("splits numbered references with markers %s and %s", async (first, second) => {
    const refs = await extractPdfReferences(
      referencePdf([
        "References",
        first + "Smith J. First synthetic study.",
        "2024.",
        second + "Doe J. Second synthetic study.",
        "2023.",
      ]),
    );
    expect(refs).toHaveLength(2);
    expect(refs[0]).toContain("Smith J.");
    expect(refs[0]).toContain("2024.");
    expect(refs[0]).not.toContain("Doe J.");
    expect(refs[1]).toContain("Doe J.");
    expect(refs[1]).toContain("2023.");
  });

  it("separates conference-style year-ending references and stops at lettered appendices", async () => {
    const refs = await extractPdfReferences(
      referencePdf([
        "References",
        "Ada Lovelace and Alan Turing. A synthetic reference title.",
        "Journal of Synthetic Work,",
        "2024.",
        "Grace Hopper and Jane Smith. Another synthetic title. Proceedings of Tests,",
        "2023.",
        "A APPENDIX",
        "Private appendix body.",
      ]),
    );
    expect(refs).toHaveLength(2);
    expect(refs[0]).toContain("Ada Lovelace");
    expect(refs[1]).toContain("Grace Hopper");
    expect(refs.join(" ")).not.toContain("Private");
  });

  it("rejects unreadable PDFs and absent bibliographies without querying databases", async () => {
    const fetcher = vi.fn();
    const check = createPdfReferenceChecker({ fetch: fetcher });
    await expect(check(Buffer.from("%PDF-invalid"), signal())).rejects.toThrow("could not be read");
    await expect(check(referencePdf(["Only manuscript content"]), signal())).rejects.toThrow(
      "No References",
    );
    await expect(check(referencePdf(["References"]), signal())).rejects.toThrow(
      "No references could be extracted",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("checks a real PDF with the upstream engine and repeats checks without caching", async () => {
    const fetcher = vi.fn(async (_input: string | URL | Request) =>
      Response.json({ message: record }),
    );
    const check = createPdfReferenceChecker({ fetch: fetcher, requestIntervalMs: 0 });
    const pdf = referencePdf(["References", citation]);
    for (let i = 0; i < 2; i++) {
      const report = await check(pdf, signal());
      expect(report.findings[0]).toMatchObject({
        status: "matched",
        source: "CrossRef",
        title: record.title[0],
      });
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((fetcher.mock.calls[0][0] as URL).href).toContain("api.crossref.org/works/10.1234");
  });

  it("reports not found using available databases despite other source failures", async () => {
    const extract = async () => [
      "Doe, J. (2024). An entirely invented synthetic research title. Test Journal.",
    ];
    const empty = createPdfReferenceChecker({
      extract,
      fetch: vi.fn(async (input) => emptyDatabase(input)),
      requestIntervalMs: 0,
    });
    expect((await empty(new Uint8Array(), signal())).findings[0].status).toBe("not_found");
    for (const response of [
      () => new Response("rate limited", { status: 429 }),
      () => new Response("not JSON"),
      () => Response.json({}),
    ]) {
      const fetcher = vi.fn(async (input) =>
        String(input).includes("api.crossref.org") ? response() : emptyDatabase(input),
      );
      const check = createPdfReferenceChecker({ extract, fetch: fetcher, requestIntervalMs: 0 });
      const finding = (await check(new Uint8Array(), signal())).findings[0];
      expect(finding.status).toBe("not_found");
      expect(finding.explanation).toBe("No matching reference found in the available databases.");
    }
  });

  it("with requireAllDatabases, claims not found only when Crossref and a broad index answered", async () => {
    const extract = async () => [
      "Doe, J. (2024). An entirely invented synthetic research title. Test Journal.",
    ];
    const statusWhen = async (...throttled: string[]) => {
      const check = createPdfReferenceChecker({
        extract,
        requireAllDatabases: true,
        requestIntervalMs: 0,
        fetch: vi.fn(async (input) =>
          throttled.some((host) => String(input).includes(host))
            ? new Response("rate limited", { status: 429 })
            : emptyDatabase(input),
        ),
      });
      return (await check(new Uint8Array(), signal())).findings[0];
    };
    // Any one broad index answering is enough: each of them is regularly out on its own.
    expect((await statusWhen("api.semanticscholar.org")).status).toBe("not_found");
    expect((await statusWhen("api.openalex.org")).status).toBe("not_found");
    // DBLP walls off API clients entirely now; that must not leave every reference unchecked.
    expect((await statusWhen("https://dblp.", "sparql.dblp.org")).status).toBe("not_found");
    expect((await statusWhen("https://dblp.", "sparql.dblp.org", "api.openalex.org")).status).toBe(
      "not_found",
    );
    // Every broad index out, or Crossref out, still leaves the reference unconfirmed.
    for (const hosts of [
      ["https://dblp.", "sparql.dblp.org", "api.openalex.org", "api.semanticscholar.org"],
      ["api.crossref.org"],
    ]) {
      const partial = await statusWhen(...hosts);
      expect(partial.status).toBe("unavailable");
      expect(partial.explanation).toContain("not fully checked");
    }
  });

  it("looks a .bib entry up by its own title instead of re-parsing its citation", async () => {
    const title = "GPT-4.5: Results. A Synthetic Retrospective";
    const fetcher = vi.fn(async (input: string | URL | Request) => emptyDatabase(input));
    const check = createReferenceListChecker({ fetch: fetcher, requestIntervalMs: 0 });
    const entry = {
      citation: `Ada Lovelace. 2025. ${title}. Journal of Tests.`,
      title,
      authors: "Ada Lovelace",
      year: "2025",
      venue: "Journal of Tests",
    };
    const { findings } = await check([entry], signal());
    expect(findings).toEqual([
      expect.objectContaining({ citation: entry.citation, status: "not_found" }),
    ]);
    const queried = fetcher.mock.calls.map(([url]) =>
      decodeURIComponent(String(url instanceof Request ? url.url : url)).replace(/\+/g, " "),
    );
    expect(queried.some((url) => url.includes(title))).toBe(true);
  });

  it("uses a settled finding it is handed instead of looking the citation up", async () => {
    const known: ReferenceFinding = {
      citation,
      status: "matched",
      explanation: "A matching record was found.",
      source: "CrossRef",
    };
    const other = "Doe, J. (2024). An entirely invented synthetic research title.";
    const fetcher = vi.fn(async (input: string | URL | Request) => emptyDatabase(input));
    const check = createPdfReferenceChecker({
      extract: async () => [citation, other],
      requestIntervalMs: 0,
      fetch: fetcher,
    });
    const progress: string[] = [];
    const { findings } = await check(
      new Uint8Array(),
      signal(),
      ({ finding }) => {
        if (finding) {
          progress.push(finding.citation);
        }
      },
      { known: new Map([[citation, known]]) },
    );
    expect(findings[0]).toEqual(known);
    expect(findings[1]).toMatchObject({ citation: other, status: "not_found" });
    expect(progress).toEqual([citation, other]);
    // Only the open reference reached the databases.
    expect(
      fetcher.mock.calls.some(([url]) =>
        decodeURIComponent(String(url)).includes("reference matching"),
      ),
    ).toBe(false);
    // An unsettled finding is no answer: it is looked up again.
    const again = await check(new Uint8Array(), signal(), undefined, {
      known: new Map([[other, { citation: other, status: "unavailable", explanation: "" }]]),
    });
    expect(again.findings[1]?.status).toBe("not_found");
  });

  it("with allowOversized, checks clean entries and never looks up an unsplittable chunk", async () => {
    const chunk = `${citation} `.repeat(30);
    const fetcher = vi.fn(async (input) => emptyDatabase(input));
    const check = createPdfReferenceChecker({
      extract: async (_pdf, limits) => {
        expect(limits?.allowOversized).toBe(true);
        return [citation, chunk];
      },
      allowOversized: true,
      requestIntervalMs: 0,
      fetch: fetcher,
    });
    const [clean, oversized] = (await check(new Uint8Array(), signal())).findings;
    expect(clean.status).not.toBe("unavailable");
    expect(fetcher).toHaveBeenCalled();
    expect(oversized).toMatchObject({ status: "unavailable", oversized_chars: chunk.length });
    expect(oversized.citation.length).toBeLessThan(310);
    expect(
      fetcher.mock.calls.some(([url]) =>
        String(url).includes("Testing%20synthetic%20reference%20matching%20Journal"),
      ),
    ).toBe(false);
  });

  it("backs off a host that answers 429 or refuses connections, sharing the state across checks", async () => {
    const cooldowns = new Map<string, number>();
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      // Every DBLP host refusing: only then is DBLP itself paused.
      if (new URL(url).hostname.startsWith("dblp.")) {
        throw new TypeError("fetch failed");
      }
      if (url.includes("api.openalex.org")) {
        return new Response("slow down", { status: 429, headers: { "retry-after": "120" } });
      }
      return emptyDatabase(input);
    });
    const check = createPdfReferenceChecker({
      extract: async () => ["Doe, J. (2024). An entirely invented synthetic research title."],
      cooldowns,
      requestIntervalMs: 0,
      fetch: fetcher,
    });
    const before = Date.now();
    await check(new Uint8Array(), signal());
    expect(cooldowns.get("api.openalex.org")! - before).toBeGreaterThanOrEqual(119_000);
    expect(cooldowns.get("dblp.org")! - before).toBeGreaterThanOrEqual(14 * 60_000);
    expect(cooldowns.get("dblp.uni-trier.de")! - before).toBeGreaterThanOrEqual(14 * 60_000);
    // Semantic Scholar still answers, so a "not found" is still possible: nothing to pause for.
    expect(requiredDatabasesPausedUntil(cooldowns)).toBeUndefined();
    const hostsCalled = (from: number) =>
      new Set(fetcher.mock.calls.slice(from).map(([url]) => new URL(String(url)).hostname));
    const calls = fetcher.mock.calls.length;
    await check(new Uint8Array(), signal());
    // Neither backed-off host is asked again; the others still are.
    expect(hostsCalled(calls).has("dblp.org")).toBe(false);
    expect(hostsCalled(calls).has("dblp.uni-trier.de")).toBe(false);
    expect(hostsCalled(calls).has("api.openalex.org")).toBe(false);
    expect(hostsCalled(calls).has("api.crossref.org")).toBe(true);
  });

  // What happened before the ICLR 2027 deadline: dblp.org rate-limited Aurora and then reset every
  // connection, and since DBLP must answer before a "not found" counts, each paper ended with a
  // dozen references unchecked. The Trier mirror, on another network, kept answering.
  it("falls back to the DBLP mirror when dblp.org refuses, and counts it as DBLP", async () => {
    const cooldowns = new Map<string, number>();
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      if (new URL(String(input)).hostname === "dblp.org") {
        throw new TypeError("fetch failed");
      }
      return emptyDatabase(input);
    });
    const check = createPdfReferenceChecker({
      extract: async () => ["Doe, J. (2024). An entirely invented synthetic research title."],
      cooldowns,
      requestIntervalMs: 0,
      requireAllDatabases: true,
      fetch: fetcher,
    });

    const { findings } = await check(new Uint8Array(), signal());

    // Every required database answered -- DBLP through the mirror -- so this is a real "not
    // found", not "not every database could be reached".
    expect(findings[0]?.status).toBe("not_found");
    expect(requiredDatabasesPausedUntil(cooldowns)).toBeUndefined();
    const hosts = fetcher.mock.calls.map(([url]) => new URL(String(url)).hostname);
    expect(hosts).toContain("dblp.uni-trier.de");
    // The refusing host is left alone for the next lookup; the mirror takes it directly.
    const calls = fetcher.mock.calls.length;
    await check(new Uint8Array(), signal());
    const next = fetcher.mock.calls.slice(calls).map(([url]) => new URL(String(url)).hostname);
    expect(next).not.toContain("dblp.org");
    expect(next).toContain("dblp.uni-trier.de");
  });

  // A required database cooling down for a moment used to fail every remaining reference of the
  // paper. The sweep now waits it out; the interactive page still never waits.
  it("waits out a short cooldown on a required database only when asked to", async () => {
    const run = async (maxCooldownWaitMs?: number) => {
      const cooldowns = new Map([["api.crossref.org", Date.now() + 150]]);
      const check = createPdfReferenceChecker({
        extract: async () => ["Doe, J. (2024). An entirely invented synthetic research title."],
        cooldowns,
        requestIntervalMs: 0,
        requireAllDatabases: true,
        fetch: vi.fn(async (input) => emptyDatabase(input)),
        ...(maxCooldownWaitMs ? { maxCooldownWaitMs } : {}),
      });
      return (await check(new Uint8Array(), signal())).findings[0]?.status;
    };
    expect(await run(5_000)).toBe("not_found");
    expect(await run()).toBe("unavailable");
  });

  it("backs Crossref off a minute for a dropped connection, DBLP a quarter hour", async () => {
    const cooldowns = new Map<string, number>();
    const check = createPdfReferenceChecker({
      extract: async () => ["Doe, J. (2024). An entirely invented synthetic research title."],
      cooldowns,
      requestIntervalMs: 0,
      fetch: vi.fn(async (input: string | URL | Request) => {
        const host = new URL(String(input)).hostname;
        if (host === "api.crossref.org" || host.startsWith("dblp.")) {
          throw new TypeError("fetch failed");
        }
        return emptyDatabase(input);
      }),
    });
    const before = Date.now();
    await check(new Uint8Array(), signal());
    const crossref = cooldowns.get("api.crossref.org")! - before;
    expect(crossref).toBeGreaterThanOrEqual(55_000);
    expect(crossref).toBeLessThanOrEqual(65_000);
    expect(cooldowns.get("dblp.org")! - before).toBeGreaterThanOrEqual(14 * 60_000);
  });

  // DBLP now serves a "Making sure you're not a bot" page to generic clients and the API to
  // identified ones, so every lookup names the checker and a contact.
  it("identifies itself to every database, with the contact only when it is an address", async () => {
    const agents = async (contactEmail: string) => {
      const fetcher = vi.fn(async (input: string | URL | Request, _init?: RequestInit) =>
        emptyDatabase(input),
      );
      const check = createPdfReferenceChecker({
        extract: async () => ["Doe, J. (2024). An entirely invented synthetic research title."],
        requestIntervalMs: 0,
        contactEmail,
        fetch: fetcher,
      });
      await check(new Uint8Array(), signal());
      return new Set(
        fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get("user-agent")),
      );
    };
    expect(await agents("lab-bot@example.test")).toEqual(
      new Set(["JinesisAdminBot/1.0 (reference checker; mailto:lab-bot@example.test)"]),
    );
    expect(await agents("not an address\r\nX-Injected: 1")).toEqual(
      new Set(["JinesisAdminBot/1.0 (reference checker)"]),
    );
  });

  describe("DBLP through SPARQL when its search API shows a bot challenge", () => {
    const challenge = () =>
      new Response("<!doctype html><title>Making sure you're not a bot!</title>", {
        headers: { "content-type": "text/html" },
      });
    const sparqlRow = (title: string) => ({
      pub: { value: "https://dblp.org/rec/conf/cvpr/HeZRS16" },
      title: { value: title },
      year: { value: "2016" },
      venue: { value: "CVPR" },
      doi: { value: "https://doi.org/10.1109/CVPR.2016.90" },
      authors: { value: "2\tXiangyu Zhang\n1\tKaiming He" },
    });

    // The fallback's search is exact where DBLP's is fuzzy: on a real ICLR submission it missed
    // "Transformers can do Bayesian inference" and two MIT Press books. A miss there must leave a
    // reference unchecked -- never report it as fabricated.
    it("never turns a SPARQL miss into 'not found', and backs the challenged hosts off", async () => {
      const cooldowns = new Map<string, number>();
      const queries: string[] = [];
      const fetcher = vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.hostname === "dblp.org" || url.hostname === "dblp.uni-trier.de") {
          return challenge();
        }
        if (url.hostname === "sparql.dblp.org") {
          queries.push(url.searchParams.get("query") ?? "");
          return Response.json({ results: { bindings: [] } });
        }
        // The other broad indexes out too, so SPARQL is all that could have said "no".
        if (url.hostname === "api.openalex.org" || url.hostname === "api.semanticscholar.org") {
          return new Response("rate limited", { status: 429 });
        }
        return emptyDatabase(input);
      });
      const check = createPdfReferenceChecker({
        extract: async () => ["Doe, J. (2024). An entirely invented synthetic research title."],
        cooldowns,
        requestIntervalMs: 0,
        requireAllDatabases: true,
        fetch: fetcher,
      });

      const before = Date.now();
      const { findings } = await check(new Uint8Array(), signal());

      expect(findings[0]?.status).toBe("unavailable");
      expect(queries.length).toBeGreaterThan(0);
      expect(queries[0]).toContain('ql:contains-word "synthetic"');
      // A bot wall is backed off for an hour, not the quarter hour of a rate limit.
      expect(cooldowns.get("dblp.org")! - before).toBeGreaterThanOrEqual(59 * 60_000);
      expect(cooldowns.get("dblp.uni-trier.de")! - before).toBeGreaterThanOrEqual(59 * 60_000);
    });

    it("returns SPARQL rows in the search API's shape, authors in order", async () => {
      const response = await lookupContext.run(
        {
          signal: signal(),
          failures: new Set(),
          available: new Set(),
          lastRequest: new Map(),
          requestIntervalMs: 0,
          cooldowns: new Map([
            ["dblp.org", Date.now() + 60_000],
            ["dblp.uni-trier.de", Date.now() + 60_000],
          ]),
          fetch: vi.fn(async () =>
            Response.json({
              results: { bindings: [sparqlRow("Deep Residual Learning for Image Recognition.")] },
            }),
          ),
        },
        () =>
          referenceFetch(
            "https://dblp.org/search/publ/api?q=Deep%20Residual%20Learning%20for%20Image%20Recognition&format=json&h=5",
          ),
      );
      const data = (await response.json()) as {
        result: { hits: { hit: Array<{ info: Record<string, unknown> }> } };
      };
      expect(data.result.hits.hit[0].info).toMatchObject({
        title: "Deep Residual Learning for Image Recognition.",
        year: "2016",
        venue: "CVPR",
        ee: "https://doi.org/10.1109/CVPR.2016.90",
        authors: { author: [{ text: "Kaiming He" }, { text: "Xiangyu Zhang" }] },
      });
    });

    // One misspelled word in a citation should not cost the match; a miss after that is still
    // DBLP not having answered.
    it("retries on the three longest words, then counts a miss as no answer", async () => {
      const seen: string[][] = [];
      const lookup = lookupContext.run(
        {
          signal: signal(),
          failures: new Set(),
          available: new Set(),
          lastRequest: new Map(),
          requestIntervalMs: 0,
          cooldowns: new Map([
            ["dblp.org", Date.now() + 60_000],
            ["dblp.uni-trier.de", Date.now() + 60_000],
          ]),
          fetch: vi.fn(async (input: string | URL | Request) => {
            const query = new URL(String(input)).searchParams.get("query") ?? "";
            seen.push([...query.matchAll(/contains-word "([a-z0-9]+)"/gu)].map((m) => m[1]));
            return Response.json({ results: { bindings: [] } });
          }),
        },
        () =>
          referenceFetch(
            "https://dblp.org/search/publ/api?q=Scalable%20Variational%20Traning%20for%20Language%20Models&format=json&h=5",
          ),
      );
      await expect(lookup).rejects.toThrow();
      expect(seen).toHaveLength(2);
      expect(seen[0]).toHaveLength(5);
      expect(seen[1]).toEqual(seen[0].slice(0, 3));
    });

    it("counts only a confident SPARQL match as DBLP finding the work", async () => {
      const lookup = (row: ReturnType<typeof sparqlRow>) =>
        lookupContext.run(
          {
            signal: signal(),
            failures: new Set(),
            available: new Set(),
            lastRequest: new Map(),
            requestIntervalMs: 0,
            cooldowns: new Map([
              ["dblp.org", Date.now() + 60_000],
              ["dblp.uni-trier.de", Date.now() + 60_000],
            ]),
            fetch: vi.fn(async () => Response.json({ results: { bindings: [row] } })),
          },
          () =>
            referenceFetch(
              "https://dblp.org/search/publ/api?q=Deep%20Residual%20Learning%20for%20Image%20Recognition&format=json&h=5",
            ),
        );
      await expect(
        lookup(sparqlRow("Deep Residual Learning for Image Recognition.")),
      ).resolves.toBeInstanceOf(Response);
      // Shares the keywords, is a different paper: not evidence of anything.
      await expect(
        lookup(
          sparqlRow(
            "Multi-View Deep Residual Learning for Urine Sediment Image Recognition in Microscopy",
          ),
        ),
      ).rejects.toThrow(/no confident match/u);
    });

    it("picks the title's distinctive words, longest first", () => {
      expect(dblpSearchWords("Deep Residual Learning for Image Recognition", 5)).toEqual([
        "recognition",
        "residual",
        "learning",
        "image",
        "deep",
      ]);
    });
  });

  it("pauses only when Crossref, or every broad index, is backing off", () => {
    const now = 1_000_000;
    const at = (minutes: number) => now + minutes * 60_000;
    const paused = (entries: Array<[string, number]>) =>
      requiredDatabasesPausedUntil(new Map(entries), now);
    expect(paused([["api.crossref.org", at(2)]])).toBe(at(2));
    expect(
      paused([
        ["dblp.org", at(60)],
        ["dblp.uni-trier.de", at(60)],
        ["api.openalex.org", at(300)],
      ]),
    ).toBeUndefined();
    // Every broad index out: the pause lasts until the first of them is back.
    expect(
      paused([
        ["dblp.org", at(60)],
        ["dblp.uni-trier.de", at(45)],
        ["api.openalex.org", at(300)],
        ["api.semanticscholar.org", at(15)],
      ]),
    ).toBe(at(15));
    expect(
      paused([
        ["api.crossref.org", at(30)],
        ["dblp.org", at(60)],
        ["dblp.uni-trier.de", at(45)],
        ["api.openalex.org", at(300)],
        ["api.semanticscholar.org", at(15)],
      ]),
    ).toBe(at(30));
  });

  it("bounds Retry-After and reads HTTP dates", () => {
    const now = Date.parse("2026-09-23T12:00:00Z");
    expect(cooldownFor(null, now)).toBe(15 * 60_000);
    expect(cooldownFor("5", now)).toBe(60_000);
    expect(cooldownFor("999999", now)).toBe(6 * 60 * 60_000);
    expect(cooldownFor("Wed, 23 Sep 2026 12:30:00 GMT", now)).toBe(30 * 60_000);
  });

  it("says a text-less PDF is a placeholder or scan, not a missing bibliography", async () => {
    await expect(extractPdfReferences(referencePdf([" "]))).rejects.toThrow(NO_TEXT_LAYER);
  });

  it("sends the OpenAlex key only to OpenAlex", async () => {
    const fetcher = vi.fn(async (input) => emptyDatabase(input));
    const check = createPdfReferenceChecker({
      extract: async () => ["Doe, J. (2024). An entirely invented synthetic research title."],
      openAlexApiKey: "synthetic-key",
      requestIntervalMs: 0,
      fetch: fetcher,
    });
    await check(new Uint8Array(), signal());
    const urls = fetcher.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.includes("api.openalex.org"))).not.toHaveLength(0);
    for (const url of urls) {
      expect(url.includes("api_key=synthetic-key")).toBe(url.includes("api.openalex.org"));
    }
  });

  it("reports a total outage without claiming references were searched successfully", async () => {
    const check = createPdfReferenceChecker({
      extract: async () => [citation],
      fetch: vi.fn(async () => new Response("unavailable", { status: 503 })),
      requestIntervalMs: 0,
    });
    const finding = (await check(new Uint8Array(), signal())).findings[0];
    expect(finding.status).toBe("unavailable");
    expect(finding.explanation).toContain("No reference databases could be reached");
    expect(finding.explanation).not.toContain("incomplete");
  });

  it("emits each result before checking the next citation", async () => {
    const progress = vi.fn();
    const fetcher = vi.fn(async () => {
      if (fetcher.mock.calls.length === 2) {
        expect(progress).toHaveBeenLastCalledWith(
          expect.objectContaining({
            completed: 1,
            total: 2,
            finding: expect.objectContaining({ status: "matched" }),
          }),
        );
      }
      return Response.json({ message: record });
    });
    const check = createPdfReferenceChecker({
      extract: async () => [citation, citation],
      fetch: fetcher,
      requestIntervalMs: 0,
    });
    await check(new Uint8Array(), signal(), progress);
    expect(progress.mock.calls.map(([event]) => event.completed)).toEqual([0, 1, 2]);
  });

  it("marks retracted works for review", async () => {
    const check = createPdfReferenceChecker({
      extract: async () => [citation],
      fetch: vi.fn(async () =>
        Response.json({ message: { ...record, "update-to": [{ type: "retraction" }] } }),
      ),
    });
    const report = await check(new Uint8Array(), signal());
    expect(report.findings[0].status).toBe("review");
    expect(report.findings[0].explanation).toContain("retracted");
  });

  it("aborts before lookups and restricts network access to database hosts", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn();
    const check = createPdfReferenceChecker({ extract: async () => [citation], fetch: fetcher });
    await expect(check(new Uint8Array(), controller.signal)).rejects.toThrow();
    await lookupContext.run(
      { signal: signal(), failures: new Set(), lastRequest: new Map(), fetch: fetcher },
      async () => {
        await expect(referenceFetch("https://127.0.0.1/private")).rejects.toThrow("Unsupported");
        await expect(referenceFetch("http://api.crossref.org/works")).rejects.toThrow(
          "Unsupported",
        );
      },
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("ARR submission safeguards", () => {
  it("flags four missing authors despite an exact DOI and title match", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        message: {
          ...record,
          author: [
            ...record.author,
            ...["Li", "Lee", "Chen", "Diaz"].map((family) => ({ family })),
          ],
        },
      }),
    );
    const check = createPdfReferenceChecker({ fetch, requestIntervalMs: 0 });
    const result = await check(referencePdf(["References", citation]), signal(), undefined, {
      arr: true,
    });
    expect(result.arr).toEqual({ nonA4: [1], lineNumbers: false, revisionHeading: false });
    expect(result.findings[0]).toMatchObject({
      status: "review",
      explanation: expect.stringContaining("Li, Lee, Chen, Diaz"),
    });
  });

  it("stops before a lookup when a revision letter is appended", async () => {
    const fetch = vi.fn();
    const check = createPdfReferenceChecker({ fetch });
    await expect(
      check(
        referencePdfPages([
          ["References", citation],
          ["Explanation of Revisions", "Private reply"],
        ]),
        signal(),
        undefined,
        { arr: true },
      ),
    ).rejects.toThrow("upload it separately");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("recognizes an A4 review PDF and ignores ordinary discussion of revisions", async () => {
    const pdf = Buffer.from(
      Buffer.from(
        referencePdf([
          "001 Abstract",
          "002 Our explanation of revisions is useful.",
          "003 Data",
          "004 Discussion",
          "References",
          citation,
        ]),
      )
        .toString()
        .replace("612 792", "595 842"),
    );
    const check = createPdfReferenceChecker({
      fetch: async () => Response.json({ message: record }),
    });
    const result = await check(pdf, signal(), undefined, { arr: true });
    expect(result.arr).toEqual({ nonA4: [], lineNumbers: true, revisionHeading: false });
    expect(result.findings[0].status).toBe("matched");
  });
});

it("distinguishes abbreviated names from a definite missing author in ARR mode", async () => {
  const check = createReferenceListChecker({
    fetch: async () => Response.json({ message: record }),
    requestIntervalMs: 0,
  });
  const result = await check(
    ["Ada Lovelace et al.", "Lin"].map((authors) => ({
      authors,
      citation,
      title: record.title[0],
    })),
    signal(),
    undefined,
    { arr: true },
  );
  expect(result.findings[0]).toMatchObject({ status: "review", author_list_unverified: true });
  expect(result.findings[1].status).toBe("review");
  expect(result.findings[1].author_list_unverified).toBeUndefined();
});
