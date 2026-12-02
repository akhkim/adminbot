/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../auth/session.ts", async (original) => ({
  ...(await original<typeof import("../auth/session.ts")>()),
  loadStoredMemberSession: () => ({ sessionToken: "synthetic-session" }),
  resolveAdminBotBaseUrl: () => "http://127.0.0.1:8765",
}));
import { FieldUpdate } from "./field-update.ts";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const planned = {
  status: "planned",
  plan_id: "synthetic-plan",
  subject: { kind: "member", id: "synthetic-ada", label: "Ada Example" },
  diff: [
    {
      field: "status",
      label: "Status",
      before: "active",
      after: "on_leave",
      confidential: false,
    },
  ],
  consequences: [],
  problems: [],
  unclear: [],
  expires_at: "2026-11-30T12:30:00.000Z",
};

async function mount() {
  const element = new FieldUpdate();
  element.subjectKind = "member";
  element.subjectId = "synthetic-ada";
  document.body.append(element);
  await element.updateComplete;
  return element;
}

function button(element: HTMLElement, label: string) {
  return [...element.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
}

async function describeChange(element: FieldUpdate, text: string) {
  const box = element.querySelector("textarea")!;
  box.value = text;
  box.dispatchEvent(new Event("input"));
  await element.updateComplete;
  button(element, "Review").click();
}

describe("describe a change", () => {
  it("sends nothing when the page opens and stays out of the member form's autosave", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const element = await mount();
    expect(element.querySelector("details")?.open).toBe(false);
    expect(element.querySelector("[data-no-autosave]")).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the diff for the pinned member and writes only on Apply", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(planned))
      .mockResolvedValueOnce(json({ applied: true }));
    vi.stubGlobal("fetch", fetch);
    const element = await mount();
    const applied = vi.fn();
    element.addEventListener("field-update-applied", applied);
    await describeChange(element, "now on leave");
    await vi.waitFor(() => expect(element.querySelector("table")).not.toBeNull());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toContain("/field-updates/plan");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      text: "now on leave",
      subject_kind: "member",
      subject_id: "synthetic-ada",
    });
    expect(element.querySelector("tbody")?.textContent).toContain("on_leave");
    expect(applied).not.toHaveBeenCalled();

    button(element, "Apply").click();
    await vi.waitFor(() => expect(element.textContent).toContain("Saved Ada Example."));
    expect(fetch.mock.calls[1][0]).toContain("/field-updates/apply");
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ plan_id: "synthetic-plan" });
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("cancels the plan on the service and writes nothing", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(planned))
      .mockResolvedValueOnce(json({ cancelled: true }));
    vi.stubGlobal("fetch", fetch);
    const element = await mount();
    await describeChange(element, "now on leave");
    await vi.waitFor(() => expect(element.querySelector("table")).not.toBeNull());
    button(element, "Cancel").click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch.mock.calls[1][0]).toContain("/field-updates/cancel");
    expect(element.querySelector("table")).toBeNull();
    expect(fetch.mock.calls.some(([url]) => String(url).includes("/apply"))).toBe(false);
  });

  it("reports a record that changed after the diff in the service's words", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json(planned))
        .mockResolvedValueOnce(
          json({ error: { message: "Status changed since the diff. Review it again." } }, 409),
        ),
    );
    const element = await mount();
    await describeChange(element, "now on leave");
    await vi.waitFor(() => expect(element.querySelector("table")).not.toBeNull());
    button(element, "Apply").click();
    await vi.waitFor(() =>
      expect(element.textContent).toContain("Status changed since the diff. Review it again."),
    );
    expect(element.querySelector("table")).toBeNull();
  });
});
