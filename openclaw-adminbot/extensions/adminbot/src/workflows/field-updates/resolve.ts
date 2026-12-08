// Finds the one member or paper a sentence is about, or says it cannot.
//
// Never a best guess: a field update applied to the wrong Vincent is worse than asking which one.
// A unique match resolves; several return candidates for the admin to pick (by id, which the plan
// route then accepts); none returns nothing.
import type { AdminBotLabMember, AdminBotPaperRecord } from "../../contracts/actions.js";
import { normalizePersonName } from "../../contracts/person-names.js";

export type SubjectCandidate = { id: string; label: string };

export type Resolution<T> =
  | { kind: "one"; record: T }
  | { kind: "many"; candidates: SubjectCandidate[] }
  | { kind: "none" };

function tokens(value: string): string[] {
  return normalizePersonName(value).split(" ").filter(Boolean);
}

/** Exact full name first; then every word of the query starting a word of the name. */
export function resolveMember(
  members: readonly AdminBotLabMember[],
  query: string,
): Resolution<AdminBotLabMember> {
  const wanted = normalizePersonName(query);
  if (!wanted) {
    return { kind: "none" };
  }
  const names = (member: AdminBotLabMember) =>
    [member.name, member.preferred_name].filter((name): name is string => Boolean(name));
  const exact = members.filter(
    (member) =>
      member.id === query.trim() ||
      names(member).some((name) => normalizePersonName(name) === wanted),
  );
  const matches =
    exact.length > 0
      ? exact
      : members.filter((member) =>
          names(member).some((name) => {
            const have = tokens(name);
            return tokens(query).every((word) => have.some((part) => part.startsWith(word)));
          }),
        );
  return pick(matches, (member) => ({ id: member.id, label: member.name }));
}

/** By id, short name or title: exact first, then a title containing every query word. */
export function resolvePaper(
  papers: readonly AdminBotPaperRecord[],
  query: string,
): Resolution<AdminBotPaperRecord> {
  const wanted = query.trim().toLowerCase();
  if (!wanted) {
    return { kind: "none" };
  }
  const exact = papers.filter(
    (paper) =>
      paper.id === query.trim() ||
      paper.alias?.trim().toLowerCase() === wanted ||
      paper.title.trim().toLowerCase() === wanted,
  );
  const words = wanted.split(/\s+/u).filter((word) => word.length > 2);
  const matches =
    exact.length > 0 || words.length === 0
      ? exact
      : papers.filter((paper) => {
          const haystack = `${paper.title} ${paper.alias ?? ""}`.toLowerCase();
          return words.every((word) => haystack.includes(word));
        });
  return pick(matches, (paper) => ({ id: paper.id, label: paper.alias || paper.title }));
}

function pick<T>(matches: T[], label: (record: T) => SubjectCandidate): Resolution<T> {
  if (matches.length === 1 && matches[0]) {
    return { kind: "one", record: matches[0] };
  }
  if (matches.length === 0) {
    return { kind: "none" };
  }
  return { kind: "many", candidates: matches.slice(0, 8).map(label) };
}
