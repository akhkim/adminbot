import { ApiError } from "./client.mjs";

function handle(value) {
  if (typeof value !== "string") return null;
  const match = value
    .trim()
    .match(/^(?:https?:\/\/(?:www\.)?(?:x|twitter)\.com\/|@)?([A-Za-z0-9_]{1,15})\/?$/i);
  return match ? "@" + match[1] : null;
}

function credits(paper) {
  const links = paper.author_links ?? [];
  const names = paper.authors ?? [];
  return names.map((name, i) => {
    // Never attach a handle to the wrong person when links are sparse or reordered.
    const link =
      names.indexOf(name) === names.lastIndexOf(name) &&
      links.filter((item) => item.name === name).length === 1
        ? links.find((item) => item.name === name)
        : null;
    return {
      position: i + 1,
      name: typeof name === "string" && !name.includes("@") ? name.trim() || null : null,
      linked_member: Boolean(link?.member_id),
      paper_x_handle: handle(link?.twitter),
    };
  });
}

export function paperView(view, result) {
  if (view === "authors" && result?.paper?.id && Array.isArray(result.drafts)) {
    const { paper, drafts, missing_acceptance_details } = result;
    return {
      id: paper.id,
      title: paper.title,
      credits: credits(paper),
      decision: paper.venue_decision ?? null,
      accepted_venue: paper.accepted_venue ?? null,
      accepted_year: paper.accepted_year ?? null,
      presentation_type: paper.presentation_type ?? null,
      missing_acceptance_details: missing_acceptance_details ?? null,
      social_drafts: drafts
        .filter((d) => d.status !== "superseded")
        .map((d) => ({
          platform: d.platform,
          stage: d.x_thread?.stage ?? null,
          status: d.status,
        })),
    };
  }
  if (view === "follow-ups" && Array.isArray(result?.papers) && Array.isArray(result.drafts)) {
    if (!result.venue && Array.isArray(result.venues)) {
      return {
        venues: result.venues.map(({ label, accepted, pending }) => ({ label, accepted, pending })),
      };
    }
    return {
      venue: result.venue,
      paper_count: result.paper_count,
      acceptance_sheet_configured: result.acceptance_sheet_configured,
      papers: result.papers.map(({ id, title, summary }) => ({
        id,
        title,
        has_summary: Boolean(summary?.trim()),
      })),
      outreach: result.drafts.map(({ label, stage, channel, paper_ids, sendable, needs_edit }) => ({
        label,
        stage,
        channel,
        paper_ids,
        sendable,
        needs_edit,
      })),
    };
  }
  throw new ApiError("INVALID_RESPONSE", "Expected a paper or conference response from AdminBot.");
}
