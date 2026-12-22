import { afterEach, expect, it, vi } from "vitest";
import { tabFromPath } from "../../navigation.ts";
import { canAccessTab, resolveAccessibleTab, visibleTabsForMember } from "../access.ts";
import { PaperMentorView, resetPaperMentorSessionState } from "./papermentor.ts";
import type { ReferenceChecker } from "./reference-checker.ts";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  resetPaperMentorSessionState();
  history.replaceState(null, "", "/papermentor");
});

/** Opens the page on one view, as a link to it would. */
function openView(view: string): void {
  resetPaperMentorSessionState();
  history.replaceState(null, "", `/papermentor#${view}`);
}

const PANELS = [
  "papermentor-review",
  "papermentor-references",
  "papermentor-reviews",
  "papermentor-submissions",
];

/** The panels a member can see: rendered and not hidden. */
function visiblePanels(el: PaperMentorView): string[] {
  return PANELS.filter((id) => {
    const panel = el.shadowRoot!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return panel !== null && !panel.hidden;
  });
}

function tabs(el: PaperMentorView): string[] {
  return [...el.shadowRoot!.querySelectorAll<HTMLElement>("[role='tab']")].map(
    (tab) => tab.dataset.view!,
  );
}

const ENABLED = {
  enabled: true,
  model_provider: "OpenRouter",
  venues: [],
  max_zip_bytes: null,
  checks_references: true,
  reference_checkers: ["references-validation"],
};

const REVIEW = {
  id: "pm_0123456789abcdef",
  label: "Synthetic Paper",
  venue: "iclr_2026",
  status: "reviewed",
  created_at: "2026-11-10T12:00:00.000Z",
  comments: 3,
  by_severity: { critical: 1, warning: 2 },
  pdf: true,
  files: ["commented_zip", "reviewed_pdf", "report"],
  downloads: [
    { kind: "commented_zip", filename: "Synthetic-Paper.papermentor.zip" },
    { kind: "reviewed_pdf", filename: "Synthetic-Paper.reviewed.pdf" },
    { kind: "report", filename: "Synthetic-Paper.review.md" },
  ],
};

function json(body: unknown, ok = true) {
  return { ok, json: async () => body, headers: new Headers() };
}

function server(overview: Record<string, unknown>) {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push([url, init]);
    if (init?.method === "POST") {
      return json({ review: { ...REVIEW, status: "queued", files: [], downloads: [] } });
    }
    return json(overview);
  });
  vi.stubGlobal("fetch", fetcher);
  return { calls, fetcher };
}

async function mount() {
  const el = new PaperMentorView();
  el.baseUrl = "http://localhost:8765";
  el.sessionToken = "synthetic-member";
  document.body.append(el);
  await el.updateComplete;
  return el;
}

function button(el: PaperMentorView, text: string) {
  return [...el.shadowRoot!.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
}

it("is a full-member tab", () => {
  expect(canAccessTab("adminbotPaperMentor", "member", "member")).toBe(true);
  expect(canAccessTab("adminbotPaperMentor", "admin", "admin")).toBe(true);
  expect(canAccessTab("adminbotPaperMentor", "member", "trial")).toBe(false);
  expect(canAccessTab("adminbotPaperMentor", "member", "external_collaborator")).toBe(false);
  expect(canAccessTab("adminbotPaperMentor", "anonymous")).toBe(false);
  // Set up for one member, and this is not them: gone from the sidebar and by its address.
  for (const role of ["member", "admin"] as const) {
    expect(visibleTabsForMember(["adminbotPaperMentor"], role, [], role, true)).toEqual([]);
    expect(resolveAccessibleTab("adminbotPaperMentor", role, role, true)).toBe("dashboard");
    expect(resolveAccessibleTab("adminbotPaperMentor", role, role)).toBe("adminbotPaperMentor");
  }
});

it("drops the review form without a setup notice when PaperMentor is off, and still lists reviews", async () => {
  server({
    enabled: false,
    model_provider: null,
    venues: [],
    max_zip_bytes: null,
    checks_references: false,
    reference_checkers: ["references-validation"],
    reviews: [REVIEW],
  });
  openView("reviews");
  const el = await mount();
  await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain("Synthetic Paper"));
  expect(tabs(el)).toEqual(["references", "reviews"]);
  expect(el.shadowRoot!.textContent).not.toContain("not set up");
  expect(el.shadowRoot!.querySelector("input[type='file']")).toBeNull();
  expect(el.shadowRoot!.textContent).toContain("Synthetic Paper");
  expect(el.shadowRoot!.textContent).toContain("3 comments · 1 critical · 2 warnings");
  // The PDF-only reference check works without PaperMentor installed.
  expect(el.shadowRoot!.querySelector("adminbot-reference-checker")).not.toBeNull();
});

it("leaves out the reviews view until there is a review", async () => {
  server({
    enabled: false,
    model_provider: null,
    venues: [],
    max_zip_bytes: null,
    checks_references: false,
    reference_checkers: ["references-validation"],
    reviews: [],
  });
  const el = await mount();
  await vi.waitFor(() =>
    expect(el.shadowRoot!.querySelector("adminbot-reference-checker")).not.toBeNull(),
  );
  // A lone view needs no tab bar: the page heading already names it.
  expect(tabs(el)).toEqual([]);
  expect(el.shadowRoot!.textContent).not.toContain("My reviews");
  expect(el.shadowRoot!.textContent).not.toContain("No reviews yet");
});

it("uploads the zip as-is only after consent, naming the model provider", async () => {
  const { calls } = server({
    enabled: true,
    model_provider: "OpenRouter",
    venues: ["arxiv", "iclr_2026"],
    max_zip_bytes: 1024,
    checks_references: true,
    reference_checkers: ["references-validation"],
    reviews: [],
  });
  const el = await mount();
  await vi.waitFor(() =>
    expect(el.shadowRoot!.querySelector("select option[value='iclr_2026']")).not.toBeNull(),
  );
  const root = el.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>("input[type='file']")!;
  const choose = (file: File) => {
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    return el.updateComplete;
  };

  await choose(new File(["%PDF"], "paper.pdf", { type: "application/pdf" }));
  expect(root.querySelector("[role='alert']")?.textContent).toContain("Choose one .zip file");
  await choose(new File([new Uint8Array(2048)], "big.zip", { type: "application/zip" }));
  expect(root.querySelector("[role='alert']")?.textContent).toContain("0 MB or smaller");
  const zip = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "My Paper.zip", {
    type: "application/zip",
  });
  await choose(zip);
  expect(root.textContent).toContain("My Paper.zip");

  const venue = root.querySelector("select")!;
  venue.value = "iclr_2026";
  venue.dispatchEvent(new Event("change"));
  const submit = button(el, "Start review");
  expect(submit.disabled).toBe(true);
  expect(root.textContent).toContain("Send the draft's text to OpenRouter");
  const consent = root.querySelector<HTMLInputElement>("input[type='checkbox']")!;
  consent.checked = true;
  consent.dispatchEvent(new Event("change"));
  await el.updateComplete;
  expect(submit.disabled).toBe(false);
  submit.click();
  await vi.waitFor(() => expect(root.textContent).toContain("Review started"));

  const [url, init] = calls.find(([, i]) => i?.method === "POST")!;
  const sent = new URL(url);
  expect(`${sent.origin}${sent.pathname}`).toBe("http://localhost:8765/papermentor/reviews");
  // The reference check is on by default, and the box is the member's consent to it.
  expect(Object.fromEntries(sent.searchParams)).toEqual({
    consent: "send-draft-to-model-provider",
    filename: "My Paper",
    venue: "iclr_2026",
    check_references: "1",
    references_consent: "query-reference-databases",
  });
  expect(init!.body).toBe(zip);
  expect(init!.headers).toMatchObject({
    Authorization: "Bearer synthetic-member",
    "Content-Type": "application/zip",
  });
});

it("downloads the post-review zip under the name the service gave it", async () => {
  const { fetcher } = server({
    enabled: true,
    model_provider: "OpenRouter",
    venues: [],
    max_zip_bytes: null,
    checks_references: true,
    reference_checkers: ["references-validation"],
    reviews: [REVIEW],
  });
  openView("reviews");
  const el = await mount();
  await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain("Download reviewed zip"));
  expect(el.shadowRoot!.textContent).toContain("Annotated PDF");
  const blob = new Blob(["PK"], { type: "application/zip" });
  fetcher.mockImplementationOnce(async () => ({
    ok: true,
    blob: async () => blob,
    headers: new Headers(),
  }));
  const created = vi.fn(() => "blob:synthetic");
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }));
  const names: string[] = [];
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
  button(el, "Download reviewed zip").click();
  await vi.waitFor(() => expect(created).toHaveBeenCalledWith(blob));
  expect(names).toEqual(["Synthetic-Paper.papermentor.zip"]);
  expect(fetcher).toHaveBeenLastCalledWith(
    "http://localhost:8765/papermentor/reviews/pm_0123456789abcdef/files/commented_zip",
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer synthetic-member" }),
    }),
  );
  click.mockRestore();
});

it("leaves the references out when the member unticks the check", async () => {
  const { calls } = server({
    enabled: true,
    model_provider: "OpenRouter",
    venues: [],
    max_zip_bytes: null,
    checks_references: true,
    reference_checkers: ["references-validation"],
    reviews: [],
  });
  const el = await mount();
  await vi.waitFor(() =>
    expect(el.shadowRoot!.querySelector("input[name='check-references']")).not.toBeNull(),
  );
  const root = el.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>("input[type='file']")!;
  Object.defineProperty(input, "files", {
    value: [new File([new Uint8Array([0x50, 0x4b, 3, 4])], "p.zip")],
    configurable: true,
  });
  input.dispatchEvent(new Event("change"));
  for (const selector of ["input[name='check-references']", "input[type='checkbox']"]) {
    const box = root.querySelector<HTMLInputElement>(selector)!;
    box.checked = !box.checked;
    box.dispatchEvent(new Event("change"));
  }
  await el.updateComplete;
  button(el, "Start review").click();
  await vi.waitFor(() => expect(calls.some(([, i]) => i?.method === "POST")).toBe(true));
  const [url] = calls.find(([, i]) => i?.method === "POST")!;
  expect(new URL(url).searchParams.has("check_references")).toBe(false);
  expect(new URL(url).searchParams.has("references_consent")).toBe(false);
});

it("shows a review's reference check in place, and hands the PDF check the service's checkers", async () => {
  const checked = {
    ...REVIEW,
    files: [...REVIEW.files, "references"],
    downloads: [
      ...REVIEW.downloads,
      { kind: "references", filename: "Synthetic-Paper.references.json" },
    ],
    references: {
      status: "checked",
      source: "bib",
      total: 2,
      matched: 1,
      needs_review: 0,
      not_found: 1,
      unavailable: 0,
    },
  };
  const { fetcher } = server({
    enabled: true,
    model_provider: "OpenRouter",
    venues: [],
    max_zip_bytes: null,
    checks_references: true,
    reference_checkers: ["references-validation", "gptzero"],
    reviews: [checked],
  });
  openView("reviews");
  const el = await mount();
  await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain("2 references checked"));
  expect(el.shadowRoot!.textContent).not.toContain("(from the PDF)");
  const root = el.shadowRoot!;
  expect(root.textContent).toContain("1 not found");
  expect(root.textContent).not.toContain("Reference check (.json)");
  const embedded = root.querySelector("adminbot-reference-checker") as ReferenceChecker;
  expect(embedded.checkers).toEqual(["references-validation", "gptzero"]);

  fetcher.mockImplementationOnce(async () =>
    json({
      source: "bib",
      findings: [
        { citation: "Synthetic Citation One", status: "not_found", explanation: "No match." },
        { citation: "Synthetic Citation Two", status: "matched", explanation: "Found." },
      ],
    }),
  );
  button(el, "Show reference check").click();
  await vi.waitFor(() => expect(root.querySelectorAll(".findings article")).toHaveLength(2));
  expect(fetcher).toHaveBeenLastCalledWith(
    "http://localhost:8765/papermentor/reviews/pm_0123456789abcdef/files/references",
    expect.anything(),
  );
  expect(root.querySelector(".findings .scholar")).not.toBeNull();
  button(el, "Hide reference check").click();
  await el.updateComplete;
  expect(root.querySelector(".findings")).toBeNull();
});

it("keeps the old Reference Checker links working", () => {
  expect(tabFromPath("/reference-checker")).toBe("adminbotPaperMentor");
});

it("opens on the review form, and shows each part only in its own view", async () => {
  server({ ...ENABLED, reviews: [REVIEW] });
  const el = await mount();
  await vi.waitFor(() => expect(visiblePanels(el)).toEqual(["papermentor-review"]));
  const root = el.shadowRoot!;
  expect(tabs(el)).toEqual(["review", "references", "reviews"]);
  expect(root.querySelector("[role='tab'][data-view='reviews']")?.textContent).toContain("1");
  expect(root.textContent).not.toContain("Synthetic Paper");

  root.querySelector<HTMLElement>("[role='tab'][data-view='references']")!.click();
  await el.updateComplete;
  expect(visiblePanels(el)).toEqual(["papermentor-references"]);
  expect(location.hash).toBe("#references");
  expect(root.querySelector("input[type='file']")).toBeNull();

  root.querySelector<HTMLElement>("[role='tab'][data-view='reviews']")!.click();
  await el.updateComplete;
  expect(visiblePanels(el)).toEqual(["papermentor-reviews"]);
  expect(root.textContent).toContain("Synthetic Paper");
  expect(root.querySelector("input[type='file']")).toBeNull();
});

it("keeps the extra detail folded closed", async () => {
  server({ ...ENABLED, reviews: [REVIEW] });
  const el = await mount();
  await vi.waitFor(() =>
    expect(
      el.shadowRoot!.querySelector("[data-testid='papermentor-references-why']"),
    ).not.toBeNull(),
  );
  const why = el.shadowRoot!.querySelector<HTMLDetailsElement>(
    "[data-testid='papermentor-references-why']",
  )!;
  expect(why.open).toBe(false);
  expect(why.textContent).toContain("Crossref");

  openView("reviews");
  el.requestUpdate();
  await el.updateComplete;
  const more = el.shadowRoot!.querySelector<HTMLDetailsElement>(
    "[data-testid='papermentor-more-files']",
  )!;
  expect(more.open).toBe(false);
  // The main download stays in sight; the rest wait in the fold.
  expect(more.textContent).toContain("Annotated PDF");
  expect(more.textContent).not.toContain("Download reviewed zip");
});

it("gives slotted OpenReview submissions a view of their own", async () => {
  server({ ...ENABLED, reviews: [] });
  const el = new PaperMentorView();
  el.baseUrl = "http://localhost:8765";
  el.sessionToken = "synthetic-member";
  const submissions = document.createElement("div");
  submissions.slot = "submissions";
  submissions.textContent = "Synthetic submissions";
  el.append(submissions);
  document.body.append(el);
  await vi.waitFor(() => expect(tabs(el)).toEqual(["review", "references", "submissions"]));
  expect(visiblePanels(el)).toEqual(["papermentor-review"]);
  el.shadowRoot!.querySelector<HTMLElement>("[role='tab'][data-view='submissions']")!.click();
  await el.updateComplete;
  expect(visiblePanels(el)).toEqual(["papermentor-submissions"]);
});

it("falls back to the first view when the address names one that is not there", async () => {
  server({ ...ENABLED, reviews: [] });
  openView("reviews");
  const el = await mount();
  await vi.waitFor(() => expect(visiblePanels(el)).toEqual(["papermentor-review"]));
});

it("shows the lab checks beside the main download, even when the model review failed", async () => {
  const failed = {
    ...REVIEW,
    status: "failed",
    message: "The review did not finish.",
    comments: undefined,
    by_severity: undefined,
    pdf: false,
    files: ["lab_checks"],
    downloads: [{ kind: "lab_checks", filename: "Synthetic-Paper.lab-checks.md" }],
    lab_checks: { status: "checked", fail: 2, suggestion: 1, acknowledgments: true },
  };
  server({ ...ENABLED, reviews: [failed] });
  openView("reviews");
  const el = await mount();
  await vi.waitFor(() =>
    expect(el.shadowRoot!.querySelector("[data-testid='papermentor-lab-checks']")).not.toBeNull(),
  );
  const root = el.shadowRoot!;
  expect(root.querySelector("[data-testid='papermentor-lab-checks']")!.textContent).toContain(
    "2 to fix · 1 suggested · acknowledgments text ready",
  );
  expect(button(el, "Lab checks")).toBeTruthy();
  expect(root.querySelector("[data-testid='papermentor-more-files']")).toBeNull();
});
