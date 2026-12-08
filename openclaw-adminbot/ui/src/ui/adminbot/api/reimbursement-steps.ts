// The step-by-step reimbursement prep over HTTP (api/routes/reimbursement-steps.ts in the service).
//
// Every call answers { ok, status, body } or { ok: false, message }: the pages show the message
// and keep what they already drew. Nothing here reaches the finance office; the email is a link
// the member opens in their own mail.
import type {
  ReimbursementApprovedExample,
  ReimbursementClaimPatch,
  ReimbursementClaimView,
  ReimbursementConfirmResult,
  ReimbursementLibrary,
  ReimbursementReturnReason,
  ReimbursementStepId,
  ReimbursementStepsConfig,
  ReimbursementStepsOverview,
  ReimbursementUsageReport,
} from "../../../../../extensions/adminbot/src/contracts/reimbursement-steps.js";
import { authedJson } from "../auth/session.ts";
import { memberAuthHeaders } from "./device-clock.ts";

export type StepsCall<T> = { ok: true; status: number; body: T } | { ok: false; message: string };

export type StepsClient = { baseUrl: string; token: string };

async function call<T>(
  client: StepsClient,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  payload?: unknown,
): Promise<StepsCall<T>> {
  const baseUrl = client.baseUrl.replace(/\/+$/u, "");
  const result = await authedJson(baseUrl, path, method, client.token, payload);
  if ("unreachable" in result) {
    return {
      ok: false,
      message: "AdminBot could not be reached. Your last change may not be saved.",
    };
  }
  const body = result.body as (T & { error?: { message?: string } }) | null;
  if (!result.response.ok) {
    return {
      ok: false,
      message: body?.error?.message ?? `AdminBot answered ${result.response.status}.`,
    };
  }
  return { ok: true, status: result.response.status, body: body as T };
}

const claimPath = (id: string) => `/reimbursement-claims/${encodeURIComponent(id)}`;

export const reimbursementStepsApi = {
  overview: (client: StepsClient) =>
    call<ReimbursementStepsOverview>(client, "GET", "/reimbursement-claims"),
  create: (client: StepsClient) =>
    call<ReimbursementClaimView>(client, "POST", "/reimbursement-claims", {}),
  claim: (client: StepsClient, id: string) =>
    call<ReimbursementClaimView>(client, "GET", claimPath(id)),
  update: (client: StepsClient, id: string, patch: ReimbursementClaimPatch) =>
    call<ReimbursementClaimView>(client, "PUT", claimPath(id), patch),
  remove: (client: StepsClient, id: string) =>
    call<{ deleted: true }>(client, "DELETE", claimPath(id)),
  confirm: (client: StepsClient, id: string, step: ReimbursementStepId) =>
    call<ReimbursementConfirmResult>(client, "POST", `${claimPath(id)}/steps/${step}/confirm`, {}),
  draftOpened: (client: StepsClient, id: string) =>
    call<{ recorded: boolean }>(client, "POST", `${claimPath(id)}/draft-opened`, {}),
  submit: (client: StepsClient, id: string) =>
    call<ReimbursementClaimView>(client, "POST", `${claimPath(id)}/submit`, {}),
  decide: (client: StepsClient, id: string, decision: "approve" | "return", note?: string) =>
    call<ReimbursementClaimView>(client, "POST", `${claimPath(id)}/decision`, {
      decision,
      ...(note ? { note } : {}),
    }),

  library: (client: StepsClient) =>
    call<ReimbursementLibrary>(client, "GET", "/reimbursement-library"),
  uploadExample: (
    client: StepsClient,
    upload: {
      category: string;
      title: string;
      note?: string;
      filename: string;
      content_type: string;
      data: string;
    },
  ) =>
    call<ReimbursementApprovedExample>(client, "POST", "/reimbursement-library/examples", upload),
  deleteExample: (client: StepsClient, id: string) =>
    call<{ deleted: true }>(
      client,
      "DELETE",
      `/reimbursement-library/examples/${encodeURIComponent(id)}`,
    ),
  addReturnReason: (client: StepsClient, reason: { category: string; reason: string }) =>
    call<ReimbursementReturnReason>(
      client,
      "POST",
      "/reimbursement-library/return-reasons",
      reason,
    ),
  deleteReturnReason: (client: StepsClient, id: string) =>
    call<{ deleted: true }>(
      client,
      "DELETE",
      `/reimbursement-library/return-reasons/${encodeURIComponent(id)}`,
    ),
  saveConfig: (client: StepsClient, config: ReimbursementStepsConfig) =>
    call<ReimbursementStepsConfig>(client, "PUT", "/reimbursement-library/config", config),
  usage: (client: StepsClient) =>
    call<ReimbursementUsageReport>(client, "GET", "/reimbursement-usage"),
};

/**
 * Opens an approved example in a new tab. The file route needs the bearer token, so a plain link
 * cannot carry it: the bytes are fetched here and handed to the tab as a blob.
 */
export async function openApprovedExample(client: StepsClient, id: string): Promise<string | null> {
  // Opened before the await so the browser treats it as the click's own window, not a pop-up.
  const tab = window.open("", "_blank");
  try {
    const response = await fetch(
      `${client.baseUrl.replace(/\/+$/u, "")}/reimbursement-library/examples/${encodeURIComponent(id)}/file`,
      { headers: memberAuthHeaders(client.token), credentials: "omit" },
    );
    if (!response.ok) {
      tab?.close();
      return `The example could not be opened (${response.status}).`;
    }
    const url = URL.createObjectURL(await response.blob());
    if (tab) {
      tab.location.href = url;
    } else {
      window.location.assign(url);
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return null;
  } catch {
    tab?.close();
    return "The example could not be opened: AdminBot could not be reached.";
  }
}

/** A file as base64, for the upload body. */
export async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** Saves text as a file the member attaches to the email. */
export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
