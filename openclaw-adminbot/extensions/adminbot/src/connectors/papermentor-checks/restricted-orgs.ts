import type { LabCheckFinding } from "./lab-check-types.js";
// Co-author affiliations and funders checked against the lab's restricted-organization list:
// Canada's STRAC Named Research Organizations (block), the German Russia freeze (block), and
// Chinese companies and funders on US lists or under the PI's own funding rule (review). The list
// and its sources are in restricted-orgs.json.
//
// Only the front matter (author block, \thanks) and the acknowledgments are read: an organization
// named in the related work or the references says nothing about who wrote or paid for the paper.
// Only affiliation text is read, never author names. A hit asks for sign-off, not for a change to
// the author list -- the list names institutions, and an author may have left one.
import list from "./restricted-orgs.json" with { type: "json" };
import { plainText, type PaperSource } from "./tex-source.js";

/** How strictly a row's names match, read from its `match_note`. */
export type RestrictedOrgMatch = {
  /** "exact match only": "Tianjin University" never matches "Tianjin University of Technology". */
  exact: boolean;
  /** Words one of which must be near the match ("only with China/PLA context"). */
  context?: string[];
  /** The names the context rule covers; undefined means all of the row's names. */
  contextNames?: string[];
};

export type RestrictedOrg = {
  name: string;
  aliases: string[];
  country: string;
  kind: string;
  severity: "block" | "review";
  rule: string;
  source_url: string;
  source_date?: string;
  note?: string;
  match_note?: string;
  match: RestrictedOrgMatch;
};

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** The list's rows. Accepts a bare array or `{ organizations: [...] }`; drops rows with no name. */
export function parseRestrictedOrgs(data: unknown): RestrictedOrg[] {
  const rows = Array.isArray(data)
    ? data
    : Array.isArray((data as { organizations?: unknown })?.organizations)
      ? (data as { organizations: unknown[] }).organizations
      : [];
  return rows.flatMap((row): RestrictedOrg[] => {
    const value = (row ?? {}) as Record<string, unknown>;
    const name = text(value.name);
    if (!name) {
      return [];
    }
    const matchNote = text(value.match_note);
    const note = text(value.note);
    const sourceDate = text(value.source_date);
    return [
      {
        name,
        aliases: Array.isArray(value.aliases)
          ? value.aliases.flatMap((alias) => text(alias) ?? [])
          : [],
        country: text(value.country) ?? "",
        kind: text(value.kind) ?? "",
        // Anything but an explicit "review" blocks: a typo must not quietly weaken a row.
        severity: value.severity === "review" ? "review" : "block",
        rule: text(value.rule) ?? "",
        source_url: text(value.source_url) ?? "",
        ...(sourceDate ? { source_date: sourceDate } : {}),
        ...(note ? { note } : {}),
        ...(matchNote ? { match_note: matchNote } : {}),
        match: parseMatchNote(matchNote),
      },
    ];
  });
}

/**
 * The list's `match_note` sentences, read into rules. Two shapes are understood:
 * "exact match only: ..." and "[alias 'X'/'Y'] [must] only [match] with A/B context" or
 * "... only match when country is A". Any other note ("do not confuse with ...") adds nothing:
 * every name already matches only as whole words.
 */
export function parseMatchNote(note: string | undefined): RestrictedOrgMatch {
  if (!note) {
    return { exact: false };
  }
  const exact = /\bexact match only\b/iu.test(note);
  const context = /\bonly\s+(?:match\s+)?(?:with|when country is)\s+([A-Za-z][A-Za-z/]*)/iu.exec(
    note,
  );
  if (!context) {
    return { exact };
  }
  const named = /\balias(?:es)?\s+((?:'[^']+'\s*\/?\s*)+)/iu.exec(note.slice(0, context.index));
  const contextNames = named ? [...named[1]!.matchAll(/'([^']+)'/gu)].map((m) => m[1]!) : undefined;
  return {
    exact,
    context: context[1]!.split("/").filter(Boolean),
    ...(contextNames?.length ? { contextNames } : {}),
  };
}

export const RESTRICTED_ORGS: readonly RestrictedOrg[] = parseRestrictedOrgs(list);

/** Words that place an affiliation in a country (or under a body) a context rule names. */
const CONTEXT_WORDS: Record<string, string[]> = {
  china: [
    "China",
    "Chinese",
    "PRC",
    "P.R.C",
    "Beijing",
    "Shanghai",
    "Shenzhen",
    "Hangzhou",
    "Nanjing",
    "Wuhan",
    "Changsha",
    "Chengdu",
    "Harbin",
    "Xi'an",
    "Tianjin",
    "Guangzhou",
    "Zhengzhou",
    "Hefei",
  ],
  pla: ["PLA", "People's Liberation Army"],
  cas: ["CAS", "Chinese Academy of Sciences"],
  iran: ["Iran", "Iranian", "Tehran", "Isfahan", "Shiraz", "Tabriz", "Mashhad"],
  russia: ["Russia", "Russian", "Moscow", "Saint Petersburg", "St. Petersburg", "Novosibirsk"],
};

/** Countries to flag for review even when no listed organization matches (the list is not exhaustive). */
const REVIEW_COUNTRIES: Array<{ country: string; words: string[] }> = [
  { country: "China", words: ["China", "P.R.C", "PRC"] },
  { country: "Iran", words: ["Iran"] },
  { country: "Russia", words: ["Russia", "Russian Federation"] },
  { country: "Belarus", words: ["Belarus"] },
  { country: "North Korea", words: ["North Korea", "DPRK"] },
];

/** How far either side of a match its context may be: about one affiliation line. */
const CONTEXT_WINDOW = 200;

export function checkRestrictedOrgs(
  paper: PaperSource,
  orgs: readonly RestrictedOrg[] = RESTRICTED_ORGS,
): LabCheckFinding[] {
  const places = [
    { where: "author affiliations", text: plainText(paper.frontMatter) },
    { where: "acknowledgments", text: plainText(paper.acknowledgments ?? "") },
  ];
  const findings: LabCheckFinding[] = [];
  const flaggedCountries = new Set<string>();
  for (const org of orgs) {
    for (const { where, text: haystack } of places) {
      const matched = [org.name, ...org.aliases].find((name) => matches(org, name, haystack));
      if (!matched) {
        continue;
      }
      flaggedCountries.add(org.country);
      const block = org.severity === "block";
      findings.push({
        id: `restricted.${slug(org.name)}`,
        severity: block ? "fail" : "suggestion",
        title: block
          ? `Restricted organization in ${where}: ${org.name}`
          : `Review ${org.name} in ${where}`,
        detail: [
          `"${matched}" appears in the ${where}${org.country ? ` (${org.country})` : ""}.`,
          org.rule ? `Rule: ${org.rule.replace(/\.$/u, "")}.` : "",
          org.note ?? "",
          block
            ? "Get Zhijing's sign-off before this paper goes out or is listed on a grant; if the author has left this organization, say so."
            : "Get PI and research-security sign-off (researchsecurity@utoronto.ca) before this paper goes out.",
          "This is not a request to remove anyone from the paper.",
          org.source_url
            ? `Source: ${org.source_url}${org.source_date ? ` (${org.source_date})` : ""}`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      });
      break;
    }
  }
  const affiliations = places[0]!.text;
  const unlisted = REVIEW_COUNTRIES.filter(
    ({ country, words }) =>
      !flaggedCountries.has(country) &&
      words.some((word) => wordPattern(word, true).test(affiliations)),
  ).map(({ country }) => country);
  if (unlisted.length) {
    findings.push({
      id: "restricted.country_review",
      severity: "suggestion",
      title: `Affiliation in ${unlisted.join(", ")}`,
      detail: `An author affiliation is in ${unlisted.join(", ")}, though not at an organization on the lab's list (the Canadian list is not exhaustive). If the work is paid for by a Canadian federal or Ontario grant, or done at MPI-IS, get PI and research-security sign-off. This is not a request to remove anyone from the paper.`,
    });
  }
  return findings;
}

/**
 * Whether one of a row's names appears in the text under the row's rules. Every name matches
 * only as whole words. An all-caps acronym alias ("HIT", "MSU", "AMS") matches only as that
 * exact capitalised word, and only beside the row's country -- "MSU" alone is as likely Michigan
 * State. "exact match only" rows also refuse a longer name ("... University of Technology"), and
 * rows with a context rule need one of its words within about a line of the match.
 */
function matches(org: RestrictedOrg, name: string, haystack: string): boolean {
  const acronym = name !== org.name && /^[A-Z0-9][A-Z0-9./&-]{1,5}$/u.test(name);
  const contextRule =
    org.match.context && (!org.match.contextNames || org.match.contextNames.includes(name))
      ? org.match.context
      : acronym && org.country
        ? [org.country]
        : undefined;
  const pattern = new RegExp(wordPattern(name, acronym).source, acronym ? "gu" : "giu");
  for (const hit of haystack.matchAll(pattern)) {
    const start = hit.index;
    const end = start + hit[0].length;
    if (org.match.exact && /^\s+(?:of|for|at)\b/iu.test(haystack.slice(end))) {
      continue;
    }
    if (contextRule) {
      const window = haystack.slice(Math.max(0, start - CONTEXT_WINDOW), end + CONTEXT_WINDOW);
      const words = contextRule.flatMap((term) => CONTEXT_WORDS[term.toLowerCase()] ?? [term]);
      if (!words.some((word) => wordPattern(word, /^[A-Z.]+$/u.test(word)).test(window))) {
        continue;
      }
    }
    return true;
  }
  return false;
}

/** A name as whole words; case-insensitive unless `caseSensitive`. */
function wordPattern(name: string, caseSensitive: boolean): RegExp {
  const escaped = name
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    .replace(/\s+/gu, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, caseSensitive ? "u" : "iu");
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_|_$/gu, "");
}
