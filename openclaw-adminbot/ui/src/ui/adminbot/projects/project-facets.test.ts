import { describe, expect, it } from "vitest";
import { venueHasFindings } from "../paper-classification.ts";
import {
  matchesProjectFilters,
  missingOf,
  outcomeOf,
  projectFilterFields,
  venueLabelOf,
  type FacetSource,
} from "./project-facets.ts";

const project = (over: Partial<FacetSource> = {}): FacetSource => ({
  current_step: "overleaf_writing",
  ...over,
});

describe("project facets", () => {
  it("reads the outcome from the decision first, then from how far the paper got", () => {
    expect(outcomeOf(project())).toBe("writing");
    expect(outcomeOf(project({ todos: [{ id: "venue_decision" }] }))).toBe("review");
    expect(outcomeOf(project({ current_step: "arxiv_polish" }))).toBe("review");
    expect(outcomeOf(project({ venue_decision: "accept" }))).toBe("accepted");
    expect(outcomeOf(project({ venue_decision: "reject", current_step: "social_posts" }))).toBe(
      "rejected",
    );
  });

  it("names the venue that accepted it over the one it was aimed at", () => {
    expect(
      venueLabelOf(project({ venue: "ICLR 2027", accepted_venue: "ICML", accepted_year: 2027 })),
    ).toBe("ICML 2027");
    expect(venueLabelOf(project({ accepted_venue: "ARR; to be committed to EMNLP 2026" }))).toBe(
      "EMNLP 2026",
    );
    expect(venueLabelOf(project())).toBe("");
  });

  it("needs every filter to match, whatever the letter case", () => {
    const row = project({ venue: "ICLR 2027", authors: ["Ada Synthetic*"] });
    expect(matchesProjectFilters(row, {})).toBe(true);
    expect(matchesProjectFilters(row, { conference: "iclr", person: "Ada Synthetic" })).toBe(true);
    expect(matchesProjectFilters(row, { conference: "ICLR", year: "2026" })).toBe(false);
  });

  it("offers only fields that can narrow the list, and keeps one already set", () => {
    const rows = [project({ venue: "ICLR 2027" }), project({ venue: "ICML 2027" })];
    expect(projectFilterFields(rows, {}).map((field) => field.name)).toEqual(["conference"]);
    expect(projectFilterFields(rows, { year: "2027" }).map((field) => field.name)).toEqual([
      "conference",
      "year",
    ]);
  });

  it("owes slides and a poster only once accepted", () => {
    const links = { primary: null, slides: null, poster: null };
    expect(missingOf(project({ links, venue: "ICLR 2027" }))).toEqual(["paper link"]);
    expect(missingOf(project({ links, venue: "ICLR 2027", venue_decision: "accept" }))).toEqual([
      "paper link",
      "slides",
      "poster",
    ]);
  });

  it("knows which venues have a Findings track", () => {
    expect(["ARR October", "EMNLP 2026", "ACL2027", ""].map(venueHasFindings)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(["NeurIPS 2026", "ICLR", "AAAI"].some(venueHasFindings)).toBe(false);
  });
});
