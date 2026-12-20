import {
  adminBotIsAlumniMember,
  isAdminBotFullMember,
  type AdminBotLabMember,
} from "../../contracts/actions.js";
import {
  isOpenReviewProfileId,
  type OpenReviewAffiliation,
  type OpenReviewAlumniReport,
  type OpenReviewExport,
} from "../../contracts/openreview-alumni.js";
import type {
  CachedOpenReviewPaper,
  OpenReviewAlumniStore,
  OpenReviewScan,
} from "../../persistence/sqlite.openreview-alumni.js";

type RosterEntry = { member: AdminBotLabMember; scan?: OpenReviewScan };

function sortedUnique(values: string[]): string[] {
  return [...new Map(values.map((value) => [value.toLowerCase(), value])).values()].toSorted(
    (a, b) => a.localeCompare(b, "en", { sensitivity: "base" }),
  );
}

function paperUrl(id: string) {
  return "https://openreview.net/forum?id=" + encodeURIComponent(id);
}

function coversYear(entry: OpenReviewAffiliation, year: number) {
  return (
    entry.start_year !== null &&
    entry.start_year <= year &&
    (entry.end_year === null || year <= entry.end_year)
  );
}

export function exportOpenReview(
  db: OpenReviewAlumniStore,
  scan: OpenReviewScan,
): OpenReviewExport {
  const ownId = db.profile(scan.profileId)?.id ?? scan.profileId;
  return {
    openreview_id: scan.profileId,
    refreshed_at: scan.refreshedAt ? new Date(scan.refreshedAt).toISOString() : null,
    affiliations: scan.affiliations,
    publications: scan.papers
      .toSorted((a, b) => b.year - a.year || a.title.localeCompare(b.title))
      .map((publication) => ({
        year: publication.year,
        publication_title: publication.title,
        venue: publication.venue ?? null,
        collaborators_affiliations: sortedUnique(
          publication.authorIds.flatMap((id) => {
            const profile = db.profile(id);
            return !profile || profile.id === ownId
              ? []
              : profile.history
                  .filter((entry) => coversYear(entry, publication.year))
                  .map((entry) => entry.affiliation);
          }),
        ),
        url: paperUrl(publication.id),
      })),
  };
}

function escapeMarkdown(value: string): string {
  return value
    .replace(/\s+/gu, " ")
    .replace(/[\\\x60*_{}[\]<>#|]/gu, "\\$&")
    .trim();
}

function label(member: AdminBotLabMember): string {
  return member.name?.trim() || member.id;
}

function terms({ member, scan }: RosterEntry): Map<string, string> {
  const topics = [
    ...(member.research_topics ?? []),
    ...(scan?.papers ?? []).flatMap((paper) => paper.keywords),
  ];
  return new Map(
    topics
      .map((topic) => topic.trim())
      .filter(Boolean)
      .map((topic) => [topic.toLowerCase(), topic]),
  );
}

function chatGroups(roster: RosterEntry[]): OpenReviewAlumniReport["groups"] {
  const alumni = roster.filter(({ member }) => adminBotIsAlumniMember(member));
  const current = roster
    .filter(
      ({ member }) =>
        !adminBotIsAlumniMember(member) &&
        (member.status === "active" ||
          member.status === "part_time" ||
          (!member.status && isAdminBotFullMember(member))),
    )
    .map((entry) => ({ member: entry.member, topics: terms(entry) }));
  const assigned = new Set<string>();
  return alumni.flatMap((entry) => {
    const topics = terms(entry);
    const selected = current
      .filter(({ member }) => !assigned.has(member.id))
      .map(({ member, topics: currentTopics }) => ({
        member,
        overlap: [...topics].filter(([key]) => currentTopics.has(key)).map(([, topic]) => topic),
      }))
      .filter(({ overlap }) => overlap.length > 0)
      .toSorted(
        (a, b) =>
          b.overlap.length - a.overlap.length || label(a.member).localeCompare(label(b.member)),
      )
      .slice(0, 2);
    if (!selected.length) {
      return [];
    }
    for (const { member } of selected) {
      assigned.add(member.id);
    }
    return [
      {
        alumnus: label(entry.member),
        members: selected.map(({ member }) => label(member)),
        shared_topics: sortedUnique(selected.flatMap(({ overlap }) => overlap)),
      },
    ];
  });
}

export function buildOpenReviewAlumniReport(
  roster: RosterEntry[],
  since: number,
): OpenReviewAlumniReport {
  const date = new Date(since).toISOString().slice(0, 10);
  const papers = new Map<string, { paper: CachedOpenReviewPaper; names: string[] }>();
  const moves: string[] = [];
  for (const { member, scan } of roster) {
    if (!scan?.refreshedAt) {
      continue;
    }
    const name = label(member);
    for (const paper of scan.papers) {
      if (paper.acceptedAt >= since) {
        const section = papers.get(paper.id) ?? { paper, names: [] };
        section.names.push(name);
        papers.set(paper.id, section);
      }
    }
    const updated = new Set(
      (scan.affiliationUpdates ?? [])
        .filter(({ at }) => at >= since)
        .map(({ entry }) => JSON.stringify(entry)),
    );
    for (const entry of scan.affiliations) {
      if (
        !updated.has(JSON.stringify(entry)) &&
        !(entry.start_month && entry.start_month >= date.slice(0, 7))
      ) {
        continue;
      }
      const start = entry.start_month ?? entry.start_year;
      moves.push(
        "- " +
          escapeMarkdown(name) +
          " lists " +
          escapeMarkdown([entry.position, entry.affiliation].filter(Boolean).join(" at ")) +
          (start ? " (started " + start + ")" : "") +
          " in their OpenReview profile.",
      );
    }
  }
  const publications = [...papers.values()]
    .toSorted((a, b) => b.paper.acceptedAt - a.paper.acceptedAt)
    .map(
      ({ paper, names }) =>
        "- " +
        escapeMarkdown(sortedUnique(names).join(", ")) +
        " — [" +
        escapeMarkdown(paper.title) +
        "](" +
        paperUrl(paper.id) +
        ") (" +
        paper.year +
        (paper.venue ? " · " + escapeMarkdown(paper.venue) : "") +
        ")",
    );
  const withData = roster.filter(({ scan }) => scan?.refreshedAt).length;
  const withId = roster.filter(({ member }) =>
    isOpenReviewProfileId(member.openreview_id?.trim()),
  ).length;
  return {
    since: date,
    members_with_data: withData,
    members_with_openreview_id: withId,
    groups: chatGroups(roster),
    newsletter: [
      "# Jinesis member achievements",
      "",
      "Draft for review · Updates since " +
        date +
        " · OpenReview coverage " +
        withData +
        " of " +
        withId +
        " linked members",
      "",
      "## Accepted publications",
      "",
      ...(publications.length
        ? publications
        : ["No recent accepted publications in the OpenReview cache."]),
      "",
      "## Profile affiliation updates",
      "",
      ...(moves.length ? moves : ["No recent affiliation updates in the OpenReview cache."]),
      "",
    ].join("\n"),
  };
}
