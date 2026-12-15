// Plain-language field updates: an admin says what changed, sees the diff, and confirms it.
//
// Nothing here writes on its own. `plan` reads the sentence on the local model, resolves the one
// member or paper it is about, and keeps the resulting patch for 30 minutes, bound to the admin who
// asked. `apply` is the only write, and it goes through the same functions as the forms:
// `saveLabMemberAsAdmin` for a member (validation, the member-type re-onboarding, the
// `lab_member.upserted` audit row) and `service.upsertPaper` for a paper. Before writing it
// re-reads the record; if a planned field moved in the meantime, the confirmed diff no longer
// describes the write and it refuses.
//
// `/field-updates/slack` is the same flow for an admin's DM to AdminBot: the plugin hands it the
// sender's Slack id (what the gateway saw, never text from the message) and the message; a plan is
// answered with its diff, and only an exact "yes" from the same admin applies it.
import { randomUUID } from "node:crypto";
import {
  adminBotIsAdminOrAbove,
  type AdminBotAuthSession,
  type AdminBotLabMember,
  type AdminBotPaperRecord,
  type AdminBotPaperRecordInput,
} from "../../contracts/actions.js";
import { validatePaper } from "../../kernel/service.js";
import type { FieldUpdateSubjectKind } from "../../workflows/field-updates/catalog.js";
import {
  createLocalFieldUpdateParser,
  FIELD_UPDATE_TEXT_MAX,
  type FieldUpdateParser,
} from "../../workflows/field-updates/parse.js";
import {
  draftFieldUpdate,
  driftedFields,
  type FieldDiffRow,
} from "../../workflows/field-updates/plan.js";
import {
  resolveMember,
  resolvePaper,
  type SubjectCandidate,
} from "../../workflows/field-updates/resolve.js";
import {
  looksLikeFieldUpdate,
  slackConfirmWord,
} from "../../workflows/field-updates/slack-text.js";
import type { AdminBotMemberPrincipal } from "../../workflows/identity/auth.js";
import { readJson, readRecord, sendJson } from "../server.http.js";
import type { AdminBotRouteContext } from "./context.js";
import { adminSessionOnly, principalActor, privilegedOnly } from "./guards.js";
import { saveLabMemberAsAdmin } from "./members.js";
import { post, type Route } from "./router.js";

export const FIELD_UPDATE_PLAN_TTL_MS = 30 * 60_000;

type StoredPlan = {
  id: string;
  admin_id: string;
  via: "web" | "slack";
  kind: FieldUpdateSubjectKind;
  subject_id: string;
  subject_label: string;
  patch: Record<string, unknown>;
  before: Record<string, unknown>;
  diff: FieldDiffRow[];
  consequences: string[];
  created_at: number;
};

type PlanStore = { plans: Map<string, StoredPlan>; slackPending: Map<string, string> };
const stores = new WeakMap<object, PlanStore>();
let defaultParser: FieldUpdateParser | undefined;

function storeFor(ctx: AdminBotRouteContext): PlanStore {
  let store = stores.get(ctx.service);
  if (!store) {
    store = { plans: new Map(), slackPending: new Map() };
    stores.set(ctx.service, store);
  }
  const now = Date.now();
  for (const [id, plan] of store.plans) {
    if (now - plan.created_at > FIELD_UPDATE_PLAN_TTL_MS) {
      store.plans.delete(id);
    }
  }
  return store;
}

function parserFor(ctx: AdminBotRouteContext): FieldUpdateParser {
  if (ctx.parseFieldUpdate) {
    return ctx.parseFieldUpdate;
  }
  defaultParser ??= createLocalFieldUpdateParser();
  return defaultParser;
}

export type PlanOutcome =
  | {
      status: "planned";
      plan_id: string;
      subject: { kind: FieldUpdateSubjectKind; id: string; label: string };
      diff: FieldDiffRow[];
      consequences: string[];
      problems: string[];
      unclear: string[];
      expires_at: string;
    }
  | {
      status: "no_changes";
      subject?: { kind: FieldUpdateSubjectKind; id: string; label: string };
      problems: string[];
      unclear: string[];
    }
  | {
      status: "choose_subject";
      kind: FieldUpdateSubjectKind;
      candidates: SubjectCandidate[];
      unclear: string[];
    }
  | { status: "no_subject"; kind: FieldUpdateSubjectKind; subject: string; unclear: string[] };

class ParserUnavailableError extends Error {}

/** Reads the sentence and drafts a plan. Writes nothing; stores the plan only when it has a diff. */
async function draftPlan(
  ctx: AdminBotRouteContext,
  adminId: string,
  via: StoredPlan["via"],
  text: string,
  chosen?: { kind: FieldUpdateSubjectKind; id: string },
): Promise<PlanOutcome> {
  // A record picked on its page is looked up first, so the parser is told it need not be named.
  const picked = chosen
    ? chosen.kind === "member"
      ? ctx.store.getLabMember(chosen.id)
      : ctx.store.getPaper(chosen.id)
    : undefined;
  if (chosen && !picked) {
    return { status: "no_subject", kind: chosen.kind, subject: chosen.id, unclear: [] };
  }
  const known =
    chosen && picked
      ? {
          kind: chosen.kind,
          label:
            chosen.kind === "member"
              ? (picked as AdminBotLabMember).name
              : paperLabel(picked as AdminBotPaperRecord),
        }
      : undefined;
  let parsed;
  try {
    parsed = await parserFor(ctx)(text, undefined, known);
  } catch (error) {
    throw new ParserUnavailableError(error instanceof Error ? error.message : String(error));
  }
  const kind = chosen?.kind ?? parsed.subject_kind;
  let record: AdminBotLabMember | AdminBotPaperRecord | undefined;
  if (picked) {
    record = picked;
  } else {
    const resolution =
      kind === "member"
        ? resolveMember(ctx.store.listLabMembers(), parsed.subject)
        : resolvePaper(ctx.store.listPapers(), parsed.subject);
    if (resolution.kind === "none") {
      return { status: "no_subject", kind, subject: parsed.subject, unclear: parsed.unclear };
    }
    if (resolution.kind === "many") {
      return {
        status: "choose_subject",
        kind,
        candidates: resolution.candidates,
        unclear: parsed.unclear,
      };
    }
    record = resolution.record;
  }
  const label = kind === "member" ? (record as AdminBotLabMember).name : paperLabel(record);
  const subject = { kind, id: record.id, label };
  const draft = draftFieldUpdate(kind, record as Record<string, unknown>, parsed.changes);
  if (draft.diff.length === 0) {
    return { status: "no_changes", subject, problems: draft.problems, unclear: parsed.unclear };
  }
  // A dry run of the real validation, so a value the server would refuse is reported now and not
  // after the admin has confirmed it.
  const refusal = dryRun(ctx, kind, record, draft.patch);
  if (refusal) {
    return {
      status: "no_changes",
      subject,
      problems: [...draft.problems, refusal],
      unclear: parsed.unclear,
    };
  }
  const plan: StoredPlan = {
    id: randomUUID(),
    admin_id: adminId,
    via,
    kind,
    subject_id: record.id,
    subject_label: label,
    patch: draft.patch,
    before: draft.before,
    diff: draft.diff,
    consequences: draft.consequences,
    created_at: Date.now(),
  };
  storeFor(ctx).plans.set(plan.id, plan);
  return {
    status: "planned",
    plan_id: plan.id,
    subject,
    diff: plan.diff,
    consequences: plan.consequences,
    problems: draft.problems,
    unclear: parsed.unclear,
    expires_at: new Date(plan.created_at + FIELD_UPDATE_PLAN_TTL_MS).toISOString(),
  };
}

function paperLabel(record: AdminBotLabMember | AdminBotPaperRecord): string {
  const paper = record as AdminBotPaperRecord;
  return paper.alias || paper.title;
}

function dryRun(
  ctx: AdminBotRouteContext,
  kind: FieldUpdateSubjectKind,
  record: AdminBotLabMember | AdminBotPaperRecord,
  patch: Record<string, unknown>,
): string | undefined {
  if (kind === "member") {
    const member = record as AdminBotLabMember;
    const checked = ctx.service.upsertLabMember(
      { id: member.id, name: member.name, ...patch },
      {},
      true,
    );
    return checked.ok ? undefined : checked.error.message;
  }
  return validatePaper({ ...(record as AdminBotPaperRecordInput), ...patch });
}

type ApplyResult = { status: number; body: Record<string, unknown> };

/** The one write. Same functions the forms call, so validation and audit are theirs. */
async function applyPlan(
  ctx: AdminBotRouteContext,
  principal: AdminBotMemberPrincipal,
  plan: StoredPlan,
): Promise<ApplyResult> {
  const store = storeFor(ctx);
  const current =
    plan.kind === "member"
      ? ctx.store.getLabMember(plan.subject_id)
      : ctx.store.getPaper(plan.subject_id);
  if (!current) {
    store.plans.delete(plan.id);
    return { status: 404, body: { error: { message: `${plan.subject_label} no longer exists.` } } };
  }
  const drifted = driftedFields(plan.before, current as Record<string, unknown>);
  if (drifted.length > 0) {
    store.plans.delete(plan.id);
    const labels = plan.diff.filter((row) => drifted.includes(row.field)).map((row) => row.label);
    return {
      status: 409,
      body: {
        error: {
          message: `${labels.join(", ")} changed since this plan was made. Describe the change again.`,
        },
      },
    };
  }
  // Single use, whatever the outcome: a confirmation applies once.
  store.plans.delete(plan.id);
  if (plan.kind === "member") {
    const saved = await saveLabMemberAsAdmin(
      ctx,
      principal,
      plan.subject_id,
      { ...plan.patch },
      { adminOverride: true },
    );
    return { status: saved.status, body: { applied: saved.status < 300, result: saved.body } };
  }
  const saved = ctx.service.upsertPaper(
    { ...(current as AdminBotPaperRecordInput), ...plan.patch, id: plan.subject_id },
    { source: "admin", actor: principalActor(principal) },
  );
  return saved.ok
    ? { status: 200, body: { applied: true, result: saved.payload } }
    : { status: saved.status, body: { applied: false, error: saved.error } };
}

function readText(body: Record<string, unknown>): string | undefined {
  const text = typeof body.text === "string" ? body.text.trim() : "";
  return text && text.length <= FIELD_UPDATE_TEXT_MAX ? text : undefined;
}

// ---------------------------------------------------------------------------------------------
// Slack DMs

function slackDiffText(outcome: Extract<PlanOutcome, { status: "planned" }>): string {
  const lines = [`Change for *${outcome.subject.label}*:`];
  for (const row of outcome.diff) {
    lines.push(`• ${row.label}: ${row.before} → ${row.after}`);
  }
  for (const note of [...outcome.consequences, ...outcome.problems, ...outcome.unclear]) {
    lines.push(`_${note}_`);
  }
  lines.push("Reply *yes* to apply it or *no* to cancel. It expires in 30 minutes.");
  return lines.join("\n");
}

/** The admin as the principal the save runs under. See schedulerPrincipal for the same shape. */
function slackAdminPrincipal(admin: AdminBotLabMember): AdminBotMemberPrincipal {
  const now = new Date().toISOString();
  // No browser session exists for a DM. Nothing on the save path reads it; an already-expired
  // stand-in can never be mistaken for a login.
  const session: AdminBotAuthSession = {
    token_hash: "",
    member_id: admin.id,
    created_at: now,
    expires_at: now,
    last_seen_at: now,
  };
  // A Slack DM is not a maintainer's own session or token, so it saves with admin rights only:
  // the maintainer-only edits stay in the browser and CLI.
  return { kind: "member", member: { ...admin, privilege_level: "admin" }, session };
}

function describeApply(result: ApplyResult, label: string): string {
  if (result.status < 300 && result.body.applied !== false) {
    return `Done. ${label} is updated.`;
  }
  const error = (result.body.error ?? (result.body.result as { error?: unknown })?.error) as
    | { message?: string }
    | undefined;
  return `Not applied: ${error?.message ?? "the save failed."}`;
}

async function handleSlackFieldUpdate(
  ctx: AdminBotRouteContext,
  slackUserId: string,
  text: string,
): Promise<{ matched: boolean; reply?: string }> {
  const admin = ctx.store
    .listLabMembers()
    .find(
      (member) =>
        adminBotIsAdminOrAbove(member.privilege_level) &&
        member.slack_user_id?.trim() === slackUserId,
    );
  if (!admin) {
    return { matched: false };
  }
  const store = storeFor(ctx);
  const word = slackConfirmWord(text);
  if (word) {
    const pendingId = store.slackPending.get(admin.id);
    const plan = pendingId ? store.plans.get(pendingId) : undefined;
    if (!plan || plan.admin_id !== admin.id) {
      store.slackPending.delete(admin.id);
      return { matched: false };
    }
    store.slackPending.delete(admin.id);
    if (word === "no") {
      store.plans.delete(plan.id);
      return { matched: true, reply: "Cancelled. Nothing was changed." };
    }
    const result = await applyPlan(ctx, slackAdminPrincipal(admin), plan);
    return { matched: true, reply: describeApply(result, plan.subject_label) };
  }
  if (!looksLikeFieldUpdate(text)) {
    return { matched: false };
  }
  let outcome: PlanOutcome;
  try {
    outcome = await draftPlan(ctx, admin.id, "slack", text);
  } catch {
    // The local model is down: let the agent answer as it would have.
    return { matched: false };
  }
  if (outcome.status === "planned") {
    const previous = store.slackPending.get(admin.id);
    if (previous) {
      store.plans.delete(previous);
    }
    store.slackPending.set(admin.id, outcome.plan_id);
    return { matched: true, reply: slackDiffText(outcome) };
  }
  if (outcome.status === "choose_subject") {
    const names = outcome.candidates.map((candidate) => candidate.label).join(", ");
    return {
      matched: true,
      reply: `That could be ${names}. Say it again with the full ${outcome.kind === "member" ? "name" : "title"}.`,
    };
  }
  // No subject or nothing to change: most likely an ordinary question, so the agent takes it.
  return { matched: false };
}

// ---------------------------------------------------------------------------------------------
// Routes

export const fieldUpdateRoutes: Route[] = [
  post(
    "/field-updates/plan",
    adminSessionOnly(async ({ req, res, principal, ctx }) => {
      const body = readRecord(await readJson(req));
      const text = readText(body);
      if (!text) {
        sendJson(res, 400, {
          error: { message: `Describe the change in up to ${FIELD_UPDATE_TEXT_MAX} characters.` },
        });
        return;
      }
      const chosenKind: FieldUpdateSubjectKind | undefined =
        body.subject_kind === "paper" || body.subject_kind === "member"
          ? body.subject_kind
          : undefined;
      const chosen =
        chosenKind && typeof body.subject_id === "string" && body.subject_id.trim()
          ? { kind: chosenKind, id: body.subject_id.trim() }
          : undefined;
      try {
        sendJson(res, 200, await draftPlan(ctx, principalActor(principal), "web", text, chosen));
      } catch (error) {
        if (error instanceof ParserUnavailableError) {
          sendJson(res, 503, {
            error: { message: "The local model could not read that just now. Try again shortly." },
          });
          return;
        }
        throw error;
      }
    }),
  ),
  post(
    "/field-updates/apply",
    adminSessionOnly(async ({ req, res, principal, ctx }) => {
      const body = readRecord(await readJson(req));
      const plan =
        typeof body.plan_id === "string" ? storeFor(ctx).plans.get(body.plan_id) : undefined;
      // Another admin's plan reads as missing: the id alone grants nothing.
      if (!plan || plan.via !== "web" || plan.admin_id !== principalActor(principal)) {
        sendJson(res, 404, {
          error: { message: "That change has expired. Describe it again." },
        });
        return;
      }
      if (principal.kind !== "member") {
        sendJson(res, 403, { error: { message: "an admin session is required" } });
        return;
      }
      const result = await applyPlan(ctx, principal, plan);
      sendJson(res, result.status, result.body);
    }),
  ),
  post(
    "/field-updates/cancel",
    adminSessionOnly(async ({ req, res, principal, ctx }) => {
      const body = readRecord(await readJson(req));
      const store = storeFor(ctx);
      const plan = typeof body.plan_id === "string" ? store.plans.get(body.plan_id) : undefined;
      if (plan && plan.admin_id === principalActor(principal)) {
        store.plans.delete(plan.id);
      }
      sendJson(res, 200, { cancelled: true });
    }),
  ),
  // The plugin's before_dispatch hook, with the service token. The Slack id is the sender the
  // gateway saw. Anything that is not an admin's update or confirmation answers matched: false and
  // the agent handles the message as usual.
  post(
    "/field-updates/slack",
    privilegedOnly(async ({ req, res, principal, ctx }) => {
      if (principal.kind !== "service") {
        sendJson(res, 403, { error: { message: "only the AdminBot plugin calls this" } });
        return;
      }
      const body = readRecord(await readJson(req));
      const slackUserId = typeof body.slack_user_id === "string" ? body.slack_user_id.trim() : "";
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!slackUserId || !text) {
        sendJson(res, 400, { error: { message: "slack_user_id and text are required" } });
        return;
      }
      sendJson(res, 200, await handleSlackFieldUpdate(ctx, slackUserId, text));
    }),
  ),
];
