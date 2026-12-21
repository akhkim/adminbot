import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import openapi from "../../cli/openapi.generated.json" with { type: "json" };
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { hashPassword } from "../workflows/identity/auth.js";
import { createAdminBotMockService } from "./server.js";

const run = promisify(execFile);
const PASSWORD = "synthetic-calendar-password";
const SERVICE_TOKEN = "synthetic-calendar-service-token";
const CALENDAR = "synthetic-lab@group.calendar.google.com";
const CANCEL = "/calendar/events/test-event_20261209T083000Z/cancel";
const event = {
  summary: "Synthetic calendar event",
  start: "2026-12-09T09:30",
  end: "2026-12-09T10:30",
  timezone: "Europe/Paris",
};

const running: { mock: ReturnType<typeof createAdminBotMockService>; directory: string }[] = [];

afterEach(async () => {
  for (const { mock, directory } of running.splice(0)) {
    mock.server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      mock.server.close((error) => (error ? reject(error) : resolve()));
    });
    mock.close();
    await rm(directory, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

async function lab(options: { refusal?: string } = {}) {
  vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
  vi.stubEnv("ADMINBOT_API_TOKEN_LEVELS", "admin");
  const directory = await mkdtemp(path.join(os.tmpdir(), "adminbot-calendar-writes-"));
  const executed: AdminBotStoredProposal[] = [];
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    sensitiveInfoPath: path.join(directory, "sensitive.md"),
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    executor: {
      async execute(action) {
        executed.push(action);
        if (options.refusal && action.type === "calendar.cancel") {
          throw new Error(options.refusal);
        }
        return { handled: true };
      },
    },
  });
  running.push({ mock, directory });
  await new Promise<void>((resolve) => {
    mock.server.listen(0, "127.0.0.1", resolve);
  });
  const address = mock.server.address();
  if (!address || typeof address === "string") {
    throw new Error("missing test service address");
  }
  const url = `http://127.0.0.1:${address.port}`;
  const call = (route: string, bearer?: string, body?: unknown) =>
    fetch(`${url}${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const sessions = new Map<string, string>();
  for (const [id, level] of [
    ["synthetic-admin", "admin"],
    ["synthetic-maintainer", "maintainer"],
    ["second-admin", "admin"],
    ["synthetic-member", "member"],
  ] as const) {
    const email = `${id}@example.test`;
    const now = "2026-12-09T09:00:00.000Z";
    mock.store.saveLabMember(
      withCompleteProfile({
        id,
        name: id,
        email,
        access: [],
        privilege_level: level,
        created_at: now,
        updated_at: now,
      }),
    );
    mock.store.saveCredential({
      member_id: id,
      email,
      password_scrypt: hashPassword(PASSWORD),
      claimed_at: now,
      updated_at: now,
    });
    const login = await call("/auth/login", undefined, { email, password: PASSWORD });
    expect(login.status).toBe(200);
    sessions.set(id, ((await login.json()) as { session_token: string }).session_token);
  }
  return {
    mock,
    url,
    call,
    directory,
    executed,
    admin: sessions.get("synthetic-admin")!,
    maintainer: sessions.get("synthetic-maintainer")!,
    member: sessions.get("synthetic-member")!,
  };
}

describe("calendar writes", () => {
  it("lets only an admin patch text without a reschedule or guest changes", async () => {
    const { admin, member, call, executed } = await lab();
    const endpoint = "/calendar/events/test-event";
    const text = { calendar_id: CALENDAR, description: "Updated notes" };
    expect((await call(endpoint, member, text)).status).toBe(403);
    expect((await call(endpoint, admin, { ...text, start: event.start })).status).toBe(400);
    expect((await call(endpoint, admin, text)).status).toBe(200);
    expect(executed).toHaveLength(1);
    expect(executed[0]?.proposed_payload).toEqual({
      ...text,
      event_id: "test-event",
      text_only: true,
    });
  });

  it("creates, edits, and explicitly cancels a single lab event under the admin's approval", async () => {
    const { admin, call, executed, mock } = await lab();
    expect((await call("/calendar/events", admin, event)).status).toBe(200);
    expect((await call("/calendar/events/test-event", admin, event)).status).toBe(200);
    const cancelled = await call(CANCEL, admin, { confirm: true, calendar_id: CALENDAR });
    expect(cancelled.status).toBe(200);
    const result = (await cancelled.json()) as { action_id: string; status: string };
    expect(result.status).toBe("executed");
    expect(executed.map((action) => action.type)).toEqual([
      "calendar.create_tentative_hold",
      "calendar.reschedule",
      "calendar.cancel",
    ]);
    expect(executed[1]?.proposed_payload).toMatchObject({
      event_id: "test-event",
      from: "2026-12-09T08:30:00.000Z",
    });
    expect(executed[2]?.proposed_payload).toEqual({
      calendar_id: CALENDAR,
      event_id: "test-event_20261209T083000Z",
      single_event_only: true,
    });
    expect(mock.store.getProposal(result.action_id)).toMatchObject({
      status: "executed",
      risk_tier: "T3",
      approvals: [expect.objectContaining({ approver_id: "synthetic-admin" })],
    });
  });

  it("never proposes cancellation for absent confirmation, invalid IDs, or a different calendar", async () => {
    const { admin, call, executed, mock } = await lab();
    for (const body of [undefined, {}, { confirm: false }, { confirm: "true" }]) {
      expect((await call(CANCEL, admin, body)).status).toBe(400);
    }
    expect((await call(CANCEL, admin, { confirm: true, calendar_id: "primary" })).status).toBe(403);
    for (const eventId of ["%20", "--force", "one%2Ftwo", "one%2Ctwo", "%ZZ"]) {
      expect(
        (await call(`/calendar/events/${eventId}/cancel`, admin, { confirm: true })).status,
      ).toBe(400);
    }
    expect(executed).toEqual([]);
    expect(mock.store.listProposalsByType("calendar.cancel")).toEqual([]);
  });

  it("denies ordinary members, the service token, and impersonated admins", async () => {
    const { member, maintainer, call, executed, mock } = await lab();
    for (const bearer of [member, SERVICE_TOKEN]) {
      expect((await call("/calendar/events", bearer, event)).status).toBe(403);
      expect((await call("/calendar/events/test-event", bearer, event)).status).toBe(403);
      expect(
        (
          await call("/calendar/events/test-event/invite", bearer, {
            attendees: ["guest@example.test"],
          })
        ).status,
      ).toBe(403);
      expect((await call(CANCEL, bearer, { confirm: true })).status).toBe(403);
    }
    expect((await call(CANCEL, undefined, { confirm: true })).status).toBe(401);
    // Only a maintainer can view as someone else; the viewed admin still cannot cancel.
    const viewing = await call("/auth/impersonate", maintainer, { member_id: "second-admin" });
    expect(viewing.status).toBe(200);
    const { session_token: impersonated } = (await viewing.json()) as { session_token: string };
    expect((await call(CANCEL, impersonated, { confirm: true })).status).toBe(403);
    expect(executed).toEqual([]);
    expect(mock.store.listProposalsByType("calendar.cancel")).toEqual([]);
  });

  it("returns a provider refusal without recording the cancellation as executed", async () => {
    const { admin, call, mock } = await lab({ refusal: "Refusing to cancel a recurring series" });
    const response = await call(CANCEL, admin, { confirm: true });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      error: { message: "Refusing to cancel a recurring series" },
    });
    const proposals = mock.store.listProposalsByType("calendar.cancel");
    expect(proposals).toEqual([expect.objectContaining({ status: "approved" })]);
    expect(mock.store.getExecutionResult(proposals[0].id)).toBeUndefined();
  });

  it("runs CLI create, edit, invite, and cancel as an admin", async () => {
    const { admin, call, directory, executed, mock, url } = await lab();
    expect(openapi.paths["/calendar/events/{events_id}/cancel"].post).toMatchObject({
      operationId: "post-calendar-events-by-events-id-cancel",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              required: ["confirm"],
              properties: { confirm: { type: "boolean", const: true } },
            },
          },
        },
      },
    });
    const issued = await call("/auth/api-tokens", admin, { name: "synthetic CLI" });
    expect(issued.status).toBe(201);
    const { token } = (await issued.json()) as { token: string };
    const cli = async (...args: string[]) => {
      const { stdout } = await run(
        process.execPath,
        [fileURLToPath(new URL("../../cli/adminbot.mjs", import.meta.url)), ...args],
        {
          env: {
            ...process.env,
            ADMINBOT_URL: url,
            ADMINBOT_TOKEN: token,
            ADMINBOT_CREDENTIALS_FILE: path.join(directory, "credentials.json"),
          },
        },
      );
      return JSON.parse(stdout) as { action_id: string; status: string };
    };
    const schedule = ["--start", event.start, "--end", event.end, "--timezone", event.timezone];
    const created = await cli(
      "calendar",
      "events",
      "create",
      "--summary",
      event.summary,
      "--attendees",
      "initial@example.test",
      ...schedule,
    );
    expect(created.status).toBe("executed");
    const edited = await cli(
      "calendar",
      "events",
      "edit",
      "test-event",
      "--summary",
      "Edited synthetic event",
      ...schedule,
    );
    expect(edited.status).toBe("executed");
    const invited = await cli(
      "calendar",
      "events",
      "invite",
      "test-event",
      "--attendees",
      "guest@example.test",
      "--attendees",
      "another-guest@example.test",
    );
    expect(invited.status).toBe("executed");
    const receipt = await cli("calendar", "events", "cancel", "test-event", "--confirm");
    expect(receipt.status).toBe("executed");
    expect(executed).toEqual([
      expect.objectContaining({
        type: "calendar.send_invite",
        proposed_payload: expect.objectContaining({ attendees: ["initial@example.test"] }),
      }),
      expect.objectContaining({
        type: "calendar.reschedule",
        proposed_payload: expect.objectContaining({
          calendar_id: CALENDAR,
          event_id: "test-event",
          summary: "Edited synthetic event",
        }),
      }),
      expect.objectContaining({
        type: "calendar.add_attendees",
        proposed_payload: {
          calendar_id: CALENDAR,
          event_id: "test-event",
          attendees: ["guest@example.test", "another-guest@example.test"],
        },
      }),
      expect.objectContaining({
        type: "calendar.cancel",
        proposed_payload: {
          calendar_id: CALENDAR,
          event_id: "test-event",
          single_event_only: true,
        },
      }),
    ]);
    expect(
      mock.store
        .listAuditEvents()
        .find(
          (entry) => entry.type === "execution.executed" && entry.action_id === receipt.action_id,
        ),
    ).toMatchObject({ details: { via_api_token: { name: "synthetic CLI" } } });
  });
});
