import { html, nothing } from "lit";
import type { PaperSlotOverviewRow } from "../api/paper-admin.ts";
import type { AdminBotPaperRecord, AdminBotLabMember } from "../controllers/admin.ts";
import { projectPath } from "./model.ts";
import type { PaperWorkspaceProps } from "./workspace.ts";

const platforms = [
  { name: "X", key: "twitter_draft_url", field: "twitterDraftUrl", id: "x" },
  { name: "LinkedIn", key: "linkedin_draft_url", field: "linkedinDraftUrl", id: "linkedin" },
] as const;

function reviewUrl(value?: string) {
  if (!value || !URL.canParse(value)) {
    return;
  }
  const url = new URL(value);
  if (url.protocol === "https:" && !url.username && !url.password) {
    return url.href;
  }
}

export function renderReviewLinks(paper: AdminBotPaperRecord, props: PaperWorkspaceProps) {
  return html`<section class="project__panel">
    <h3>Submit for proofreading</h3>
    ${platforms.map(({ name, key, field }) => {
      const current = paper.artifacts?.[key] ?? "";
      const href = reviewUrl(current);
      return html`<form
        class="row"
        style="flex-wrap:wrap"
        @submit=${(e: SubmitEvent) => {
          e.preventDefault();
          const input = (e.currentTarget as HTMLFormElement).querySelector("input")!;
          const value = input.value.trim();
          if (value && !reviewUrl(value)) {
            input.setCustomValidity("Use an HTTPS link without login details.");
            input.reportValidity();
            return;
          }
          if (value !== current) {
            props.onSavePaper({
              id: paper.id,
              title: paper.title,
              authors: paper.authors,
              currentStep: paper.current_step,
              [field]: value,
            });
          }
        }}
      >
        <label style="flex:1 1 14rem;min-width:0"
          >${name} draft link
          <input
            type="url"
            style="width:100%"
            placeholder="https://docs.google.com/…"
            .value=${current}
            @input=${(e: Event) => (e.target as HTMLInputElement).setCustomValidity("")}
        /></label>
        <button class="btn btn--sm" type="submit">${current ? "Update" : "Submit"} ${name}</button>
        ${href
          ? html`<a href=${href} target="_blank" rel="noopener noreferrer">Open draft</a>`
          : nothing}
      </form>`;
    })}
    <p class="muted">
      Leave suggestions in the linked document. Clear the link and save to withdraw it. Coauthors
      sign off on the saved copy below.
    </p>
  </section>`;
}

const labels: Record<string, string> = {
  draft: "Check copy",
  circulated: "Awaiting sign-off",
  approved: "Finalize copy",
  finalized: "Coordinate posting",
};
type Audience = Pick<AdminBotLabMember, "twitter_followers" | "linkedin_followers">;

// Compare only linked roster members. Never infer identity from a matching name.
export function postingHint(
  paper: AdminBotPaperRecord,
  platform: "linkedin" | "x",
  roster: Map<string, Audience>,
) {
  const first = paper.authors[0] || "First author";
  const links = paper.author_links ?? [];
  const fallback =
    "Confirm the Jinesis coauthor with the most followers. " +
    first +
    " reposts if someone else posts.";
  if (
    !links.length ||
    links.length !== paper.authors.length ||
    links.some((l, i) => l.name !== paper.authors[i])
  ) {
    return fallback;
  }
  const counts = links.flatMap((link, index) => {
    if (!link.member_id) {
      return [];
    }
    const member = roster.get(link.member_id);
    return [
      {
        index,
        name: link.name,
        count: member?.[platform === "x" ? "twitter_followers" : "linkedin_followers"] ?? -1,
      },
    ];
  });
  if (!counts.length || counts.some((c) => !Number.isSafeInteger(c.count) || c.count <= 0)) {
    return fallback;
  }
  counts.sort((a, b) => b.count - a.count);
  const top = counts[0];
  if (top.count === counts[1]?.count) {
    return fallback;
  }
  return "Suggested poster: " + top.name + "." + (top.index === 0 ? "" : " " + first + " reposts.");
}

export function renderSocialQueue(
  papers: AdminBotPaperRecord[],
  overview: PaperSlotOverviewRow[],
  basePath: string,
  members: AdminBotLabMember[],
) {
  const roster = new Map(members.map((m) => [m.id, m]));
  const byId = new Map(overview.map((row) => [row.paper_id, row]));
  const rows = papers.flatMap((paper) => {
    const row = byId.get(paper.id);
    if (row?.closed || row?.cycle_closed) {
      return [];
    }
    const links = platforms.flatMap(({ name, key }) => {
      const href = reviewUrl(paper.artifacts?.[key]);
      return href
        ? [html`<a href=${href} target="_blank" rel="noopener noreferrer">Proofread ${name}</a>`]
        : [];
    });
    const drafts = (row?.social_queue ?? []).filter((d) => d.status !== "proofread");
    if (!links.length && !drafts.length) {
      return [];
    }
    return [
      html`<li
        style="padding-block:var(--space-3);border-bottom:1px solid var(--border);overflow-wrap:anywhere"
      >
        <a href=${projectPath(paper.id, "social", basePath)}>${paper.title}</a>
        <div class="row" style="flex-wrap:wrap">
          ${links}
          ${drafts.map(
            (d) =>
              html`<span
                >${d.platform === "x" ? "X" : "LinkedIn"} ${d.stage ?? ""} ·
                ${labels[d.status] ?? "Review"}</span
              >`,
          )}
        </div>
        ${platforms
          .filter((p) => drafts.some((d) => d.platform === p.id && d.status === "finalized"))
          .map(
            (p) => html`<div class="muted">${p.name} · ${postingHint(paper, p.id, roster)}</div>`,
          )}
      </li>`,
    ];
  });
  return rows.length
    ? html`<details class="paper-cycle__group" data-testid="social-queue">
        <summary>Social review queue (${rows.length})</summary>
        <ul style="list-style:none;padding:0">
          ${rows}
        </ul>
      </details>`
    : nothing;
}
