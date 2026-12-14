// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactsExport } from "./contacts-export.ts";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const groups = {
  channels: [{ key: "proj-x", label: "#proj-x", count: 2 }],
  projects: [{ key: "paper-x", label: "Shared Project", count: 2 }],
  types: [{ key: "full", label: "Full members", count: 3 }],
  people: [
    { id: "a", name: "Ada Example" },
    { id: "b", name: "Bea Example" },
  ],
};
const result = {
  group: { kind: "channel", key: "proj-x", label: "#proj-x" },
  contacts: [
    { id: "a", name: "Ada Example", calendar: "ada@gmail.test", correspondence: "ada@uni.test" },
    { id: "b", name: "Bea Example", calendar: "bea@lab.test", correspondence: "bea@lab.test" },
  ],
  unreachable: [{ id: "c", name: "Cy Example" }],
};
const BASE = "http://127.0.0.1:8765/lab-sharing/contacts";

async function mounted() {
  const element = new ContactsExport();
  element.baseUrl = "http://127.0.0.1:8765/";
  element.sessionToken = "synthetic-session";
  document.body.append(element);
  await element.updateComplete;
  return element;
}

function ok(body: unknown) {
  return { ok: true, json: async () => body };
}

async function open(element: ContactsExport) {
  const details = element.querySelector("details")!;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  await vi.waitFor(() => expect(element.querySelector('[role="tablist"]')).not.toBeNull());
}

function list(element: ContactsExport) {
  return element.querySelector('[data-testid="contacts-export-list"]')?.textContent?.trim();
}

function tick(input: HTMLInputElement, checked: boolean) {
  input.checked = checked;
  input.dispatchEvent(new Event("change"));
}

describe("contacts export", () => {
  it("fetches nothing until opened, then picks a channel, drops a person and links out", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ok(groups)).mockResolvedValueOnce(ok(result));
    vi.stubGlobal("fetch", fetchMock);
    const element = await mounted();
    expect(fetchMock).not.toHaveBeenCalled();

    await open(element);
    expect(fetchMock.mock.calls[0][0]).toBe(BASE);
    expect(
      [...element.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim()),
    ).toEqual(["Channel", "Project", "Member type", "People"]);
    // Advanced options stay folded away.
    expect(element.querySelector<HTMLDetailsElement>(".contacts-export__advanced")?.open).toBe(
      false,
    );

    const select = element.querySelector("select")!;
    select.value = "proj-x";
    select.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(list(element)).toBe("ada@gmail.test, bea@lab.test"));
    expect(fetchMock.mock.calls[1][0]).toBe(`${BASE}?channel=proj-x`);
    expect(element.textContent).toContain("No address on file: Cy Example");

    tick(
      element.querySelector<HTMLInputElement>('input[aria-label="Include Ada Example"]')!,
      false,
    );
    await element.updateComplete;
    expect(list(element)).toBe("bea@lab.test");
    expect(element.textContent).toContain("Copy 1 address");
    const calendar = new URL(
      element.querySelector<HTMLAnchorElement>('a[href^="https://calendar.google.com"]')!.href,
    );
    expect(calendar.searchParams.get("add")).toBe("bea@lab.test");
    expect(calendar.searchParams.get("text")).toBe("#proj-x");

    tick(element.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1], true);
    await element.updateComplete;
    expect(
      element.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')?.getAttribute("href"),
    ).toBe("mailto:bea%40lab.test");
    // The purpose is remembered for next time.
    expect(localStorage.getItem("adminbot.contactsExport.purpose")).toBe("email");
    // Only two requests: unticking and switching purpose happen in the browser.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("lets a member pick which address to copy, and offers an Outlook event", async () => {
    const withFields = {
      ...result,
      contacts: [
        { ...result.contacts[0], account: "ada@lab.test" },
        // Bea has no sign-in address on file, so she keeps her best one instead of dropping out.
        result.contacts[1],
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(ok(groups)).mockResolvedValueOnce(ok(withFields)),
    );
    const element = await mounted();
    await open(element);
    const select = element.querySelector("select")!;
    select.value = "proj-x";
    select.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(list(element)).toBe("ada@gmail.test, bea@lab.test"));

    const outlook = new URL(
      element.querySelector<HTMLAnchorElement>('a[href^="https://outlook.office.com"]')!.href,
    );
    expect(outlook.searchParams.get("to")).toBe("ada@gmail.test,bea@lab.test");

    const which = element.querySelector<HTMLSelectElement>(
      '[data-testid="contacts-export-address"]',
    )!;
    which.value = "account";
    which.dispatchEvent(new Event("change"));
    await element.updateComplete;
    expect(list(element)).toBe("ada@lab.test, bea@lab.test");
    expect(localStorage.getItem("adminbot.contactsExport.address")).toBe("account");
    // A non-default choice keeps Advanced open, so the member can see why the list changed.
    expect(element.querySelector<HTMLDetailsElement>(".contacts-export__advanced")?.open).toBe(
      true,
    );
  });

  it("filters and hand-picks people, then asks for just them", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok(groups))
      .mockResolvedValueOnce(
        ok({ ...result, group: { kind: "member", key: "people", label: "Chosen people" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const element = await mounted();
    await open(element);

    element.querySelectorAll<HTMLButtonElement>('[role="tab"]')[3].click();
    await element.updateComplete;
    const search = element.querySelector<HTMLInputElement>('input[aria-label="Find people"]')!;
    search.value = "bea";
    search.dispatchEvent(new Event("input"));
    await element.updateComplete;
    const people = element.querySelectorAll<HTMLInputElement>(
      '.contacts-export__people input[type="checkbox"]',
    );
    expect(people).toHaveLength(1);
    tick(people[0], true);
    await element.updateComplete;

    const get = [...element.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Get 1 address"),
    )!;
    get.click();
    await vi.waitFor(() => expect(list(element)).toBeTruthy());
    expect(fetchMock.mock.calls[1][0]).toBe(`${BASE}?member=b`);
  });

  it("asks again with alumni once Include alumni is ticked", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(groups));
    vi.stubGlobal("fetch", fetchMock);
    const element = await mounted();
    await open(element);
    tick(element.querySelector<HTMLInputElement>(".contacts-export__advanced input")!, true);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toBe(`${BASE}?alumni=1`);
  });

  it("shows the server's refusal instead of a picker", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({ error: { message: "A member session is required." } }),
      }),
    );
    const element = await mounted();
    const details = element.querySelector("details")!;
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
    await vi.waitFor(() => expect(element.textContent).toContain("A member session is required."));
    expect(element.querySelector("select")).toBeNull();
  });
});
