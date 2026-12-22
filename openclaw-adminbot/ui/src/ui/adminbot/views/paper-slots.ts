// The inside of a paper card, drawn to the shape of the PaperFlow chart.
//
// The chart is a trunk with four numbered branches hanging off "Compiled paper PDF ready", and
// this reads the same way: the writing steps as a spine, then Branch 1..4 in the chart's own
// order. The old card was five flat sections in a different order, which showed the same fields
// but hid the one fact the chart exists to convey -- that the four branches open together, and
// only once the paper compiles.
//
// Two halves, deliberately distinguishable at a glance: fields a person fills in, and the venue
// ladder that fills itself in from the bcc loop (contracts/paperflow-stages.ts). Mixing them was
// what made the card feel like a form with no end -- half of it was asking for facts the venue
// had not produced yet.
//
// It is the profile page's shape applied to a paper. A member's own record is a list of typed
// fields with a required mark, a hint about the shape each one accepts, and autosave -- and the
// evidence a paper collects is exactly the same kind of list, so it reads the same way rather
// than inventing a second vocabulary for the same idea.
//
// The registry is imported from the service's contracts module rather than restated here. What a
// slot is called, what kind of answer it takes, which hosts a link may be on and what it gates are
// one list that the server validates against and this form renders from -- so a field can never
// offer a shape the service will refuse.
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { OVERLEAF_COM_HOST } from "../../../../../extensions/adminbot/src/contracts/overleaf.js";
import { adminBotOpenReviewForumId } from "../../../../../extensions/adminbot/src/contracts/paper-artifact-links.js";
import {
  isPaperImpactSlot,
  type PaperSafetyInput,
} from "../../../../../extensions/adminbot/src/contracts/paper-impact.js";
import {
  adminBotPaperFlowBranchNumber,
  adminBotPaperSlotChartOrder,
  adminBotPaperSlotRegistry,
  adminBotPaperSlots,
  adminBotPosterPhysicalStates,
  isAdminBotPaperAtPiGate,
  isAdminBotPaperSlotSettled,
  type AdminBotPaperSlot,
  type AdminBotPaperSlotBranch,
  type AdminBotPaperSlotDefinition,
} from "../../../../../extensions/adminbot/src/contracts/paper-slots.js";
import { icons } from "../../icons.ts";
import { renderSkeleton } from "../../loading/skeleton.ts";
import { pathForTab } from "../../navigation.ts";
import "./internal-peer-review.ts";
import type {
  PaperflowStageRow,
  PaperSlotRow,
  PaperSocialDraft,
  PaperTalkMaterials,
} from "../api/papers.ts";
import { loadStoredMemberSession } from "../auth/session.ts";
import type { MemberOption } from "./member-select.ts";
import { renderPaperCoauthors, type PaperAuthorLink } from "./paper-coauthors.ts";
import { renderPaperFeedback } from "./paper-feedback.ts";
import { renderPaperImpact } from "./paper-impact.ts";

export type PaperDetailsProps = {
  authors: string[];
  /**
   * The author list as people. When present the card renders the coauthor picker instead of the
   * free-text box, which is what makes a paper visible to every coauthor rather than to whoever
   * spelled a name the way the roster does.
   */
  authorLinks?: PaperAuthorLink[];
  /** The roster to search when adding an author. */
  members?: MemberOption[];
  /** Draft state for the external-author boxes, held by the caller across re-renders. */
  coauthorDraft?: { email: string; name: string; twitter?: string };
  onCoauthorDraftChange?: (draft: { email?: string; name?: string; twitter?: string }) => void;
  feedbackGivers: string[];
  venue: string;
  /** What each author does on this paper, in prose. See `author_roles` on the record. */
  authorRoles: string;
  /** Absent for a reader who may not edit this paper; the block renders read-only instead. */
  onSaveDetails?: (details: {
    authors: string[];
    feedbackGivers: string[];
    venue: string;
    authorRoles: string;
    authorLinks?: PaperAuthorLink[];
  }) => void;
};

export type PaperSlotsProps = {
  drafts?: ReadonlyArray<Pick<PaperSocialDraft, "platform" | "status">>;
  paperId: string;
  paperTitle?: string;
  /**
   * The record the safety check reads. Absent falls back to the title alone, which can only
   * under-call a paper -- the service's own check, on the full record, is the one that blocks.
   */
  paper?: PaperSafetyInput;
  slots: PaperSlotRow[];
  /** The venue ladder. Empty for a card whose paper has not been fetched with stages. */
  stages?: PaperflowStageRow[];
  details?: PaperDetailsProps;
  loading: boolean;
  onSaveSlot: (
    slot: string,
    input: { url?: string; value_text?: string; value_note?: string; done?: boolean },
  ) => void;
  /** Show every field rather than just the ones that are ready. Per card, per session. */
  showAllSlots?: boolean;
  onToggleShowAll?: () => void;
  /** Opens the drafting tool for a social gate. Absent leaves the gate as a read-only checkbox. */
  onOpenDraft?: (platform: "linkedin" | "x") => void;
  /**
   * Opens OpenReview To Tweet beside the X post gate's own drafting button. Admin-only: the host
   * passes it only to an admin, and the service refuses anyone else's session anyway.
   */
  onOpenOpenReviewTweet?: () => void;
  /**
   * Draws one branch and what belongs to it -- the feedback requests with the writing, the
   * OpenReview record and the venue ladder with the venue -- for a project page's lane tab. Absent
   * draws the whole checklist with the people above it, as every other caller wants.
   */
  branch?: AdminBotPaperSlotBranch;
  /**
   * The first author's topic mega deck and the lab's Quick Pointers doc, resolved by the service.
   * Drawn under the slides field so the "add to the deck" half of the ask has a link to click.
   * Absent (an older service) leaves the field as the registry's generic hint describes it.
   */
  talkMaterials?: PaperTalkMaterials;
};

/** Plain-English states for the one enum slot. */
const POSTER_PHYSICAL_LABELS: Record<string, string> = {
  not_needed: "Not needed",
  to_print: "Still to print",
  printed: "Printed",
  with_author: "With the author",
  shipped: "Shipped",
};

const BRANCH_LABELS: Record<AdminBotPaperSlotBranch, string> = {
  core: "Writing",
  venue: "Venue",
  archive: "Archival",
  social: "Social",
  talk: "Presentation",
};

/** What each branch is for, in the chart's own terms. One line, or the card becomes a manual. */
const BRANCH_BLURBS: Record<AdminBotPaperSlotBranch, string> = {
  core: "Writing and review materials. Add evidence at any project stage.",
  talk: "Slides, and the poster and video that come off them.",
  social: "The announcement, and the coauthors who sign it off.",
  archive: "The Drive copy, the arXiv package, and the gate before it goes public.",
  venue: "Submission, and the stages the venue answers on its own clock.",
};

const BRANCH_ICONS: Record<AdminBotPaperSlotBranch, keyof typeof icons> = {
  core: "check",
  venue: "send",
  archive: "radio",
  social: "alertTriangle",
  talk: "chevronRight",
};

const OWNER_LABELS: Record<string, string> = {
  first_author: "first author",
  coauthors: "coauthors",
  pi: "the PI",
  admin: "an admin",
};

function rowFor(slots: PaperSlotRow[], slot: AdminBotPaperSlot): PaperSlotRow | undefined {
  return slots.find((row) => row.slot === slot);
}

/**
 * What the authors are told about the one slot they cannot act on.
 *
 * `pi_approval` is the PI's own, and to an author it used to look like any other unfilled field --
 * a "Missing" pill and the word "the PI" in grey -- which reads as something nobody has picked up.
 * The slot state establishes readiness for her queue, not successful notification delivery.
 * The copy must not claim she was told without a delivery record.
 *
 * Null until the paper is actually at the gate. Before that the claim would be false -- the package
 * is still being assembled, nothing has reached her -- and the row keeps saying what it waits on.
 */
function piReviewNotice(
  definition: AdminBotPaperSlotDefinition,
  slot: AdminBotPaperSlot,
  slots: PaperSlotRow[],
): string | null {
  if (slot !== "pi_approval" || definition.owner !== "pi") {
    return null;
  }
  if (!isAdminBotPaperAtPiGate(slots)) {
    return null;
  }
  const readyAt = rowFor(slots, "authors_ack")?.provided_at?.slice(0, 10);
  return readyAt
    ? `Ready for PI approval since ${readyAt}. It appears in the PI review queue on My Desk; this does not confirm a notification was delivered.`
    : "Ready for PI approval. It appears in the PI review queue on My Desk; this does not confirm a notification was delivered.";
}

// A saved draft still needs approval. Leave the underlying gate open for both states.
function pendingDraft(props: PaperSlotsProps, slot: AdminBotPaperSlot, row?: PaperSlotRow) {
  if (row && row.status !== "missing") return;
  if (slot !== "x_draft" && slot !== "linkedin_draft") return;
  const platform = slot === "x_draft" ? "x" : "linkedin";
  const drafts = props.drafts?.filter((draft) => draft.platform === platform);
  if (drafts?.some((draft) => draft.status === "circulated")) return "Awaiting approval";
  if (drafts?.some((draft) => draft.status === "draft")) return "Draft saved";
  return;
}

function statusPill(row: PaperSlotRow | undefined, pending?: string) {
  if (pending) return html`<span class="paper-slot__pill">${pending}</span>`;
  const status = row?.status ?? "missing";
  switch (status) {
    case "provided":
      return html`<span class="paper-slot__pill paper-slot__pill--done">Provided</span>`;
    case "invalid":
      return html`<span class="paper-slot__pill paper-slot__pill--invalid">Needs fixing</span>`;
    case "waived":
      return html`<span class="paper-slot__pill paper-slot__pill--waived">Waived</span>`;
    default:
      return html`<span class="paper-slot__pill">Missing</span>`;
  }
}

function renderInput(
  props: PaperSlotsProps,
  slot: AdminBotPaperSlot,
  definition: AdminBotPaperSlotDefinition,
  row: PaperSlotRow | undefined,
) {
  const disabled = row?.status === "waived";
  // Commit on change rather than on every keystroke: a URL is meaningless half-typed, and the
  // service answers a partial one with an `invalid` it would then have to take back.
  const commit = (value: string) => {
    if (definition.kind === "text") {
      props.onSaveSlot(slot, { value_text: value });
      return;
    }
    props.onSaveSlot(slot, { url: value });
  };

  if (definition.kind === "bool") {
    // A derived gate is a readout, not a control: it follows the social drafts below, and the
    // service refuses a direct write to it. Offering a checkbox that always errors would be worse
    // than offering none.
    const readOnly = disabled || Boolean(definition.derived);
    // The social draft gates are read-only by design: their truth lives in `paper_social_drafts`,
    // so a checkbox here could only ever disagree with it. What the author actually wants when
    // they click one is the drafting tool, so that is what it opens.
    if (definition.derived && props.onOpenDraft) {
      const platform = slot === "linkedin_draft" ? "linkedin" : "x";
      const done = row?.status === "provided";
      return html`
        <button
          type="button"
          class="paper-slot__draft-open"
          data-testid=${`paper-slot-${props.paperId}-${slot}`}
          @click=${() => props.onOpenDraft?.(platform)}
        >
          ${done
            ? "Approved draft on file — open"
            : pendingDraft(props, slot, row)
              ? "Review draft"
              : "Write the draft"}
        </button>
        ${platform === "x" && props.onOpenOpenReviewTweet
          ? html`<button
              type="button"
              class="paper-slot__draft-open"
              data-testid=${`paper-slot-${props.paperId}-openreview-tweet`}
              title="Generate tweet drafts and images from OpenReview acceptance notifications"
              @click=${() => props.onOpenOpenReviewTweet?.()}
            >
              Draft from OpenReview
            </button>`
          : nothing}
      `;
    }

    return html`
      <label class="paper-slot__check">
        <input
          type="checkbox"
          .checked=${live(row?.status === "provided" || row?.status === "waived")}
          ?disabled=${readOnly}
          data-testid=${`paper-slot-${props.paperId}-${slot}`}
          @change=${(event: Event) =>
            props.onSaveSlot(slot, {
              done: (event.target as HTMLInputElement).checked,
            })}
        />
        <span>
          ${definition.derived
            ? row?.status === "provided"
              ? "Approved draft on file"
              : "Waiting on an approved draft"
            : row?.status === "provided"
              ? "Done"
              : "Mark done"}
        </span>
      </label>
    `;
  }

  if (definition.kind === "enum") {
    // Two halves of one answer: the closed state, and where the thing physically is.
    return html`
      <span class="paper-slot__enum">
        <select
          class="input"
          ?disabled=${disabled}
          data-testid=${`paper-slot-${props.paperId}-${slot}`}
          @change=${(event: Event) =>
            props.onSaveSlot(slot, {
              value_text: (event.target as HTMLSelectElement).value,
              value_note: row?.value_note ?? "",
            })}
        >
          <option value="" ?selected=${!row?.value_text}></option>
          ${adminBotPosterPhysicalStates.map(
            (state) => html`
              <option value=${state} ?selected=${state === row?.value_text}>
                ${POSTER_PHYSICAL_LABELS[state] ?? state}
              </option>
            `,
          )}
        </select>
        <input
          class="input"
          type="text"
          placeholder="Where is it?"
          .value=${row?.value_note ?? ""}
          ?disabled=${disabled || !row?.value_text}
          data-testid=${`paper-slot-note-${props.paperId}-${slot}`}
          @change=${(event: Event) =>
            props.onSaveSlot(slot, {
              value_text: row?.value_text ?? "",
              value_note: (event.target as HTMLInputElement).value,
            })}
        />
      </span>
    `;
  }

  if (definition.kind === "secret6") {
    // A credential, so it is typed into a password field and never rendered back once stored: the
    // service only returns it to an author or an admin, and even they do not need it on screen to
    // know it is on file.
    return html`
      <input
        class="input paper-slot__input"
        type="password"
        maxlength="6"
        autocomplete="off"
        placeholder=${row?.status === "provided"
          ? "On file — type to replace"
          : (definition.example ?? "6 characters")}
        ?disabled=${disabled}
        data-testid=${`paper-slot-${props.paperId}-${slot}`}
        @change=${(event: Event) => {
          const field = event.target as HTMLInputElement;
          props.onSaveSlot(slot, { value_text: field.value });
          field.value = "";
        }}
      />
    `;
  }

  return html`
    <input
      class="input paper-slot__input"
      type=${definition.kind === "link" ? "url" : "text"}
      .value=${(definition.kind === "link" ? row?.url : row?.value_text) ?? ""}
      ?disabled=${disabled}
      placeholder=${definition.example ?? (definition.kind === "link" ? "https://…" : "e.g. 4821")}
      autocomplete="off"
      data-testid=${`paper-slot-${props.paperId}-${slot}`}
      @change=${(event: Event) => commit((event.target as HTMLInputElement).value)}
    />
  `;
}

/** The slots drawn inside this one's row. Two halves of one PaperFlow node, not two steps. */
function childrenOf(slot: AdminBotPaperSlot): AdminBotPaperSlot[] {
  return adminBotPaperSlots.filter(
    (candidate) => adminBotPaperSlotRegistry[candidate].subOf === slot,
  );
}

/**
 * A nested half-slot: its own label, control and status, indented under its parent.
 *
 * It keeps a status pill of its own because the two halves really can disagree -- a submission
 * page can be on file while the id is not -- and collapsing them to one pill would let the card
 * report a node as done when half of it is missing.
 */
function renderChildSlot(props: PaperSlotsProps, slot: AdminBotPaperSlot) {
  const definition = adminBotPaperSlotRegistry[slot];
  const row = rowFor(props.slots, slot);
  return html`
    <div
      class=${`paper-slot__child ${row?.status === "invalid" ? "paper-slot__child--invalid" : ""}`}
      data-testid=${`paper-slot-child-${props.paperId}-${slot}`}
    >
      <div class="paper-slot__child-head">
        <span class="paper-slot__child-label">
          ${definition.label}
          ${definition.required
            ? nothing
            : html`<span class="paper-slot__optional">optional</span>`}
          <!-- The glyph is "i", not "?". A question mark next to a field reads as "is something
               wrong with this?", and at the size a badge has to be, a dim one was hard to see at
               all; an info mark says what the aria-label says -- there is an explanation here --
               and earns the contrast it is drawn with. The trigger is focusable so the tip is
               reachable without a pointer. -->
          ${definition.hint
            ? html`<span class="paper-slot__help">
                <span
                  class="paper-slot__help-trigger"
                  aria-label=${`What goes in ${definition.label}?`}
                  data-testid=${`paper-slot-help-${props.paperId}-${slot}`}
                  tabindex="0"
                >
                  i
                </span>
                <span class="paper-slot__help-tip">
                  ${definition.hint}
                  ${definition.example
                    ? html`<span class="paper-slot__help-example">
                        — e.g. <code>${definition.example}</code>
                      </span>`
                    : nothing}
                </span>
              </span>`
            : nothing}
        </span>
        ${statusPill(row, pendingDraft(props, slot, row))}
      </div>
      ${renderInput(props, slot, definition, row)}
      ${definition.hint ? html`<p class="paper-slot__note">${definition.hint}</p>` : nothing}
      ${row?.status === "invalid" && row.invalid_reason
        ? html`<p class="paper-slot__error" role="alert">${row.invalid_reason}</p>`
        : nothing}
    </div>
  `;
}

/**
 * The other half of the slides ask: copy them into the topic's mega deck and list the paper in
 * Quick Pointers. Add-only is spelled out because the PI builds every talk from these decks.
 */
function renderTalkMaterials(props: PaperSlotsProps, slot: AdminBotPaperSlot) {
  const materials = props.talkMaterials;
  if (slot !== "slides" || !materials) {
    return nothing;
  }
  const deck = materials.megaDeckUrl
    ? html`the
        <a href=${materials.megaDeckUrl} target="_blank" rel="noopener noreferrer"
          >${materials.topicLabel ? `${materials.topicLabel} ` : ""}mega deck</a
        >`
    : html`your topic's mega deck (<a
          href=${materials.decksIndexUrl}
          target="_blank"
          rel="noopener noreferrer"
          >list of decks</a
        >)`;
  return html`<p
    class="paper-slot__note"
    data-testid=${`paper-slot-talk-materials-${props.paperId}`}
  >
    Then add your slides to ${deck} -- add only, never delete or overwrite anyone else's -- and add
    this paper to
    <a href=${materials.quickpointersUrl} target="_blank" rel="noopener noreferrer"
      >Quick Pointers</a
    >${materials.topicLabel ? ` under ${materials.topicLabel}` : ""}.
  </p>`;
}

/**
 * Who should own the Overleaf project. Free Overleaf Pro only comes with an ETH address, so a
 * project owned by a coauthor elsewhere loses Pro features (history, collaborator limit) for
 * everyone; the fix is to hand ownership to someone in the lab who has it. Shown once, under the
 * Overleaf group, next to the links the steps end with.
 */
function renderOverleafOwnership(props: PaperSlotsProps, slot: AdminBotPaperSlot) {
  if (slot !== "overleaf_share") {
    return nothing;
  }
  return html`<p
    class="paper-slot__note"
    data-testid=${`paper-slot-overleaf-owner-${props.paperId}`}
  >
    On ${OVERLEAF_COM_HOST}, free Overleaf Pro only comes with an ETH email. Copy the edit and view
    links, transfer ownership of the project to Felix Hu (fhu), Samuel Simko or Zhijing Jin, then
    save both links here. Leonhard Waibl also has Pro through his university.
  </p>`;
}

function renderSlot(props: PaperSlotsProps, slot: AdminBotPaperSlot) {
  const definition = adminBotPaperSlotRegistry[slot];
  const row = rowFor(props.slots, slot);
  const sentToPi = piReviewNotice(definition, slot, props.slots);
  const children = childrenOf(slot);
  return html`
    <div
      class=${`paper-slot ${
        row?.status === "invalid" ? "paper-slot--invalid" : ""
      } ${children.length > 0 ? "paper-slot--grouped" : ""}`}
      data-testid=${`paper-slot-row-${props.paperId}-${slot}`}
    >
      <div class="paper-slot__head">
        <span class="paper-slot__label">
          ${definition.groupLabel ?? definition.label}
          ${definition.required
            ? nothing
            : html`<span class="paper-slot__optional">optional</span>`}
          <!-- The glyph is "i", not "?". A question mark next to a field reads as "is something
               wrong with this?", and at the size a badge has to be, a dim one was hard to see at
               all; an info mark says what the aria-label says -- there is an explanation here --
               and earns the contrast it is drawn with. The trigger is focusable so the tip is
               reachable without a pointer. -->
          ${definition.hint
            ? html`<span class="paper-slot__help">
                <span
                  class="paper-slot__help-trigger"
                  aria-label=${`What goes in ${definition.label}?`}
                  data-testid=${`paper-slot-help-${props.paperId}-${slot}`}
                  tabindex="0"
                >
                  i
                </span>
                <span class="paper-slot__help-tip">
                  ${definition.hint}
                  ${definition.example
                    ? html`<span class="paper-slot__help-example">
                        — e.g. <code>${definition.example}</code>
                      </span>`
                    : nothing}
                </span>
              </span>`
            : nothing}
        </span>
        ${statusPill(row, pendingDraft(props, slot, row))}
      </div>
      ${definition.groupLabel && definition.groupLabel !== definition.label
        ? html`<span class="paper-slot__sublabel">${definition.label}</span>`
        : nothing}
      ${slot === "submission"
        ? html`<a
            class="paper-slot__note"
            target="_blank"
            rel="noopener"
            href=${pathForTab("adminbotPaperMentor") + "#references?arr"}
            >Check ARR requirements before submitting</a
          >`
        : nothing}
      ${renderInput(props, slot, definition, row)} ${renderTalkMaterials(props, slot)}
      ${renderOverleafOwnership(props, slot)}
      <!-- "unblocks submission", the accepted host and path, and "Waiting on X" all used to sit
           here in small grey type under every field. Multiplied across the card it read as a
           dependency graph rather than a form, and it repeated what the card says by other means:
           the ordering is expressed by which fields are offered at all, and the format now lives
           in the placeholder and the "?", which is where somebody filling a field looks. A field
           that is not reachable yet still dims; it just no longer narrates why. -->
      ${sentToPi
        ? html`<p
            class="paper-slot__note paper-slot__note--sent"
            data-testid=${`paper-slot-pi-sent-${props.paperId}`}
          >
            ${sentToPi}
          </p>`
        : definition.owner === "first_author"
          ? nothing
          : html`<p class="paper-slot__meta">
              <span class="paper-slot__owner">${OWNER_LABELS[definition.owner]}</span>
            </p>`}
      ${row?.status === "invalid" && row.invalid_reason
        ? html`<p class="paper-slot__error" role="alert">${row.invalid_reason}</p>`
        : nothing}
      ${row?.status === "waived" && row.waived_reason
        ? html`<p class="paper-slot__note">Waived by an admin: ${row.waived_reason}</p>`
        : nothing}
      ${children.length > 0
        ? html`<div class="paper-slot__children">
            ${children.map((child) => renderChildSlot(props, child))}
          </div>`
        : nothing}
    </div>
  `;
}

/**
 * A comma-separated name list, edited as one line.
 *
 * One text field rather than a row of add/remove chips, because these lists are copied wholesale
 * out of the paper's own byline -- the thing people actually do is paste, and a chip editor makes
 * pasting the slowest way to enter a list. Order is preserved exactly as typed, which matters:
 * author order decides who the PaperFlow stage nudges reach.
 */
function renderNameList(params: {
  id: string;
  label: string;
  hint: string;
  values: string[];
  placeholder: string;
  onChange?: (values: string[]) => void;
}) {
  const text = params.values.join(", ");
  if (!params.onChange) {
    return html`
      <div class="paper-detail">
        <span class="paper-detail__label">${params.label}</span>
        <p class="paper-detail__readonly">${text || "—"}</p>
      </div>
    `;
  }
  return html`
    <label class="paper-detail">
      <span class="paper-detail__label">${params.label}</span>
      <input
        class="input"
        type="text"
        .value=${text}
        placeholder=${params.placeholder}
        autocomplete="off"
        data-testid=${params.id}
        @change=${(event: Event) => {
          const raw = (event.target as HTMLInputElement).value;
          params.onChange?.(
            raw
              .split(",")
              .map((part) => part.trim())
              .filter(Boolean),
          );
        }}
      />
      <span class="paper-detail__hint">${params.hint}</span>
    </label>
  `;
}

/**
 * Target conference, as an ordered wish list.
 *
 * Enter adds a chip, dragging reorders priority, × removes. Stored comma-joined in the single
 * `venue` field the service already quotes in stage emails and matches against the deadline
 * board -- the first item is the aim and the rest are fallbacks, so nothing downstream learns a
 * new shape.
 */
function renderVenueList(
  paperId: string,
  stored: string,
  commit: (patch: { venue: string }) => void,
) {
  const venues = stored
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  // Closure-scoped because a drag never outlives the render that started it: nothing between
  // dragstart and drop writes state, so the handlers below stay the same instances.
  let dragging = -1;
  const write = (next: string[]) => commit({ venue: next.join(", ") });
  const chipFrom = (event: DragEvent | MouseEvent) =>
    (event.target as HTMLElement).closest<HTMLElement>("[data-index]");
  return html`
    <div class="paper-detail">
      <span class="paper-detail__label">Target conference</span>
      <div
        class="venue-chips"
        data-testid=${`paper-venue-${paperId}`}
        @dragstart=${(event: DragEvent) => {
          const chip = chipFrom(event);
          if (!chip) {
            return;
          }
          dragging = Number(chip.dataset.index);
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", String(dragging));
          }
        }}
        @dragover=${(event: DragEvent) => {
          if (dragging < 0) {
            return;
          }
          event.preventDefault();
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "move";
          }
        }}
        @drop=${(event: DragEvent) => {
          event.preventDefault();
          const chip = chipFrom(event);
          if (!chip || dragging < 0) {
            dragging = -1;
            return;
          }
          const to = Number(chip.dataset.index);
          if (Number.isInteger(to) && to !== dragging && venues[dragging] !== undefined) {
            const next = [...venues];
            const [moved] = next.splice(dragging, 1);
            if (moved !== undefined) {
              next.splice(to, 0, moved);
              write(next);
            }
          }
          dragging = -1;
        }}
        @dragend=${() => {
          dragging = -1;
        }}
      >
        ${venues.map(
          (venue, index) => html`
            <span class="venue-chip" draggable="true" data-index=${index}>
              <span class="venue-chip__name">${venue}</span>
              <button
                type="button"
                class="venue-chip__remove"
                title="Remove ${venue}"
                data-testid=${`paper-venue-remove-${paperId}-${index}`}
                @click=${() => write(venues.filter((_, at) => at !== index))}
              >
                ${icons.x}
              </button>
            </span>
          `,
        )}
        <input
          class="input venue-chips__add"
          type="text"
          placeholder=${venues.length ? "Add another…" : "ICLR 2027"}
          autocomplete="off"
          data-testid=${`paper-venue-add-${paperId}`}
          @keydown=${(event: KeyboardEvent) => {
            if (event.key !== "Enter") {
              return;
            }
            event.preventDefault();
            const input = event.target as HTMLInputElement;
            const value = input.value.trim();
            if (!value || venues.includes(value)) {
              return;
            }
            write([...venues, value]);
            input.value = "";
          }}
        />
      </div>
      <span class="paper-detail__hint">
        Where this is going next, best odds first — Enter adds, drag to reprioritize. The first one
        is quoted in the venue-stage emails and matched against the deadline board.
      </span>
    </div>
  `;
}

/**
 * Who is on the paper, who read it, and where it is aimed.
 *
 * Above the checklist rather than inside it, because none of the three is evidence of a step --
 * they are what the paper *is*, and the steps below are what has been done to it. The author list
 * in particular has to be editable here: it decides who every PaperFlow nudge on this paper
 * reaches, and until now it could only be changed from the admin form.
 *
 * Exported for the project page, which draws the people on its Project tab and the evidence on
 * one tab per branch.
 */
export function renderPaperDetails(props: Pick<PaperSlotsProps, "paperId" | "details">) {
  const details = props.details;
  if (!details) {
    return nothing;
  }
  const save = details.onSaveDetails;
  const commit = (
    patch: Partial<{
      authors: string[];
      feedbackGivers: string[];
      venue: string;
      authorRoles: string;
      authorLinks: PaperAuthorLink[];
    }>,
  ) =>
    save?.({
      authors: details.authors,
      feedbackGivers: details.feedbackGivers,
      venue: details.venue,
      authorRoles: details.authorRoles,
      ...patch,
    });
  return html`
    <details
      class="paper-slots__group paper-slots__group--branch paper-slots__details-group"
      data-testid=${`paper-details-${props.paperId}`}
    >
      <summary class="paper-slots__group-head">
        <h4 class="paper-slots__group-title">
          <span class="paper-slots__group-icon" aria-hidden="true">${icons.user}</span>
          People involved
        </h4>
        <span class="paper-slots__group-chevron" aria-hidden="true">${icons.chevronDown}</span>
      </summary>
      <div class="paper-slots__details-body">
        ${save
          ? html`<adminbot-internal-peer-review
              .paperId=${props.paperId}
              .sessionToken=${loadStoredMemberSession()?.sessionToken ?? ""}
            ></adminbot-internal-peer-review>`
          : nothing}
        <!-- The picker when the caller can supply the roster, the old text box otherwise (the admin
             grid and any surface that has not been given a member list yet). Both write the same
             record; only the picker records *who* each name is. -->
        ${details.authorLinks && details.members
          ? renderPaperCoauthors({
              paperId: props.paperId,
              links: details.authorLinks,
              members: details.members,
              draftEmail: details.coauthorDraft?.email ?? "",
              draftName: details.coauthorDraft?.name ?? "",
              draftTwitter: details.coauthorDraft?.twitter ?? "",
              onDraftChange: (draft) => details.onCoauthorDraftChange?.(draft),
              ...(save ? { onChange: (authorLinks) => commit({ authorLinks }) } : {}),
            })
          : renderNameList({
              id: `paper-authors-${props.paperId}`,
              label: "Author list",
              hint: "In the order the paper prints them. The first lab member on this list gets the venue-stage emails.",
              values: details.authors,
              placeholder: "Ada Lovelace, Rahul Babu Shrestha, Zhijing Jin",
              ...(save ? { onChange: (authors: string[]) => commit({ authors }) } : {}),
            })}
        ${renderNameList({
          id: `paper-feedback-givers-${props.paperId}`,
          label: "Feedback givers",
          hint: "People asked to read the draft. Not authors — this is who you showed it to.",
          values: details.feedbackGivers,
          placeholder: "Bernhard Schölkopf, Terry Zhang",
          ...(save ? { onChange: (feedbackGivers: string[]) => commit({ feedbackGivers }) } : {}),
        })}
        <!-- A paragraph, not a field per author. Contributions do not divide cleanly by name, and
           what an author wants at submission time is a sentence they can paste into the
           contributions statement rather than a form they have to fill in twice. Commits on
           change (blur), like the venue box: a contributions paragraph is meaningless half-typed,
           and a save per keystroke would be a save per keystroke. -->
        ${save
          ? html`
              <label class="paper-detail">
                <span class="paper-detail__label">What each author does</span>
                <textarea
                  class="input paper-detail__paragraph"
                  rows="3"
                  placeholder="Ada ran the experiments and wrote §4. Rahul built the dataset pipeline. Zhijing advised throughout."
                  data-testid=${`paper-author-roles-${props.paperId}`}
                  .value=${details.authorRoles}
                  @change=${(event: Event) =>
                    commit({ authorRoles: (event.target as HTMLTextAreaElement).value.trim() })}
                ></textarea>
                <span class="paper-detail__hint">
                  Who did what on this paper, in your own words. This is what the contributions
                  statement gets written from — and what a coauthor reads when they want to know
                  whose section is whose.
                </span>
              </label>
            `
          : html`
              <div class="paper-detail">
                <span class="paper-detail__label">What each author does</span>
                <p class="paper-detail__readonly">${details.authorRoles || "—"}</p>
              </div>
            `}
        ${save
          ? renderVenueList(props.paperId, details.venue, commit)
          : html`
              <div class="paper-detail">
                <span class="paper-detail__label">Target conference</span>
                <p class="paper-detail__readonly">${details.venue || "—"}</p>
              </div>
            `}
      </div>
    </details>
  `;
}

/**
 * The venue ladder: what the venue has answered, and what it has not.
 *
 * Read-only, and it says so. There is no control here because there is nothing a person can do to
 * make reviews arrive -- the one action available is forwarding the mail when it lands, which is
 * what the waiting rung asks for. Showing it as a strip of states rather than a list of fields is
 * the whole point: it is a thing being watched, not a thing being filled in.
 */
function renderStages(props: PaperSlotsProps) {
  const stages = props.stages ?? [];
  if (stages.length === 0) {
    return nothing;
  }
  return html`
    <div class="paper-stages" data-testid=${`paper-stages-${props.paperId}`}>
      <p class="paper-stages__lede">
        <span class="paper-stages__lede-icon" aria-hidden="true">${icons.radio}</span>
        Tracked automatically — forward venue mail to AdminBot from an email address saved on your
        profile.
      </p>
      <ol class="paper-stages__list">
        ${stages.map(
          (stage) => html`
            <li
              class=${`paper-stage paper-stage--${stage.state}`}
              data-testid=${`paper-stage-${props.paperId}-${stage.stage}`}
            >
              <span class="paper-stage__label">${stage.label}</span>
              ${stage.state === "closed"
                ? html`<span class="paper-stage__detail"
                    >${stage.closed_by === "admin"
                      ? "Recorded by an admin"
                      : stage.closed_by === "openreview"
                        ? "Seen on OpenReview"
                        : "Received"}${stage.closed_at
                      ? ` · ${new Date(stage.closed_at).toLocaleDateString()}`
                      : ""}${stage.closed_by_subject ? ` · "${stage.closed_by_subject}"` : ""}</span
                  >`
                : stage.state === "waiting"
                  ? html`<span class="paper-stage__detail paper-stage__detail--waiting"
                      >Waiting — forward the venue email when it lands</span
                    >`
                  : html`<span class="paper-stage__detail">Not yet</span>`}
            </li>
          `,
        )}
      </ol>
    </div>
  `;
}

/** The slots on one branch that get a row of their own — children are drawn inside their parent. */
function topLevelSlots(branch: AdminBotPaperSlotBranch): AdminBotPaperSlot[] {
  return adminBotPaperSlots.filter((slot) => {
    const definition = adminBotPaperSlotRegistry[slot];
    return definition.branch === branch && !definition.subOf;
  });
}

/**
 * Group consecutive top-level slots that share a groupLabel into one card.
 * Slots without a groupLabel, or whose groupLabel differs from the previous slot, stand alone.
 */
function renderGroupedSlots(props: PaperSlotsProps, slots: AdminBotPaperSlot[]): TemplateResult[] {
  const items: TemplateResult[] = [];
  let i = 0;
  while (i < slots.length) {
    const def = adminBotPaperSlotRegistry[slots[i]];
    const groupLabel = def.groupLabel;
    if (groupLabel) {
      const group: AdminBotPaperSlot[] = [];
      while (i < slots.length && adminBotPaperSlotRegistry[slots[i]].groupLabel === groupLabel) {
        group.push(slots[i]);
        i++;
      }
      if (group.length === 1) {
        items.push(renderSlot(props, group[0]));
      } else {
        const row0 = rowFor(props.slots, group[0]);
        items.push(html`
          <div
            class=${`paper-slot paper-slot--grouped ${
              row0?.status === "invalid" ? "paper-slot--invalid" : ""
            }`}
            data-testid=${`paper-slot-row-${props.paperId}-${group[0]}`}
          >
            <div class="paper-slot__head">
              <span class="paper-slot__label"> ${groupLabel} </span>
              ${statusPill(row0)}
            </div>
            <div class="paper-slot__children">
              ${group.map((slot) => renderChildSlot(props, slot))}
            </div>
          </div>
        `);
      }
    } else {
      items.push(renderSlot(props, slots[i]));
      i++;
    }
  }
  return items;
}

/** Roughly three rows of the square grid: enough to see the shape of the work, few enough to read. */
const VISIBLE_SLOT_LIMIT = 9;

/**
 * Which slots are worth showing right now.
 *
 * Twenty-five fields at once is a wall, and "Missing" ends up meaning two different things --
 * overdue, and not-your-turn-yet. But filtering to only what is unblocked is too sharp the
 * other way: a fresh paper has exactly two reachable fields, which leaves the grid looking
 * broken and says nothing about what comes next.
 *
 * So the working set is three tiers, in priority order, capped at VISIBLE_SLOT_LIMIT:
 *
 *   1. anything already filled in wrongly -- it has to stay reachable to be corrected
 *   2. everything actionable now -- the parallel frontier
 *   3. near-future work: blocked by exactly one thing, so it is what opens next
 *
 * Tier 3 is what keeps the grid full and the sequence legible. The rest is behind the toggle.
 */
function slotDistance(definition: AdminBotPaperSlotDefinition, slots: PaperSlotRow[]): number {
  return definition.upstream.filter(
    (slot) => !isAdminBotPaperSlotSettled(rowFor(slots, slot)?.status ?? "missing"),
  ).length;
}

export function visibleSlots(
  slots: PaperSlotRow[],
  limit = VISIBLE_SLOT_LIMIT,
): AdminBotPaperSlot[] {
  const open = adminBotPaperSlots.filter(
    (slot) =>
      !isPaperImpactSlot(slot) &&
      !isAdminBotPaperSlotSettled(rowFor(slots, slot)?.status ?? "missing"),
  );
  const rank = (slot: AdminBotPaperSlot): number => {
    if ((rowFor(slots, slot)?.status ?? "missing") === "invalid") {
      return 0;
    }
    const distance = slotDistance(adminBotPaperSlotRegistry[slot], slots);
    return distance === 0 ? 1 : distance === 1 ? 2 : 3;
  };
  return open
    .filter((slot) => rank(slot) <= 2)
    .sort((left, right) => rank(left) - rank(right))
    .slice(0, limit);
}

// `rowIsVisible` lived here and decided which top-level rows to draw. The deck removed the only
// caller -- every field is a card now, and paging replaces hiding -- so it went with it.
// `visibleSlots` stays: the filter line above the deck still counts what is ready, coming up and
// further off, which is the one place that summary is still wanted.

export function renderOpenReviewIdentity(props: Pick<PaperSlotsProps, "slots" | "paperTitle">) {
  const submission = props.slots.find(
    (row) => row.slot === "submission" && row.status === "provided",
  );
  const forumId = submission?.url && adminBotOpenReviewForumId(submission.url);
  if (!forumId || !submission) {
    return nothing;
  }
  const title = submission.verified_by === "openreview" ? submission.verified_title : undefined;
  // Compare display titles, not paper identity. Even a small rename can matter to an author.
  const normalize = (value: string) =>
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const differs = title && props.paperTitle && normalize(title) !== normalize(props.paperTitle);
  const previous = submission.previous_submission_id;
  return html`<aside
    class="paper-slot"
    style="overflow-wrap: anywhere"
    data-testid="openreview-identity"
  >
    <div class="paper-slot__head"><strong>OpenReview record</strong></div>
    ${title
      ? html`
          <p class="paper-slot__note">
            ${differs ? "Title differs from AdminBot:" : "Submission title:"}
            <a
              href=${`https://openreview.net/forum?id=${encodeURIComponent(forumId)}`}
              target="_blank"
              rel="noopener noreferrer"
              >${title}</a
            >
          </p>
          ${differs
            ? html`<p class="paper-slot__note">
                Check whether this paper was renamed or the submission link needs correcting.
              </p>`
            : nothing}
          <p class="paper-slot__note">
            ${previous && /^[A-Za-z0-9_-]{4,64}$/u.test(previous) && previous !== forumId
              ? html`Resubmission reported by OpenReview ·
                  <a
                    href=${`https://openreview.net/forum?id=${encodeURIComponent(previous)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    >Previous submission</a
                  >`
              : "Resubmission history is unknown: no previous-submission link was exposed."}
          </p>
          ${submission.identity_review
            ? html`
                <p class="paper-slot__note">
                  ${submission.identity_review.status === "insufficient"
                    ? "Content comparison needs a public abstract, author IDs, and submission date."
                    : submission.identity_review.status === "unavailable"
                      ? "Could not search earlier submissions. OpenReview may be unavailable or restrict access."
                      : `Compared abstracts for ${submission.identity_review.examined} earlier public submissions by shared authors.`}
                  ${submission.identity_review.status === "limited"
                    ? " Search coverage is incomplete."
                    : ""}
                  ${submission.identity_review.status === "checked" &&
                  !submission.identity_review.candidates.length
                    ? " No close matches in this search; this does not rule out a resubmission."
                    : ""}
                </p>
                ${submission.identity_review.candidates.map(
                  (candidate) => html`
                    <details class="paper-slot__note">
                      <summary>Possible earlier version — ${candidate.title}</summary>
                      <p>
                        <a
                          href=${`https://openreview.net/forum?id=${encodeURIComponent(candidate.id)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          >Review earlier submission</a
                        >
                        · ${candidate.created_at.slice(0, 10)}
                      </p>
                      <p>
                        Shared authors: ${candidate.shared_authors.join(", ")}. Abstract phrase
                        overlap: ${candidate.abstract_overlap}% (a text comparison, not a confidence
                        score).
                      </p>
                      <p>
                        <strong>Current abstract excerpt:</strong> ${submission.identity_review
                          ?.abstract_excerpt}
                      </p>
                      <p>
                        <strong>Earlier abstract excerpt:</strong> ${candidate.abstract_excerpt}
                      </p>
                      <p>
                        Please compare the papers before confirming a resubmission. Related work can
                        reuse abstract text.
                      </p>
                    </details>
                  `,
                )}
              `
            : nothing}
          ${submission.verified_at
            ? html`<p class="paper-slot__meta">
                Last confirmed ${submission.verified_at.slice(0, 10)}
              </p>`
            : nothing}
        `
      : html`<p class="paper-slot__note">
          Public metadata has not been confirmed yet. Private submissions may not be visible to
          AdminBot.
        </p>`}
  </aside>`;
}

export function renderPaperSlots(props: PaperSlotsProps) {
  if (props.loading && props.slots.length === 0) {
    return renderSkeleton({
      count: 5,
      label: "Loading this paper's checklist…",
      testId: "paper-slots-loading",
    });
  }

  // Asked for now and then, so on a lane tab they come after the checklist.
  const occasionalForms = html`${(!props.branch || props.branch === "core") &&
  props.slots.some((row) => row.slot.startsWith("feedback_"))
    ? renderPaperFeedback(props)
    : nothing}
  ${(!props.branch || props.branch === "core") &&
  props.slots.some((row) => isPaperImpactSlot(row.slot))
    ? renderPaperImpact({ ...props, paper: props.paper ?? { title: props.paperTitle ?? "" } })
    : nothing}`;
  return html`
    <div class="paper-slots" data-testid=${`paper-slots-${props.paperId}`}>
      ${!props.branch || props.branch === "venue" ? renderOpenReviewIdentity(props) : nothing}
      ${props.branch ? nothing : renderPaperDetails(props)}
      ${props.branch ? nothing : occasionalForms}
      ${props.branch
        ? nothing
        : html`<div class="paper-slots__filter">
            <span class="paper-slots__filter-text">
              All
              ${adminBotPaperSlots.filter(
                (slot) => !slot.startsWith("feedback_") && !isPaperImpactSlot(slot),
              ).length}
              fields are available at any project stage.
            </span>
          </div>`}
      ${adminBotPaperSlotChartOrder.map((branch) => {
        if (props.branch && branch !== props.branch) {
          return nothing;
        }
        // Every field is listed at once, settled ones included with their done pill rather than
        // vanishing, so the section reads as the branch's whole checklist. It used to be a
        // one-card-at-a-time deck, which hid five of six fields behind arrow clicks.
        // The feedback requests and the impact statement have their own forms above.
        const slots = topLevelSlots(branch).filter(
          (slot) => !slot.startsWith("feedback_") && !isPaperImpactSlot(slot),
        );
        const branchNumber = adminBotPaperFlowBranchNumber[branch];
        // The venue section still draws when it has no open field left: the ladder below it is
        // the half of that branch nobody fills in, and hiding it would hide the paper's position
        // in the venue cycle exactly when the cycle is the only thing still running.
        if (slots.length === 0 && !(branch === "venue" && (props.stages?.length ?? 0) > 0)) {
          return nothing;
        }
        // On a lane tab the tab itself is the heading, so the fields stand alone.
        if (props.branch) {
          return html`<section
            class="paper-slots__lane"
            data-testid=${`paper-slots-branch-${props.paperId}-${branch}`}
          >
            <div class="paper-slots__list">${renderGroupedSlots(props, slots)}</div>
            ${branch === "venue" ? renderStages(props) : nothing}
          </section>`;
        }
        return html`
          <details
            class=${`paper-slots__group ${branchNumber === null ? "paper-slots__group--trunk" : "paper-slots__group--branch"}`}
            data-testid=${`paper-slots-branch-${props.paperId}-${branch}`}
          >
            <summary class="paper-slots__group-head">
              <h4 class="paper-slots__group-title">
                <span class="paper-slots__group-icon" aria-hidden="true"
                  >${icons[BRANCH_ICONS[branch]]}</span
                >
                ${branchNumber === null
                  ? nothing
                  : html`<span class="paper-slots__branch-number">Branch ${branchNumber}</span>`}
                ${BRANCH_LABELS[branch]}
              </h4>
              <span class="paper-slots__group-chevron" aria-hidden="true"
                >${icons.chevronDown}</span
              >
            </summary>
            <p class="paper-slots__group-blurb">${BRANCH_BLURBS[branch]}</p>
            <div class="paper-slots__list">${renderGroupedSlots(props, slots)}</div>
            ${branch === "venue" ? renderStages(props) : nothing}
          </details>
        `;
      })}
      ${props.branch ? occasionalForms : nothing}
    </div>
  `;
}
