// What a project can be filtered by, read the same way from every shape a project arrives in: the
// admin list's row (GET /lab/projects), the viewer's own summary (GET /my/projects) and the full
// paper record. The two pages share this so "Accepted" means one thing on both.
import type { AdminBotLabProjectPaperLinkKind } from "../../../../../extensions/adminbot/src/workflows/papers/lab-projects.js";
import { normalizeVenue } from "../../../../../extensions/adminbot/src/workflows/papers/venue-normalize.js";
import { paperSteps, stepLabels } from "../data/paper-steps.ts";
import type { FilterBarField } from "../filter-bar.ts";

export type ProjectOutcome = "writing" | "review" | "accepted" | "rejected";

/** In the order a paper meets them, which is also the order of the quick filters. */
export const PROJECT_OUTCOMES: readonly { value: ProjectOutcome; label: string }[] = [
  { value: "writing", label: "Not submitted" },
  { value: "review", label: "Under review" },
  { value: "accepted", label: "Accepted" },
  { value: "rejected", label: "Not accepted" },
];

/** The fields the three shapes share, plus the ones only some of them carry. */
export type FacetSource = {
  current_step: string;
  venue?: string;
  venue_decision?: string;
  accepted_venue?: string;
  accepted_year?: number;
  venue_targets?: readonly { label: string; confidence: number }[];
  todos?: readonly { id: string }[];
  topic?: string;
  /** Names, as strings on a record and on the admin row alike. */
  authors?: readonly string[];
  members?: readonly { name: string }[];
  status?: string;
  links?: { primary: { kind: string } | null; slides: unknown; poster: unknown };
};

export type ProjectFilters = Partial<Record<ProjectFilterName, string>>;
export type ProjectFilterName =
  | "outcome"
  | "conference"
  | "year"
  | "step"
  | "person"
  | "topic"
  | "missing";

const SUBMISSION = paperSteps.indexOf("submission");

export function outcomeOf(project: FacetSource): ProjectOutcome {
  if (project.venue_decision === "accept") {
    return "accepted";
  }
  if (project.venue_decision === "reject") {
    return "rejected";
  }
  // The service adds the "Venue decision" to-do once the submission is in and no answer is back.
  const waiting = project.todos?.some((todo) => todo.id === "venue_decision") ?? false;
  return waiting || (paperSteps as readonly string[]).indexOf(project.current_step) > SUBMISSION
    ? "review"
    : "writing";
}

/** The one venue to name: where it was accepted, else where it is aimed, else its likeliest target. */
export function venueNameOf(project: FacetSource): string {
  const likeliest = project.venue_targets?.toSorted((a, b) => b.confidence - a.confidence)[0];
  const raw = project.accepted_venue?.trim() || project.venue?.trim() || likeliest?.label || "";
  // Accepted rows can carry a whole sentence, "ARR Acceptance; to be committed to EMNLP".
  return /committed to\s+(.+)$/iu.exec(raw)?.[1]?.trim() || raw;
}

function venueOf(project: FacetSource) {
  return normalizeVenue(venueNameOf(project), project.accepted_year);
}

/** "EMNLP 2026", with the track kept when it is not the main one. "" when no venue is set. */
export function venueLabelOf(project: FacetSource): string {
  const venue = venueOf(project);
  if (!venue) {
    return "";
  }
  const track = venue.track === "findings" ? " Findings" : venue.track === "demo" ? " Demo" : "";
  return `${venue.family}${track} ${venue.year}`.trim();
}

function peopleOf(project: FacetSource): string[] {
  const names = project.members?.length
    ? project.members.map((member) => member.name)
    : (project.authors ?? []);
  // "Ada Example*" marks a co-first author; it is the same person in the list of names.
  return names.map((name) => name.replace(/[*†‡]+$/u, "").trim()).filter(Boolean);
}

/** What is not filed yet, for the shapes that say. A slide deck is only owed once it is accepted. */
/** What fills the primary link when there is no paper to open: nothing, the code, or a notes doc. */
const NOT_A_PAPER = new Set(["", "github", "project_doc"]);

export function missingOf(project: FacetSource): string[] {
  if (!project.links) {
    return [];
  }
  const accepted = outcomeOf(project) === "accepted";
  return [
    ...(NOT_A_PAPER.has(project.links.primary?.kind ?? "") ? ["paper link"] : []),
    ...(venueNameOf(project) ? [] : ["conference"]),
    ...(accepted && !project.links.slides ? ["slides"] : []),
    ...(accepted && !project.links.poster ? ["poster"] : []),
  ];
}

const READ: Record<ProjectFilterName, (project: FacetSource) => readonly string[]> = {
  outcome: (project) => [outcomeOf(project)],
  conference: (project) => [venueOf(project)?.family ?? ""],
  year: (project) => [venueOf(project)?.year ?? ""],
  step: (project) => [project.current_step],
  person: peopleOf,
  topic: (project) => [project.topic?.trim() ?? ""],
  missing: missingOf,
};

const FIELD_LABELS: Record<Exclude<ProjectFilterName, "outcome">, string> = {
  conference: "Conference",
  year: "Year",
  step: "Step",
  person: "Person",
  topic: "Topic",
  missing: "Missing",
};
const FIELD_ORDER = Object.keys(FIELD_LABELS) as (keyof typeof FIELD_LABELS)[];

const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** Whether a project passes every filter that is set. No filters passes everything. */
export function matchesProjectFilters(project: FacetSource, filters: ProjectFilters): boolean {
  return (Object.entries(filters) as [ProjectFilterName, string][]).every(
    ([name, wanted]) => !wanted || READ[name](project).some((value) => same(value, wanted)),
  );
}

export function hasProjectFilters(filters: ProjectFilters): boolean {
  return Object.values(filters).some(Boolean);
}

/** How many projects have each outcome, for the numbers on the quick filters. */
export function countOutcomes(projects: readonly FacetSource[]): Record<ProjectOutcome, number> {
  const counts = { writing: 0, review: 0, accepted: 0, rejected: 0 };
  for (const project of projects) {
    counts[outcomeOf(project)] += 1;
  }
  return counts;
}

/**
 * The Filters panel's fields, offering only values some project has. A field with one value or none
 * cannot narrow anything, so it is left out unless it is the one already set.
 */
export function projectFilterFields(
  projects: readonly FacetSource[],
  filters: ProjectFilters,
): FilterBarField[] {
  return FIELD_ORDER.flatMap((name) => {
    const values = new Map<string, string>();
    for (const project of projects) {
      for (const value of READ[name](project)) {
        const key = value.toLocaleLowerCase();
        if (value && !values.has(key)) {
          values.set(key, value);
        }
      }
    }
    const chosen = filters[name];
    if (values.size < 2 && !chosen) {
      return [];
    }
    const sorted = [...values.values()].toSorted((a, b) =>
      name === "step"
        ? (paperSteps as readonly string[]).indexOf(a) -
          (paperSteps as readonly string[]).indexOf(b)
        : name === "year"
          ? b.localeCompare(a)
          : a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
    return [
      {
        name,
        label: FIELD_LABELS[name],
        options: sorted.map((value) => ({
          value,
          label:
            name === "step"
              ? ((stepLabels as Record<string, string>)[value] ?? value)
              : name === "missing"
                ? value[0]!.toUpperCase() + value.slice(1)
                : value,
        })),
        value: chosen,
      },
    ];
  });
}

/** The panel's fields as filters, keeping the outcome, which is picked outside the panel. */
export function readProjectFilters(form: HTMLFormElement, current: ProjectFilters): ProjectFilters {
  const data = new FormData(form);
  const next: ProjectFilters = current.outcome ? { outcome: current.outcome } : {};
  for (const name of FIELD_ORDER) {
    const value = data.get(name);
    if (typeof value === "string" && value) {
      next[name] = value;
    }
  }
  return next;
}

/** What each kind of paper link is called, on the lists and on the project page. */
export const PAPER_LINK_LABEL: Record<AdminBotLabProjectPaperLinkKind, string> = {
  arxiv: "Paper (arXiv)",
  pdf: "Paper (PDF)",
  submission: "Submission",
  overleaf_view: "Draft (Overleaf)",
  github: "GitHub repo",
  project_doc: "Weekly-update doc",
};
