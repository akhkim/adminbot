// The evidence checklist inside a paper card: what each field offers, and what it says when the
// answer on file cannot be used.
import { render } from "lit";
import { describe, expect, it } from "vitest";
import { ADMINBOT_LAB_OVERLEAF_HOST } from "../../../../../extensions/adminbot/src/contracts/overleaf.js";
import type { PaperflowStageRow, PaperSlotRow } from "../api/papers.ts";
import { renderPaperSlots, type PaperDetailsProps, type PaperSlotsProps } from "./paper-slots.ts";

type Saved = {
  slot: string;
  input: { url?: string; value_text?: string; done?: boolean };
};

/**
 * `showAll` defaults to true here because most of these cases assert how one specific field
 * renders, and the card's default view deliberately hides fields that are still waiting on
 * upstream evidence. The filtering itself is covered by its own describe block below.
 */
/**
 * Render the card. Async only so the many `await draw(...)` call sites keep reading the same:
 * every field is in the light DOM as soon as `render()` returns.
 */
async function draw(
  slots: PaperSlotRow[],
  loading = false,
  extra: {
    stages?: PaperflowStageRow[];
    details?: PaperDetailsProps;
    showAll?: boolean;
    branch?: PaperSlotsProps["branch"];
    talkMaterials?: PaperSlotsProps["talkMaterials"];
  } = {},
) {
  const saved: Saved[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  render(
    renderPaperSlots({
      paperId: "p1",
      paperTitle: "Causal Garden Planning",
      slots,
      loading,
      showAllSlots: extra.showAll ?? true,
      onToggleShowAll: () => {},
      ...(extra.stages ? { stages: extra.stages } : {}),
      ...(extra.details ? { details: extra.details } : {}),
      ...(extra.branch ? { branch: extra.branch } : {}),
      ...(extra.talkMaterials ? { talkMaterials: extra.talkMaterials } : {}),
      onSaveSlot: (slot, input) => saved.push({ slot, input }),
    }),
    container,
  );
  return { container, saved };
}

function stage(fields: Partial<PaperflowStageRow> & { stage: string }): PaperflowStageRow {
  return { label: fields.stage, node: "RV", state: "upcoming", ...fields };
}

function row(fields: Partial<PaperSlotRow> & { slot: string }): PaperSlotRow {
  return { paper_id: "p1", status: "missing", nudge_count: 0, ...fields };
}

describe("renderPaperSlots", () => {
  it("unticks a box the service refused, rather than leaving it looking done", async () => {
    const slots = [row({ slot: "pi_approval" })];
    const { container, saved } = await draw(slots);
    const box = container.querySelector<HTMLInputElement>(
      '[data-testid="paper-slot-p1-pi_approval"]',
    )!;
    box.click();
    expect(saved).toEqual([{ slot: "pi_approval", input: { done: true } }]);
    // The refusal comes back as the same row, still missing; the redraw must put the box back.
    render(
      renderPaperSlots({
        paperId: "p1",
        paperTitle: "Causal Garden Planning",
        slots: [...slots],
        showAllSlots: true,
        onToggleShowAll: () => {},
        onSaveSlot: () => {},
      }),
      container,
    );
    expect(box.checked).toBe(false);
  });

  it("shows candidate evidence without presenting similarity as confirmed resubmission", async () => {
    const { container } = await draw([
      row({
        slot: "submission",
        status: "provided",
        url: "https://openreview.net/forum?id=Paper123",
        verified_by: "openreview",
        verified_title: "Causal Garden Planning",
        identity_review: {
          status: "limited",
          examined: 12,
          abstract_excerpt: "We study causal resource allocation.",
          candidates: [
            {
              id: "Earlier123",
              title: "Planning under uncertainty",
              abstract_excerpt: "We study allocation under interventions.",
              shared_authors: ["~Ada_Example1"],
              abstract_overlap: 78,
              created_at: "2025-09-01T00:00:00Z",
            },
          ],
        },
      }),
    ]);
    const panel = container.querySelector('[data-testid="openreview-identity"]');
    expect(panel?.textContent).toContain("Possible earlier version");
    expect(panel?.textContent).toContain("Search coverage is incomplete");
    expect(panel?.textContent?.replace(/\s+/gu, " ")).toContain("not a confidence score");
    expect(panel?.textContent).toContain("We study allocation under interventions.");
    expect(panel?.textContent).not.toContain("Resubmission reported by OpenReview");
  });
  it("shows title differences and explicit resubmission evidence above the checklist", async () => {
    const { container } = await draw([
      row({
        slot: "submission",
        status: "provided",
        url: "https://openreview.net/forum?id=Paper123",
        verified_by: "openreview",
        verified_title: "Causal Garden Planning: Revised",
        previous_submission_id: "Older123",
        verified_at: "2026-09-19T00:00:00Z",
      }),
    ]);
    const identity = container.querySelector('[data-testid="openreview-identity"]');
    expect(identity?.textContent).toContain("Title differs from AdminBot");
    expect(identity?.textContent).toContain("Resubmission reported by OpenReview");
    expect(identity?.querySelectorAll("a")[1].href).toBe(
      "https://openreview.net/forum?id=Older123",
    );
  });

  it("ignores punctuation/case differences and never equates absent history with a first submission", async () => {
    const { container } = await draw([
      row({
        slot: "submission",
        status: "provided",
        url: "https://openreview.net/forum?id=Paper123",
        verified_by: "openreview",
        verified_title: "CAUSAL: Garden Planning!",
      }),
    ]);
    const identity = container.querySelector('[data-testid="openreview-identity"]');
    expect(identity?.textContent).not.toContain("Title differs");
    expect(identity?.textContent).toContain("Resubmission history is unknown");
  });

  it("explains unconfirmed metadata without declaring a private submission invalid", async () => {
    const { container } = await draw([
      row({
        slot: "submission",
        status: "provided",
        url: "https://openreview.net/forum?id=Paper123",
      }),
    ]);
    expect(container.querySelector('[data-testid="openreview-identity"]')?.textContent).toContain(
      "Private submissions may not be visible",
    );
  });
  it("shows every slot when the card is expanded -- the checklist is still all there", async () => {
    const { container } = await draw([]);
    // The deck rework made a merged node a header row plus one child per half, so the four
    // second-halves became five child rows (both halves of "Published" are children now) and the
    // parent is a label with a status pill. The invariant that matters is unchanged: every field
    // in the registry is somewhere on the card.
    expect(container.querySelectorAll(".paper-slot")).toHaveLength(20);
    expect(container.querySelectorAll(".paper-slot__child")).toHaveLength(5);
  });

  it("draws the two halves of a node in one row rather than two", async () => {
    const { container } = await draw([]);
    expect(
      container.querySelector('a[href$="/papermentor#references?arr"]')?.textContent,
    ).toContain("Check ARR");
    // The submission page and its id are both node SB. Two rows made the card claim two steps.
    const parent = container.querySelector('[data-testid="paper-slot-row-p1-submission"]');
    expect(parent?.querySelector('[data-testid="paper-slot-child-p1-submission_id"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="paper-slot-row-p1-submission_id"]')).toBeNull();
  });

  it("titles a merged row after the node, not after whichever half is the parent", async () => {
    const { container } = await draw([]);
    const parent = container.querySelector('[data-testid="paper-slot-row-p1-overleaf_share"]');
    expect(parent?.querySelector(".paper-slot__label")?.textContent).toContain("Overleaf");
  });

  it("orders the sections as the chart numbers them: trunk, then Branch 1 to 4", async () => {
    const { container } = await draw([]);
    const branches = [...container.querySelectorAll("[data-testid^='paper-slots-branch-p1-']")].map(
      (node) => node.getAttribute("data-testid"),
    );
    expect(branches).toEqual([
      "paper-slots-branch-p1-core",
      "paper-slots-branch-p1-talk",
      "paper-slots-branch-p1-social",
      "paper-slots-branch-p1-archive",
      "paper-slots-branch-p1-venue",
    ]);
  });

  it("marks the trunk apart from the branches that hang off it", async () => {
    const { container } = await draw([]);
    const trunk = container.querySelector('[data-testid="paper-slots-branch-p1-core"]');
    const branch = container.querySelector('[data-testid="paper-slots-branch-p1-venue"]');
    expect(trunk?.classList.contains("paper-slots__group--trunk")).toBe(true);
    expect(branch?.classList.contains("paper-slots__group--branch")).toBe(true);
    // The chart's own edge label, so the card can be read beside the diagram.
    expect(branch?.querySelector(".paper-slots__branch-number")?.textContent).toContain("Branch 4");
  });

  it("has no rebuttal field: the bcc loop closes that stage now", async () => {
    const { container } = await draw([]);
    expect(container.querySelector('[data-testid="paper-slot-p1-rebuttal_doc"]')).toBeNull();
  });

  describe("the venue ladder", () => {
    const stages = [
      stage({
        stage: "reviews_out",
        label: "Reviews",
        state: "closed",
        closed_at: "2026-08-12T00:00:00.000Z",
        closed_by_subject: "ARR reviews available",
        closed_by: "email_bcc",
      }),
      stage({ stage: "rebuttal", label: "Rebuttal window", state: "closed", closed_by: "admin" }),
      stage({ stage: "decision", label: "Decision", state: "waiting" }),
      stage({ stage: "camera_ready", label: "Camera ready" }),
      stage({ stage: "conference", label: "Conference attendance" }),
    ];

    it("shows what closed a rung, so a stage that closed itself can be checked", async () => {
      const { container } = await draw([], false, { stages });
      const reviews = container.querySelector('[data-testid="paper-stage-p1-reviews_out"]');
      expect(reviews?.textContent).toContain("ARR reviews available");
    });

    it("says when OpenReview, not a forwarded mail, closed a rung", async () => {
      const closedByOpenReview = stages.map((rung) =>
        rung.stage === "rebuttal" ? { ...rung, closed_by: "openreview" as const } : rung,
      );
      const { container } = await draw([], false, { stages: closedByOpenReview });
      const rebuttal = container.querySelector('[data-testid="paper-stage-p1-rebuttal"]');
      expect(rebuttal?.textContent).toContain("Seen on OpenReview");
    });

    it("names the one rung anybody can act on, and what the action is", async () => {
      const { container } = await draw([], false, { stages });
      const decision = container.querySelector('[data-testid="paper-stage-p1-decision"]');
      expect(decision?.textContent).toContain("forward the venue email when it lands");
    });

    it("offers no control at all: nothing a person does closes these", async () => {
      const { container } = await draw([], false, { stages });
      const ladder = container.querySelector('[data-testid="paper-stages-p1"]');
      expect(ladder?.querySelectorAll("input, select, button")).toHaveLength(0);
    });

    it("distinguishes not-yet-reached from waiting, rather than collapsing both to blank", async () => {
      const { container } = await draw([], false, { stages });
      // Otherwise an unsubmitted paper looks like one whose decision is overdue.
      const upcoming = container.querySelector('[data-testid="paper-stage-p1-camera_ready"]');
      expect(upcoming?.classList.contains("paper-stage--upcoming")).toBe(true);
    });

    it("is absent entirely when the card has no stage data", async () => {
      const { container } = await draw([]);
      expect(container.querySelector('[data-testid="paper-stages-p1"]')).toBeNull();
    });
  });

  describe("the paper's own details", () => {
    const details = (onSaveDetails?: PaperDetailsProps["onSaveDetails"]): PaperDetailsProps => ({
      authors: ["Ada Lovelace", "Rahul Babu Shrestha"],
      feedbackGivers: ["Bernhard Schölkopf"],
      venue: "ICLR 2027",
      authorRoles: "Ada ran the experiments. Rahul built the dataset.",
      ...(onSaveDetails ? { onSaveDetails } : {}),
    });

    it("lets an author edit the author list, which decides who the stage emails reach", async () => {
      const saves: unknown[] = [];
      const { container } = await draw([], false, {
        details: details((next) => saves.push(next)),
      });
      const field = container.querySelector<HTMLInputElement>('[data-testid="paper-authors-p1"]');
      expect(field?.value).toBe("Ada Lovelace, Rahul Babu Shrestha");
      field!.value = "Rahul Babu Shrestha, Ada Lovelace";
      field!.dispatchEvent(new Event("change"));
      expect(saves).toEqual([
        expect.objectContaining({ authors: ["Rahul Babu Shrestha", "Ada Lovelace"] }),
      ]);
    });

    it("keeps feedback givers apart from authors", async () => {
      const { container } = await draw([], false, { details: details(() => {}) });
      const givers = container.querySelector<HTMLInputElement>(
        '[data-testid="paper-feedback-givers-p1"]',
      );
      expect(givers?.value).toBe("Bernhard Schölkopf");
    });

    it("stores the aimed conference as an orderable wish list", async () => {
      const saves: Array<{ venue: string }> = [];
      const { container } = await draw([], false, {
        details: details((next) => saves.push(next)),
      });
      const chips = [...container.querySelectorAll(".venue-chip__name")].map(
        (chip) => chip.textContent ?? "",
      );
      expect(chips).toEqual(["ICLR 2027"]);
      const add = container.querySelector<HTMLInputElement>('[data-testid="paper-venue-add-p1"]');
      add!.value = "NeurIPS 2027";
      add!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      expect(saves[0]?.venue).toBe("ICLR 2027, NeurIPS 2027");
      // The box clears so the next venue is one type away.
      expect(add!.value).toBe("");
    });

    it("removes a venue from the wish list", async () => {
      const saves: Array<{ venue: string }> = [];
      const { container } = await draw([], false, {
        details: details((next) => saves.push(next)),
      });
      container
        .querySelector<HTMLButtonElement>('[data-testid="paper-venue-remove-p1-0"]')
        ?.click();
      expect(saves[0]?.venue).toBe("");
    });

    it("reorders the wish list by drag, because the first item is the aim", async () => {
      const saves: Array<{ venue: string }> = [];
      const { container } = await draw([], false, {
        details: {
          ...details((next) => saves.push(next)),
          venue: "ICLR 2027, NeurIPS 2027",
        },
      });
      // jsdom ships no DragEvent, so the transfer object rides along manually -- only
      // preventDefault and the move effect matter to these handlers.
      const transfer = {
        effectAllowed: "",
        dropEffect: "",
        setData: () => {},
        getData: () => "",
      };
      const fire = (type: string, target: Element) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        (event as unknown as { dataTransfer: unknown }).dataTransfer = transfer;
        target.dispatchEvent(event);
      };
      const chips = () => [...container.querySelectorAll(".venue-chip")];
      fire("dragstart", chips()[1]!);
      fire("drop", chips()[0]!);
      fire("dragend", chips()[0]!);
      expect(saves[0]?.venue).toBe("NeurIPS 2027, ICLR 2027");
    });

    it("shows the wish list read-only to somebody who may not edit", async () => {
      const { container } = await draw([], false, { details: details() });
      expect(container.querySelector('[data-testid="paper-venue-add-p1"]')).toBeNull();
      expect(container.textContent).toContain("ICLR 2027");
    });

    it("takes what each author does as a paragraph, and sends it with the save", async () => {
      const saves: Array<{ authorRoles: string }> = [];
      const { container } = await draw([], false, {
        details: details((next) => saves.push(next)),
      });
      const roles = container.querySelector<HTMLTextAreaElement>(
        '[data-testid="paper-author-roles-p1"]',
      );
      expect(roles?.value).toBe("Ada ran the experiments. Rahul built the dataset.");
      roles!.value = "  Ada wrote §4. Zhijing advised throughout.  ";
      roles!.dispatchEvent(new Event("change"));
      // Trimmed on the way out, so a paragraph of whitespace is not a filled-in field.
      expect(saves[0]?.authorRoles).toBe("Ada wrote §4. Zhijing advised throughout.");
      // The rest of the details ride along unchanged rather than being cleared.
      expect(saves[0]).toMatchObject({ venue: "ICLR 2027" });
    });

    it("shows the contributions paragraph read-only to somebody who may not edit", async () => {
      const { container } = await draw([], false, { details: details() });
      expect(container.querySelector('[data-testid="paper-author-roles-p1"]')).toBeNull();
      expect(container.textContent).toContain("Ada ran the experiments.");
    });

    it("drops blank entries rather than storing an author nobody can resolve", async () => {
      const saves: Array<{ authors: string[] }> = [];
      const { container } = await draw([], false, {
        details: details((next) => saves.push(next)),
      });
      const field = container.querySelector<HTMLInputElement>('[data-testid="paper-authors-p1"]');
      field!.value = "Ada Lovelace, , Rahul Babu Shrestha,";
      field!.dispatchEvent(new Event("change"));
      expect(saves[0]?.authors).toEqual(["Ada Lovelace", "Rahul Babu Shrestha"]);
    });

    it("renders read-only for somebody who may not edit the paper", async () => {
      const { container } = await draw([], false, { details: details() });
      expect(container.querySelector('[data-testid="paper-authors-p1"]')).toBeNull();
      expect(container.querySelector(".paper-detail__readonly")?.textContent).toContain(
        "Ada Lovelace",
      );
    });
  });

  it("renders a link slot as a URL box and a bool slot as a checkbox", async () => {
    const { container } = await draw([]);
    const link = container.querySelector<HTMLInputElement>(
      '[data-testid="paper-slot-p1-overleaf_share"]',
    );
    const bool = container.querySelector<HTMLInputElement>(
      '[data-testid="paper-slot-p1-pdf_ready"]',
    );
    expect(link?.type).toBe("url");
    expect(bool?.type).toBe("checkbox");
  });

  it("sends the value, never a status -- the service decides what counts as provided", async () => {
    const { container, saved } = await draw([
      row({ slot: "feedback_arr" }),
      row({ slot: "feedback_arxiv" }),
      row({ slot: "feedback_camera_ready" }),
    ]);
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="paper-slot-p1-project_folder"]',
    );
    if (!input) throw new Error("no input");
    input.value = "https://docs.google.com/document/d/x";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(saved).toEqual([
      { slot: "project_folder", input: { url: "https://docs.google.com/document/d/x" } },
    ]);
  });

  it("keeps a refused link on screen next to the reason", async () => {
    const { container } = await draw([
      row({
        slot: "arxiv",
        status: "invalid",
        url: "https://arxiv.org/pdf/1",
        invalid_reason: "the link must be a /abs/ URL",
      }),
    ]);
    const field = container.querySelector<HTMLInputElement>('[data-testid="paper-slot-p1-arxiv"]');
    expect(field?.value).toBe("https://arxiv.org/pdf/1");
    expect(container.textContent).toContain("the link must be a /abs/ URL");
  });

  it("keeps slots visually open and editable before prerequisites", async () => {
    // The "Waiting on X" line, the "unblocks Y" line and the host/path spec were three rows of
    // small grey type under every field. The dimming carries the same meaning without turning the
    // card into a dependency graph.
    const { container } = await draw([]);
    const overleaf = container.querySelector('[data-testid="paper-slot-row-p1-overleaf_share"]');
    expect(overleaf?.className).not.toContain("paper-slot--blocked");
    expect(overleaf?.querySelector<HTMLInputElement>("input")?.disabled).toBe(false);
    expect(overleaf?.textContent).not.toContain("Waiting on");
    expect(overleaf?.textContent).not.toContain("unblocks");
  });

  it("stops asking once the upstream slot is in", async () => {
    const { container } = await draw([row({ slot: "project_folder", status: "provided" })]);
    const overleaf = container.querySelector('[data-testid="paper-slot-row-p1-overleaf_share"]');
    expect(overleaf?.className).not.toContain("paper-slot--blocked");
  });

  it("opens the social drafts on a compiled PDF, with no arXiv link in sight", async () => {
    // An announcement is written from the paper, so it is reachable here. Whether the lab is
    // *asking* for it yet is a separate question, and the nudge sweep answers it.
    const { container } = await draw([row({ slot: "pdf_ready", status: "provided" })]);
    for (const slot of ["x_draft", "linkedin_draft"]) {
      expect(
        container.querySelector(`[data-testid="paper-slot-row-p1-${slot}"]`)?.className,
      ).not.toContain("paper-slot--blocked");
    }
  });

  it("locks a waived slot and says who lifted it", async () => {
    const { container } = await draw([
      row({
        slot: "poster",
        status: "waived",
        waived_reason: "no poster session",
      }),
    ]);
    const field = container.querySelector<HTMLInputElement>('[data-testid="paper-slot-p1-poster"]');
    expect(field?.disabled).toBe(true);
    expect(container.textContent).toContain("no poster session");
  });

  it("marks the advisory slot optional, since nothing waits on it", async () => {
    const { container } = await draw([]);
    const sheet = container.querySelector('[data-testid="paper-slot-row-p1-backend_sheet"]');
    expect(sheet?.textContent).toContain("optional");
  });

  it("renders the credential as a password field and never echoes it back", async () => {
    const { container } = await draw([row({ slot: "arxiv_paper_password", status: "provided" })]);
    const field = container.querySelector<HTMLInputElement>(
      '[data-testid="paper-slot-p1-arxiv_paper_password"]',
    );
    expect(field?.type).toBe("password");
    // The service only returns the value to an author or an admin, and even then the card has no
    // reason to put it on screen -- "on file" is the whole answer.
    expect(field?.value).toBe("");
    expect(field?.placeholder).toContain("On file");
  });

  it("gives the enum slot a state and a place, and locks the place until a state is picked", async () => {
    const { container, saved } = await draw([
      row({ slot: "feedback_arr" }),
      row({ slot: "feedback_arxiv" }),
      row({ slot: "feedback_camera_ready" }),
    ]);
    const state = container.querySelector<HTMLSelectElement>(
      '[data-testid="paper-slot-p1-poster_physical"]',
    );
    const note = container.querySelector<HTMLInputElement>(
      '[data-testid="paper-slot-note-p1-poster_physical"]',
    );
    expect(state?.tagName).toBe("SELECT");
    expect(note?.disabled).toBe(true);
    if (!state) throw new Error("no state control");
    state.value = "printed";
    state.dispatchEvent(new Event("change", { bubbles: true }));
    expect(saved[0]).toMatchObject({ slot: "poster_physical", input: { value_text: "printed" } });
  });

  it("shows a derived gate as a readout, since the service refuses a direct write", async () => {
    const { container } = await draw([]);
    const gate = container.querySelector<HTMLInputElement>('[data-testid="paper-slot-p1-x_draft"]');
    expect(gate?.disabled).toBe(true);
    expect(
      container.querySelector('[data-testid="paper-slot-row-p1-x_draft"]')?.textContent,
    ).toContain("Waiting on an approved draft");
  });

  it("shows the accepted shape on a link slot, from the same rules the service enforces", async () => {
    const { container } = await draw([]);
    const overleaf = container.querySelector('[data-testid="paper-slot-row-p1-overleaf_share"]');
    // The read-only half is shown on the lab's own instance -- the example is steering, not just
    // shape.
    expect(overleaf?.textContent).toContain(`${ADMINBOT_LAB_OVERLEAF_HOST}/read/`);
  });
});

describe("a branch section opened from its lane tab", () => {
  const cards = (container: HTMLElement, branch: string) => [
    ...container.querySelectorAll<HTMLElement>(
      `[data-testid="paper-slots-branch-p1-${branch}"] [data-testid^="paper-slot-row-p1-"]`,
    ),
  ];

  it("is a plain list when a tab picked it, and stays folded with no tab", async () => {
    const tabbed = await draw([], false, { branch: "archive" });
    const section = tabbed.container.querySelector('[data-testid="paper-slots-branch-p1-archive"]');
    expect(section).not.toBeNull();
    expect(section?.closest("details")).toBeNull();
    const untabbed = await draw([]);
    const sections = [
      ...untabbed.container.querySelectorAll<HTMLDetailsElement>("details.paper-slots__group"),
    ];
    expect(sections.length).toBeGreaterThan(1);
    expect(sections.every((entry) => !entry.open)).toBe(true);
  });

  // The old deck showed one card and a "1 / 6" counter, and the other five sat behind arrows.
  it("lists every field at once, with no pager", async () => {
    const { container } = await draw([], false, { branch: "archive" });
    const shown = cards(container, "archive");
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.every((card) => card.closest("[hidden]") === null)).toBe(true);
    expect(container.querySelector('[aria-label="Next field"]')).toBeNull();
    expect(container.textContent).not.toMatch(/\b1 \/ \d+\b/u);
  });

  it("shows each branch's whole checklist on its own tab", async () => {
    for (const branch of ["core", "venue", "archive", "talk", "social"] as const) {
      const all = await draw([]);
      const tabbed = await draw([], false, { branch });
      expect(cards(tabbed.container, branch).length, branch).toBe(
        cards(all.container, branch).length,
      );
      all.container.remove();
      tabbed.container.remove();
    }
  });
});

describe("renderPaperSlots -- only what is ready", () => {
  it("keeps every field in the deck rather than hiding what is not ready", async () => {
    // This reverses the old working-set rule, deliberately: 25 boxes was a wall only while they
    // were a grid, and the deck shows one card at a time with arrows through the rest. A settled
    // field keeps rendering with its done pill, so paging back reviews the history too.
    const { container } = await draw([], false, { showAll: false });
    expect(container.querySelectorAll(".paper-slot")).toHaveLength(20);
  });

  it("includes what opens next, not only what is unblocked today", async () => {
    // overleaf_share waits on project_folder alone, so it is the next thing to open and is
    // worth showing now -- it is what makes the sequence legible.
    const { container } = await draw([], false, { showAll: false });
    expect(container.querySelector('[data-testid="paper-slot-p1-overleaf_share"]')).not.toBeNull();
  });

  it("keeps far-off work in the deck, marked as waiting rather than removed", async () => {
    const { container } = await draw([], false, { showAll: false });
    // arxiv sits behind several unfinished slots. It is still a card in the deck -- the deck says
    // what it waits on rather than dropping it, which is what makes flipping through the branch a
    // picture of the whole process.
    expect(container.querySelector('[data-testid="paper-slot-p1-arxiv"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="paper-slot-p1-project_folder"]')).not.toBeNull();
  });

  it("reveals the next field once its upstream is provided", async () => {
    const { container } = await draw(
      [
        row({
          slot: "project_folder",
          status: "provided",
          url: "https://docs.google.com/document/d/x",
        }),
      ],
      false,
      { showAll: false },
    );
    expect(container.querySelector('[data-testid="paper-slot-p1-overleaf_share"]')).not.toBeNull();
  });

  it("keeps a wrong answer on screen so it can be corrected", async () => {
    // An invalid value is shown even when its branch is otherwise out of reach: hiding it would
    // leave a paper permanently "needs fixing" with nowhere to fix it.
    const { container } = await draw(
      [row({ slot: "arxiv", status: "invalid", url: "nope", invalid_reason: "that is not a URL" })],
      false,
      { showAll: false },
    );
    expect(container.querySelector('[data-testid="paper-slot-p1-arxiv"]')).not.toBeNull();
  });

  it("keeps a finished field in the deck", async () => {
    const { container } = await draw(
      [
        row({
          slot: "project_folder",
          status: "provided",
          url: "https://docs.google.com/document/d/x",
        }),
      ],
      false,
      { showAll: false },
    );
    // Finished fields stay in the deck with their done pill: the deck is the branch's history as
    // well as its to-do list.
    expect(container.querySelector('[data-testid="paper-slot-p1-project_folder"]')).not.toBeNull();
  });

  it("explains that all fields are available at any project stage", async () => {
    const { container } = await draw([], false, { showAll: false });
    expect(container.querySelector(".paper-slots__filter-text")?.textContent).toContain(
      "available at any project stage",
    );
  });
});

describe("social draft gates", () => {
  it("opens the drafting tool instead of offering a checkbox nobody can tick", async () => {
    // The gate reads its truth from paper_social_drafts, so a checkbox here could only ever
    // disagree with it. What the author wants when they click it is the drafting tool.
    const opened: string[] = [];
    const container = document.createElement("div");
    document.body.append(container);
    render(
      renderPaperSlots({
        paperId: "p1",
        slots: [],
        loading: false,
        showAllSlots: true,
        onSaveSlot: () => {},
        onOpenDraft: (platform) => opened.push(platform),
      }),
      container,
    );
    const gate = container.querySelector<HTMLButtonElement>(
      '[data-testid="paper-slot-p1-linkedin_draft"]',
    );
    expect(gate?.tagName).toBe("BUTTON");
    gate?.click();
    expect(opened).toEqual(["linkedin"]);
  });

  it("offers OpenReview To Tweet beside the X post's own button, and only when asked to", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const draw = (withTool: boolean, opened: string[]) =>
      render(
        renderPaperSlots({
          paperId: "p1",
          slots: [],
          loading: false,
          showAllSlots: true,
          onSaveSlot: () => {},
          onOpenDraft: (platform) => opened.push(platform),
          ...(withTool ? { onOpenOpenReviewTweet: () => opened.push("openreview") } : {}),
        }),
        container,
      );
    const opened: string[] = [];

    // A member's card: the host passes no handler, so there is no button to press.
    draw(false, opened);
    expect(container.querySelector('[data-testid="paper-slot-p1-openreview-tweet"]')).toBeNull();

    draw(true, opened);
    const tool = container.querySelector<HTMLButtonElement>(
      '[data-testid="paper-slot-p1-openreview-tweet"]',
    );
    expect(tool?.textContent?.trim()).toBe("Draft from OpenReview");
    // Beside the X post's "Write the draft", not the LinkedIn one.
    expect(tool?.previousElementSibling?.getAttribute("data-testid")).toMatch(/^paper-slot-p1-x/);
    tool?.click();
    expect(opened).toEqual(["openreview"]);
  });
});

describe("field guidance", () => {
  it("shows a worked example rather than the shape of a URL", async () => {
    // "https://…" tells someone what a URL looks like, which they knew, and nothing about
    // which URL. The arXiv slot is the sharpest case: /abs/ and /pdf/ are both valid URLs.
    const { container } = await draw([]);
    const arxiv = container.querySelector<HTMLInputElement>('[data-testid="paper-slot-p1-arxiv"]');
    expect(arxiv?.placeholder).toBe("https://arxiv.org/abs/2306.05836");
    expect(arxiv?.placeholder).not.toBe("https://…");
  });

  it("gives the submission id a real specimen, not 'e.g. 4821'", async () => {
    const { container } = await draw([]);
    const id = container.querySelector<HTMLInputElement>(
      '[data-testid="paper-slot-p1-submission_id"]',
    );
    expect(id?.placeholder).toBe("Ax7Kq2Lm9P");
  });

  it("puts a help control on every field, including the checkbox ones", async () => {
    const { container } = await draw([]);
    // Every field, not every row. A merged node renders as a header row plus one child per half,
    // and the header is a label and a pill rather than a field -- so it is the children that must
    // each keep their guidance, which is the thing a merged row could quietly lose.
    const fields = [...container.querySelectorAll(".paper-slot, .paper-slot__child")].filter(
      (row) => !row.querySelector(".paper-slot__children"),
    );
    const withoutHelp = fields.filter((row) => !row.querySelector(".paper-slot__help"));
    expect(withoutHelp).toEqual([]);
    expect(fields.length).toBeGreaterThan(20);
  });

  // A question mark next to a field reads as a query about the field; an "i" says there is an
  // explanation here, which is what the badge actually offers.
  it("marks the help badge with an info glyph, not a question mark", async () => {
    const { container } = await draw([]);
    const badge = container.querySelector<HTMLElement>(
      '[data-testid="paper-slot-help-p1-overleaf_share"]',
    );
    expect(badge?.textContent?.trim()).toBe("i");
    expect(badge?.getAttribute("aria-label")).toContain("Overleaf share edit link");
  });

  it("explains in the popover what to put, and repeats the example", async () => {
    const { container } = await draw([]);
    const help = container.querySelector(
      '[data-testid="paper-slot-help-p1-overleaf_share"]',
    )?.parentElement;
    expect(help?.textContent).toContain("link sharing");
    expect(help?.textContent).toContain("Treat it as a credential");
    expect(help?.textContent).toContain("overleaf.com/1234567890abcdefghijkl");
  });

  it("offers only the two share links for Overleaf, never the project URL", async () => {
    const { container } = await draw([]);
    const overleaf = container.querySelector('[data-testid="paper-slot-row-p1-overleaf_share"]');
    expect(overleaf?.querySelector(".paper-slot__label")?.textContent).toContain("Overleaf");
    expect(
      overleaf?.querySelector('[data-testid="paper-slot-child-p1-overleaf_view"]'),
    ).toBeTruthy();
    expect(container.querySelector('[data-testid="paper-slot-p1-overleaf_edit"]')).toBeNull();
    expect(container.textContent).not.toContain("Overleaf project link");
    expect(container.textContent).not.toContain("/project/");
  });
  // `pi_approval` is the only slot the authors cannot act on. Before this it looked like any other
  // unfilled field -- "Missing", and the word "the PI" in grey -- so a paper that was genuinely on
  // her desk read as one nobody had picked up. The condition is the same one that puts it on her
  // queue (contracts/paper-slots.ts), so the two screens cannot disagree.
  describe("the PI's gate, as the authors see it", () => {
    const atGate = [
      row({ slot: "drive_pdf_arxiv", status: "provided", url: "https://drive.example/p.pdf" }),
      row({ slot: "authors_ack", status: "provided", provided_at: "2026-09-08T10:00:00.000Z" }),
    ];

    it("reports readiness without claiming notification delivery", async () => {
      const { container } = await draw(atGate);
      const note = container.querySelector('[data-testid="paper-slot-pi-sent-p1"]');
      expect(note?.textContent).toContain("Ready for PI approval");
      expect(note?.textContent).toContain("does not confirm a notification was delivered");
      expect(note?.textContent).not.toContain("Sent to Zhijing");
      expect(note?.textContent).toContain("2026-09-08");
    });

    it("says nothing about her until the package is actually prepared", async () => {
      const { container } = await draw([
        row({ slot: "drive_pdf_arxiv", status: "provided", url: "https://drive.example/p.pdf" }),
      ]);
      expect(container.querySelector('[data-testid="paper-slot-pi-sent-p1"]')).toBeNull();
      // Still the plain owner line, so the row does not claim a hand-off that has not happened.
      const parent = container.querySelector('[data-testid="paper-slot-row-p1-pi_approval"]');
      expect(parent?.textContent).toContain("the PI");
    });

    it("stops saying it once she has ticked it", async () => {
      const { container } = await draw([
        ...atGate,
        row({ slot: "pi_approval", status: "provided" }),
      ]);
      expect(container.querySelector('[data-testid="paper-slot-pi-sent-p1"]')).toBeNull();
    });
  });
});

describe("paper feedback requests", () => {
  it("offers three queue actions and preserves a reason and deadline times", async () => {
    const { container, saved } = await draw([
      row({ slot: "feedback_arr" }),
      row({ slot: "feedback_arxiv" }),
      row({ slot: "feedback_camera_ready" }),
    ]);
    const forms = container.querySelectorAll<HTMLFormElement>(
      '[data-testid="paper-feedback"] form',
    );
    expect(forms.length).toBe(3);
    const form = forms[0];
    (form.elements.namedItem("url") as HTMLInputElement).value =
      "https://www.overleaf.com/read/synthetic";
    (form.elements.namedItem("reason") as HTMLTextAreaElement).value =
      "Please check the experiments before ARR submission";
    (form.elements.namedItem("soft") as HTMLInputElement).value = "2027-01-01T10:00";
    (form.elements.namedItem("hard") as HTMLInputElement).value = "2027-01-02T10:00";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(saved[0].slot).toBe("feedback_arr");
    const request = JSON.parse(saved[0].input.value_text!);
    expect(request.reason).toContain("experiments");
    expect(Date.parse(request.soft_deadline)).toBeLessThan(Date.parse(request.hard_deadline));
  });
  it("rejects reversed deadlines without clearing the draft", async () => {
    const { container, saved } = await draw([
      row({ slot: "feedback_arr" }),
      row({ slot: "feedback_arxiv" }),
      row({ slot: "feedback_camera_ready" }),
    ]);
    const form = container.querySelector<HTMLFormElement>('[data-testid="paper-feedback"] form')!;
    (form.elements.namedItem("url") as HTMLInputElement).value = "https://example.com/draft";
    (form.elements.namedItem("reason") as HTMLTextAreaElement).value = "Check claims";
    (form.elements.namedItem("soft") as HTMLInputElement).value = "2027-02-02T10:00";
    (form.elements.namedItem("hard") as HTMLInputElement).value = "2027-02-01T10:00";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(saved).toHaveLength(0);
    expect(form.querySelector('[role="alert"]')?.textContent).toContain("cannot follow");
    expect((form.elements.namedItem("reason") as HTMLTextAreaElement).value).toBe("Check claims");
  });
  it("shows confirmed queued state and allows removing a late request", async () => {
    const { container, saved } = await draw([
      row({
        slot: "feedback_arxiv",
        status: "provided",
        value_text: JSON.stringify({
          reason: "Check abstract",
          url: "https://example.com/draft",
          hard_deadline: "2000-01-01T00:00:00Z",
        }),
      }),
    ]);
    const card = container.querySelector('[data-testid="paper-feedback"]')!;
    expect(card.textContent).toContain("Queued: arXiv feedback");
    expect(card.textContent).toContain("soft submission");
    const remove = [...card.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Remove"),
    )!;
    remove.click();
    expect(saved).toEqual([{ slot: "feedback_arxiv", input: { value_text: "" } }]);
  });
});

it("starts checklist branches collapsed without hiding their headings", async () => {
  const { container } = await draw([row({ slot: "overleaf_share", status: "missing" })]);
  const branches = [
    ...container.querySelectorAll<HTMLDetailsElement>("details.paper-slots__group"),
  ];
  expect(branches.length).toBeGreaterThan(0);
  expect(branches.every((branch) => !branch.open)).toBe(true);
  expect(branches.every((branch) => branch.querySelector("summary")?.textContent?.trim())).toBe(
    true,
  );
});

describe("the slides field's mega deck note", () => {
  const note = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-testid="paper-slot-talk-materials-p1"]');

  it("links the topic's mega deck and Quick Pointers, add-only", async () => {
    const { container } = await draw([row({ slot: "slides" })], false, {
      talkMaterials: {
        topicLabel: "causality",
        megaDeckUrl: "https://slides.example.test/causality-deck",
        quickpointersUrl: "https://docs.example.test/pointers",
        decksIndexUrl: "https://docs.example.test/pointers",
      },
    });
    const links = [...(note(container)?.querySelectorAll("a") ?? [])].map((a) => [
      a.textContent?.trim(),
      a.getAttribute("href"),
    ]);
    expect(links).toEqual([
      ["causality mega deck", "https://slides.example.test/causality-deck"],
      ["Quick Pointers", "https://docs.example.test/pointers"],
    ]);
    expect(note(container)?.textContent).toContain("never delete");
  });

  it("links the list of decks when no topic matched", async () => {
    const { container } = await draw([row({ slot: "slides" })], false, {
      talkMaterials: {
        quickpointersUrl: "https://docs.example.test/pointers",
        decksIndexUrl: "https://drive.example.test/decks",
      },
    });
    const deckList = note(container)?.querySelector("a");
    expect(deckList?.textContent?.trim()).toBe("list of decks");
    expect(deckList?.getAttribute("href")).toBe("https://drive.example.test/decks");
  });

  it("draws nothing when the service sent no links", async () => {
    const { container } = await draw([row({ slot: "slides" })]);
    expect(note(container)).toBeNull();
  });
});

describe("the Overleaf ownership note", () => {
  const note = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-testid="paper-slot-overleaf-owner-p1"]');

  it("sits under the Overleaf links and names who can own the project", async () => {
    const { container } = await draw([row({ slot: "overleaf_share" })]);
    const text = note(container)?.textContent?.replace(/\s+/gu, " ") ?? "";
    expect(text).toContain("ETH email");
    expect(text).toContain("Felix Hu (fhu), Samuel Simko or Zhijing Jin");
    expect(text).toContain("Leonhard Waibl");
  });

  it("is drawn once, not under every field", async () => {
    const { container } = await draw([row({ slot: "overleaf_share" }), row({ slot: "slides" })]);
    expect(container.querySelectorAll('[data-testid^="paper-slot-overleaf-owner-"]')).toHaveLength(
      1,
    );
  });
});

it("distinguishes private drafts from approvals without counting superseded copies", () => {
  const root = document.createElement("div");
  const draw = (status: "draft" | "circulated") =>
    render(
      renderPaperSlots({
        paperId: "p1",
        slots: [],
        drafts: [
          { platform: "x", status },
          { platform: "linkedin", status: "superseded" },
        ],
        showAllSlots: true,
        loading: false,
        onSaveSlot: () => {},
        onOpenDraft: () => {},
      }),
      root,
    );
  const row = (name: string) =>
    root.querySelector(`[data-testid="paper-slot-row-p1-${name}_draft"]`)?.textContent;
  draw("draft");
  expect(row("x")).toContain("Draft saved");
  expect(row("x")).toContain("Review draft");
  expect(row("linkedin")).toContain("Write the draft");
  draw("circulated");
  expect(row("x")).toContain("Awaiting approval");
  expect(
    root.querySelector('[data-testid="paper-slot-row-p1-x_draft"] .paper-slot__pill')?.textContent,
  ).toBe("Awaiting approval");
});
