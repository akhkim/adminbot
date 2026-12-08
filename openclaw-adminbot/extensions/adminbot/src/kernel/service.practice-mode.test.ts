// Practice mode, execute chokepoint: an action executed while a practising member is acting records
// what it would have sent and sends nothing. These pin the second line of defence behind the HTTP
// gate: no connector is called, the audit row says practice and carries the would-be send, nothing
// is recorded as really executed, and other actors (and cron, which runs with no actor) still send.
import { describe, expect, it, vi } from "vitest";
import type { AdminBotActionType } from "../contracts/actions.js";
import { PRACTICE_NOT_SENT_REASON, runWithPractice } from "./practice-mode.js";
import { AdminBotMemoryStore, AdminBotService } from "./service.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

function practiceLab() {
  const store = new AdminBotMemoryStore();
  const execute = vi.fn(async () => ({ handled: true }) as const);
  const service = new AdminBotService(store, { executor: { execute } });
  return { store, service, execute };
}

const PRACTISING = "jazmin-diaz";

function approveFully(service: AdminBotService, id: string) {
  // Some types need two distinct approvers; approve with every allowed role until it is approved.
  for (let round = 0; round < 4; round += 1) {
    const current = service.getProposal(id);
    if (!current || current.status === "approved") {
      return;
    }
    const role = current.approval_requirement.approver_roles[0] ?? "admin";
    unwrap(
      service.approve(id, {
        payload_hash: current.payload_hash,
        approver_id: `approver-${round}`,
        approver_role: role,
      }),
    );
  }
}

// One action per outward connector: Gmail, Calendar, Slack (post, DM, invite), Overleaf,
// OpenReview, social, and the member nudge DM.
const OUTWARD: Array<{ type: AdminBotActionType; payload: Record<string, unknown> }> = [
  {
    type: "email.send",
    payload: {
      to: ["alumni-1@example.org", "alumni-2@example.org"],
      subject: "Lab reunion",
      body: "Dear alumni, you are invited.",
    },
  },
  {
    type: "calendar.send_invite",
    payload: {
      summary: "Zurich lab dinner",
      attendees: ["a@example.org", "b@example.org"],
      start: "2026-12-10T18:00:00+01:00",
      end: "2026-12-10T21:00:00+01:00",
      location: "Zurich",
    },
  },
  { type: "slack.send_message", payload: { channel: "C123", text: "Hello lab" } },
  { type: "member_nudge.send", payload: { slack_user_id: "U1", message: "Please sign the form" } },
  { type: "slack.invite_to_channel", payload: { channel: "general", user_id: "U2" } },
  { type: "paper.overleaf_edit", payload: { project_id: "p1", text: "edit" } },
  { type: "openreview.nudge", payload: { to: ["r@example.org"], subject: "Review due" } },
  { type: "social_media.post_publicly", payload: { text: "Our paper is out" } },
];

describe("practice mode", () => {
  it.each(OUTWARD)("skips the connector for $type", async ({ type, payload }) => {
    const { store, service, execute } = practiceLab();
    const proposal = unwrap(
      service.createProposal({
        type,
        summary: `Practice ${type}`,
        target: { service: "test", channel: "test", target: "practice" },
        proposed_payload: payload,
      }),
    );
    approveFully(service, proposal.id);
    expect(service.getProposal(proposal.id)?.status).toBe("approved");

    const result = unwrap(
      await runWithPractice(PRACTISING, () => service.execute(proposal.id, { dry_run: false })),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: "simulated",
      not_delivered_reason: PRACTICE_NOT_SENT_REASON,
    });

    // Never recorded as executed: the proposal stays approved and no execution result is kept.
    expect(service.getProposal(proposal.id)?.status).toBe("approved");
    expect(store.getExecutionResult(proposal.id)).toBeUndefined();
    const audit = store.listAuditEvents().filter((event) => event.action_id === proposal.id);
    expect(audit.some((event) => event.type === "execution.succeeded")).toBe(false);

    const practice = audit.find((event) => event.type === "execution.practice");
    expect(practice?.actor).toBe(PRACTISING);
    expect(practice?.details).toMatchObject({
      action_type: type,
      practice: true,
      not_delivered_reason: PRACTICE_NOT_SENT_REASON,
      would_send: { action_type: type, summary: `Practice ${type}` },
    });
  });

  it("keeps recipients, subject and body of the would-be mail on the audit row", async () => {
    const { store, service } = practiceLab();
    const proposal = unwrap(
      service.createProposal({
        type: "email.send",
        summary: "Mail all alumni",
        target: { service: "gmail", channel: "email", target: "alumni" },
        proposed_payload: OUTWARD[0].payload,
      }),
    );
    approveFully(service, proposal.id);
    await runWithPractice(PRACTISING, () => service.execute(proposal.id, { dry_run: false }));
    const row = store
      .listAuditEvents()
      .find((event) => event.type === "execution.practice" && event.action_id === proposal.id);
    expect(row?.details?.would_send).toMatchObject({
      payload: {
        to: ["alumni-1@example.org", "alumni-2@example.org"],
        subject: "Lab reunion",
        body: "Dear alumni, you are invited.",
      },
    });
  });

  it("sends normally for an actor who is not practising, and for cron (no actor)", async () => {
    const { service, execute } = practiceLab();
    service.setPracticeAccount(PRACTISING, { enabled: true }, "admin");
    const proposal = unwrap(
      service.createProposal({
        type: "slack.send_message",
        summary: "Real post",
        target: { service: "slack", channel: "slack", target: "C123" },
        proposed_payload: { channel: "C123", text: "Hello" },
      }),
    );
    approveFully(service, proposal.id);
    // The flag on Jazmin's account does not reach a request that is not hers.
    await service.execute(proposal.id, { dry_run: false });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(service.isPracticing(PRACTISING)).toBe(true);
    expect(service.isPracticing("someone-else")).toBe(false);
  });
});

describe("practice accounts", () => {
  it("stores the flag per account, defaults self-toggle to allowed, and audits each change", () => {
    const { store, service } = practiceLab();
    expect(service.isPracticing(PRACTISING)).toBe(false);
    const on = service.setPracticeAccount(PRACTISING, { enabled: true }, "admin-1");
    expect(on).toMatchObject({ enabled: true, allow_self_toggle: true, updated_by: "admin-1" });
    const locked = service.setPracticeAccount(PRACTISING, { allow_self_toggle: false }, "admin-1");
    expect(locked).toMatchObject({ enabled: true, allow_self_toggle: false });
    expect(Object.keys(service.listPracticeAccounts())).toEqual([PRACTISING]);
    const changes = store.listAuditEvents().filter((event) => event.type === "practice.changed");
    expect(changes).toHaveLength(2);
    expect(changes[0]?.actor).toBe("admin-1");
  });

  it("keeps practice accounts when other settings are saved", () => {
    const { service } = practiceLab();
    service.setPracticeAccount(PRACTISING, { enabled: true }, "admin-1");
    unwrap(service.updateSettings({ reimbursement_mpi_email: "x@example.org" }));
    expect(service.isPracticing(PRACTISING)).toBe(true);
  });

  it("builds the member's practice log from her own rows only, newest first", () => {
    const { service } = practiceLab();
    service.recordPracticeBlocked(PRACTISING, { path: "/nudges/send", checklist_item: "nudge" });
    service.recordPracticeBlocked("other", { path: "/nudges/send" });
    service.recordPracticeBlocked(PRACTISING, { path: "/calendar/events" });
    const log = service.practiceLog(PRACTISING);
    expect(log.map((event) => event.details?.path)).toEqual(["/calendar/events", "/nudges/send"]);
  });
});
