import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it("loads the unpacked extension and opens its configured workspace", async () => {
  const extension = existsSync(path.resolve("../../chrome-extension/manifest.json"))
    ? path.resolve("../../chrome-extension")
    : path.resolve("../chrome-extension");
  const profile = await mkdtemp(path.join(tmpdir(), "adminbot-extension-test-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  // A real server: a tab the extension opens can start loading before context.route attaches.
  const server = createServer((_request, response) => response.end("Synthetic workspace"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const portal = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    const page = await context.newPage();
    await page.goto("chrome://extensions/");
    const item = page.locator("extensions-item").filter({ hasText: "AdminBot Offline Workspace" });
    await item.waitFor();
    const id = await item.getAttribute("id");
    expect(id).toBeTruthy();
    await page.goto(`chrome-extension://${id}/popup.html`);
    await page.locator("#url").fill(portal);
    const opened = context.waitForEvent("page");
    await page.getByRole("button", { name: "Open workspace" }).click();
    const workspace = await opened;
    await workspace.waitForURL(portal);
    expect(workspace.url()).toBe(portal);
    // Closing the browser can hang while the tab the extension opened is still there.
    await workspace.close();
  } finally {
    await context.close();
    server.close();
    await rm(profile, { recursive: true, force: true });
  }
}, 30000);
