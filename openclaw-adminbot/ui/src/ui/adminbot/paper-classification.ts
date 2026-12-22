// Read legacy combined decisions without discarding the original stored answer.
import { venueHasPublicationTrack } from "../../../../extensions/adminbot/src/workflows/papers/venue-normalize.js";
import type { AdminBotPaperRecord } from "./controllers/admin.ts";

export const PUBLICATION_TRACKS = ["main", "findings"] as const;
export const PRESENTATION_FORMATS = ["poster", "spotlight", "oral", "award"] as const;
/** What a question reads as on a paper it does not apply to. */
export const NOT_APPLICABLE = "Not applicable";
/** Whether Main or Findings is a question for this paper: only at ACL Rolling Review venues. */
export function hasPublicationTrack(paper: AdminBotPaperRecord): boolean {
  return venueHasPublicationTrack(paper.accepted_venue?.trim() || paper.venue);
}
export function publicationTrack(paper: AdminBotPaperRecord): string {
  if (!hasPublicationTrack(paper)) {
    return "";
  }
  return (
    paper.artifacts?.publication_track ??
    (PUBLICATION_TRACKS.some((track) => track === paper.presentation_type)
      ? paper.presentation_type!
      : "")
  );
}
export function presentationFormat(paper: AdminBotPaperRecord): string {
  return PRESENTATION_FORMATS.some((format) => format === paper.presentation_type)
    ? paper.presentation_type!
    : "";
}
