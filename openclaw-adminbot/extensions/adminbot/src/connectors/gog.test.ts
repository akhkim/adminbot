import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Value } from "typebox/value";
import { describe, expect, it, vi } from "vitest";
import type { AdminBotEmailPayload, AdminBotStoredProposal } from "../contracts/actions.js";
import { emailPayloadSchema } from "../contracts/tool-schemas.js";
import { AdminBotService } from "../kernel/service.js";
import { renderEmailBodyHtml } from "./email-html.js";
import {
  createGogAdminBotExecutor,
  createGogCaptureWith,
  createGogDriveProbe,
  appendGogSheetRows,
  buildIntegrityScoreArgs,
  isTransientGogRateLimit,
  readGogSheetRows,
  readGogSheetTabs,
  readDriveFileBase64,
  runGogPaced,
  withGogRateLimitRetry,
} from "./gog.js";

function proposal(
  type: AdminBotStoredProposal["type"],
  proposedPayload: Record<string, unknown>,
): AdminBotStoredProposal {
  const result = new AdminBotService().createProposal({
    type,
    summary: `Test ${type}`,
    proposed_payload: proposedPayload,
  });
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

describe("createGogAdminBotExecutor", () => {
  it("retains the birthday series id for later approved removal", async () => {
    const capture = vi.fn(async () => JSON.stringify({ event: { id: "series-1" } }));
    const executor = createGogAdminBotExecutor({ capture });
    await expect(
      executor.execute(
        proposal("calendar.create_birthday", {
          summary: "Test birthday",
          from: "2028-02-29",
          to: "2028-03-01",
          all_day: true,
        }),
      ),
    ).resolves.toEqual({ handled: true, artifacts: { event_id: "series-1" } });
    expect(capture.mock.calls[0][0]).toContain("--all-day");
  });

  it("maps approved email sends to a non-interactive exact gog command", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await expect(
      executor.execute(
        proposal("email.send", {
          account: "lab@example.com",
          to: ["one@example.com", "two@example.com"],
          subject: "Lab update",
          body: "The draft was approved.",
        }),
      ),
    ).resolves.toEqual({ handled: true });

    expect(run).toHaveBeenCalledWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "gmail.send",
      "--account",
      "lab@example.com",
      "gmail",
      "send",
      "--to",
      "one@example.com,two@example.com",
      "--subject",
      "Lab update",
      "--body",
      "The draft was approved.",
      "--body-html",
      "<p>The draft was approved.</p>",
    ]);
  });

  it("sends a reminder-reply receipt to the roster address as a fresh send, never a reply", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });
    await expect(
      executor.execute({
        // Only the kernel files reminder_reply actions (createProposal refuses them), so this test
        // takes a stored proposal and relabels it: the mapping is what is under test here.
        ...proposal("email.send", {
          account: "bot@example.org",
          source_action_id: "act_apply",
          to: "member@example.org",
          subject: "Re: Camera ready",
          body: "Thanks.",
        }),
        type: "reminder_reply.confirm",
      }),
    ).resolves.toMatchObject({ handled: true });
    expect(run).toHaveBeenCalledWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "gmail.send",
      "--account",
      "bot@example.org",
      "gmail",
      "send",
      "--to",
      "member@example.org",
      "--subject",
      "Re: Camera ready",
      "--body",
      "Thanks.",
    ]);
  });

  it("threads an approved reply onto the message it answers, on the gmail.send path", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await expect(
      executor.execute(
        proposal("email.reply", {
          to: ["member@example.com"],
          subject: "Re: Onboarding",
          body: "Thanks, that works.",
          reply_to_message_id: "msg-123",
          thread_id: "thread-9",
        }),
      ),
    ).resolves.toEqual({ handled: true });

    const args = run.mock.calls[0]?.[0] as string[];
    expect(args.slice(0, 4)).toEqual([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "gmail.send",
    ]);
    expect(args).toEqual(expect.arrayContaining(["--to", "member@example.com"]));
    expect(args.slice(-2)).toEqual(["--reply-to-message-id", "msg-123"]);
    // Never `gmail reply`: that would follow the sender-controlled Reply-To header.
    expect(args).not.toContain("reply");
  });

  it("refuses a reply that names no message to answer", async () => {
    const executor = createGogAdminBotExecutor({ run: vi.fn(async () => {}) });
    await expect(
      executor.execute(
        proposal("email.reply", { to: ["member@example.com"], subject: "Re: x", body: "Hi" }),
      ),
    ).rejects.toThrow(/reply_to_message_id/u);
  });

  it("maps calendar invites and cancellations without emailing anyone", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await executor.execute(
      proposal("calendar.send_invite", {
        summary: "Paper review",
        from: "2026-06-22T14:00:00-04:00",
        to: "2026-06-22T14:30:00-04:00",
        attendees: ["reviewer@example.com"],
      }),
    );
    await executor.execute(
      proposal("calendar.cancel", {
        calendar_id: "primary",
        event_id: "event-1",
      }),
    );

    expect(run.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining(["calendar.create", "--send-updates", "none"]),
    );
    expect(run.mock.calls[1]?.[0]).toEqual(
      expect.arrayContaining(["calendar.delete", "--force", "event-1", "--send-updates", "none"]),
    );
  });

  it("patches only invite text without resending guests, times or recurrence", async () => {
    const run = vi.fn(async (_args: string[]) => {});
    const executor = createGogAdminBotExecutor({ run });
    await executor.execute(
      proposal("calendar.reschedule", {
        text_only: true,
        calendar_id: "lab",
        event_id: "series",
        description: "Agenda",
        location: "",
      }),
    );
    const args = run.mock.calls[0]?.[0] ?? [];
    expect(args).toContain("calendar.events.patch");
    expect(JSON.parse(args[args.indexOf("--params") + 1] ?? "")).toEqual({
      calendarId: "lab",
      eventId: "series",
      sendUpdates: "none",
    });
    expect(JSON.parse(args[args.indexOf("--body") + 1] ?? "")).toEqual({
      description: "Agenda",
      location: "",
    });
  });

  it("uses update-specific timezone flags without changing guests or sending mail", async () => {
    const run = vi.fn(async (_args: string[]) => {});
    const executor = createGogAdminBotExecutor({ run });

    await executor.execute(
      proposal("calendar.reschedule", {
        calendar_id: "lab-calendar",
        event_id: "event-1",
        from: "2026-12-09T08:30:00.000Z",
        to: "2026-12-09T09:30:00.000Z",
        timezone: "Europe/Paris",
        summary: "Synthetic breakfast",
      }),
    );

    expect(run).toHaveBeenCalledExactlyOnceWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "calendar.update",
      "calendar",
      "update",
      "lab-calendar",
      "event-1",
      "--from",
      "2026-12-09T08:30:00.000Z",
      "--to",
      "2026-12-09T09:30:00.000Z",
      "--send-updates",
      "none",
      "--summary",
      "Synthetic breakfast",
      "--start-timezone",
      "Europe/Paris",
      "--end-timezone",
      "Europe/Paris",
    ]);
  });

  it.each([
    ["standalone", { id: "event-1", status: "confirmed" }],
    ["occurrence", { id: "event-1", status: "confirmed", recurringEventId: "series-1" }],
  ])("verifies the exact %s before cancelling it", async (_label, event) => {
    const capture = vi.fn(async (_args: string[]) => JSON.stringify({ event }));
    const run = vi.fn(async (_args: string[]) => {});
    const executor = createGogAdminBotExecutor({ capture, run });

    await expect(
      executor.execute(
        proposal("calendar.cancel", {
          calendar_id: "lab-calendar",
          event_id: "event-1",
          single_event_only: true,
        }),
      ),
    ).resolves.toEqual({ handled: true });

    expect(capture).toHaveBeenCalledExactlyOnceWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "calendar.event",
      "calendar",
      "event",
      "lab-calendar",
      "event-1",
    ]);
    expect(run).toHaveBeenCalledExactlyOnceWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "calendar.delete",
      "--force",
      "calendar",
      "delete",
      "lab-calendar",
      "event-1",
      "--send-updates",
      "none",
    ]);
  });

  it.each([
    [
      '{"id":"event-1","status":"confirmed","recurrence":["RRULE:FREQ=WEEKLY"]}',
      /recurring series/u,
    ],
    ['{"event":{"id":"different-event","status":"confirmed"}}', /active calendar event/u],
    ['{"id":"event-1","status":"cancelled"}', /active calendar event/u],
    ["not JSON", /could not verify/iu],
  ])(
    "refuses guarded cancellation when the exact event isn't safe to cancel (%s)",
    async (output, error) => {
      const capture = vi.fn(async () => output);
      const run = vi.fn(async () => {});
      const executor = createGogAdminBotExecutor({ capture, run });

      await expect(
        executor.execute(
          proposal("calendar.cancel", {
            calendar_id: "lab-calendar",
            event_id: "event-1",
            single_event_only: true,
          }),
        ),
      ).rejects.toThrow(error);
      expect(run).not.toHaveBeenCalled();
    },
  );

  // No calendar action emails anyone: guests see the change on their calendar, and nothing lands
  // in their inbox. One place pins every type, so a new calendar action cannot quietly opt in.
  it.each([
    [
      "calendar.create_tentative_hold",
      { summary: "Hold", from: "2026-06-22T14:00:00-04:00", to: "2026-06-22T15:00:00-04:00" },
    ],
    [
      "calendar.create_birthday",
      { summary: "Ada's birthday", from: "2026-06-22", to: "2026-06-23", all_day: true },
    ],
    [
      "calendar.send_invite",
      {
        summary: "Review",
        from: "2026-06-22T14:00:00-04:00",
        to: "2026-06-22T14:30:00-04:00",
        attendees: ["a@example.com"],
      },
    ],
    [
      "calendar.reschedule",
      { event_id: "event-1", from: "2026-06-23T14:00:00-04:00", to: "2026-06-23T14:30:00-04:00" },
    ],
    ["calendar.add_attendees", { event_id: "event-1", attendees: ["a@example.com"] }],
    ["calendar.cancel", { event_id: "event-1" }],
  ] as const)("sends no email for %s", async (type, payload) => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({
      run,
      capture: async (args) => {
        if (type === "calendar.create_birthday") run(args);
        return JSON.stringify({ id: "birthday-series", attendees: [] });
      },
    });

    await executor.execute(proposal(type, payload));

    const args = run.mock.calls[0]?.[0] as string[];
    expect(args[args.indexOf("--send-updates") + 1]).toBe("none");
    expect(args).not.toContain("all");
    expect(args).not.toContain("externalOnly");
  });

  // Inviting people to a standing meeting must not uninvite everyone already on it, which is what
  // --attendees (replace) would do. The add path also passes nothing else, so an invite can never
  // move the event or rewrite its title as a side effect.
  it("adds attendees to an existing event without replacing the guest list", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({
      run,
      capture: async () => JSON.stringify({ attendees: [] }),
    });

    await executor.execute(
      proposal("calendar.add_attendees", {
        calendar_id: "jinesis.lab@gmail.com",
        event_id: "event-9",
        attendees: ["ada@cs.toronto.edu", "mei@cs.toronto.edu"],
      }),
    );

    const args = run.mock.calls[0]?.[0] as string[];
    expect(args).toEqual(
      expect.arrayContaining([
        "calendar.update",
        "jinesis.lab@gmail.com",
        "event-9",
        "--add-attendee",
        "ada@cs.toronto.edu,mei@cs.toronto.edu",
        "--send-updates",
        "none",
      ]),
    );
    expect(args).not.toContain("--attendees");
    expect(args).not.toContain("--summary");
    expect(args).not.toContain("--from");
  });

  it("skips existing attendees and adds only missing addresses on retries", async () => {
    const run = vi.fn(async () => {});
    const capture = vi.fn(async () =>
      JSON.stringify({ attendees: [{ email: "ADA@example.com" }] }),
    );
    const executor = createGogAdminBotExecutor({ run, capture });
    await executor.execute(
      proposal("calendar.add_attendees", { event_id: "event-9", attendees: ["ada@example.com"] }),
    );
    expect(run).not.toHaveBeenCalled();
    await executor.execute(
      proposal("calendar.add_attendees", {
        event_id: "event-9",
        attendees: ["ada@example.com", "mei@example.com", "MEI@example.com"],
      }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    const args = run.mock.calls[0]?.[0] as string[];
    expect(args[args.indexOf("--add-attendee") + 1]).toBe("mei@example.com");
  });

  it.each(["not json", JSON.stringify({}), JSON.stringify({ event: { id: "wrong-event" } })])(
    "does not write when the live attendee read is invalid: %s",
    async (response) => {
      const run = vi.fn(async () => {});
      const executor = createGogAdminBotExecutor({ run, capture: async () => response });
      await expect(
        executor.execute(
          proposal("calendar.add_attendees", {
            event_id: "event-9",
            attendees: ["ada@example.com"],
          }),
        ),
      ).rejects.toThrow();
      expect(run).not.toHaveBeenCalled();
    },
  );
  it("can add the first guest to an event with no attendee list", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({
      run,
      capture: async () => JSON.stringify({ event: { id: "event-9" } }),
    });
    await executor.execute(
      proposal("calendar.add_attendees", { event_id: "event-9", attendees: ["ada@example.com"] }),
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  describe("calendar.remove_attendees", () => {
    const liveEvent = (attendees: Array<Record<string, unknown>>) =>
      JSON.stringify({ event: { id: "event-9", attendees } });

    // The removal rewrites the whole guest list, so notifying would re-send the invite to everyone
    // still on the meeting each time one person is dropped, and writing bare addresses would reset
    // everyone's RSVP so the meeting reappears as an unanswered invitation.
    it("subtracts the named people from the live guest list, silently, keeping RSVPs", async () => {
      const run = vi.fn(async () => {});
      const capture = vi.fn(async () =>
        liveEvent([
          { email: "ada@cs.toronto.edu", responseStatus: "accepted" },
          { email: "Gone@cs.toronto.edu" },
          { email: "late@cs.toronto.edu" },
          { email: "room@resource.test", resource: true },
          { email: "maybe@cs.toronto.edu", optional: true },
        ]),
      );
      const executor = createGogAdminBotExecutor({ run, capture });

      await executor.execute(
        proposal("calendar.remove_attendees", {
          calendar_id: "jinesis.lab@gmail.com",
          event_id: "event-9",
          // A stale snapshot: late@ was added after the plan. Writing this back would drop them.
          remaining_attendees: ["ada@cs.toronto.edu"],
          removed_attendees: ["gone@cs.toronto.edu"],
        }),
      );

      expect(capture.mock.calls[0]?.[0]).toEqual(
        expect.arrayContaining(["calendar", "event", "jinesis.lab@gmail.com", "event-9"]),
      );
      const args = run.mock.calls[0]?.[0] as string[];
      expect(args).toContain("calendar.events.patch");
      // gog refuses the call unless its command policy names the method as well as api.call.
      expect(args[args.indexOf("--enable-commands-exact") + 1]).toBe(
        "api.call,api.calendar.events.patch",
      );
      expect(args).not.toContain("--attendees");
      expect(JSON.parse(args[args.indexOf("--params") + 1])).toEqual({
        calendarId: "jinesis.lab@gmail.com",
        eventId: "event-9",
        sendUpdates: "none",
      });
      expect(JSON.parse(args[args.indexOf("--body") + 1])).toEqual({
        attendees: [
          { email: "ada@cs.toronto.edu", responseStatus: "accepted" },
          { email: "late@cs.toronto.edu" },
          { email: "room@resource.test", resource: true },
          { email: "maybe@cs.toronto.edu", optional: true },
        ],
      });
    });

    // Re-approving, retrying after a timeout, or approving a duplicate proposal must not touch the
    // event again once the people are gone.
    it("does not write an event none of the named people are on", async () => {
      const run = vi.fn(async () => {});
      const capture = vi.fn(async () => liveEvent([{ email: "ada@cs.toronto.edu" }]));
      const executor = createGogAdminBotExecutor({ run, capture });

      await executor.execute(
        proposal("calendar.remove_attendees", {
          event_id: "event-9",
          removed_attendees: ["gone@cs.toronto.edu"],
        }),
      );

      expect(run).not.toHaveBeenCalled();
    });

    it("removes from every series a split meeting lives on", async () => {
      const run = vi.fn(async () => {});
      const capture = vi.fn(async (args: string[]) =>
        args.includes("series-a")
          ? liveEvent([{ email: "ada@cs.toronto.edu" }, { email: "gone@cs.toronto.edu" }])
          : liveEvent([{ email: "ada@cs.toronto.edu" }]),
      );
      const executor = createGogAdminBotExecutor({ run, capture });

      await executor.execute(
        proposal("calendar.remove_attendees", {
          event_id: "series-a",
          event_ids: ["series-a", "series-b"],
          removed_attendees: ["gone@cs.toronto.edu"],
        }),
      );

      expect(capture).toHaveBeenCalledTimes(2);
      expect(run).toHaveBeenCalledTimes(1);
      const args = run.mock.calls[0]?.[0] as string[];
      expect(JSON.parse(args[args.indexOf("--params") + 1]).eventId).toBe("series-a");
    });

    it("refuses a removal that would empty the guest list", async () => {
      const run = vi.fn(async () => {});
      const capture = vi.fn(async () => liveEvent([{ email: "gone@cs.toronto.edu" }]));
      const executor = createGogAdminBotExecutor({ run, capture });

      await expect(
        executor.execute(
          proposal("calendar.remove_attendees", {
            event_id: "event-9",
            removed_attendees: ["gone@cs.toronto.edu"],
          }),
        ),
      ).rejects.toThrow("refuses to empty");
      expect(run).not.toHaveBeenCalled();
    });

    it("refuses an event read that carries no guest list", async () => {
      const run = vi.fn(async () => {});
      const capture = vi.fn(async () => JSON.stringify({ event: { id: "event-9" } }));
      const executor = createGogAdminBotExecutor({ run, capture });

      await expect(
        executor.execute(
          proposal("calendar.remove_attendees", {
            event_id: "event-9",
            removed_attendees: ["gone@cs.toronto.edu"],
          }),
        ),
      ).rejects.toThrow("no attendee list");
      expect(run).not.toHaveBeenCalled();
    });
  });

  it("refuses an add-attendees action that names nobody", async () => {
    const executor = createGogAdminBotExecutor({ run: vi.fn(async () => {}) });
    await expect(
      executor.execute(proposal("calendar.add_attendees", { event_id: "event-9", attendees: [] })),
    ).rejects.toThrow(/attendees is required/u);
  });

  // The wrap the operator sees mid-paragraph comes from delivering text/plain, so an approved
  // payload may carry an html alternative. It is optional and additive: the flag appears only when
  // the payload has one, immediately after --body and before the recipient flags, and the payload
  // that predates the field still builds the exact command it used to.
  it("passes an html alternative through on the send and the draft path", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });
    const payload = {
      to: "one@example.com",
      subject: "Lab update",
      body: "The draft was approved.",
      body_html: "<p>The draft was approved.</p>",
      cc: "cc@example.com",
    } satisfies AdminBotEmailPayload;

    await executor.execute(proposal("email.send", payload));
    await executor.execute(proposal("email.draft", payload));

    for (const call of run.mock.calls) {
      const args = call[0] as string[];
      expect(args.slice(args.indexOf("--body"))).toEqual([
        "--body",
        "The draft was approved.",
        "--body-html",
        "<p>The draft was approved.</p>",
        "--cc",
        "cc@example.com",
      ]);
    }
    expect(run.mock.calls[1]?.[0]).toEqual(
      expect.arrayContaining(["gmail.drafts.create", "drafts", "create"]),
    );

    // Same payload minus the field: the connector renders the alternative itself rather than
    // falling back to text/plain, because the agent's proposal pipeline never supplies one and a
    // text-only send is exactly what wraps mid-paragraph.
    const { body_html: _omitted, ...legacy } = payload;
    run.mockClear();
    await executor.execute(proposal("email.send", legacy));
    const rendered = run.mock.calls[0]?.[0] as string[];
    expect(
      rendered.slice(rendered.indexOf("--body-html"), rendered.indexOf("--body-html") + 2),
    ).toEqual(["--body-html", renderEmailBodyHtml(legacy.body)]);

    // The schema round-trips both shapes, and still refuses a non-string html body.
    expect(Value.Check(emailPayloadSchema, payload)).toBe(true);
    expect(Value.Check(emailPayloadSchema, legacy)).toBe(true);
    expect(Value.Check(emailPayloadSchema, { ...payload, body_html: 12 })).toBe(false);
    // An email-channel member nudge carries a discriminator alongside the email fields, so the
    // schema must not reject what the connector already sends.
    expect(Value.Check(emailPayloadSchema, { ...legacy, channel: "email" })).toBe(true);
  });

  it("rejects incomplete gog payloads and declines unrelated actions", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await expect(
      executor.execute(proposal("email.send", { to: "one@example.com" })),
    ).rejects.toThrow("proposed_payload.subject is required");
    await expect(
      executor.execute(proposal("slack.send_message", { message: "hello" })),
    ).resolves.toEqual({ handled: false });
    expect(run).not.toHaveBeenCalled();
  });

  it("maps email-channel member nudges to gmail send and declines the Slack-channel half", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await expect(
      executor.execute(
        proposal("member_nudge.send", {
          channel: "email",
          to: "person@example.test",
          subject: "Deadline reminder",
          body: "Please submit your draft by Friday.",
        }),
      ),
    ).resolves.toEqual({ handled: true });
    expect(run).toHaveBeenCalledWith(
      expect.arrayContaining(["--to", "person@example.test", "--subject", "Deadline reminder"]),
    );

    await expect(
      executor.execute(
        proposal("member_nudge.send", {
          channel: "slack",
          tool: "message",
          action: "send",
          target: "U123",
          message: "hi",
        }),
      ),
    ).resolves.toEqual({ handled: false });
  });

  // A reply to a reminder is tied back to it by the Gmail thread, so the send has to keep the ids
  // gog prints. Output it cannot read is not a failed send: the mail went, and the reply falls back
  // to matching by subject.
  it("keeps the Gmail thread and message ids a send prints", async () => {
    const send = proposal("member_nudge.send", {
      channel: "email",
      to: "person@example.test",
      subject: "Camera ready: Paper",
      body: "Has the camera ready gone in?",
    });
    const printed = createGogAdminBotExecutor({
      run: async () => JSON.stringify({ id: "msg-1", threadId: "thread-1" }),
      capture: async () => {
        throw new Error("gog raw failed");
      },
    });
    await expect(printed.execute(send)).resolves.toEqual({
      handled: true,
      artifacts: { gmail_thread_id: "thread-1", gmail_message_id: "msg-1" },
    });

    const garbled = createGogAdminBotExecutor({
      run: async () => "sent!",
      capture: async () => {
        throw new Error("never called");
      },
    });
    await expect(garbled.execute(send)).resolves.toEqual({ handled: true });
  });

  // A reply is tied to the exact reminder by the Message-ID it names in In-Reply-To or References,
  // and gog's send prints only Gmail's API ids, so the header is read back from the sent mail.
  it("reads the sent reminder's Message-ID header back from Gmail", async () => {
    const send = proposal("member_nudge.send", {
      channel: "email",
      to: "person@example.test",
      subject: "Camera ready: Paper",
      body: "Has the camera ready gone in?",
    });
    const reads: string[][] = [];
    const executor = createGogAdminBotExecutor({
      run: async () => JSON.stringify({ id: "msg-1", threadId: "thread-1" }),
      capture: async (args) => {
        reads.push(args);
        return JSON.stringify({
          id: "msg-1",
          payload: {
            headers: [
              { name: "From", value: "AdminBot <bot@example.test>" },
              { name: "Message-ID", value: "<CAB123@mail.gmail.com>" },
            ],
          },
        });
      },
    });
    await expect(executor.execute(send)).resolves.toEqual({
      handled: true,
      artifacts: {
        gmail_thread_id: "thread-1",
        gmail_message_id: "msg-1",
        rfc_message_id: "<CAB123@mail.gmail.com>",
      },
    });
    expect(reads).toEqual([
      [
        "--json",
        "--no-input",
        "--enable-commands-exact",
        "gmail.raw",
        "gmail",
        "raw",
        "msg-1",
        "--format",
        "metadata",
        "--results-only",
      ],
    ]);
  });

  it("reads the Message-ID back for the rec-letter mails a reply can settle", async () => {
    for (const type of [
      "logistics.rec_letter_reminder",
      "logistics.rec_letter_overdue_check",
    ] as const) {
      const executor = createGogAdminBotExecutor({
        run: async () => JSON.stringify({ id: "msg-2", threadId: "thread-2" }),
        capture: async () =>
          JSON.stringify({
            id: "msg-2",
            payload: { headers: [{ name: "Message-ID", value: "<CAB456@mail.gmail.com>" }] },
          }),
      });
      const sent = await executor.execute(
        proposal(type, {
          to: "person@example.test",
          subject: "Did your recommendation letter go in?",
          body: "Did it?",
        }),
      );
      expect(sent).toMatchObject({ artifacts: { rfc_message_id: "<CAB456@mail.gmail.com>" } });
    }
  });

  it("does not read back a plain email nobody's reply is matched to", async () => {
    const executor = createGogAdminBotExecutor({
      run: async () => JSON.stringify({ id: "msg-3", threadId: "thread-3" }),
      capture: async () => {
        throw new Error("never called");
      },
    });
    const sent = await executor.execute(
      proposal("email.send", { to: "person@example.test", subject: "Hello", body: "Hi" }),
    );
    expect(sent).toEqual({
      handled: true,
      artifacts: { gmail_thread_id: "thread-3", gmail_message_id: "msg-3" },
    });
  });
});

describe("appendGogSheetRows", () => {
  it("appends as RAW and as inserted rows", async () => {
    const run = vi.fn(async () => {});
    await appendGogSheetRows("sheet-1", [["a", "b"]], { run, env: {} });
    expect(run).toHaveBeenCalledWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "sheets.append",
      "sheets",
      "append",
      "sheet-1",
      "A:ZZ",
      // Not USER_ENTERED: under it Sheets parses each string the way it parses typing, and a
      // generated credential it decided was a formula or a number is not the credential any more.
      "--input",
      "RAW",
      // Not OVERWRITE: that writes into whatever a human parked below the last populated row.
      "--insert",
      "INSERT_ROWS",
      "--values-json",
      JSON.stringify([["a", "b"]]),
    ]);
  });

  it("refuses an empty row set rather than reporting a no-op as an append", async () => {
    const run = vi.fn(async () => {});
    await expect(appendGogSheetRows("sheet-1", [], { run, env: {} })).rejects.toThrow(
      /empty row set/u,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("requires a spreadsheet id", async () => {
    const run = async () => {};
    await expect(appendGogSheetRows("  ", [["a"]], { run, env: {} })).rejects.toThrow(
      /requires a spreadsheet id/u,
    );
  });
});

describe("readGogSheetRows", () => {
  it("allows a larger capture for wide roster reads without raising the default for other calls", async () => {
    const exec = vi.fn(
      async (_command: string, _args: string[], _options: { maxBuffer: number }) => ({
        stdout: JSON.stringify({ values: [["Name"], ["Ada"]] }),
      }),
    );
    const args = ["--readonly", "sheets", "get", "sheet-1", "PeopleList!A:ZZ"];
    await expect(
      createGogCaptureWith({ env: {}, exec, maxOutputBytes: 16 * 1024 * 1024 })(args),
    ).resolves.toContain("Ada");
    expect(exec.mock.calls[0]?.[2]?.maxBuffer).toBe(16 * 1024 * 1024);
    await createGogCaptureWith({ env: {}, exec })(args);
    expect(exec.mock.calls[1]?.[2]?.maxBuffer).toBe(1024 * 1024);
  });

  it("reads the applicant sheet through a read-only exact gog command", async () => {
    const capture = vi.fn(async () =>
      JSON.stringify({
        range: "Form Responses 1!A1:D3",
        majorDimension: "ROWS",
        values: [
          ["Timestamp", "Full Name", "Email", "Link to your CV"],
          ["2026-07-01T10:00:00Z", "Ada Lovelace", "ada@example.test", "https://drive/ada"],
        ],
      }),
    );

    await expect(readGogSheetRows("sheet-1", { capture, env: {} })).resolves.toEqual([
      ["Timestamp", "Full Name", "Email", "Link to your CV"],
      ["2026-07-01T10:00:00Z", "Ada Lovelace", "ada@example.test", "https://drive/ada"],
    ]);
    expect(capture).toHaveBeenCalledWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "sheets.get",
      "--readonly",
      "sheets",
      "get",
      "sheet-1",
      "A:ZZ",
    ]);
  });

  it("passes the configured account and range and unwraps enveloped results", async () => {
    const capture = vi.fn(async () =>
      JSON.stringify({ result: { values: [["Timestamp"], [""]] } }),
    );

    await expect(
      readGogSheetRows("sheet-2", {
        capture,
        env: { GOG_ACCOUNT: "lab@example.test" },
        range: "Form Responses 1!A:D",
      }),
    ).resolves.toEqual([["Timestamp"], [""]]);
    expect(capture.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([
        "--account",
        "lab@example.test",
        "--readonly",
        "Form Responses 1!A:D",
      ]),
    );
  });

  it("rejects an empty spreadsheet id and non-JSON gog output", async () => {
    const capture = vi.fn(async () => "not json");

    await expect(readGogSheetRows("  ", { capture, env: {} })).rejects.toThrow(
      "gog sheets get requires a spreadsheet id",
    );
    await expect(readGogSheetRows("sheet-3", { capture, env: {} })).rejects.toThrow(
      "gog sheets get did not return JSON output",
    );
    await expect(
      readGogSheetRows("sheet-3", { capture: async () => "", env: {} }),
    ).resolves.toEqual([]);
  });
});

describe("readGogSheetTabs", () => {
  it("lists every tab as a title and a gid, through a read-only exact gog command", async () => {
    const capture = vi.fn(async () =>
      JSON.stringify({
        properties: { title: "Jinesis Contact/Paper list with Zhijing" },
        sheets: [
          { properties: { title: "Paper submissions", sheetId: 846550934, index: 0 } },
          { properties: { title: "Full Slack Member List", sheetId: 764749323, index: 5 } },
        ],
      }),
    );

    await expect(readGogSheetTabs("sheet-1", { capture, env: {} })).resolves.toEqual([
      { title: "Paper submissions", gid: 846550934 },
      { title: "Full Slack Member List", gid: 764749323 },
    ]);
    expect(capture).toHaveBeenCalledWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "sheets.metadata",
      "--readonly",
      "sheets",
      "metadata",
      "sheet-1",
    ]);
  });

  it("accepts the flattened envelope some gog builds emit", async () => {
    // gog's envelope shape varies per command, and a gid arrives as a string in some of them.
    const capture = vi.fn(async () =>
      JSON.stringify({ result: { sheets: [{ title: "Members", gid: "7" }] } }),
    );
    await expect(readGogSheetTabs("sheet-2", { capture, env: {} })).resolves.toEqual([
      { title: "Members", gid: 7 },
    ]);
  });

  it("rejects an empty spreadsheet id and non-JSON gog output", async () => {
    const capture = vi.fn(async () => "not json");
    await expect(readGogSheetTabs("  ", { capture, env: {} })).rejects.toThrow(
      "gog sheets metadata requires a spreadsheet id",
    );
    await expect(readGogSheetTabs("sheet-3", { capture, env: {} })).rejects.toThrow(
      "gog sheets metadata did not return JSON output",
    );
    await expect(
      readGogSheetTabs("sheet-3", { capture: async () => "", env: {} }),
    ).resolves.toEqual([]);
  });
});

describe("logistics.send_signed_document", () => {
  it("writes the attachment to a file and hands gog its path", async () => {
    const calls: string[][] = [];
    const executor = createGogAdminBotExecutor({ run: async (args) => void calls.push(args) });
    const result = await executor.execute({
      id: "act_1",
      type: "logistics.send_signed_document",
      summary: "Email the signed document",
      status: "approved",
      risk_tier: "T1",
      created_at: "2026-08-19T00:00:00.000Z",
      payload_hash: "hash",
      approval_requirement: { requires_approval: false, approver_roles: [], min_approvals: 0 },
      approvals: [],
      proposed_payload: {
        to: "ada@cs.toronto.edu",
        subject: "Signed: Visa letter",
        body: "Your document has been signed.",
        attachments: [
          {
            name: "form signed.pdf",
            content_type: "application/pdf",
            data_base64: Buffer.from("%PDF-1.4 signed").toString("base64"),
          },
        ],
      },
    } as never);

    expect(result).toEqual({ handled: true });
    const [args] = calls;
    expect(args).toContain("send");
    expect(args).toContain("ada@cs.toronto.edu");
    const attachAt = args.indexOf("--attach");
    expect(attachAt).toBeGreaterThan(-1);
    // A real path, with the spaces in the member's file name preserved and the directory ours.
    expect(args[attachAt + 1]).toMatch(/adminbot-signed-.*form signed\.pdf$/u);
  });

  it("takes the scratch copy of somebody's signed paperwork away again", async () => {
    let attached = "";
    const executor = createGogAdminBotExecutor({
      run: async (args) => {
        attached = args[args.indexOf("--attach") + 1] ?? "";
      },
    });
    await executor.execute({
      id: "act_1",
      type: "logistics.send_signed_document",
      summary: "Email the signed document",
      status: "approved",
      risk_tier: "T1",
      created_at: "2026-08-19T00:00:00.000Z",
      payload_hash: "hash",
      approval_requirement: { requires_approval: false, approver_roles: [], min_approvals: 0 },
      approvals: [],
      proposed_payload: {
        to: "ada@cs.toronto.edu",
        subject: "Signed",
        body: "Attached.",
        attachments: [{ name: "signed.pdf", data_base64: Buffer.from("x").toString("base64") }],
      },
    } as never);
    expect(attached).toBeTruthy();
    expect(fs.existsSync(attached)).toBe(false);
  });

  it("refuses to send an email that was supposed to carry a document and does not", async () => {
    const executor = createGogAdminBotExecutor({ run: async () => {} });
    await expect(
      executor.execute({
        id: "act_1",
        type: "logistics.send_signed_document",
        summary: "Email the signed document",
        status: "approved",
        risk_tier: "T1",
        created_at: "2026-08-19T00:00:00.000Z",
        payload_hash: "hash",
        approval_requirement: { requires_approval: false, approver_roles: [], min_approvals: 0 },
        approvals: [],
        proposed_payload: { to: "ada@cs.toronto.edu", subject: "Signed", body: "Attached." },
      } as never),
    ).rejects.toThrow(/attachment/u);
  });
});

describe("sheet.update_cells", () => {
  it("writes every edited range in one batch-update, restricted to that exact command", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await expect(
      executor.execute(
        proposal("sheet.update_cells", {
          spreadsheet_id: "1ZqdaRze",
          updates: [
            { range: "Full Slack Member List!S169", values: [["coauthor-minor"]] },
            { range: "Full Slack Member List!R170", values: [["3"]] },
          ],
          // Carried for the approval card, so it can show what is being overwritten. Never sent.
          before: [{ range: "Full Slack Member List!S169", values: [["alumni"]] }],
        }),
      ),
    ).resolves.toEqual({ handled: true });

    expect(run).toHaveBeenCalledWith([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "sheets.batch-update",
      "sheets",
      "batch-update",
      "--data-json",
      JSON.stringify([
        { range: "Full Slack Member List!S169", values: [["coauthor-minor"]] },
        { range: "Full Slack Member List!R170", values: [["3"]] },
      ]),
      "--input",
      "RAW",
      "1ZqdaRze",
    ]);
  });

  // USER_ENTERED would turn this into a live formula reaching into whatever sheet the text names.
  it("writes a leading-equals cell as text rather than as a formula", async () => {
    const calls: string[][] = [];
    const executor = createGogAdminBotExecutor({ run: async (args) => void calls.push(args) });

    await executor.execute(
      proposal("sheet.update_cells", {
        spreadsheet_id: "1ZqdaRze",
        updates: [{ range: "Sheet1!A1", values: [['=IMPORTRANGE("other","A1")']] }],
      }),
    );

    expect(calls[0]).toContain("RAW");
    expect(calls[0]).not.toContain("USER_ENTERED");
  });

  it("refuses an empty or malformed edit rather than calling gog", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await expect(
      executor.execute(proposal("sheet.update_cells", { spreadsheet_id: "1ZqdaRze", updates: [] })),
    ).rejects.toThrow(/non-empty/u);

    await expect(
      executor.execute(
        proposal("sheet.update_cells", {
          spreadsheet_id: "1ZqdaRze",
          updates: [{ range: "Sheet1!A1", values: "not a matrix" }],
        }),
      ),
    ).rejects.toThrow(/row matrix/u);

    await expect(
      executor.execute(
        proposal("sheet.update_cells", {
          spreadsheet_id: "1ZqdaRze",
          updates: [{ range: "   ", values: [["x"]] }],
        }),
      ),
    ).rejects.toThrow(/range is required/u);

    expect(run).not.toHaveBeenCalled();
  });

  it("deletes roster rows bottom-up in one batchUpdate, so earlier deletes do not shift later ones", async () => {
    const run = vi.fn(async (_args: string[]) => {});
    const executor = createGogAdminBotExecutor({ run });

    await executor.execute(
      proposal("sheet.delete_rows", {
        spreadsheet_id: "1ZqdaRze",
        sheet_id: 1516467851,
        rows: [28, 107, 28],
      }),
    );

    const args = run.mock.calls[0]?.[0] ?? [];
    expect(args).toEqual(
      expect.arrayContaining(["api", "call", "sheets", "v4", "sheets.spreadsheets.batchUpdate"]),
    );
    expect(args).toContain("--allow-write");
    expect(JSON.parse(args[args.indexOf("--params") + 1] ?? "")).toEqual({
      spreadsheetId: "1ZqdaRze",
    });
    expect(JSON.parse(args[args.indexOf("--body") + 1] ?? "")).toEqual({
      requests: [
        {
          deleteDimension: {
            range: { sheetId: 1516467851, dimension: "ROWS", startIndex: 106, endIndex: 107 },
          },
        },
        {
          deleteDimension: {
            range: { sheetId: 1516467851, dimension: "ROWS", startIndex: 27, endIndex: 28 },
          },
        },
      ],
    });
  });

  it("refuses to delete the header row or an unbounded set", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });
    for (const rows of [[1], [], Array.from({ length: 21 }, (_, index) => index + 2)]) {
      await expect(
        executor.execute(
          proposal("sheet.delete_rows", { spreadsheet_id: "1ZqdaRze", sheet_id: 0, rows }),
        ),
      ).rejects.toThrow();
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("appends a roster row as typed, inserting rather than overwriting", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });

    await executor.execute(
      proposal("sheet.append_rows", {
        spreadsheet_id: "1ZqdaRze",
        range: "'Full Slack Member List'!A:ZZ",
        rows: [["Ada Lovelace", "full", "=1+1"]],
      }),
    );

    const args = run.mock.calls[0]?.[0] as string[];
    expect(args).toEqual(
      expect.arrayContaining([
        "--enable-commands-exact",
        "sheets.append",
        "sheets",
        "append",
        "1ZqdaRze",
        "'Full Slack Member List'!A:ZZ",
      ]),
    );
    expect(args[args.indexOf("--input") + 1]).toBe("RAW");
    expect(args[args.indexOf("--insert") + 1]).toBe("INSERT_ROWS");
    expect(JSON.parse(args[args.indexOf("--values-json") + 1] ?? "")).toEqual([
      ["Ada Lovelace", "full", "=1+1"],
    ]);
  });

  it("refuses an append with no rows rather than calling gog", async () => {
    const run = vi.fn(async () => {});
    const executor = createGogAdminBotExecutor({ run });
    await expect(
      executor.execute(
        proposal("sheet.append_rows", { spreadsheet_id: "1ZqdaRze", range: "A:ZZ", rows: [] }),
      ),
    ).rejects.toThrow(/row matrix/u);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the Drive probe", () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])(
    "reads gog's file envelope with folder rights %s/%s",
    async (canEdit, canAddChildren, editable) => {
      const probe = createGogDriveProbe({
        command: process.execPath,
        commandArgsPrefix: [
          "-e",
          `process.stdout.write(JSON.stringify({file:{name:"Synthetic folder",mimeType:"application/vnd.google-apps.folder",capabilities:{canEdit:${canEdit},canAddChildren:${canAddChildren}}}}))`,
          "--",
        ],
      });
      expect(await probe("1SyntheticEditableFolder")).toEqual({
        status: "found",
        name: "Synthetic folder",
        canEdit: editable,
      });
    },
  );

  it("uses GOG_BIN on the service's restricted PATH for metadata reads", async () => {
    const probe = createGogDriveProbe({
      env: { ...process.env, GOG_BIN: process.execPath, PATH: "/nonexistent" },
      commandArgsPrefix: [
        "-e",
        'process.stdout.write(JSON.stringify({result:{mimeType:"application/vnd.google-apps.folder",capabilities:{canEdit:true,canAddChildren:true}}}))',
        "--",
      ],
    });
    expect(await probe("1SyntheticEditableFolder")).toMatchObject({
      status: "found",
      canEdit: true,
    });
  });

  it("reads a file it can see, and says what it is called", async () => {
    const probe = createGogDriveProbe({
      command: process.execPath,
      commandArgsPrefix: [
        "-e",
        // Stands in for gog: records nothing, answers the metadata shape.
        'process.stdout.write(JSON.stringify({ result: { id: "x", name: "Paper.pdf", capabilities: { canEdit: false } } }))',
        "--",
      ],
    });

    await expect(probe("1PdF9xAbCdEfGhIjKlMnOpQrStUv")).resolves.toEqual({
      status: "found",
      name: "Paper.pdf",
      canEdit: false,
    });
  });

  it("requires both edit and add-file rights for a folder", async () => {
    const probe = createGogDriveProbe({
      command: process.execPath,
      commandArgsPrefix: [
        "-e",
        'process.stdout.write(JSON.stringify({ result: { mimeType: "application/vnd.google-apps.folder", capabilities: { canEdit: true, canAddChildren: false } } }))',
        "--",
      ],
    });
    await expect(probe("1PdF9xAbCdEfGhIjKlMnOpQrStUv")).resolves.toMatchObject({
      status: "found",
      canEdit: false,
    });
    const cannotEdit = createGogDriveProbe({
      command: process.execPath,
      commandArgsPrefix: [
        "-e",
        'process.stdout.write(JSON.stringify({ result: { mimeType: "application/vnd.google-apps.folder", capabilities: { canEdit: false, canAddChildren: true } } }))',
        "--",
      ],
    });
    await expect(cannotEdit("1PdF9xAbCdEfGhIjKlMnOpQrStUv")).resolves.toMatchObject({
      status: "found",
      canEdit: false,
    });
  });

  it("keeps Google's ambiguous 404 separate from probe failures", async () => {
    const missing = createGogDriveProbe({
      command: process.execPath,
      commandArgsPrefix: [
        "-e",
        'process.stderr.write("File not found: 404"); process.exit(1)',
        "--",
      ],
    });
    await expect(missing("1PdF9xAbCdEfGhIjKlMnOpQrStUv")).resolves.toEqual({ status: "missing" });

    const blocked = createGogDriveProbe({
      command: process.execPath,
      commandArgsPrefix: ["-e", 'process.stderr.write("permission denied"); process.exit(1)', "--"],
    });
    await expect(blocked("1PdF9xAbCdEfGhIjKlMnOpQrStUv")).resolves.toMatchObject({
      status: "unreadable",
    });
  });

  // The id is checked here as well as by the caller: this is the last point before it becomes a
  // command-line argument.
  it("refuses an id that is not one without shelling out at all", async () => {
    const probe = createGogDriveProbe({ command: "definitely-not-a-command" });
    await expect(probe("../../etc/passwd")).resolves.toEqual({
      status: "unreadable",
      reason: "not a Drive file id",
    });
  });
});

describe("paper_integrity.sheet_scores", () => {
  const proposal = (payload: Record<string, unknown>) =>
    ({ type: "paper_integrity.sheet_scores", proposed_payload: payload }) as never;
  const cell = (range: string, value = "82% AI") => ({ range, values: [[value]] });

  it("writes single cells in the score and citation columns", () => {
    const args = buildIntegrityScoreArgs(
      proposal({
        spreadsheet_id: "sheet-1",
        columns: ["H", "I"],
        updates: [cell("'Papers-iclr-feedback'!H2"), cell("'Papers-iclr-feedback'!I2", "Ref.")],
      }),
    );
    expect(args).toContain("batch-update");
    expect(args).toContain("RAW");
  });

  // Auto-approved, so this is the boundary: nothing but those two columns, one cell at a time.
  it.each([
    ["another column", { columns: ["H"], updates: [cell("'Tab'!A2")] }],
    ["a range", { columns: ["H"], updates: [cell("'Tab'!H2:H9")] }],
    [
      "a block of values",
      { columns: ["H"], updates: [{ range: "'Tab'!H2", values: [["a", "b"]] }] },
    ],
    ["an unquoted tab", { columns: ["H"], updates: [cell("Tab!H2")] }],
    [
      "nine columns",
      { columns: ["A", "B", "C", "D", "E", "F", "G", "H", "I"], updates: [cell("'Tab'!H2")] },
    ],
    ["no columns", { columns: [], updates: [cell("'Tab'!H2")] }],
  ])("refuses %s", (_label, payload) => {
    expect(() =>
      buildIntegrityScoreArgs(proposal({ spreadsheet_id: "sheet-1", ...payload })),
    ).toThrow(/paper_integrity\.sheet_scores/u);
  });
});

describe("readDriveFileBase64", () => {
  // The service's systemd unit runs with a PATH that does not include ~/.local/bin, so a bare
  // "gog" spawn ENOENTs there. This reproduces that: PATH holds no gog, only GOG_BIN names it.
  it("finds gog through GOG_BIN when PATH does not have it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adminbot-gog-"));
    const fakeGog = path.join(dir, "gog");
    fs.writeFileSync(
      fakeGog,
      '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "--output" ]; then printf "%%PDF-fake" > "$2"; fi\n  shift\ndone\n',
      { mode: 0o755 },
    );
    try {
      await expect(
        readDriveFileBase64("1AbCdEfGhIjKlMnOp", {
          env: { GOG_BIN: fakeGog, PATH: "/usr/bin:/bin" },
        }),
      ).resolves.toBe(Buffer.from("%PDF-fake").toString("base64"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("gog rate-limit handling", () => {
  const rateLimited = () =>
    Object.assign(new Error("gog command failed"), {
      stderr: "Google API error (403 rateLimitExceeded): Rate Limit Exceeded",
    });

  it("treats the per-user burst limit as transient but not the daily quota", () => {
    expect(isTransientGogRateLimit(rateLimited())).toBe(true);
    expect(isTransientGogRateLimit({ message: "userRateLimitExceeded" })).toBe(true);
    expect(isTransientGogRateLimit({ stderr: "HTTP 429 Too Many Requests" })).toBe(true);
    // The daily cap is not transient: retrying it only spends the rest of the day's quota faster.
    expect(isTransientGogRateLimit({ stderr: "Google API error (403 quotaExceeded)" })).toBe(false);
    expect(isTransientGogRateLimit(new Error("event not found"))).toBe(false);
  });

  it("retries a transient rate limit and then succeeds, backing off between tries", async () => {
    let calls = 0;
    const slept: number[] = [];
    const result = await withGogRateLimitRetry(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw rateLimited();
        }
        return "ok";
      },
      {
        sleep: async (ms) => {
          slept.push(ms);
        },
        backoffMs: (attempt) => attempt + 1,
      },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(slept).toEqual([1, 2]);
  });

  it("does not retry a non-transient error", async () => {
    let calls = 0;
    await expect(
      withGogRateLimitRetry(
        async () => {
          calls += 1;
          throw new Error("event not found");
        },
        { sleep: async () => {} },
      ),
    ).rejects.toThrow("event not found");
    expect(calls).toBe(1);
  });

  it("gives up after the retry budget and rethrows the original rate-limit error", async () => {
    let calls = 0;
    await expect(
      withGogRateLimitRetry(
        async () => {
          calls += 1;
          throw rateLimited();
        },
        { retries: 2, sleep: async () => {}, backoffMs: () => 0 },
      ),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("rateLimitExceeded") });
    expect(calls).toBe(3);
  });
});

describe("runGogPaced", () => {
  const rateLimitedError = () =>
    Object.assign(new Error("Command failed: gog gmail send"), {
      code: 1,
      stderr: "Google API error (403 rateLimitExceeded): Rate Limit Exceeded",
    });
  const options = { timeoutMs: 1000, maxBuffer: 1024, sleep: async () => {} };

  it("waits out Google's burst rate limit instead of failing the send", async () => {
    let calls = 0;
    const result = await runGogPaced("gog", ["gmail", "send"], {
      ...options,
      exec: async () => {
        calls += 1;
        if (calls < 3) {
          throw rateLimitedError();
        }
        return { stdout: "{}" };
      },
    });
    expect(result.stdout).toBe("{}");
    expect(calls).toBe(3);
  });

  it("rethrows the original exec error so callers keep their own formatting", async () => {
    const failure = Object.assign(new Error("Command failed"), {
      code: 1,
      stderr: "invalid To header",
    });
    let calls = 0;
    await expect(
      runGogPaced("gog", ["gmail", "send"], {
        ...options,
        exec: async () => {
          calls += 1;
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    // A rejected send is not retried: it would fail the same way, and it may not be idempotent.
    expect(calls).toBe(1);
  });

  it("does not retry when the caller already retries", async () => {
    let calls = 0;
    await expect(
      runGogPaced("gog", ["gmail", "send"], {
        ...options,
        retries: 0,
        exec: async () => {
          calls += 1;
          throw rateLimitedError();
        },
      }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("rateLimitExceeded") });
    expect(calls).toBe(1);
  });

  it("runs calls one at a time on the shared chain", async () => {
    let running = 0;
    let peak = 0;
    const exec = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return { stdout: "" };
    };
    await Promise.all(
      Array.from({ length: 4 }, () => runGogPaced("gog", ["gmail", "send"], { ...options, exec })),
    );
    expect(peak).toBe(1);
  });
});

describe("parseGogDrivePermissions", () => {
  it("reads the permissions list, wrapped or not", async () => {
    const { parseGogDrivePermissions } = await import("./gog.js");
    const list = [
      { type: "user", role: "owner", emailAddress: "a@example.test" },
      { type: "domain", role: "reader", domain: "example.test" },
    ];
    expect(parseGogDrivePermissions(JSON.stringify({ permissions: list }))).toEqual(list);
    expect(parseGogDrivePermissions(JSON.stringify({ result: { permissions: list } }))).toEqual(
      list,
    );
  });

  it("throws rather than reading a bad answer as 'shared with nobody'", async () => {
    const { parseGogDrivePermissions } = await import("./gog.js");
    expect(() => parseGogDrivePermissions("not json")).toThrow(/JSON/);
    expect(() => parseGogDrivePermissions("{}")).toThrow(/no permissions list/);
    expect(() =>
      parseGogDrivePermissions(JSON.stringify({ permissions: [{ role: "reader" }] })),
    ).toThrow(/without type or role/);
    expect(() =>
      parseGogDrivePermissions(JSON.stringify({ permissions: [], nextPageToken: "abc" })),
    ).toThrow(/more than one page/);
  });
});
