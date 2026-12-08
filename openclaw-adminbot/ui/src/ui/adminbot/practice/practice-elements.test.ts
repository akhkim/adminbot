import { afterEach, describe, expect, it } from "vitest";
import "./practice-elements.ts";
import type { PracticeDialog } from "./practice-elements.ts";
import { resetPracticeStoreForTests } from "./practice-store.ts";

async function mount<T extends HTMLElement>(tag: string): Promise<T> {
  const element = document.createElement(tag) as T & { updateComplete?: Promise<unknown> };
  document.body.append(element);
  await element.updateComplete;
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
  resetPracticeStoreForTests();
});

describe("practice banner", () => {
  it("shows nothing while practice is off", async () => {
    resetPracticeStoreForTests({ enabled: false, can_toggle: true });
    const banner = await mount("adminbot-practice-banner");
    expect(banner.textContent?.trim()).toBe("");
    expect(banner.hasAttribute("active")).toBe(false);
  });

  it("says nothing is sent, with a one-click Turn off when the member may switch it", async () => {
    resetPracticeStoreForTests({ enabled: true, can_toggle: true });
    const banner = await mount("adminbot-practice-banner");
    expect(banner.textContent).toContain("PRACTICE MODE — nothing you do is sent");
    expect(banner.querySelector('[data-testid="practice-banner-off"]')).not.toBeNull();
    expect(banner.hasAttribute("active")).toBe(true);
  });

  it("drops Turn off when an admin has locked the switch", async () => {
    resetPracticeStoreForTests({ enabled: true, can_toggle: false });
    const banner = await mount("adminbot-practice-banner");
    expect(banner.querySelector('[data-testid="practice-banner-off"]')).toBeNull();
    expect(banner.textContent).toContain("An admin manages this");
  });
});

describe("practice switch", () => {
  // The switch sits on every My Profile page, so a render that throws leaves that section blank
  // for everyone (it once referenced an undefined `who` and did exactly that).
  it("renders the member's own switch without throwing", async () => {
    resetPracticeStoreForTests({ enabled: false, can_toggle: true });
    const section = await mount("adminbot-practice-switch");
    const input = section.querySelector<HTMLInputElement>('[data-testid="practice-switch-input"]');
    expect(input).not.toBeNull();
    expect(input?.getAttribute("aria-label")).toBe("Practice mode for your account");
    expect(input?.checked).toBe(false);
    expect(section.textContent).toContain("Off: actions really go out");
  });
});

describe("practice label", () => {
  it("reads \"Practice: won't be sent\" only while practising", async () => {
    resetPracticeStoreForTests({ enabled: false });
    const label = await mount("adminbot-practice-label");
    expect(label.textContent?.trim()).toBe("");
    resetPracticeStoreForTests({ enabled: true });
    await (label as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
    expect(label.textContent?.trim()).toBe("Practice: won't be sent");
  });
});

describe("practice log", () => {
  it("lists the checklist with ticks and what was not sent", async () => {
    // jsdom has no showModal; the content is what matters here.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    resetPracticeStoreForTests({
      enabled: true,
      checklist: [
        { id: "mass_email", label: "Send a mass email to members", done: true },
        { id: "nudge", label: "Nudge members on Slack", done: false },
      ],
      log: [
        {
          id: "a1",
          type: "practice.blocked",
          timestamp: "2026-12-01T10:00:00.000Z",
          details: {
            path: "/nudges/send",
            would_send: { subject: "Lab dinner", recipient_count: 2, recipients: ["Ada", "Mina"] },
          },
        },
      ],
    });
    // Opened directly: openPracticeLog() also reloads from the server, and there is none here.
    const dialog = await mount<PracticeDialog>("adminbot-practice-dialog");
    dialog.open({ kind: "log" });
    await dialog.updateComplete;
    const items = [...dialog.querySelectorAll(".practice-checklist__item")];
    expect(items.map((item) => item.classList.contains("is-done"))).toEqual([true, false]);
    expect(dialog.textContent).toContain("Try these in practice mode");
    expect(dialog.textContent).toContain("Lab dinner");
    expect(dialog.textContent).toContain("2 people");
  });
});
