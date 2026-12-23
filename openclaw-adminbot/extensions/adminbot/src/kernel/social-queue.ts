import type { AdminBotSocialDraftRecord } from "../contracts/paper-cycle.js";
import type { AdminBotPaperSlotRecord } from "../contracts/paper-slots.js";

// The overview already has these rows in its viewer-scoped sweep. Keep draft bodies,
// consent comments and private URLs out of the summary.
export function socialQueueSummary(
  slots: AdminBotPaperSlotRecord[],
  drafts: AdminBotSocialDraftRecord[],
  links?: { twitter_draft_url?: string; linkedin_draft_url?: string },
) {
  const final = slots.find((s) => s.slot === "social_final" && s.status === "provided");
  const tasks: { platform: "x" | "linkedin"; stage: string | undefined; status: string }[] = drafts
    .filter((d) => d.status !== "superseded")
    .flatMap((d) => {
      const post = slots.find((s) => s.slot === d.platform + "_post");
      if (post?.status === "waived") {
        return [];
      }
      // One post slot can predate a later acceptance or conference thread.
      const afterDraft = (date?: string) =>
        Boolean(date) && Date.parse(date) >= Date.parse(d.generated_at);
      if (post?.status === "provided" && afterDraft(post.provided_at)) {
        return [];
      }
      const status =
        d.status === "approved" && afterDraft(final?.provided_at) ? "finalized" : d.status;
      return [{ platform: d.platform, stage: d.x_thread?.stage, status }];
    });

  for (const platform of ["x", "linkedin"] as const) {
    const value = platform === "x" ? links?.twitter_draft_url : links?.linkedin_draft_url;
    if (typeof value !== "string" || !URL.canParse(value)) {
      continue;
    }
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) {
      tasks.push({ platform, stage: undefined, status: "proofread" });
    }
  }
  return tasks;
}
