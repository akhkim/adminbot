import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppViewState } from "../../app-view-state.ts";
import { renderCliDevicePage } from "./cli-device-page.ts";

function makeState(overrides: Partial<AppViewState> = {}) {
  return {
    basePath: "",
    memberDisplayName: "Alice Example",
    cliDevicePage: true,
    authGateVisible: true,
    setTab: vi.fn(),
    signOutMember: vi.fn(async () => {}),
    ...overrides,
  } as unknown as AppViewState;
}

function mount(state: AppViewState) {
  const root = document.createElement("div");
  document.body.append(root);
  render(renderCliDevicePage(state), root);
  return root;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("/device page", () => {
  it("stands alone: who is signed in, and the code entry, with no app shell around it", () => {
    const root = mount(makeState());

    const page = root.querySelector('[data-testid="cli-device-page"]');
    expect(page).not.toBeNull();
    expect(page?.textContent).toContain("Signed in as Alice Example");
    expect(page?.querySelector("adminbot-cli-login")).not.toBeNull();
    expect(root.querySelector("nav, .shell, .sidebar")).toBeNull();
  });

  it("lets someone signed in as the wrong person sign out and stay on /device", async () => {
    const state = makeState();
    const root = mount(state);

    root.querySelector<HTMLButtonElement>('[data-testid="cli-device-sign-out"]')!.click();

    await vi.waitFor(() => expect(state.signOutMember).toHaveBeenCalledTimes(1));
    expect(state.authGateVisible).toBe(true);
    expect(state.cliDevicePage).toBe(true);
    expect(state.setTab).not.toHaveBeenCalled();
  });

  it("goes on to My Profile, where the new token is listed, once the member is done", () => {
    const state = makeState();
    const root = mount(state);

    root
      .querySelector("adminbot-cli-login")!
      .dispatchEvent(new CustomEvent("cli-login-done", { bubbles: true, composed: true }));

    expect(state.cliDevicePage).toBe(false);
    expect(state.authGateVisible).toBe(false);
    expect(state.setTab).toHaveBeenCalledWith("profile");
  });
});
