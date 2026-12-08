// AdminBot client: plain-language field updates.
//
// Mirrors the service's api/routes/field-updates.ts. `planFieldUpdate` writes nothing; it returns
// the diff the admin confirms. Only `applyFieldUpdate`, with the plan id from that diff, writes.
import { authedJson, type AuthResult, mapErrorResponse } from "../auth/session.ts";

export type FieldDiffRow = {
  field: string;
  label: string;
  before: string;
  after: string;
  confidential: boolean;
};

export type FieldUpdateSubject = { kind: "member" | "paper"; id: string; label: string };

export type FieldUpdatePlan =
  | {
      status: "planned";
      plan_id: string;
      subject: FieldUpdateSubject;
      diff: FieldDiffRow[];
      consequences: string[];
      problems: string[];
      unclear: string[];
      expires_at: string;
    }
  | { status: "no_changes"; subject?: FieldUpdateSubject; problems: string[]; unclear: string[] }
  | {
      status: "choose_subject";
      kind: "member" | "paper";
      candidates: Array<{ id: string; label: string }>;
      unclear: string[];
    }
  | { status: "no_subject"; kind: "member" | "paper"; subject: string; unclear: string[] };

async function post<T>(
  baseUrl: string,
  path: string,
  token: string,
  payload: unknown,
): Promise<AuthResult<T>> {
  const result = await authedJson(baseUrl, path, "POST", token, payload);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    // The service's own sentence for the outcomes this flow expects -- plan expired (404), record
    // changed since the diff (409), local model down (503). Auth failures keep the fixed copy.
    const ownSentence = [404, 409, 503].includes(result.response.status);
    const message = ownSentence
      ? (result.body as { error?: { message?: string } } | null)?.error?.message
      : undefined;
    return {
      ok: false,
      ...mapErrorResponse(result.response, result.body, { weakOn400: false }),
      ...(message ? { message } : {}),
    };
  }
  return { ok: true, value: result.body as T };
}

export function planFieldUpdate(
  request: { text: string; subject_kind?: "member" | "paper"; subject_id?: string },
  token: string,
  baseUrl: string,
): Promise<AuthResult<FieldUpdatePlan>> {
  return post(baseUrl, "/field-updates/plan", token, request);
}

export function applyFieldUpdate(
  planId: string,
  token: string,
  baseUrl: string,
): Promise<AuthResult<{ applied: boolean }>> {
  return post(baseUrl, "/field-updates/apply", token, { plan_id: planId });
}

export function cancelFieldUpdate(
  planId: string,
  token: string,
  baseUrl: string,
): Promise<AuthResult<{ cancelled: boolean }>> {
  return post(baseUrl, "/field-updates/cancel", token, { plan_id: planId });
}
