import { describe, expect, it, vi } from "vitest";
import { ADMINBOT_CHECKIN_PAGE_MARK } from "../contracts/meeting-checkins.js";
import { probeCheckinPage } from "./checkin-page-probe.js";

const PAGE_URL = "https://adminbot.example.org/m/k3Xy9QaBcd";
const page = `<html><head>${ADMINBOT_CHECKIN_PAGE_MARK}</head></html>`;

describe("probeCheckinPage", () => {
  it("accepts the check-in page, asked for as a guest would", async () => {
    const fetchPage = vi.fn(async () => new Response(page));
    expect(await probeCheckinPage(PAGE_URL, fetchPage)).toBe(true);
    expect(fetchPage).toHaveBeenCalledWith(
      PAGE_URL,
      expect.objectContaining({ redirect: "manual", credentials: "omit" }),
    );
  });

  it.each([
    [
      "a login redirect",
      () => new Response(null, { status: 302, headers: { Location: "/login" } }),
    ],
    ["a page that is not there", () => new Response(page, { status: 404 })],
    ["the app's own catch-all page", () => new Response("<html>AdminBot</html>")],
  ])("refuses %s", async (_name, answer) => {
    expect(await probeCheckinPage(PAGE_URL, async () => answer())).toBe(false);
  });

  it("refuses an address that does not answer", async () => {
    const down = async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    };
    expect(await probeCheckinPage(PAGE_URL, down)).toBe(false);
  });
});
