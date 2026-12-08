import { describe, expect, it, vi } from "vitest";
import {
  PRACTICE_CANCELLED_MESSAGE,
  createPracticeFetch,
  reachesPeople,
  recipientsOf,
  type PracticeFetchOptions,
} from "./practice-fetch.ts";

const BASE = "https://lab.test/api";

function setup(overrides: Partial<PracticeFetchOptions> = {}, response?: Response) {
  const inner = vi.fn(async () => response ?? new Response("{}", { status: 200 }));
  const options: PracticeFetchOptions = {
    fetch: inner as unknown as typeof fetch,
    baseUrl: () => BASE,
    isPracticeOn: () => false,
    shouldConfirm: () => true,
    confirmRealSend: vi.fn(async () => true),
    onNotSent: vi.fn(),
    ...overrides,
  };
  return { wrapped: createPracticeFetch(options), inner, options };
}

const NUDGE = {
  method: "POST",
  body: JSON.stringify({
    channel: "email",
    recipient_member_ids: ["ada", "mina"],
    subject: "Lab dinner",
    message: "Friday at 7",
  }),
};

describe("reachesPeople", () => {
  it("names the sends, invites and nudges, not the drafts, sign-in or practice switch", () => {
    expect(reachesPeople("POST", "/nudges/send")).toBe(true);
    expect(reachesPeople("POST", "/papers/mailing-list/send")).toBe(true);
    expect(reachesPeople("POST", "/calendar/events")).toBe(true);
    expect(reachesPeople("POST", "/calendar/events/e1/invite")).toBe(true);
    expect(reachesPeople("GET", "/nudges/send")).toBe(false);
    expect(reachesPeople("POST", "/calendar/event-draft")).toBe(false);
    expect(reachesPeople("POST", "/auth/login")).toBe(false);
    expect(reachesPeople("PUT", "/me/practice")).toBe(false);
    expect(reachesPeople("PUT", "/lab/members/ada")).toBe(false);
  });
});

describe("recipientsOf", () => {
  it("collects every distinct recipient, nested one level", () => {
    expect(
      recipientsOf({
        to: ["a@x.test", "b@x.test"],
        event: { attendees: [{ email: "b@x.test" }, { email: "c@x.test" }] },
      }),
    ).toEqual(["a@x.test", "b@x.test", "c@x.test"]);
  });
});

describe("createPracticeFetch", () => {
  it("asks before a real send, with recipients and count, and sends on yes", async () => {
    const { wrapped, inner, options } = setup();
    const response = await wrapped(`${BASE}/nudges/send`, NUDGE);
    expect(options.confirmRealSend).toHaveBeenCalledWith({
      method: "POST",
      path: "/nudges/send",
      recipients: ["ada", "mina"],
      recipient_count: 2,
      subject: "Lab dinner",
    });
    expect(inner).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    const { wrapped, inner } = setup({ confirmRealSend: async () => false });
    const response = await wrapped(`${BASE}/nudges/send`, NUDGE);
    expect(inner).not.toHaveBeenCalled();
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe(
      PRACTICE_CANCELLED_MESSAGE,
    );
  });

  it("does not ask accounts that do not practise, nor for reads, edits or other origins", async () => {
    const quiet = setup({ shouldConfirm: () => false });
    await quiet.wrapped(`${BASE}/nudges/send`, NUDGE);
    expect(quiet.options.confirmRealSend).not.toHaveBeenCalled();

    const { wrapped, options } = setup();
    await wrapped(`${BASE}/nudges`);
    await wrapped(`${BASE}/lab/members/ada`, { method: "PUT", body: "{}" });
    await wrapped("https://elsewhere.test/nudges/send", NUDGE);
    expect(options.confirmRealSend).not.toHaveBeenCalled();
  });

  it("while practising: no confirmation, and the server's not-sent answer opens the panel", async () => {
    const notSent = {
      error: { code: "practice_not_sent", message: "Not sent (practice). This is what would have gone to 2 people." },
      practice: { not_sent: true, checklist_item: "mass_email", would_send: { recipient_count: 2 } },
    };
    const { wrapped, options } = setup(
      { isPracticeOn: () => true },
      new Response(JSON.stringify(notSent), { status: 409 }),
    );
    const response = await wrapped(`${BASE}/nudges/send`, NUDGE);
    expect(options.confirmRealSend).not.toHaveBeenCalled();
    expect(options.onNotSent).toHaveBeenCalledWith(
      expect.objectContaining({
        message: notSent.error.message,
        checklist_item: "mass_email",
        would_send: { recipient_count: 2 },
      }),
    );
    // The page still gets the 409 and can read it.
    expect(response.status).toBe(409);
    expect(((await response.json()) as typeof notSent).error.code).toBe("practice_not_sent");
  });

  it("does not open the panel for the page's own background writes", async () => {
    const quiet = {
      error: { code: "practice_not_sent", message: "Not sent (practice)." },
      practice: { not_sent: true, background: true },
    };
    const { wrapped, options } = setup(
      { isPracticeOn: () => true },
      new Response(JSON.stringify(quiet), { status: 409 }),
    );
    const response = await wrapped(`${BASE}/profile/location-permission`, { method: "POST", body: "{}" });
    expect(response.status).toBe(409);
    expect(options.onNotSent).not.toHaveBeenCalled();
  });

  it("leaves an ordinary 409 alone", async () => {
    const { wrapped, options } = setup(
      {},
      new Response(JSON.stringify({ error: { code: "conflict" } }), { status: 409 }),
    );
    await wrapped(`${BASE}/lab/members/ada`, { method: "PUT", body: "{}" });
    expect(options.onNotSent).not.toHaveBeenCalled();
  });
});
