/**
 * The secretary's flow, end to end short of Google: a forwarded confirmation goes through the
 * email model client (with its reply recorded) and the calendar resolver, and the events that would
 * be written must match what the person checking the calendar expects to see.
 */
import { describe, expect, it, vi } from "vitest";
import { calendarEventsFromRequest } from "../../scripts/adminbot-email-automation.js";
import { AdminBotEmailModel } from "../../scripts/adminbot-email-model.js";
import { CALENDAR_EMAIL_FIXTURES } from "./fixtures/adminbot-calendar-emails.js";

function recordedModel(reply: unknown): AdminBotEmailModel {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  return new AdminBotEmailModel(fetchImpl, {});
}

describe("forwarded travel confirmations", () => {
  for (const fixture of CALENDAR_EMAIL_FIXTURES) {
    it(fixture.scenario, async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const request = await recordedModel(fixture.modelReply).calendar(fixture.email);
      const { events } = calendarEventsFromRequest(request);
      warn.mockRestore();

      expect(events).toHaveLength(fixture.expected.length);
      events.forEach((event, index) => {
        const expected = fixture.expected[index]!;
        expect(event).toMatchObject({
          summary: expected.summary,
          start: expected.start,
          end: expected.end,
          startTimeZone: expected.startTimeZone,
          endTimeZone: expected.endTimeZone,
        });
        const description = event.description ?? "";
        const firstBlock = description.split("\n\n")[0] ?? "";
        expect(expected.timesLines.length === 0 ? [] : firstBlock.split("\n")).toEqual(
          expected.timesLines,
        );
        expect(description.includes("⚠ Please confirm the times:")).toBe(expected.flagged);
        // Google refuses an event that ends before it starts; real instants, not clock faces.
        expect(Date.parse(event.end)).toBeGreaterThan(Date.parse(event.start));
      });
    });
  }
});
