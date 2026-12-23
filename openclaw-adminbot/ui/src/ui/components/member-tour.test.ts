import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStorageMock } from "../../test-helpers/storage.ts";
import { MemberTour } from "./member-tour.ts";

describe("member tour", () => {
  let el: MemberTour;
  beforeEach(() => {
    vi.stubGlobal("localStorage", createStorageMock());
    el = new MemberTour();
    el.member = "example";
    el.pages = ["dashboard", "myWork", "profile"];
    el.navigate = vi.fn();
  });
  afterEach(() => {
    el.remove();
    vi.unstubAllGlobals();
  });
  async function mount() {
    document.body.append(el);
    await el.updateComplete;
    const panel = el.shadowRoot!.querySelector("dialog")!;
    panel.showModal = () => {
      panel.open = true;
    };
    panel.close = () => {
      panel.open = false;
    };
    return panel;
  }
  async function click(selector: string) {
    el.shadowRoot!.querySelector<HTMLButtonElement>(selector)!.click();
    await el.updateComplete;
  }
  it("waits for explicit login, offers once per member, and allows replay after skipping", async () => {
    const panel = await mount();
    expect(panel.open).toBe(false);
    el.offer = true;
    await el.updateComplete;
    expect(panel.open).toBe(true);
    await click("footer button");
    expect(panel.open).toBe(false);
    el.member = "another";
    await el.updateComplete;
    expect(panel.open).toBe(true);
    el.member = "example";
    await el.updateComplete;
    expect(panel.open).toBe(false);
    await click(".help");
    expect(panel.open).toBe(true);
  });
  it("previews without navigation, then opens only the selected page", async () => {
    await mount();
    await click(".help");
    await click(".next");
    expect(el.shadowRoot!.querySelector("h3")?.textContent).toContain("My Projects");
    expect(el.navigate).not.toHaveBeenCalled();
    await click(".open");
    expect(el.navigate).toHaveBeenCalledWith("myWork");
  });
  it("limits steps to visible tabs, finishes and replays from the start", async () => {
    el.pages = ["dashboard", "profile"];
    const panel = await mount();
    await click(".help");
    expect(el.shadowRoot!.querySelectorAll("nav button")).toHaveLength(2);
    await click("nav button:last-child");
    await click(".next");
    expect(panel.open).toBe(false);
    await click(".help");
    expect(el.shadowRoot!.querySelector("h3")?.textContent).toContain("Dashboard");
  });
});
