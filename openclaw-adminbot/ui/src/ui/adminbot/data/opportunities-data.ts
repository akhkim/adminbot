// Opportunities the lab wants members to hear about: PhD programs, internships, grants and
// awards, and Rising Stars workshops.
//
// The PhD programs live in their own file (opportunities-phd-programs.ts) because there are over a
// hundred of them; they join the list at the bottom of this file.
//
// Hand-maintained, unlike `deadlines-data.ts` which is generated from deadlines.json. These are
// annual programs whose dates are announced by the host institution rather than scraped, so an
// admin edits this file and the Opportunities tab picks it up on the next UI build.
//
// `deadline_aoe` is empty when the cycle's date has not been announced. The view renders those as
// "Deadline TBA" and sorts them after everything dated -- an unannounced deadline must never
// render as if it were a real one, because members plan around this tab.

import { PHD_PROGRAMS } from "./opportunities-phd-programs.ts";

export const OPPORTUNITY_CATEGORIES = [
  "phd",
  "internship",
  "grants_awards",
  "rising_stars",
  "faculty",
] as const;

export type OpportunityCategory = (typeof OPPORTUNITY_CATEGORIES)[number];

export const OPPORTUNITY_CATEGORY_LABELS: Record<OpportunityCategory, string> = {
  phd: "PhD",
  internship: "Internships",
  grants_awards: "Grants & Awards",
  rising_stars: "Rising Stars",
  faculty: "Faculty Job Market",
};

export const OPPORTUNITY_STATUSES = ["pending", "approved", "rejected"] as const;

export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

export type Opportunity = {
  id: string;
  name: string;
  category: OpportunityCategory;
  // Host institution, funder, or organising body.
  org?: string;
  // AoE wall clock, "YYYY-MM-DD HH:MM:SS". Empty means the date is not yet announced.
  deadline_aoe: string;
  link?: string;
  // Who the program is for, in the program's own framing. Shown verbatim so members can judge
  // their own eligibility rather than having the lab decide it for them.
  eligibility?: string;
  note?: string;
  // Free-text application window, e.g. "Sep 1 – Oct 15, 2026".
  application_window?: string;
};

/**
 * An entry a member suggested, as the service returns it.
 *
 * The bundled list above is lab-vetted and ships with the build; these arrive at runtime and carry
 * the review state that decides who may see them. `status` is present here and absent on a bundled
 * `Opportunity`, which is what the board keys "can this be edited" off -- a bundled row has no
 * server-side identity to edit.
 */
/**
 * What the refresh sweep read off the entry's own page, waiting on a human. Sent only to a
 * signed-in viewer; when the sweep looked is not sent at all.
 */
export type OpportunityDeadlineProposal = {
  deadline_aoe: string;
  source_url: string;
  evidence: string;
};

/** Where a sweep found an entry, when a sweep found it rather than a member submitting it. */
export type OpportunityDiscovery = {
  source_url: string;
  evidence: string;
};

/**
 * A board row. The review trail (who decided and when, the submitter's id, write stamps) stays
 * on the service; the row shows the submitter's name only.
 */
export type AdminBotOpportunityView = Opportunity & {
  status: OpportunityStatus;
  proposed_deadline?: OpportunityDeadlineProposal;
  discovered?: OpportunityDiscovery;
  submitted_by_name?: string;
};

/** What the add/edit form sends. The service re-validates all of it. */
export type AdminBotOpportunityDraft = {
  name: string;
  category: OpportunityCategory;
  org?: string;
  deadline_aoe?: string;
  link?: string;
  eligibility?: string;
  note?: string;
  application_window?: string;
};

export function isContributedOpportunity(
  entry: Opportunity | AdminBotOpportunityView,
): entry is AdminBotOpportunityView {
  return "status" in entry;
}

export const OPPORTUNITIES: Opportunity[] = [
  // --- Rising Stars ---------------------------------------------------------------------
  // These workshops rotate host institution each year, so the URL and the deadline change
  // annually. Checked against each host's page on 2026-12-14: EECS carries its 2026-27 date, and ML
  // and Data Science stay "TBA" with their last call linked until the next host announces one.
  {
    id: "rising_stars_eecs",
    name: "Rising Stars in EECS",
    category: "rising_stars",
    org: "University of Washington (2026-27 host; rotates yearly)",
    deadline_aoe: "2026-11-03 10:59:00",
    link: "https://risingstars.cs.washington.edu/",
    application_window:
      "2026-27 edition at UW Seattle, Jan 12-13, 2027 · Applications closed Nov 3, 2026",
    eligibility:
      "Women and gender minorities in electrical engineering and computer science who are " +
      "interested in academic careers; typically senior PhD students and postdocs.",
    note: "Host institution and application window change each year.",
  },
  {
    id: "rising_stars_ml",
    name: "Rising Stars in Machine Learning",
    category: "rising_stars",
    org: "UMD Center for Machine Learning (2024 host; rotates)",
    deadline_aoe: "",
    link: "https://ml.umd.edu/rising-stars-call",
    application_window:
      "Last held 2024 (applications closed Oct 30, 2024) · No newer call announced",
    eligibility:
      "Women and underrepresented groups in machine learning, at the senior PhD or postdoc " +
      "stage, considering faculty positions.",
    note: "Host institution and application window change each year.",
  },
  {
    id: "rising_stars_data_science",
    name: "Rising Stars in Data Science",
    category: "rising_stars",
    org: "UChicago Data Science Institute (2026 host)",
    deadline_aoe: "",
    link: "https://datascience.uchicago.edu/research/postdoctoral-programs/rising-stars",
    application_window: "2026 applications closed Aug 3, 2026 · 2027 call not yet announced",
    eligibility:
      "Women and researchers from underrepresented groups working in data science who are " +
      "approaching the academic job market.",
    note: "Host institution and application window change each year.",
  },
  ...PHD_PROGRAMS,
];
