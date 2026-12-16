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
  describe("behind Cloudflare's bot challenge", () => {
    const LOCAL = "http://127.0.0.1:8765";
    const challenge = () =>
      new Response("<title>Just a moment...</title>", {
        status: 403,
        headers: { "cf-mitigated": "challenge" },
      });

    it("asks the service itself for the same path, as a guest", async () => {
      const fetchPage = vi.fn(async (url: string | URL | Request) =>
        String(url).startsWith(LOCAL) ? new Response(page) : challenge(),
      );
      expect(await probeCheckinPage(PAGE_URL, fetchPage, LOCAL)).toBe(true);
      expect(fetchPage).toHaveBeenLastCalledWith(
        `${LOCAL}/m/k3Xy9QaBcd`,
        expect.objectContaining({ redirect: "manual", credentials: "omit" }),
      );
    });

    it.each([
      [
        "a login redirect",
        () => new Response(null, { status: 302, headers: { Location: "/login" } }),
      ],
      ["a missing page", () => new Response(page, { status: 404 })],
      ["another page", () => new Response("<html>AdminBot</html>")],
    ])("refuses when the service answers with %s", async (_name, local) => {
      const fetchPage = async (url: string | URL | Request) =>
        String(url).startsWith(LOCAL) ? local() : challenge();
      expect(await probeCheckinPage(PAGE_URL, fetchPage, LOCAL)).toBe(false);
    });

    it("refuses when the service's own address is not known", async () => {
      expect(await probeCheckinPage(PAGE_URL, async () => challenge())).toBe(false);
    });

    it("does not treat a plain 403 as a challenge", async () => {
      const fetchPage = vi.fn(async (url: string | URL | Request) =>
        String(url).startsWith(LOCAL) ? new Response(page) : new Response("no", { status: 403 }),
      );
      expect(await probeCheckinPage(PAGE_URL, fetchPage, LOCAL)).toBe(false);
      expect(fetchPage).toHaveBeenCalledTimes(1);
    });
  });
});
