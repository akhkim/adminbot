import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearStoredMemberSession, saveStoredMemberSession } from "../auth/session.ts";
import { CLI_INSTALL_COMMAND, type AdminBotCliGuide } from "./cli-guide.ts";

beforeEach(() => {
  saveStoredMemberSession({ sessionToken: "fixture-session", expiresAt: "2099-01-01T00:00:00Z" });
});

afterEach(() => {
  document.body.replaceChildren();
  clearStoredMemberSession();
  vi.unstubAllGlobals();
});

async function open(access: { allowed: boolean; tokens: unknown[] }) {
  const fetch = vi.fn().mockImplementation(async () => Response.json(access));
  vi.stubGlobal("fetch", fetch);
  const page = document.createElement("adminbot-cli-guide") as AdminBotCliGuide;
  document.body.append(page);
  await page.updateComplete;
  return page;
}

const button = (page: HTMLElement, label: string) =>
  [...page.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)!;

it("copies one prompt that installs, signs in and then asks for work", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const page = await open({ allowed: true, tokens: [] });
  button(page, "Copy prompt").click();
  await vi.waitFor(() => expect(button(page, "Copied")).toBeDefined());
  const prompt = writeText.mock.calls[0][0] as string;
  expect(prompt).toContain(CLI_INSTALL_COMMAND);
  expect(prompt).toContain("adminbot login");
  expect(prompt.trimEnd()).toMatch(/ask me what I want to do\.$/u);
  expect(prompt).not.toContain("{install}");
});

it("selects the text instead of claiming a copy the browser refused", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error()) } });
  const page = await open({ allowed: true, tokens: [] });
  button(page, "Copy prompt").click();
  await vi.waitFor(() => expect(getSelection()?.toString()).toContain(CLI_INSTALL_COMMAND));
  expect(button(page, "Copied")).toBeUndefined();
});

it("lists the same steps by hand", async () => {
  const page = await open({ allowed: true, tokens: [] });
  expect([...page.querySelectorAll("ol code")].map((code) => code.textContent)).toEqual([
    CLI_INSTALL_COMMAND,
    "adminbot login",
    "adminbot my projects",
  ]);
});

it("shows no setup to someone who may not use the CLI", async () => {
  const page = await open({ allowed: false, tokens: [] });
  await vi.waitFor(() => expect(page.querySelector("pre")).toBeNull());
  expect(page.textContent).toContain("Your account uses the website.");
});
