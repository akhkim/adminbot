import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminBotAdminOwnedProfileFields,
  adminBotMandatoryProfileFields,
  ADMINBOT_ELEVATOR_PITCH_MAX,
} from "../../../../../extensions/adminbot/src/contracts/actions.js";
import type { AppViewState } from "../../app-view-state.ts";
import type { MemberProfileUpdate } from "../api/members.ts";
import {
  clearStoredMemberSession,
  saveStoredMemberSession,
  type LabMember,
} from "../auth/session.ts";
import { blankFields } from "./profile-fields.ts";
import { renderProfile, resetProfileSessionState, type ProfileProps } from "./profile.ts";

function createMember(overrides: Partial<LabMember> = {}): LabMember {
  return {
    id: "pat",
    name: "Pat Doe",
    email: "pat@example.com",
    role: "Researcher",
    affiliation: "Lab",
    location: "Remote",
    timezone: "UTC",
    slack_user_id: "U123",
    hours_per_week: 10,
    research_topics: ["nlp"],
    projects: ["adminbot"],
    ...overrides,
  };
}

it("saves self-reported ARR eligibility and links to the official criteria", () => {
  const save = vi.fn();
  const container = renderPage(createState(createMember({ arr_reviewer_qualified: true })), save);
  const checkbox = container.querySelector<HTMLSelectElement>('[name="arr_reviewer_qualified"]')!;
  expect(checkbox.value).toBe("yes");
  expect(checkbox.closest(".profile__field-group")?.querySelector("h3")?.textContent).toContain(
    "Work & availability",
  );
  expect(
    container.querySelector('a[href="https://aclrollingreview.org/qualifications"]')?.textContent,
  ).toContain("criteria");
  const button = container.querySelector<HTMLButtonElement>('[data-testid="profile-basics-save"]')!;
  button.click();
  expect(save.mock.calls.at(-1)?.[1].arr_reviewer_qualified).toBe(true);
  checkbox.value = "no";
  button.click();
  expect(save.mock.calls.at(-1)?.[1].arr_reviewer_qualified).toBe(false);
  checkbox.value = "";
  button.click();
  expect(save.mock.calls.at(-1)?.[1]).not.toHaveProperty("arr_reviewer_qualified");
});

it("requires an explicit ARR answer and offers no unanswered choice", () => {
  for (const answer of [undefined, null, false, true]) {
    const member = createMember({ arr_reviewer_qualified: answer });
    expect(blankFields(member).some((field) => field.key === "arr_reviewer_qualified")).toBe(
      answer == null,
    );
    const container = renderPage(createState(member), vi.fn());
    const select = container.querySelector<HTMLSelectElement>('[name="arr_reviewer_qualified"]')!;
    expect(select.required).toBe(true);
    expect(
      [...select.options].filter((option) => !option.disabled).map((option) => option.value),
    ).toEqual(["yes", "no"]);
    expect(select.checkValidity()).toBe(answer != null);
    expect(select.closest("label")?.querySelector(".profile__mandatory")).not.toBeNull();
  }
});

function createState(member: LabMember, overrides: Partial<AppViewState> = {}): AppViewState {
  return {
    tab: "profile",
    memberId: member.id,
    adminBotData: { members: [member] },
    adminBotOnboarding: null,
    adminBotNotice: null,
    profileEditingSection: "basics",
    profileAccountChecks: {},
    ...overrides,
  } as unknown as AppViewState;
}

it("keeps OpenReview ID help and reserves OpenReview reports for admins", () => {
  const member = createMember({ openreview_id: "~Fixture_Member1" });
  const container = renderPage(createState(member), vi.fn());
  const row = container.querySelector('[name="openreview_id"]')?.closest("label");
  const help = row?.querySelector('[data-testid="profile-help-openreview_id"]');
  const explanation = container.querySelector('[id="profile-help-openreview_id"]');
  expect(help?.getAttribute("aria-describedby")).toBe(explanation?.id);
  expect(explanation?.textContent).toContain("Copy the value after id=");
  expect(explanation?.textContent).toContain("~First_Last1");
  expect(row?.querySelector("a[href='https://openreview.net/login']")).toBeNull();
  expect(row?.querySelector('[data-testid="profile-hint-openreview_id"]')?.textContent).toContain(
    "Copy the ID from your OpenReview profile URL",
  );
  expect(container.textContent).not.toContain("Export OpenReview data");
  expect(container.textContent).not.toContain("OpenReview reports");
  expect(container.querySelector('[data-testid="openreview-connect-open"]')?.textContent).toContain(
    "Connect OpenReview API",
  );

  const admin = renderPage(createState(member, { memberPrivilegeLevel: "admin" }), vi.fn());
  expect(admin.textContent).not.toContain("Export OpenReview data");
  expect(admin.textContent).toContain("Download newsletter draft");
  expect(admin.textContent).toContain("Export alumni matches");
  const connection = admin.querySelector<HTMLDialogElement>(".profile__openreview-dialog");
  expect(connection?.querySelector('[name="password"]')?.getAttribute("type")).toBe("password");
  expect(admin.querySelector('[data-testid="openreview-connect-open"]')?.textContent).toContain(
    "Connect OpenReview API",
  );
});

it("completes OpenReview sign-in and verification in the admin dialog", async () => {
  saveStoredMemberSession({ sessionToken: "fixture-admin", expiresAt: "" });
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ verification_id: "fixture-challenge", method: "emailOtp" }, { status: 202 }),
    )
    .mockResolvedValueOnce(Response.json({ connected: true }));
  vi.stubGlobal("fetch", fetchImpl);
  const profile = renderPage(
    createState(createMember(), { memberPrivilegeLevel: "admin" }),
    vi.fn(),
  );
  try {
    const dialog = profile.querySelector<HTMLDialogElement>(".profile__openreview-dialog")!;
    dialog.open = true;
    const form = dialog.querySelector("form")!;
    const email = form.querySelector<HTMLInputElement>('[name="email"]')!;
    const password = form.querySelector<HTMLInputElement>('[name="password"]')!;
    email.value = "fixture@example.test";
    password.value = "fixture-openreview-password";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(password.value).toBe("");
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("/lab/openreview/connect"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          email: "fixture@example.test",
          password: "fixture-openreview-password",
        }),
      }),
    );
    await vi.waitFor(() => {
      expect(form.querySelector("fieldset[data-step=verification]")?.hasAttribute("hidden")).toBe(
        false,
      );
    });
    const code = form.querySelector<HTMLInputElement>('[name="code"]')!;
    code.value = "123456";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(code.value).toBe("");
    await vi.waitFor(() => {
      expect(form.querySelector('[role="status"]')?.textContent).toBe(
        "Connected to OpenReview. You can close this window.",
      );
    });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("/lab/openreview/connect"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ code: "123456", verification_id: "fixture-challenge" }),
      }),
    );
  } finally {
    clearStoredMemberSession();
    vi.unstubAllGlobals();
  }
});

it("requires an integer ARR capacity only for qualified reviewers", () => {
  const save = vi.fn();
  const member = createMember();
  const container = renderPage(createState(member), save);
  const qualification = container.querySelector<HTMLSelectElement>(
    '[name="arr_reviewer_qualified"]',
  )!;
  const capacity = container.querySelector<HTMLInputElement>('[name="arr_review_capacity"]')!;
  expect(capacity.disabled).toBe(true);
  expect(capacity.required).toBe(false);
  expect(blankFields(member).map((f) => f.key)).not.toContain("arr_review_capacity");
  expect(blankFields({ ...member, arr_reviewer_qualified: true }).map((f) => f.key)).toContain(
    "arr_review_capacity",
  );
  expect(
    blankFields({ ...member, arr_reviewer_qualified: true, arr_review_capacity: 0 }).map(
      (f) => f.key,
    ),
  ).not.toContain("arr_review_capacity");
  qualification.value = "yes";
  qualification.dispatchEvent(new Event("change", { bubbles: true }));
  expect(capacity.disabled).toBe(false);
  expect(capacity.required).toBe(true);
  expect(capacity.checkValidity()).toBe(false);
  for (const invalid of ["-1", "1.5"]) {
    capacity.value = invalid;
    expect(capacity.checkValidity()).toBe(false);
  }
  capacity.value = "2";
  expect(capacity.checkValidity()).toBe(true);
  container.querySelector<HTMLButtonElement>('[data-testid="profile-basics-save"]')!.click();
  expect(save.mock.calls.at(-1)?.[1].arr_review_capacity).toBe(2);
  qualification.value = "no";
  qualification.dispatchEvent(new Event("change", { bubbles: true }));
  expect(capacity.disabled).toBe(true);
  expect(capacity.required).toBe(false);
});

function renderPage(
  state: AppViewState,
  onSave: (memberId: string, fields: MemberProfileUpdate) => void,
  extraProps: Partial<ProfileProps> = {},
): HTMLElement {
  const container = document.createElement("div");
  render(
    renderProfile(state, {
      onSave,
      onPolishPhoto: vi.fn(),
      onApplyPolishedPhoto: vi.fn(),
      ...extraProps,
    }),
    container,
  );
  return container;
}

// The country box is a custom element, and a custom element only upgrades once it is in the
// document -- rendering into a detached div leaves it inert. Tests that read or drive that control
// mount the page for real and wait for its first update.
async function renderMountedPage(
  state: AppViewState,
  onSave: (memberId: string, fields: MemberProfileUpdate) => void,
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  render(renderProfile(state, { onSave }), container);
  const countrySelect = container.querySelector("adminbot-country-select") as
    | (HTMLElement & { updateComplete?: Promise<unknown> })
    | null;
  await countrySelect?.updateComplete;
  return container;
}

describe("renderProfile autosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetProfileSessionState();
    vi.useRealTimers();
  });

  it("keeps malformed month drafts visible while saving unrelated profile edits", () => {
    const onSave = vi.fn();
    const container = renderPage(createState(createMember({ joined_month: "Jan-26" })), onSave);
    const month = container.querySelector<HTMLInputElement>('input[name="joined_month"]')!;
    const name = container.querySelector<HTMLInputElement>('input[name="name"]')!;
    name.value = "Pat Updated";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1_000);
    expect(onSave).toHaveBeenCalledWith("pat", expect.objectContaining({ name: "Pat Updated" }));
    expect(onSave.mock.calls.at(-1)?.[1]).not.toHaveProperty("joined_month");
    expect(month.value).toBe("Jan-26");
    month.value = "2026-01";
    month.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1_000);
    expect(onSave).toHaveBeenLastCalledWith(
      "pat",
      expect.objectContaining({ joined_month: "2026-01" }),
    );
  });

  it("cancels a pending profile save when the signed-in member changes", () => {
    const member = createMember();
    const onSave = vi.fn();
    const container = renderPage(createState(member), onSave);
    const name = container.querySelector<HTMLInputElement>('input[name="name"]')!;
    name.value = "Pat's private draft";
    name.dispatchEvent(new Event("input", { bubbles: true }));

    resetProfileSessionState();
    vi.advanceTimersByTime(1_000);

    expect(onSave).not.toHaveBeenCalled();
  });

  // The paragraph the research-topic tags cannot be, and the reason it is a field rather than a
  // line in `notes`: the lab quotes it back in introductions and directory entries.
  it("autosaves optional follower counts as numbers including zero", () => {
    const onSave = vi.fn();
    const container = renderPage(createState(createMember()), onSave);
    for (const [key, value] of [
      ["twitter_followers", "10000"],
      ["linkedin_followers", "0"],
    ]) {
      const input = container.querySelector<HTMLInputElement>(`input[name="${key}"]`)!;
      expect(input.type).toBe("number");
      expect(input.required).toBe(false);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    vi.advanceTimersByTime(1000);
    expect(onSave).toHaveBeenCalledWith(
      "pat",
      expect.objectContaining({ twitter_followers: 10000, linkedin_followers: 0 }),
    );
  });

  it("collects an elevator pitch, capped where the service caps it", () => {
    const member = createMember();
    const state = createState(member);
    const onSave = vi.fn();
    const container = renderPage(state, onSave);

    const pitch = container.querySelector<HTMLTextAreaElement>('textarea[name="elevator_pitch"]')!;
    expect(pitch).not.toBeNull();
    expect(pitch.maxLength).toBe(ADMINBOT_ELEVATOR_PITCH_MAX);
    expect(pitch.required).toBe(false);
    expect(container.textContent).toContain(
      "Elevator pitch that Zhijing can use when recommending you to other prof/recruiter",
    );
    expect(container.textContent).toContain(
      "XX is the IMO medalist; got perfect GPA, 1st of his class; was a champion for XXX",
    );

    pitch.value = "I work out when a model's answer is caused by its evidence.";
    pitch.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1000);

    expect(onSave).toHaveBeenCalledWith(
      "pat",
      expect.objectContaining({
        elevator_pitch: "I work out when a model's answer is caused by its evidence.",
      }),
    );
  });

  it("collects a merch request as plain text on the record", () => {
    const member = createMember();
    const state = createState(member);
    const onSave = vi.fn();
    const container = renderPage(state, onSave);

    const merch = container.querySelector<HTMLInputElement>('input[name="merch_requests"]')!;
    expect(merch).not.toBeNull();

    merch.value = "T-shirt (L), and a few stickers";
    merch.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1000);

    expect(onSave).toHaveBeenCalledWith(
      "pat",
      expect.objectContaining({ merch_requests: "T-shirt (L), and a few stickers" }),
    );
  });

  // The folder, not a document: the service only accepts a Drive /drive/folders/ URL, and the hint
  // says which shape that is before anyone pastes last week's meeting notes into it.
  it("shows and autosaves the optional ACL Anthology profile link", () => {
    const url = "https://aclanthology.org/people/jane-doe/";
    const onSave = vi.fn();
    const container = renderPage(
      createState(createMember({ acl_anthology_url: url } as Partial<LabMember>)),
      onSave,
    );
    const input = container.querySelector<HTMLInputElement>('input[name="acl_anthology_url"]')!;
    expect(input.value).toBe(url);
    expect(input.required).toBe(false);
    expect(container.textContent).toContain("ACL Anthology profile");
    expect(container.querySelector(`a[href="${url}"]`)).not.toBeNull();
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(onSave).toHaveBeenCalledWith("pat", expect.objectContaining({ acl_anthology_url: "" }));
  });

  it("collects the 1:1 folder as a Drive folder link", () => {
    const member = createMember();
    const state = createState(member);
    const onSave = vi.fn();
    const container = renderPage(state, onSave);

    const folder = container.querySelector<HTMLInputElement>(
      'input[name="one_on_one_folder_url"]',
    )!;
    expect(folder).not.toBeNull();

    const url = "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz";
    folder.value = url;
    folder.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1000);

    expect(onSave).toHaveBeenCalledWith(
      "pat",
      expect.objectContaining({ one_on_one_folder_url: url }),
    );

    expect(
      container
        .querySelector('[data-testid="profile-hint-one_on_one_folder_url"]')
        ?.textContent?.trim(),
    ).toContain("folder link, not a document");
  });

  it("saves basics fields on their own, without a Save button click", () => {
    const member = createMember();
    const state = createState(member);
    const onSave = vi.fn();
    const container = renderPage(state, onSave);

    const nameInput = container.querySelector<HTMLInputElement>('input[name="name"]')!;
    nameInput.value = "Pat Updated";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));

    // Not saved yet -- still inside the debounce window.
    expect(onSave).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("pat", expect.objectContaining({ name: "Pat Updated" }));

    // No explicit "Save" submit button remains in the form.
    expect(
      [...container.querySelectorAll('button[type="submit"]')].filter(
        (button) => !button.closest("dialog"),
      ),
    ).toHaveLength(0);
  });

  // The record keeps one phone string; the form offers a country picker plus the local number, so
  // the two have to fold back together on save and split apart again on render.
  it("saves the picked country code and the typed number as one whatsapp value", async () => {
    const state = createState(createMember({ whatsapp: "" } as Partial<LabMember>));
    const onSave = vi.fn();
    const container = await renderMountedPage(state, onSave);

    const code = container.querySelector<HTMLInputElement>('input[name="whatsapp__dial"]')!;
    const number = container.querySelector<HTMLInputElement>('input[name="whatsapp"]')!;
    code.value = "+44 United Kingdom";
    number.value = "7700 900123";
    number.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1000);

    expect(onSave).toHaveBeenCalledWith(
      "pat",
      expect.objectContaining({ whatsapp: "+44 7700 900123" }),
    );
  });

  // The country box is free text with a suggestion list, so a member can leave it holding a bare
  // code or a country name they typed without picking. All three resolve to the same stored value.
  it("accepts a bare code or a typed country name in the country box", async () => {
    for (const typed of ["+44", "44", "united kingdom"]) {
      const onSave = vi.fn();
      const container = await renderMountedPage(
        createState(createMember({ whatsapp: "" } as Partial<LabMember>)),
        onSave,
      );

      const code = container.querySelector<HTMLInputElement>('input[name="whatsapp__dial"]')!;
      const number = container.querySelector<HTMLInputElement>('input[name="whatsapp"]')!;
      code.value = typed;
      number.value = "7700 900123";
      number.dispatchEvent(new Event("input", { bubbles: true }));
      vi.advanceTimersByTime(1000);

      expect(onSave).toHaveBeenCalledWith(
        "pat",
        expect.objectContaining({ whatsapp: "+44 7700 900123" }),
      );
    }
  });

  // An example sitting in an empty box reads as somebody else's answer already on file, so every
  // placeholder says it is one.
  it("labels every example placeholder as an example", () => {
    const container = renderPage(createState(createMember()), vi.fn());

    // The country box is excluded: its placeholder names the box ("Code") rather than showing an
    // example answer, because the suggestion list is where its answers come from.
    const placeheld = [
      ...container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "[placeholder]:not(.profile__phone-code)",
      ),
    ];
    expect(placeheld.length).toBeGreaterThan(0);
    for (const control of placeheld) {
      expect(control.placeholder.startsWith("ex. ")).toBe(true);
    }
  });

  it("reopens a stored number with its country already filled in", async () => {
    const container = await renderMountedPage(
      createState(createMember({ whatsapp: "+91 98765 43210" } as Partial<LabMember>)),
      vi.fn(),
    );

    const code = container.querySelector<HTMLInputElement>('input[name="whatsapp__dial"]')!;
    const number = container.querySelector<HTMLInputElement>('input[name="whatsapp"]')!;
    // Named, not just coded, so the box says which country it means.
    expect(code.value).toBe("+91 India");
    expect(number.value).toBe("98765 43210");
  });

  // Typing a country name has to narrow the list: it is the reason this control is not a <select>,
  // whose type-ahead only matches the dial code the option text starts with.
  it("filters the country list by name, dial code, or ISO code", async () => {
    const container = await renderMountedPage(
      createState(createMember({ whatsapp: "" } as Partial<LabMember>)),
      vi.fn(),
    );
    const element = container.querySelector("adminbot-country-select") as HTMLElement & {
      updateComplete: Promise<unknown>;
    };
    const code = container.querySelector<HTMLInputElement>('input[name="whatsapp__dial"]')!;

    const optionsFor = async (typed: string) => {
      code.focus();
      code.value = typed;
      code.dispatchEvent(new Event("input", { bubbles: true }));
      await element.updateComplete;
      return [...container.querySelectorAll(".country-select__option")].map((option) =>
        option.textContent?.replace(/\s+/gu, " ").trim(),
      );
    };

    expect(await optionsFor("canad")).toEqual(["+1 Canada"]);
    expect(await optionsFor("+353")).toEqual(["+353 Ireland"]);
    expect(await optionsFor("jp")).toEqual(["+81 Japan"]);

    // Typing scheduled an autosave on the module-level timer these tests share; let it fire here
    // rather than leaving it to flush inside whichever test runs next.
    vi.advanceTimersByTime(1000);
  });

  // Leaving a form nobody edited used to fire a full-record PUT, a "saved" toast for a save that
  // changed nothing, and an outbound account check per checkable field.
  it("saves nothing when focus leaves a form that was never edited", () => {
    const state = createState(createMember());
    const onSave = vi.fn();
    const container = renderPage(state, onSave);

    const form = container.querySelector("form.profile__form")!;
    form.dispatchEvent(new FocusEvent("focusout", { bubbles: false, relatedTarget: null }));

    expect(onSave).not.toHaveBeenCalled();
  });

  it("flushes the pending save immediately when focus leaves the form", () => {
    const member = createMember();
    const state = createState(member);
    const onSave = vi.fn();
    const container = renderPage(state, onSave);

    const form = container.querySelector("form.profile__form")!;
    const nameInput = container.querySelector<HTMLInputElement>('input[name="name"]')!;
    nameInput.value = "Pat Updated";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onSave).not.toHaveBeenCalled();

    form.dispatchEvent(new FocusEvent("focusout", { bubbles: false, relatedTarget: null }));

    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("shows an auto-dismissing 'Update saved' toast once the save completes", () => {
    const member = createMember();
    const state = createState(member, {
      adminBotNotice: { kind: "success", text: "Saved your profile." },
    });
    const container = renderPage(state, vi.fn());

    const toast = container.querySelector('[data-testid="profile-save-toast"]');
    expect(toast?.textContent?.trim()).toBe("Update saved");

    vi.advanceTimersByTime(3000);
    render(
      renderProfile(state, {
        onSave: vi.fn(),
        onPolishPhoto: vi.fn(),
        onApplyPolishedPhoto: vi.fn(),
      }),
      container,
    );

    expect(state.adminBotNotice).toBeNull();
  });

  it("flags a GitHub handle that doesn't exist, without blocking the save", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const member = createMember();
      const state = createState(member);
      const onSave = vi.fn();
      const container = renderPage(state, onSave);

      const githubInput = container.querySelector<HTMLInputElement>('input[name="github_url"]')!;
      githubInput.value = "https://github.com/this-handle-should-not-exist-zzz";
      githubInput.dispatchEvent(new Event("input", { bubbles: true }));

      await vi.advanceTimersByTimeAsync(1000);

      // The save still goes through -- a liveness miss is a warning, not a rejection.
      expect(onSave).toHaveBeenCalledWith(
        "pat",
        expect.objectContaining({
          github_url: "https://github.com/this-handle-should-not-exist-zzz",
        }),
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.github.com/users/this-handle-should-not-exist-zzz",
        expect.anything(),
      );
      expect(state.profileAccountChecks.github_url?.status).toBe("not-found");

      render(
        renderProfile(state, {
          onSave,
          onPolishPhoto: vi.fn(),
          onApplyPolishedPhoto: vi.fn(),
        }),
        container,
      );
      const status = container.querySelector('[data-testid="profile-account-check-github_url"]');
      expect(status?.textContent).toContain("this-handle-should-not-exist-zzz");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("confirms a GitHub handle that does exist", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const member = createMember();
      const state = createState(member);
      const container = renderPage(state, vi.fn());

      const githubInput = container.querySelector<HTMLInputElement>('input[name="github_url"]')!;
      githubInput.value = "https://github.com/octocat";
      githubInput.dispatchEvent(new Event("input", { bubbles: true }));

      await vi.advanceTimersByTimeAsync(1000);

      expect(state.profileAccountChecks.github_url?.status).toBe("verified");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("warns when AdminBot cannot open a saved Drive folder", async () => {
    saveStoredMemberSession({ sessionToken: "test-session", expiresAt: "" });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "inaccessible",
          message: "AdminBot cannot open this file. Share it with Jinesis.adminbot@gmail.com.",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const member = createMember({
        one_on_one_folder_url:
          "https://drive.google.com/drive/folders/1PdF9xAbCdEfGhIjKlMnOpQrStUv",
      });
      const state = createState(member);
      const container = document.createElement("div");
      document.body.append(container);
      render(renderProfile(state, { onSave: vi.fn() }), container);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/drive/check-edit-access"),
        expect.objectContaining({ method: "POST", credentials: "omit" }),
      );
      // Reading the reply's body is stream I/O, not a microtask, so one tick is not always enough.
      await vi.waitFor(() =>
        expect(state.profileAccountChecks.one_on_one_folder_url).toMatchObject({
          status: "warning",
        }),
      );
      render(renderProfile(state, { onSave: vi.fn() }), container);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(
        container.querySelector('[data-testid="profile-account-check-one_on_one_folder_url"]')
          ?.textContent,
      ).toContain("Jinesis.adminbot@gmail.com");
    } finally {
      document.body.replaceChildren();
      clearStoredMemberSession();
      vi.unstubAllGlobals();
    }
  });
});

describe("renderProfile mandatory fields", () => {
  it("marks a blank mandatory field but leaves an optional one unmarked", () => {
    const member = createMember({ name: "" });
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    const nameRow = container.querySelector('input[name="name"]')?.closest(".profile__form-row");
    expect(nameRow?.querySelector(".profile__mandatory")).not.toBeNull();

    const websiteRow = container
      .querySelector('input[name="scholar_url"]')
      ?.closest(".profile__form-row");
    expect(websiteRow?.querySelector(".profile__mandatory")).toBeNull();
    expect(websiteRow?.querySelector(".profile__optional")).not.toBeNull();
  });

  // The mark chases what is still missing, so answering a required field clears it. Otherwise a
  // fully filled profile would still show a page of dots saying nothing.
  // The mark says the field is required, not that it is empty -- so it stays once answered, and a
  // member can see at a glance which boxes they must not clear.
  it("keeps the mark once a mandatory field is answered", () => {
    const container = renderPage(createState(createMember({ name: "Pat Doe" })), vi.fn());

    const nameRow = container.querySelector('input[name="name"]')?.closest(".profile__form-row");
    expect(nameRow?.querySelector(".profile__mandatory")).not.toBeNull();
  });

  it("labels every unmarked, non-mandatory field optional", () => {
    const member = createMember({ role: "", location: "" });
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    const rows = [...basics.querySelectorAll(".profile__form-row")];
    const optional = basics.querySelectorAll(".profile__optional");
    expect(optional.length).toBeGreaterThan(0);
    // Nothing carries both marks, and no row is left without either a dot or an "(optional)".
    for (const row of rows) {
      const dot = row.querySelector(".profile__mandatory");
      const opt = row.querySelector(".profile__optional");
      expect(Boolean(dot && opt)).toBe(false);
    }
    const answeredMandatory = rows.filter(
      (row) =>
        !row.querySelector(".profile__mandatory") &&
        !row.querySelector(".profile__optional") &&
        !row.querySelector(".profile__project-chips") &&
        !row.querySelector(".profile__project-empty"),
    );
    for (const row of answeredMandatory) {
      expect(row.querySelector<HTMLInputElement>("[name]")?.value).toBeTruthy();
    }
  });
});

describe("renderProfile onboarding pointer", () => {
  const step = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
    id,
    label: `Step ${id}`,
    status,
    category: "Getting started",
    required: true,
    ...extra,
  });

  it("points at Getting Started with what is left, instead of listing the steps", () => {
    const member = createMember();
    const state = createState(member, {
      adminBotOnboarding: {
        steps: [
          step("linkedin", "current"),
          step("gpu", "remaining"),
          step("calendar", "complete"),
        ],
      },
    } as unknown as Partial<AppViewState>);

    const container = renderPage(state, vi.fn());
    const pointer = container.querySelector('[data-testid="profile-onboarding-pointer"]')!;

    expect(pointer).not.toBeNull();
    // Two of the three steps are still open, and the line says so without naming them: the steps
    // themselves live on the Getting Started tab now.
    expect(pointer.textContent).toContain("2");
    expect(pointer.textContent).not.toContain("Step linkedin");
    expect(container.querySelector('[data-testid="profile-suggestions"]')).toBeNull();
  });

  it("routes to the Getting Started tab rather than scrolling somewhere on this page", () => {
    const onNavigateToTab = vi.fn();
    const state = createState(createMember(), {
      adminBotOnboarding: {
        steps: [step("gpu", "remaining")],
      },
    } as unknown as Partial<AppViewState>);

    const container = renderPage(state, vi.fn(), { onNavigateToTab });
    container
      .querySelector<HTMLButtonElement>('[data-testid="profile-onboarding-pointer-open"]')!
      .click();

    expect(onNavigateToTab).toHaveBeenCalledWith("gettingStarted");
  });

  it("says nothing at all when the member has no checklist", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    expect(container.querySelector('[data-testid="profile-onboarding-pointer"]')).toBeNull();
  });

  it("drops the pointer once every step is done", () => {
    const state = createState(createMember(), {
      adminBotOnboarding: { steps: [step("gpu", "complete"), step("calendar", "complete")] },
    } as unknown as Partial<AppViewState>);
    const container = renderPage(state, vi.fn());
    expect(container.querySelector('[data-testid="profile-onboarding-pointer"]')).toBeNull();
  });

  it("drops the photo section once the photo passes, but keeps it while options await a pick", () => {
    const passed = { compliant: true, source: "ai", summary: "", issues: [] };
    const withReview = (review: Record<string, unknown>) =>
      renderPage(
        createState({ ...createMember(), profile_photo_review: review } as unknown as LabMember),
        vi.fn(),
      ).querySelector('[data-testid="profile-photo-guidelines"]');

    expect(withReview({ assessment: passed, variants: [] })).toBeNull();
    expect(
      withReview({
        assessment: passed,
        variants: [{ id: "v1", image_data_url: "data:image/png;base64,AA==" }],
      }),
    ).not.toBeNull();
    expect(
      withReview({ assessment: { ...passed, compliant: false, issues: ["dark"] }, variants: [] }),
    ).not.toBeNull();
  });

  // The photo rules are their own section, after the record: reference a member reads once plus a
  // real action, which is more than a suggestion card carries -- but still behind the fields the
  // page exists for.
  it("shows the Slack photo guideline as its own section after basic info", () => {
    const container = renderPage(createState(createMember()), vi.fn());

    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    const guidelines = container.querySelector('[data-testid="profile-photo-guidelines"]')!;
    expect(guidelines).not.toBeNull();
    expect(guidelines.tagName).toBe("SECTION");
    // After the record, and outside the suggestions stack.
    expect(basics.compareDocumentPosition(guidelines) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  // The guidelines are a note every member can read, not the result of a check that chases them:
  // the review pass is deliberately unscheduled, so "no assessment" is the ordinary state and must
  // not render as a verdict still pending.
  it("reads as guidance for a member no photo review has ever looked at", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    const guidelines = container.querySelector('[data-testid="profile-photo-guidelines"]')!;

    // The rules themselves are always there to read.
    expect(guidelines.querySelectorAll("li").length).toBeGreaterThanOrEqual(3);
    expect(guidelines.textContent).toContain("Face clearly visible");
    // ...and the polish control that acts on them.
    expect(guidelines.querySelector("button")).not.toBeNull();
    // No dangling pending-check line, and no verdict language.
    expect(guidelines.textContent).not.toContain("No automated check");
    expect(guidelines.textContent).not.toContain("Needs update");
  });
});

describe("renderProfile LinkedIn URN and intake form", () => {
  // The collector link sits on the field it feeds rather than in a card elsewhere on the page, and
  // it stays there once the field is filled: a hand-off that vanishes on completion leaves anyone
  // correcting a wrong value with nowhere to go.
  it("puts the URN collector link on the field itself, filled or not", () => {
    const linkIn = (container: HTMLElement) =>
      container.querySelector<HTMLAnchorElement>('[data-testid="profile-urn-collector"]');

    const without = renderPage(createState(createMember()), vi.fn());
    expect(linkIn(without)?.href).toBe("https://linkedin-urn-collector.vercel.app/");
    // It is next to the input it feeds, not adrift on the page.
    expect(without.querySelector('[name="linkedin_urn"]')?.closest(".profile__form-row")).toBe(
      linkIn(without)?.closest(".profile__form-row"),
    );

    const filled = renderPage(
      createState(createMember({ linkedin_urn: "ACoAAB1234567" } as Partial<LabMember>)),
      vi.fn(),
    );
    expect(linkIn(filled)).not.toBeNull();
    // And the old suggestion card is gone, not duplicated.
    expect(without.querySelector('[data-testid="suggestion-linkedin-urn"]')).toBeNull();
  });

  // Both fields ask for something a member has no reason to have heard of, so each carries an
  // explanation next to its own name rather than at the bottom of the page.
  it("explains the URN and the application form on hover, beside their labels", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    for (const key of ["linkedin_urn", "intake_form_url"]) {
      const trigger = container.querySelector<HTMLButtonElement>(
        `[data-testid="profile-help-${key}"]`,
      );
      expect(trigger).not.toBeNull();
      // The bubble is wired to the trigger for anyone not using a pointer.
      const describedBy = trigger!.getAttribute("aria-describedby")!;
      const bubble = container.querySelector(`#${describedBy}`);
      expect(bubble?.getAttribute("role")).toBe("tooltip");
      expect((bubble?.textContent ?? "").length).toBeGreaterThan(40);
      // It sits with the field's own label.
      expect(trigger!.closest(".profile__form-label")).not.toBeNull();
    }
  });

  // The service refuses a GitHub link that points at a repository, a LinkedIn link without /in/,
  // and an OpenReview id that is not a tilde handle. A member used to meet those rules only as a
  // rejected save.
  it("states the accepted shape under the fields that have one", () => {
    const container = renderPage(createState(createMember()), vi.fn());

    const hint = (key: string) =>
      container.querySelector(`[data-testid="profile-hint-${key}"]`)?.textContent?.trim();
    expect(hint("correspondence_email")).toBe(
      "This is your official organizational email. Imagine we contact government sectors or external collaborators. Usually you need to be cc’ed via your institutional email.",
    );
    expect(hint("github_url")).toContain("A username, link, or note");
    expect(hint("linkedin_url")).toContain("linkedin.com/in/username");
    expect(hint("openreview_id")).toContain("~First_Last1");
    // The obvious ones stay quiet -- a hint on every row is a page nobody reads.
    expect(container.querySelector('[data-testid="profile-hint-name"]')).toBeNull();
  });

  // Editable, and asked for: it was disabled, which cannot be focused, selected or pasted into, so
  // the member could neither follow the field's own "look it up and paste it here" instruction nor
  // copy the stored one out. The status line beside it stays, because "on file or not" is still the
  // thing the member is checking when they look.
  it("shows the URN as an editable, required value with its on-file state beside it", () => {
    const filled = renderPage(
      createState(createMember({ linkedin_urn: "ACoAAB1234567" } as Partial<LabMember>)),
      vi.fn(),
    );
    const input = filled.querySelector<HTMLInputElement>('input[name="linkedin_urn"]');
    expect(input?.disabled).toBe(false);
    expect(input?.value).toBe("ACoAAB1234567");
    expect(filled.querySelector('[data-testid="profile-urn-status"]')?.textContent?.trim()).toBe(
      "On file",
    );

    const blank = renderPage(createState(createMember()), vi.fn());
    expect(blank.querySelector('[data-testid="profile-urn-status"]')?.textContent?.trim()).toBe(
      "Not on file yet — use the collector",
    );
    // And a required dot. The field is on adminBotMandatoryProfileFields and no longer exempted by
    // adminBotAdminOwnedProfileFields, so the page asks for it like any other answer the member
    // can give -- which, with the collector link right beside the input, it is.
    const row = blank.querySelector('[name="linkedin_urn"]')?.closest(".profile__form-row");
    expect(row?.querySelector(".profile__mandatory")).not.toBeNull();
  });

  // Three states, not two. "Unknown" renders nothing, because labelling someone Inactive from a
  // measurement that was never taken is an accusation drawn from a gap.
  it("shows the Slack activity state beside the name once it has been measured", () => {
    const active = renderPage(
      createState(
        createMember({
          slack_user_id: "U1",
          slack_messages_7d: 6,
          slack_activity_checked_at: "2026-08-11T00:00:00.000Z",
        } as Partial<LabMember>),
      ),
      vi.fn(),
    );
    const pill = active.querySelector('[data-testid="profile-slack-activity"]');
    expect(pill?.getAttribute("data-activity")).toBe("active");
    expect(pill?.textContent?.trim()).toContain("Active");
    // It sits with the name, not down in the field list.
    expect(pill?.closest(".profile__hero")).not.toBeNull();

    const inactive = renderPage(
      createState(
        createMember({
          slack_user_id: "U1",
          slack_messages_7d: 1,
          slack_activity_checked_at: "2026-08-11T00:00:00.000Z",
        } as Partial<LabMember>),
      ),
      vi.fn(),
    );
    expect(
      inactive
        .querySelector('[data-testid="profile-slack-activity"]')
        ?.getAttribute("data-activity"),
    ).toBe("inactive");
  });

  it("shows nothing at all when activity has never been measured", () => {
    // The fixture member carries a slack_user_id but no measurement.
    const container = renderPage(createState(createMember()), vi.fn());
    expect(container.querySelector('[data-testid="profile-slack-activity"]')).toBeNull();
  });

  it("offers the personal-circumstances note as an optional paragraph with an explanation", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    const field = container.querySelector<HTMLTextAreaElement>(
      'textarea[name="personal_circumstances"]',
    );
    // A paragraph, not a one-line input: it is the only field on the page worth several sentences.
    expect(field).not.toBeNull();
    const row = field?.closest(".profile__form-row");
    expect(row?.querySelector(".profile__optional")).not.toBeNull();
    expect(row?.querySelector(".profile__mandatory")).toBeNull();
    // And says who can read it, since that is the thing a person needs to know before answering.
    const help = container.querySelector('[data-testid="profile-help-personal_circumstances"]');
    expect(help).not.toBeNull();
    const bubble = container.querySelector(`#${help!.getAttribute("aria-describedby")}`);
    expect(bubble?.textContent).toContain("admins");
  });

  it("offers a preferred name, optional, beside the roster name", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    const input = container.querySelector<HTMLInputElement>('input[name="preferred_name"]');
    expect(input).not.toBeNull();
    expect(
      input?.closest(".profile__form-row")?.querySelector(".profile__optional"),
    ).not.toBeNull();
  });

  // Slack ids are written by the directory sync, never typed. Leaving the input on the page invited
  // someone to paste a wrong one over a correct synced value.
  it("no longer offers a Slack ID field", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    expect(container.querySelector('[name="slack_user_id"]')).toBeNull();
  });

  it("groups location and time zone with identity rather than work logistics", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    const groupOf = (name: string) =>
      container
        .querySelector(`[name="${name}"]`)
        ?.closest(".profile__field-group")
        ?.querySelector(".profile__group-title")
        ?.textContent?.trim();
    const identity = groupOf("name");
    expect(groupOf("location")).toBe(identity);
    expect(groupOf("timezone")).toBe(identity);
  });

  // Advisory only: most imported numbers have no country code, and this form PUTs every field on
  // each autosave, so rejecting the value would block unrelated profile edits.
  it("flags a WhatsApp number with no country code without blocking the save", () => {
    const withCode = renderPage(
      createState(createMember({ whatsapp: "+1 555 0100" } as Partial<LabMember>)),
      vi.fn(),
    );
    expect(withCode.querySelector('[data-testid="profile-whatsapp-hint"]')).toBeNull();

    const onSave = vi.fn();
    const without = renderPage(
      createState(createMember({ whatsapp: "4038907525" } as Partial<LabMember>)),
      onSave,
    );
    expect(without.querySelector('[data-testid="profile-whatsapp-hint"]')).not.toBeNull();
    // Still saves: the hint is a nudge, not a gate. An edit has to be pending for the
    // leave-the-form flush to have anything to commit.
    const form = without.querySelector<HTMLFormElement>(".profile__form");
    form
      ?.querySelector<HTMLInputElement>('[name="preferred_name"]')
      ?.dispatchEvent(new Event("input", { bubbles: true }));
    form?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(onSave).toHaveBeenCalled();
  });

  // The page's required marks and the service's daily reminder read one list, so neither can chase
  // a field the other calls skippable. They used to be two hand-kept lists that never agreed.
  //
  // No exceptions left: adminBotAdminOwnedProfileFields is empty, so the marks are the whole list.
  // The filter below keeps the rule rather than the roster of the moment -- an admin-owned field
  // added later is required of the record and still not dotted here.
  it("marks exactly the shared mandatory list required, minus the admin-filled ones", () => {
    // Every mandatory field blank, so the marks stand for the whole list rather than the subset
    // this fixture happens to leave unanswered.
    const blanks = Object.fromEntries(
      adminBotMandatoryProfileFields.map((key) => {
        const current = createMember()[key as keyof LabMember];
        return [key, Array.isArray(current) ? [] : typeof current === "number" ? undefined : ""];
      }),
    ) as Partial<LabMember>;
    const container = renderPage(createState(createMember(blanks)), vi.fn());
    const marked = [...container.querySelectorAll<HTMLElement>(".profile__form-row")]
      .filter((row) => row.querySelector(".profile__mandatory"))
      // `:not` skips the phone field's country picker, which is a control of the form rather than
      // a column of the record.
      .map((row) => row.querySelector<HTMLElement>('[name]:not([name$="__dial"])'))
      .map((control) => control?.getAttribute("name"))
      .filter((name): name is string => Boolean(name));
    expect(marked.toSorted()).toEqual(
      [...adminBotMandatoryProfileFields]
        .filter((key) => !adminBotAdminOwnedProfileFields.includes(key))
        .toSorted(),
    );
    // The two fields the lab most recently started asking for, named outright so a silent removal
    // from the shared list cannot pass as "the marks still match the list".
    expect(marked).toContain("linkedin_urn");
    expect(marked).toContain("one_on_one_folder_url");
  });

  // Time zone is the one field derivable from another the member already filled in, so the control
  // opens on a guess rather than on an empty 400-entry dropdown. See data/timezone-for-location.ts.
  describe("time zone prefill", () => {
    it("preselects a zone inferred from the location when none is stored", () => {
      const container = renderPage(
        createState(
          createMember({ location: "Pittsburgh, PA", timezone: "" } as Partial<LabMember>),
        ),
        vi.fn(),
      );
      const select = container.querySelector<HTMLSelectElement>('select[name="timezone"]');
      expect(select?.value).toBe("America/New_York");
      // And says where the value came from, so a wrong guess is visible before it is saved.
      const hint = container.querySelector('[data-testid="profile-timezone-prefill"]');
      expect(hint?.textContent).toContain("America/New_York");
      expect(hint?.textContent).toContain("Pittsburgh, PA");
    });

    it("leaves a stored zone alone and says nothing about it", () => {
      const container = renderPage(
        createState(
          createMember({
            location: "Pittsburgh, PA",
            timezone: "Europe/Zurich",
          } as Partial<LabMember>),
        ),
        vi.fn(),
      );
      const select = container.querySelector<HTMLSelectElement>('select[name="timezone"]');
      expect(select?.value).toBe("Europe/Zurich");
      expect(container.querySelector('[data-testid="profile-timezone-prefill"]')).toBeNull();
    });

    it("leaves the control empty when the location means nothing to it", () => {
      const container = renderPage(
        createState(
          createMember({ location: "somewhere nice", timezone: "" } as Partial<LabMember>),
        ),
        vi.fn(),
      );
      expect(container.querySelector<HTMLSelectElement>('select[name="timezone"]')?.value).toBe("");
      expect(container.querySelector('[data-testid="profile-timezone-prefill"]')).toBeNull();
    });

    // The guess reaches the record through the same autosave as anything the member typed, so it
    // is never a silent write -- but it does stick once they touch the form.
    it("commits the guess with the next autosave", () => {
      const onSave = vi.fn();
      const container = renderPage(
        createState(createMember({ location: "Toronto", timezone: "" } as Partial<LabMember>)),
        onSave,
      );
      const form = container.querySelector<HTMLFormElement>(".profile__form");

      // Merely passing through the form saves nothing -- the guess rides the member's own next
      // edit, so an untouched page never writes a value they did not choose.
      form?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      expect(onSave).not.toHaveBeenCalled();

      const nameInput = container.querySelector<HTMLInputElement>('input[name="name"]')!;
      nameInput.value = "Pat Edited";
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      form?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));

      expect(onSave).toHaveBeenCalled();
      expect(onSave.mock.calls.at(-1)?.[1].timezone).toBe("America/Toronto");
    });
  });

  // It is the member's own answers, not the lab's blank form. Google Forms only ever hands the
  // edit link to the respondent, so nobody else can produce it for them -- which is why this is a
  // field they paste into rather than a link the profile could render.
  it("requires the member's own application form response without publishing it", () => {
    const complete = createMember({
      linkedin_urn: "ACoAAB1234567",
      personal_website: "https://ada.dev",
      research_topics: ["gpu scheduling"],
    } as Partial<LabMember>);
    const container = renderPage(createState(complete), vi.fn());

    expect(container.querySelector('[data-testid="suggestion-intake-form"]')).toBeNull();

    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    const input = basics.querySelector<HTMLInputElement>('[name="intake_form_url"]');
    expect(input).not.toBeNull();
    const row = input?.closest(".profile__form-row");
    expect(row?.querySelector(".profile__optional")).toBeNull();
    expect(row?.querySelector(".profile__mandatory")).not.toBeNull();
  });
});

describe("renderProfile field types", () => {
  const roleBoxes = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLInputElement>('[data-testid="profile-multi-role"] input'),
  ];

  it("renders role as checkboxes over the closed role list, so several can be held at once", () => {
    const container = renderPage(createState(createMember({ role: "" })), vi.fn());

    // A single-choice dropdown made anybody who is two things -- a PhD student who also manages
    // the lab -- pick which half of the answer to record.
    expect(container.querySelector('select[name="role"]')).toBeNull();
    const values = roleBoxes(container).map((box) => box.value);
    expect(values.length).toBeGreaterThan(0);
    expect(values).toContain("PhD Student");
    expect(values).toContain("Predoctoral gap-year researcher");
    expect(
      container
        .querySelector('[data-testid="profile-multi-role"] summary')
        ?.getAttribute("aria-label"),
    ).toBe("Career stage");
    expect(values).not.toContain("Research Assistant");
    expect(values).not.toContain("Research Intern");
    // Nothing outside the closed vocabulary is offered.
    expect(values).not.toContain("Definitely Not A Real Role");
    expect(roleBoxes(container).every((box) => !box.checked)).toBe(true);
  });

  it("ticks every role the record already holds", () => {
    const container = renderPage(
      createState(createMember({ role: "PhD Student, Lab Manager" })),
      vi.fn(),
    );
    const checked = roleBoxes(container)
      .filter((box) => box.checked)
      .map((box) => box.value);

    expect(checked).toEqual(["PhD Student", "Lab Manager"]);
  });

  it("preserves saved research appointments when editing the career stage", () => {
    const container = renderPage(
      createState(createMember({ role: "Master's Student, Research Assistant, Research Intern" })),
      vi.fn(),
    );
    expect(
      roleBoxes(container)
        .filter((box) => box.checked)
        .map((box) => box.value),
    ).toEqual(["Master's Student", "Research Assistant", "Research Intern"]);
    expect(container.querySelectorAll(".profile__multi-option--legacy input")).toHaveLength(2);
  });

  it("keeps a box for an imported role the vocabulary has no option for", () => {
    // 158 profiles predate the vocabulary. Rendering only the known options would drop "PhD
    // Mentee / MSc" from the record the first time its owner saved anything at all.
    const container = renderPage(createState(createMember({ role: "PhD Mentee / MSc" })), vi.fn());
    const legacy = container.querySelector<HTMLInputElement>(
      ".profile__multi-option--legacy input",
    );

    expect(legacy?.value).toBe("PhD Mentee / MSc");
    expect(legacy?.checked).toBe(true);
  });

  it("offers annotation languages as tick-all-that-apply and saves them in list order", () => {
    vi.useFakeTimers();
    try {
      const onSave = vi.fn();
      const container = renderPage(createState(createMember({ role: "" })), onSave);
      const boxes = [
        ...container.querySelectorAll<HTMLInputElement>(
          '[data-testid="profile-multi-annotation_languages"] input',
        ),
      ];
      const values = boxes.map((box) => box.value);
      expect(values).toContain("English");
      expect(values).toContain("Mandarin Chinese");
      expect(values).toContain("Hindi");
      expect(boxes.every((box) => !box.checked)).toBe(true);

      const hindi = boxes.find((box) => box.value === "Hindi")!;
      const english = boxes.find((box) => box.value === "English")!;
      hindi.checked = true;
      hindi.dispatchEvent(new Event("input", { bubbles: true }));
      english.checked = true;
      english.dispatchEvent(new Event("input", { bubbles: true }));
      vi.advanceTimersByTime(1000);

      const saved = onSave.mock.calls.at(-1)?.[1] as { annotation_languages?: string };
      expect(saved.annotation_languages).toBe("English, Hindi");
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves every ticked role, in the vocabulary's order", () => {
    vi.useFakeTimers();
    try {
      const onSave = vi.fn();
      const container = renderPage(createState(createMember({ role: "" })), onSave);
      const boxes = roleBoxes(container);
      const lab = boxes.find((box) => box.value === "Lab Manager")!;
      const predoctoral = boxes.find((box) => box.value === "Predoctoral gap-year researcher")!;

      // Ticked in the other order on purpose: what is stored is the vocabulary's order, so two
      // people who picked the same pair store the same string.
      lab.checked = true;
      lab.dispatchEvent(new Event("input", { bubbles: true }));
      predoctoral.checked = true;
      predoctoral.dispatchEvent(new Event("input", { bubbles: true }));
      vi.advanceTimersByTime(1000);

      expect(onSave).toHaveBeenCalled();
      const saved = onSave.mock.calls.at(-1)?.[1] as { role?: string };
      expect(saved.role).toBe("Predoctoral gap-year researcher, Lab Manager");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the role when every box is unticked", () => {
    vi.useFakeTimers();
    try {
      const onSave = vi.fn();
      const container = renderPage(createState(createMember({ role: "PhD Student" })), onSave);
      const phd = roleBoxes(container).find((box) => box.value === "PhD Student")!;

      phd.checked = false;
      phd.dispatchEvent(new Event("input", { bubbles: true }));
      vi.advanceTimersByTime(1000);

      // An empty string is "clear it", which the service accepts: a role nobody has recorded is a
      // legal state, and a member who picked wrongly has to be able to take it back.
      const saved = onSave.mock.calls.at(-1)?.[1] as { role?: string };
      expect(saved.role).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders timezone as a dropdown, and carries no free-text notes field", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    expect(container.querySelector('select[name="timezone"]')).not.toBeNull();
    // "Any other notes" is deliberately not carried onto the profile from the member sheet.
    expect(container.querySelector('textarea[name="notes"]')).toBeNull();
  });

  it("renders github_url as a text input, and asks for weekly work capacity as a bounded number", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    expect(container.querySelector<HTMLInputElement>('input[name="github_url"]')?.type).toBe(
      "text",
    );
    // Weekly capacity is the denominator the Time Availability chart reads every commitment
    // against, so the page has to ask for it. Bounded to the range the service accepts, so an
    // impossible week is refused by the control rather than by a rejected save.
    const hours = container.querySelector<HTMLInputElement>('input[name="hours_per_week"]');
    expect(hours?.type).toBe("number");
    expect(hours?.min).toBe("0");
    expect(hours?.max).toBe("168");
    expect(hours?.placeholder).toContain("40");
  });

  it("offers a calendar email field distinct from the governed directory email", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    expect(container.querySelector('input[name="calendar_email"]')).not.toBeNull();
    // The directory email itself has no input -- it is locked, not part of this form.
    expect(
      [...container.querySelectorAll('input[name="email"]')].filter(
        (input) => !input.closest("dialog"),
      ),
    ).toHaveLength(0);
  });

  it("does not show status or privilege level to the member", () => {
    const member = createMember({ status: "active", privilege_level: "admin" } as Partial<
      LabMember & { status: string; privilege_level: string }
    >);
    const state = createState(member, { profileEditingSection: null });
    const container = renderPage(state, vi.fn());

    expect(container.textContent).not.toContain("active");
    expect(container.querySelector('[data-testid="profile-basics"]')?.textContent).not.toMatch(
      /privilege/i,
    );
  });
});

describe("renderProfile completion ledger", () => {
  // The ledger drew one tick per non-optional field but counted only the member-answerable ones,
  // so it claimed "N of 12" under 13 marks -- and the extra, the admin-owned URN, was never in
  // blankFields and so always drew as filled whether or not the lab had supplied it.
  it("draws exactly one tick per field it counts, and none for admin-filled ones", () => {
    const container = renderPage(createState(createMember()), vi.fn());

    const ledger = container.querySelector('[data-testid="profile-ledger"]')!;
    const ticks = ledger.querySelectorAll(".profile__tick");
    const total = Number(
      /of (\d+)/u.exec(
        container.querySelector(".profile__completeness")?.getAttribute("aria-label") ?? "",
      )?.[1],
    );

    expect(total).toBeGreaterThan(0);
    expect(ticks.length).toBe(total);
    expect([...ticks].map((tick) => tick.getAttribute("title"))).not.toContain("LinkedIn URN");
  });
});

describe("renderProfile visual structure", () => {
  it("clusters editable fields into labeled groups instead of one flat list", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    const groupTitles = [...basics.querySelectorAll(".profile__group-title")].map((el) =>
      el.textContent?.trim(),
    );
    expect(groupTitles.length).toBeGreaterThan(1);
    // github_url (a "Links" field) must land inside a group, not floating at the top level.
    const githubInput = container.querySelector('input[name="github_url"]')!;
    expect(githubInput.closest(".profile__field-group")).not.toBeNull();
    expect(
      githubInput.closest(".profile__field-group")?.querySelector(".profile__group-title")
        ?.textContent,
    ).toContain("Links");
  });

  it("groups the read-only view the same way as the edit form", () => {
    const member = createMember();
    const state = createState(member, { profileEditingSection: null });
    const container = renderPage(state, vi.fn());

    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    const groups = [...basics.querySelectorAll(".profile__field-group")];
    expect(groups.length).toBeGreaterThan(1);
    // No "Account" group any more: it held one row, the directory email, which the hero already
    // prints under the member's name. The closing line says who owns that address instead.
    expect(
      groups.some((group) =>
        group.querySelector(".profile__group-title")?.textContent?.includes("Account"),
      ),
    ).toBe(false);
    expect(basics.textContent).not.toContain("pat@example.com");
  });

  // The one field on the page a member may want to think before answering, and the one the lab
  // hides from every other reader. It comes last so nobody meets it on the way to a phone number.
  it("puts personal circumstances in the last group on the page", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    const groups = [...basics.querySelectorAll(".profile__field-group")];
    const last = groups.at(-1);
    expect(last?.querySelector('textarea[name="personal_circumstances"]')).not.toBeNull();
  });

  it("asks for other social media as a paragraph instead of a LessWrong link", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    expect(container.querySelector('textarea[name="other_socials"]')).not.toBeNull();
    expect(container.querySelector('input[name="lesswrong_url"]')).toBeNull();
  });

  // One control per value: the header card's avatar is click-to-edit and saves through the same
  // handler, so a second uploader inside the basics card was the same field asked for twice.
  it("keeps the picture in the header and not in the basics card", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    expect(container.querySelector(".profile__hero .profile__avatar-slot")).not.toBeNull();
    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    expect(basics.querySelector(".profile__upload")).toBeNull();
    expect(basics.querySelector('[data-testid="profile-avatar-upload-field"]')).toBeNull();
  });

  // Role is stated once, in the pill beside the name. It used to be pushed into the badge list as
  // well, so every member carried a "badge" that was just a copy of a dropdown they had answered.
  it("does not repeat the role as a badge", () => {
    const container = renderPage(
      createState(createMember({ role: "Postdoc" } as Partial<LabMember>)),
      vi.fn(),
    );

    expect(container.querySelector(".profile__role-pill")?.textContent?.trim()).toBe("Postdoc");
    const badges = [...container.querySelectorAll(".profile-badge")].map((badge) =>
      badge.textContent?.trim(),
    );
    expect(badges).not.toContain("Postdoc");
  });

  it("shows a completeness indicator in the header and badges in their own section", () => {
    // A badge is something the record earns, so the fixture has to earn one: authorship of a paper
    // it submitted. (Role is not a badge -- see the test above.)
    const member = createMember();
    const state = createState(member, {
      adminBotData: {
        members: [member],
        papers: [{ id: "p1", title: "A paper", submitted_by_member_id: member.id }],
      },
    } as unknown as Partial<AppViewState>);
    const container = renderPage(state, vi.fn());

    const hero = container.querySelector(".profile__hero")!;
    expect(hero).not.toBeNull();
    expect(hero.querySelector('[data-testid="profile-badges"]')).toBeNull();
    expect(hero.querySelector(".profile__completeness-percent")?.textContent).toMatch(/^\d+%$/);

    const section = container.querySelector('[data-testid="profile-badges-section"]');
    expect(section).not.toBeNull();
    expect(section?.querySelector('[data-testid="profile-badges"]')).not.toBeNull();
    expect(hero.nextElementSibling).toBe(section);
    expect(section?.nextElementSibling?.querySelector("h2")?.textContent).toBe("Basic info");
  });

  it("leaves the badges section out entirely while there are no badges", () => {
    const container = renderPage(createState(createMember()), vi.fn());
    expect(container.querySelector('[data-testid="profile-badges-section"]')).toBeNull();
    expect(
      container.querySelector(".profile__hero")?.nextElementSibling?.querySelector("h2")
        ?.textContent,
    ).toBe("Basic info");
  });

  it("shows admin-managed badges ahead of computed badges and renders the self-nomination form", () => {
    const member = createMember({
      assigned_badges: [
        {
          member_id: "pat",
          badge_id: "causality__level_2",
          family_key: "causality",
          awarded_at: "2026-08-01T00:00:00.000Z",
          awarded_by: "admin",
          source: "admin",
          category: "Causality",
          name: "Causality",
          tier: "Level 2",
          description: "Causal researcher with at least one main-conference publication.",
          sort_order: 70,
        },
      ],
    } as Partial<LabMember>);
    const state = createState(member, {
      adminBotData: {
        members: [member],
        papers: [{ id: "p1", title: "A paper", submitted_by_member_id: member.id }],
      },
      adminBotBadgeDefinitions: [
        {
          id: "team_contributor__infra_builder",
          family_key: "team_contributor__infra_builder",
          category: "Team Contributor",
          name: "Infra Builder",
          description: "Built or maintains shared lab infrastructure.",
          sort_order: 10,
          created_at: "2026-08-01T00:00:00.000Z",
          updated_at: "2026-08-01T00:00:00.000Z",
        },
      ],
      profileBadgeNominations: [],
    } as unknown as Partial<AppViewState>);
    const container = renderPage(state, vi.fn());

    const badges = [...container.querySelectorAll(".profile-badge")].map((badge) =>
      badge.textContent?.replace(/\s+/g, " ").trim(),
    );
    expect(badges[0]).toContain("Causality · Level 2");
    expect(badges.some((badge) => badge?.includes("Author"))).toBe(true);
    expect(container.querySelector('[data-testid="profile-badge-nominations"]')).not.toBeNull();
    expect(container.querySelector('input[name="badge_id"]')).not.toBeNull();
    expect(container.querySelector('textarea[name="evidence"][required]')).not.toBeNull();
    expect(container.textContent).toContain("Built or maintains shared lab infrastructure.");
  });

  // The board is meant to record what the lab noticed, and most of that is not something the
  // person who did it writes up about themselves.
  describe("nominating somebody else", () => {
    const definitions = [
      {
        id: "team_contributor__bug_hunter",
        family_key: "team_contributor__bug_hunter",
        category: "Team Contributor",
        name: "Bug Hunter",
        description: "Found a substantive error in a lab paper.",
        sort_order: 20,
        created_at: "2026-08-01T00:00:00.000Z",
        updated_at: "2026-08-01T00:00:00.000Z",
      },
    ];
    const lab = (overrides: Partial<AppViewState> = {}) => {
      const member = createMember();
      const colleague = createMember({ id: "mei", name: "Mei Chen", email: "mei@example.com" });
      return {
        member,
        state: createState(member, {
          adminBotData: { members: [member, colleague], papers: [] },
          adminBotBadgeDefinitions: definitions,
          profileBadgeNominations: [],
          ...overrides,
        } as unknown as Partial<AppViewState>),
      };
    };

    it("defaults to the viewer and leaves them out of the roster picker", () => {
      const { state } = lab();
      const container = renderPage(state, vi.fn());

      const picker = container.querySelector("adminbot-member-select") as HTMLElement & {
        options: Array<{ id: string }>;
      };
      expect(picker).not.toBeNull();
      expect(picker.options.map((option) => option.id)).toEqual(["mei"]);
      // No "nominating X" line while it is about you: the default case costs no reading either.
      expect(container.querySelector('[data-testid="profile-badge-nominee-name"]')).toBeNull();
    });

    it("submits with no member id for the viewer's own nomination", () => {
      const { state } = lab();
      const onSubmit = vi.fn();
      const container = renderPage(state, vi.fn(), { onSubmitBadgeNomination: onSubmit });

      const form = container.querySelector<HTMLFormElement>(".profile-badge-form")!;
      container.querySelector<HTMLInputElement>('input[name="badge_id"]')!.checked = true;
      container.querySelector<HTMLTextAreaElement>('textarea[name="evidence"]')!.value =
        "I did it.";
      form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

      expect(onSubmit).toHaveBeenCalledWith("team_contributor__bug_hunter", "I did it.", undefined);
    });

    it("submits for the picked colleague once one is chosen", () => {
      const { state } = lab({ profileBadgeNomineeId: "mei" } as Partial<AppViewState>);
      const onSubmit = vi.fn();
      const container = renderPage(state, vi.fn(), { onSubmitBadgeNomination: onSubmit });

      expect(
        container.querySelector('[data-testid="profile-badge-nominee-name"]')?.textContent,
      ).toContain("Mei Chen");

      const form = container.querySelector<HTMLFormElement>(".profile-badge-form")!;
      container.querySelector<HTMLInputElement>('input[name="badge_id"]')!.checked = true;
      container.querySelector<HTMLTextAreaElement>('textarea[name="evidence"]')!.value =
        "Caught the proof error.";
      form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

      expect(onSubmit).toHaveBeenCalledWith(
        "team_contributor__bug_hunter",
        "Caught the proof error.",
        "mei",
      );
    });

    it("offers the badges the nominee is free for, not the ones the viewer is", () => {
      const held = {
        member_id: "mei",
        badge_id: "team_contributor__bug_hunter",
        family_key: "team_contributor__bug_hunter",
        awarded_at: "2026-08-01T00:00:00.000Z",
        awarded_by: "admin",
        source: "admin" as const,
        category: "Team Contributor",
        name: "Bug Hunter",
        description: "Found a substantive error in a lab paper.",
        sort_order: 20,
      };
      const member = createMember();
      const colleague = createMember({
        id: "mei",
        name: "Mei Chen",
        assigned_badges: [held],
      } as Partial<LabMember>);
      const state = createState(member, {
        adminBotData: { members: [member, colleague], papers: [] },
        adminBotBadgeDefinitions: definitions,
        profileBadgeNominations: [],
        profileBadgeNomineeId: "mei",
      } as unknown as Partial<AppViewState>);

      const container = renderPage(state, vi.fn());

      expect(container.querySelector('input[name="badge_id"]')).toBeNull();
      expect(container.textContent).toContain("Mei Chen already holds");
    });

    it("keeps the nomination form but shows no nomination record", () => {
      const { state } = lab({
        profileBadgeNominations: [
          {
            id: "sent",
            badge_id: "team_contributor__bug_hunter",
            family_key: "team_contributor__bug_hunter",
            member_id: "mei",
            member_name: "Mei Chen",
            nominated_by: "pat",
            status: "pending",
            created_at: "2026-08-02T00:00:00.000Z",
            badge_category: "Team Contributor",
            badge_name: "Bug Hunter",
            badge_description: "Found a substantive error.",
          },
          {
            id: "received",
            badge_id: "community_building__ambassador",
            family_key: "community_building__ambassador",
            member_id: "pat",
            nominated_by: "mei",
            nominator_name: "Mei Chen",
            status: "pending",
            created_at: "2026-08-03T00:00:00.000Z",
            badge_category: "Community Building",
            badge_name: "Ambassador",
            badge_description: "Ran the booth.",
          },
        ],
      } as unknown as Partial<AppViewState>);
      const container = renderPage(state, vi.fn());

      // The form stays; the list of past and pending nominations is not part of the profile.
      expect(container.querySelector('[data-testid="profile-badge-nominee"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="profile-badge-nomination-sent"]')).toBeNull();
      expect(
        container.querySelector('[data-testid="profile-badge-nomination-received"]'),
      ).toBeNull();
      expect(container.querySelector(".profile-badge-nominations__item")).toBeNull();
    });
  });

  it("edits the record in place, with no edit button and no separate blanks card", () => {
    const member = createMember({ role: "", location: "" });
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    // The record is editable on arrival: no click stands between the member and a correction.
    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    expect(basics.querySelector('input[name="name"]')).not.toBeNull();
    expect(basics.querySelector('[data-testid="profile-multi-role"]')).not.toBeNull();

    // The edit affordance and the duplicate fill-in-the-blanks form are both gone. The Save
    // button that remains is not one of them: it does not gate editing, it ends it.
    expect(container.querySelector('[data-testid="profile-basics-edit"]')).toBeNull();
    expect(container.querySelector('[data-testid="profile-blanks"]')).toBeNull();
  });

  // Autosave still does the writing. The button exists so a member who has just made a correction
  // can finish it, rather than waiting out a debounce they cannot see -- so it must commit even
  // when no timer is pending, which is the case a flush-only handler silently no-ops on.
  it("saves on demand as well as automatically", () => {
    const member = createMember();
    const state = createState(member);
    const onSave = vi.fn();
    const container = renderPage(state, onSave);

    const save = container.querySelector<HTMLButtonElement>('[data-testid="profile-basics-save"]')!;
    save.click();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toBe(member.id);
  });

  it("keeps the governed email out of the always-editable record", () => {
    const member = createMember();
    const state = createState(member);
    const container = renderPage(state, vi.fn());

    const basics = container.querySelector('[data-testid="profile-basics"]')!;
    // Email is the lab's to set, and the form simply does not mention it: no input, no locked row
    // repeating what the hero already shows, and no standing sentence about a field that is not
    // on the page.
    expect(basics.querySelector('input[name="email"]')).toBeNull();
    expect(basics.querySelector(".profile-field--locked")).toBeNull();
    expect(basics.querySelector(".profile__managed")).toBeNull();
  });
});

describe("the LinkedIn URN", () => {
  // It was a disabled input, which cannot be focused, selected or pasted into -- so a member who
  // had looked theirs up in the collector tool the help text points at had nowhere to put it, and
  // could not copy the stored one out either.
  it("is typable and pasteable rather than disabled", () => {
    const container = renderPage(
      createState(createMember({ linkedin_urn: "ACoAAB1234567" })),
      () => {},
    );
    const input = container.querySelector<HTMLInputElement>('input[name="linkedin_urn"]');
    expect(input).not.toBeNull();
    expect(input?.disabled).toBe(false);
    expect(input?.readOnly).toBe(false);
    expect(input?.value).toBe("ACoAAB1234567");
  });

  // Chased as well as editable. It is off adminBotAdminOwnedProfileFields, so a blank URN is a
  // blank field like any other: dotted on the page, counted in the ledger, named by the reminder.
  it("carries a mandatory dot and counts as a blank while it is empty", () => {
    const container = renderPage(createState(createMember()), () => {});
    const field = container.querySelector('input[name="linkedin_urn"]')?.closest("label");
    expect(field?.querySelector(".profile__mandatory")).not.toBeNull();
    expect(blankFields(createMember()).map((entry) => entry.key)).toContain("linkedin_urn");
  });
});

it("renders free-form CV and GitHub safely with intake responses required", () => {
  const member = createMember({ cv_url: "Available on request", github_url: "@pat" });
  const container = renderPage(createState(member), vi.fn());
  const links = container.querySelector('[data-testid="profile-links"]')!;
  expect(links.textContent).toContain("Available on request");
  expect(links.textContent).toContain("@pat");
  expect(links.querySelector('a[href="@pat"]')).toBeNull();
  expect(adminBotMandatoryProfileFields).toContain("joined_month");
  expect(adminBotMandatoryProfileFields).toContain("intake_form_url");
  expect(adminBotMandatoryProfileFields).not.toContain("graduated_month");
  expect(adminBotMandatoryProfileFields).not.toContain("next_position");
  expect(adminBotMandatoryProfileFields).toContain("github_url");
  expect(adminBotMandatoryProfileFields).toContain("cv_url");
});

// The intake aside used to be a `.profile__form-row` inside a `<label>`: the explanation rendered
// at label weight, and the whole paragraph was inside the checkbox's hit area.
it("renders the intake note as a quiet hint, outside the checkbox's label", () => {
  const container = renderPage(createState(createMember()), vi.fn());

  const note = container.querySelector('[data-testid="profile-intake-note"]')!;
  expect(note).not.toBeNull();
  // Quiet: the hint class, not a form label, and not a field row.
  expect(note.className).toContain("profile__field-hint");
  expect(note.closest(".profile__form-row")).toBeNull();
  // Outside the label, so selecting the sentence cannot toggle the box.
  expect(note.closest("label")).toBeNull();

  const checkbox = container.querySelector<HTMLInputElement>('[name="intake_form_unavailable"]')!;
  const label = checkbox.closest("label")!;
  expect(label.textContent?.trim()).toBe("I can't find it");
});

it("saves the missing-form checkbox and clears it when a link is supplied", () => {
  const save = vi.fn();
  const container = renderPage(createState(createMember({ intake_form_unavailable: true })), save);
  const checkbox = container.querySelector<HTMLInputElement>('[name="intake_form_unavailable"]')!;
  expect(checkbox.checked).toBe(true);
  const button = container.querySelector<HTMLButtonElement>('[data-testid="profile-basics-save"]')!;
  button.click();
  expect(save.mock.calls.at(-1)?.[1].intake_form_unavailable).toBe(true);
  container.querySelector<HTMLInputElement>('[name="intake_form_url"]')!.value =
    "https://docs.google.com/forms/d/e/test/viewform";
  button.click();
  expect(save.mock.calls.at(-1)?.[1].intake_form_unavailable).toBe(false);
});

// Suggesting a badge the catalogue does not have. The other half of this page's badge block --
// renderBadgeSelfNomination puts somebody forward for a badge that exists; this asks for one that
// does not.
describe("suggesting a new badge", () => {
  function suggestState(overrides: Partial<AppViewState> = {}): AppViewState {
    return createState(createMember(), {
      adminBotBadgeDefinitions: [
        {
          id: "team_contributor__bug_hunter",
          family_key: "team_contributor__bug_hunter",
          category: "Team Contributor",
          name: "Bug Hunter",
          description: "Found a substantive error.",
          sort_order: 10,
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ],
      profileBadgeNominations: [],
      adminBotBadgeSuggestions: [],
      ...overrides,
    } as unknown as Partial<AppViewState>);
  }

  // Shut by default: most visits to this page are somebody editing a field, not proposing lab
  // vocabulary, and an eight-input form standing open would be the largest thing on the page.
  it("stays collapsed until asked for", () => {
    const container = renderPage(suggestState(), vi.fn());

    expect(container.querySelector('[data-testid="profile-badge-suggestions"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="profile-badge-suggest-form"]')).toBeNull();
    const toggle = container.querySelector('[data-testid="profile-badge-suggest-toggle"]');
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens on request and submits the badge plus the case for it", () => {
    const onSubmitBadgeSuggestion = vi.fn();
    const container = renderPage(
      suggestState({ profileBadgeSuggestOpen: true } as Partial<AppViewState>),
      vi.fn(),
      { onSubmitBadgeSuggestion },
    );

    const form = container.querySelector<HTMLFormElement>(
      '[data-testid="profile-badge-suggest-form"]',
    )!;
    form.querySelector<HTMLInputElement>('[name="name"]')!.value = "Reviewer Rescue";
    form.querySelector<HTMLInputElement>('[name="category"]')!.value = "Team Contributor";
    form.querySelector<HTMLInputElement>('[name="description"]')!.value =
      "Turned around an emergency review in 48 hours.";
    form.querySelector<HTMLTextAreaElement>('[name="rationale"]')!.value =
      "Three people did this for ICML and none of it is recorded.";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    expect(onSubmitBadgeSuggestion).toHaveBeenCalledWith({
      name: "Reviewer Rescue",
      category: "Team Contributor",
      description: "Turned around an emergency review in 48 hours.",
      rationale: "Three people did this for ICML and none of it is recorded.",
    });
  });

  // Blank optionals are left off rather than sent empty, so a stored suggestion carries the fields
  // somebody actually answered.
  it("omits the optional fields when they are left blank, and sends them when they are not", () => {
    const onSubmitBadgeSuggestion = vi.fn();
    const container = renderPage(
      suggestState({ profileBadgeSuggestOpen: true } as Partial<AppViewState>),
      vi.fn(),
      { onSubmitBadgeSuggestion },
    );

    const form = container.querySelector<HTMLFormElement>(
      '[data-testid="profile-badge-suggest-form"]',
    )!;
    const fill = () => {
      form.querySelector<HTMLInputElement>('[name="name"]')!.value = "Causality";
      form.querySelector<HTMLInputElement>('[name="category"]')!.value = "Causality";
      form.querySelector<HTMLInputElement>('[name="description"]')!.value = "Passed level four.";
      form.querySelector<HTMLTextAreaElement>('[name="rationale"]')!.value = "The tiers stop at 3.";
    };
    fill();
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(onSubmitBadgeSuggestion.mock.calls.at(-1)?.[0]).not.toHaveProperty("tier");
    expect(onSubmitBadgeSuggestion.mock.calls.at(-1)?.[0]).not.toHaveProperty("criteria_url");

    fill();
    form.querySelector<HTMLInputElement>('[name="tier"]')!.value = "Level 4";
    form.querySelector<HTMLInputElement>('[name="criteria_url"]')!.value = "https://lab.test/c";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(onSubmitBadgeSuggestion.mock.calls.at(-1)?.[0]).toMatchObject({
      tier: "Level 4",
      criteria_url: "https://lab.test/c",
    });
  });

  // The categories already in use are offered but not enforced -- a suggestion that needs a new
  // category is exactly what this form is for, so the control is a datalist and not a select.
  it("offers the existing categories without restricting the answer to them", () => {
    const container = renderPage(
      suggestState({ profileBadgeSuggestOpen: true } as Partial<AppViewState>),
      vi.fn(),
    );

    const input = container.querySelector<HTMLInputElement>('[name="category"]');
    expect(input?.tagName).toBe("INPUT");
    expect(input?.getAttribute("list")).toBe("profile-badge-categories");
    expect(container.querySelector("#profile-badge-categories")?.textContent).toContain("");
    expect(
      [...container.querySelectorAll("#profile-badge-categories option")].map(
        (option) => (option as HTMLOptionElement).value,
      ),
    ).toEqual(["Team Contributor"]);
  });

  it("lists the member's own suggestions with what became of them", () => {
    const container = renderPage(
      suggestState({
        adminBotBadgeSuggestions: [
          {
            id: "sug_1",
            category: "Team Contributor",
            name: "Reviewer Rescue",
            description: "Turned around an emergency review in 48 hours.",
            rationale: "Worth recording.",
            status: "approved",
            created_at: "2026-09-01T10:00:00.000Z",
            decided_at: "2026-09-02T10:00:00.000Z",
            created_badge_id: "badge_1",
          },
        ],
      } as unknown as Partial<AppViewState>),
      vi.fn(),
    );

    const row = container.querySelector('[data-testid="profile-badge-suggestion"]');
    expect(row?.textContent).toContain("Reviewer Rescue");
    expect(row?.textContent).toContain("Approved");
    // "Approved" alone leaves somebody wondering whether the badge exists yet.
    expect(row?.textContent).toContain("Added to the badge list.");
  });

  it("keeps pending suggestions in view and folds decided ones away", () => {
    const base = {
      category: "Team Contributor",
      description: "d",
      rationale: "r",
      created_at: "2026-09-01T10:00:00.000Z",
    };
    const container = renderPage(
      suggestState({
        adminBotBadgeSuggestions: [
          { ...base, id: "a", name: "Waiting One", status: "pending" },
          { ...base, id: "b", name: "Done One", status: "rejected", decided_at: base.created_at },
        ],
      } as unknown as Partial<AppViewState>),
      vi.fn(),
    );
    const past = container.querySelector<HTMLDetailsElement>(
      '[data-testid="profile-badge-suggestions-past"]',
    )!;
    expect(past.open).toBe(false);
    expect(past.querySelector("summary")?.textContent).toContain("Past suggestions (1)");
    expect(past.textContent).toContain("Done One");
    expect(past.textContent).not.toContain("Waiting One");
    expect(container.querySelector(".profile-badge-nominations")?.textContent).toContain(
      "Waiting One",
    );
  });

  it("shows no empty list when nothing has been suggested yet", () => {
    const container = renderPage(suggestState(), vi.fn());

    const section = container.querySelector('[data-testid="profile-badge-suggestions"]');
    expect(section?.textContent).not.toContain("haven't suggested a badge yet");
    expect(section?.querySelector(".profile-badge-nominations")).toBeNull();
  });

  it("surfaces the service's own refusal rather than a generic failure", () => {
    const container = renderPage(
      suggestState({
        badgeSuggestionNotice: { kind: "error", text: "that badge already exists" },
      } as unknown as Partial<AppViewState>),
      vi.fn(),
    );

    const notice = container.querySelector('[data-testid="profile-badge-suggest-notice"]');
    expect(notice?.textContent).toContain("that badge already exists");
    expect(notice?.className).toContain("danger");
  });
});

it("validates year-month fields without hiding legacy values", () => {
  const container = renderPage(
    createState(createMember({ joined_month: "Jan-26", graduated_month: "Jan-26" })),
    vi.fn(),
  );
  for (const key of ["joined_month", "graduated_month"]) {
    const input = container.querySelector(`input[name="${key}"]`) as HTMLInputElement;
    if (key === "joined_month") expect(input.value).toBe("Jan-26");
    for (const value of ["Jan-26", "2026-00", "2026-13", "2026-1"]) {
      input.value = value;
      expect(input.checkValidity()).toBe(false);
    }
    input.value = "2026-01";
    expect(input.checkValidity()).toBe(true);
    input.value = "";
    expect(input.checkValidity()).toBe(true);
  }
});

it("edits birthdays with one year-free popup", async () => {
  const container = renderPage(createState(createMember({ birthday: "03-14" })), vi.fn());
  document.body.append(container);
  const picker = container.querySelector("adminbot-birthday-picker") as HTMLElement & {
    updateComplete: Promise<boolean>;
  };
  await picker.updateComplete;
  expect(picker.querySelector("button")?.textContent).toContain("March 14");
  expect(container.querySelector<HTMLInputElement>('input[name="birthday"]')?.value).toBe("03-14");
  container.remove();
});

it("uses native month selectors for valid and empty year-month values", () => {
  const container = renderPage(createState(createMember({ joined_month: "2026-01" })), vi.fn());
  for (const key of ["joined_month", "graduated_month"]) {
    const input = container.querySelector<HTMLInputElement>(`input[name="${key}"]`)!;
    expect(input.type).toBe("month");
    input.value = "2027-06";
    expect(input.checkValidity()).toBe(true);
    expect(input.value).toBe("2027-06");
  }
});

it("requires social/website links and accepts either intake response answer for completion", () => {
  const empty = createMember();
  expect(blankFields(empty).map((field) => field.key)).toEqual(
    expect.arrayContaining(["twitter_url", "personal_website", "intake_form_url"]),
  );
  expect(
    blankFields(createMember({ intake_form_unavailable: true })).map((field) => field.key),
  ).not.toContain("intake_form_url");
  expect(
    blankFields(
      createMember({
        intake_form_url: "https://docs.google.com/forms/d/e/sample/viewform?edit2=sample",
      }),
    ).map((field) => field.key),
  ).not.toContain("intake_form_url");
  const container = renderPage(createState(empty), vi.fn());
  for (const name of ["twitter_url", "personal_website", "intake_form_url"]) {
    const row = container.querySelector(`[name="${name}"]`)!.closest(".profile__form-row")!;
    expect(row.querySelector(".profile__mandatory")).not.toBeNull();
    expect(row.querySelector(".profile__optional")).toBeNull();
  }
});

it("hides badge nomination and suggestion controls until profile access is unlocked", () => {
  const state = createState(createMember());
  const container = document.createElement("div");
  render(renderProfile(state, { onSave: vi.fn(), badgesDisabled: true }), container);
  expect(container.querySelector('[name="location"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="profile-badge-suggestions"]')).toBeNull();
  expect(container.querySelector(".profile-badge-form")).toBeNull();
  render(renderProfile(state, { onSave: vi.fn(), badgesDisabled: false }), container);
  expect(container.querySelector('[data-testid="profile-badge-suggestions"]')).not.toBeNull();
});
