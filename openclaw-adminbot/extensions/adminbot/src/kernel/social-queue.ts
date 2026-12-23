import type { AdminBotSocialDraftRecord } from "../contracts/paper-cycle.js";
import type { AdminBotPaperSlotRecord } from "../contracts/paper-slots.js";

// The overview already has these rows in its viewer-scoped sweep. Keep draft bodies,
// consent comments and private URLs out of the summary.
export function socialQueueSummary(
  slots: AdminBotPaperSlotRecord[],
  drafts: AdminBotSocialDraftRecord[],
) {
  const final = slots.find((s) => s.slot === "social_final" && s.status === "provided");
  return drafts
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
}
