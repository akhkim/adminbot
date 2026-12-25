/**
 * AdminBot service composition root.
 *
 * There used to be two of these — start-adminbot.ts for source runs and start-adminbot.mjs for
 * built runs — and they drifted: the built one wired the OpenReview executor and the Slack Connect
 * invite, the source one did not, so a behaviour only reproduced in production. The composition
 * lives here once; the two launchers differ only in where they resolve modules from, which they
 * pass in as `deps`.
 */
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  createAdminBotMockService,
  type AdminBotCvDigestPublisher,
  type DevicePairingApproval,
  type DeviceTokenIssuance,
} from "../src/api/server.js";
import { createApps0PasswdReader } from "../src/connectors/apps0-passwd.js";
import { createCompositeAdminBotExecutor } from "../src/connectors/composite.js";
import { createGogMailThreadReader } from "../src/connectors/gmail-threads.js";
import { createGogRaListGoogle } from "../src/connectors/gog-drive-comments.js";
import {
  createGogCalendarMembershipReader,
  createGogCalendarAccessReader,
  createGogCheckinCalendarReader,
  createGogDriveProbe,
  createGogOneOnOneFolderReader,
  readDriveFileBase64,
  createGogAdminBotExecutor,
  writeGogDocMarkdown,
  appendGogSheetRows,
  readGogDrivePermissions,
  readGogSheetRows,
} from "../src/connectors/gog.js";
import { slidesWorkingGroupsFromEnv } from "../src/connectors/google-slides.js";
import { selectIpGeolocator } from "../src/connectors/ip-geolocation.js";
import { createAdminBotMessageExecutor } from "../src/connectors/message.js";
import { createAdminBotOpenReviewExecutor } from "../src/connectors/openreview.js";
import { createAdminBotOverleafExecutor } from "../src/connectors/overleaf.js";
import { createActiveChannelReader } from "../src/connectors/slack-active-channels.js";
import {
  adminBotSlackBotToken,
  createAdminBotSlackAdminExecutor,
  listSlackChannelNames,
} from "../src/connectors/slack-admin.js";
import { checkSlackChannels } from "../src/connectors/slack-channel-check.js";
import {
  createSlackConversationReader,
  createSlackReactionReader,
} from "../src/connectors/slack-conversations.js";
import { createExternalSlackUserReader } from "../src/connectors/slack-external-users.js";
import { createPublicChannelInactivityReader } from "../src/connectors/slack-public-channels.js";
import {
  createSlackUserDirectoryReader,
  slackPlaceholderUserIds,
} from "../src/connectors/slack-users.js";
import { createAdminBotSocialExecutor } from "../src/connectors/social.js";
import { adminBotSlackActivityWindowDays } from "../src/contracts/actions.js";
import { createAdminBotCvScanDeps } from "../src/cv-scan.js";
import type { AdminBotActionExecutor } from "../src/kernel/service.js";
import type { LocationSheetSyncConfig } from "../src/workflows/members/location-sheet-sync.js";
import { createAdminBotReimbursementWorkflow } from "../src/workflows/reimbursements/workflow.js";

const execFileAsync = promisify(execFile);

/** The Control UI connects as this device role; scopes are capped per member privilege. */
const CONTROL_UI_DEVICE_ROLE = "operator";
const DEFAULT_SERVICE_PORT = 8765;
const SERVICE_HOST = "127.0.0.1";
const AUDIT_RETENTION_DAYS = 30;

/**
 * Cross-boundary dependencies the launchers resolve, because their module paths differ between a
 * source run and a built run, and because core device-pairing must not be imported by the plugin.
 */
export type AdminBotHostDeps = {
  /** Repo root, used to resolve state, scripts and the openclaw CLI. */
  repoRoot: string;
  /** Hourly inbox processor. */
  runEmailAutomation: () => Promise<unknown>;
  /** Core device-pairing seam, from the plugin SDK bootstrap. */
  devicePairing: {
    approveDevicePairing: (
      requestId: string,
      options: { callerScopes: string[] },
    ) => Promise<{ status: string; reason?: string } | null>;
    ensureDeviceToken: (params: {
      deviceId: string;
      role: string;
      scopes: string[];
      issuer: { kind: "shared-gateway-auth"; generation: string };
      ownerMemberId?: string;
    }) => Promise<{ token: string; scopes: string[] } | null>;
    requestDevicePairing: (params: Record<string, unknown>) => Promise<{
      request: { requestId: string };
    }>;
    resolveSharedGatewayAuthIssuer: () =>
      | { kind: "shared-gateway-auth"; generation: string }
      | undefined;
  };
  /** Mints a Slack Connect invite. Slack lives in another plugin, so the launcher supplies it. */
  inviteToSlackConnect?: (params: { email: string; channelId: string }) => Promise<{ url: string }>;
};

type ProfilePhotoReviewResult = {
  compliant: boolean;
  issues: string[];
  summary: string;
  photoUrl?: string;
  source?: "ai" | "heuristic";
};

/**
 * Listen port. Defaults to 8765 — the port the systemd unit, the Vercel UI and every doc assume —
 * but a second instance (a fresh clone, a smoke test) cannot bind it while the unit is up, so
 * ADMINBOT_PORT overrides. An unparseable or out-of-range value is a typo, not a request for the
 * default, so it fails loudly rather than silently colliding with the live service.
 */
export function resolveServicePort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ADMINBOT_PORT?.trim();
  if (!raw) {
    return DEFAULT_SERVICE_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(
      `ADMINBOT_PORT must be an integer between 0 and 65535, got ${JSON.stringify(raw)}`,
    );
  }
  return port;
}

/** Loads ~/.openclaw/.env if present; a missing file is normal on a fresh box. */
export function loadOpenClawEnv(): void {
  try {
    process.loadEnvFile(path.join(os.homedir(), ".openclaw/.env"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

/**
 * Mints the gateway credential a signed-in member's browser connects with, bound to that browser's
 * own device key. Without this wiring `/auth/device-token` answers 503, the Control UI falls back
 * to the shared gateway secret it deliberately no longer holds, and the member's connect frame
 * reaches the Gateway with no auth at all.
 */
export function createDeviceTokenIssuer(deps: Pick<AdminBotHostDeps, "devicePairing">) {
  return async function issueMemberDeviceToken(params: {
    deviceId: string;
    publicKey: string;
    platform?: string;
    deviceFamily?: string;
    displayName?: string;
    allowedScopes: readonly string[];
    /** AdminBot member id owning this browser's device token, so its chat history stays theirs. */
    memberId?: string;
  }): Promise<DeviceTokenIssuance> {
    // Connect rejects a browser-family device token that carries no shared-auth issuer stamp, and
    // one stamped with a superseded generation. No shared secret means the Gateway stamps nothing
    // either, so there is no token this service could mint that connect would accept.
    const issuer = deps.devicePairing.resolveSharedGatewayAuthIssuer();
    if (!issuer) {
      return {
        ok: false,
        reason: "unsupported",
        message: "gateway has no shared secret to bind a device token to",
      };
    }
    const scopes = [...params.allowedScopes];
    // Already-paired browsers keep their token across logins; this also re-stamps a token left
    // stale by a shared-secret rotation, which is otherwise indistinguishable from unpaired.
    const existing = await deps.devicePairing.ensureDeviceToken({
      deviceId: params.deviceId,
      role: CONTROL_UI_DEVICE_ROLE,
      scopes,
      issuer,
      ...(params.memberId ? { ownerMemberId: params.memberId } : {}),
    });
    if (existing) {
      return { ok: true, token: existing.token, scopes: existing.scopes };
    }
    const pending = await deps.devicePairing.requestDevicePairing({
      deviceId: params.deviceId,
      publicKey: params.publicKey,
      ...(params.displayName ? { displayName: params.displayName } : {}),
      ...(params.platform ? { platform: params.platform } : {}),
      deviceFamily: params.deviceFamily ?? "browser",
      // Must match what the Control UI sends on connect, or the Gateway sees a different device.
      clientId: "openclaw-control-ui",
      clientMode: "webchat",
      role: CONTROL_UI_DEVICE_ROLE,
      roles: [CONTROL_UI_DEVICE_ROLE],
      scopes,
      // The member's own session is the approval; there is no owner prompt to raise.
      silent: true,
      ...(params.memberId ? { ownerMemberId: params.memberId } : {}),
    });
    // `allowedScopes` is the ceiling the service derived from the member's privilege, so passing it
    // as the caller scopes is what keeps a plain member's device read-only.
    const approval = await deps.devicePairing.approveDevicePairing(pending.request.requestId, {
      callerScopes: scopes,
    });
    if (!approval) {
      return { ok: false, reason: "failed", message: "pairing request expired before approval" };
    }
    if (approval.status !== "approved") {
      return { ok: false, reason: "failed", message: `pairing refused: ${approval.reason}` };
    }
    const token = await deps.devicePairing.ensureDeviceToken({
      deviceId: params.deviceId,
      role: CONTROL_UI_DEVICE_ROLE,
      scopes,
      issuer,
      ...(params.memberId ? { ownerMemberId: params.memberId } : {}),
    });
    if (!token) {
      return { ok: false, reason: "failed", message: "device paired but no token could be issued" };
    }
    return { ok: true, token: token.token, scopes: token.scopes };
  };
}

/**
 * Approves a pending pairing the Gateway raised during connect (PAIRING_REQUIRED), on the authority
 * of the member's login session and capped at `allowedScopes`. The replacement token is minted by
 * the Gateway on the next connect, so nothing is stamped here.
 */
export function createDevicePairingApprover(deps: Pick<AdminBotHostDeps, "devicePairing">) {
  return async function approveMemberDevicePairing(params: {
    requestId: string;
    allowedScopes: readonly string[];
  }): Promise<DevicePairingApproval> {
    const approval = await deps.devicePairing.approveDevicePairing(params.requestId, {
      callerScopes: [...params.allowedScopes],
    });
    if (!approval) {
      return { ok: false, reason: "unknown_request" };
    }
    if (approval.status === "forbidden") {
      const overPrivilege =
        approval.reason === "caller-missing-scope" || approval.reason === "caller-scopes-required";
      return {
        ok: false,
        reason: overPrivilege ? "scope_exceeds_privilege" : "failed",
        message: approval.reason,
      };
    }
    return { ok: true };
  };
}

/** Raw `message member info` result for one Slack user, or null if the lookup failed. */
async function fetchSlackMemberInfo(repoRoot: string, userId: string): Promise<unknown> {
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        path.join(repoRoot, "openclaw.mjs"),
        "message",
        "member",
        "info",
        "--channel",
        "slack",
        "--user-id",
        userId,
        "--json",
      ],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const payload = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
    return payload?.user ?? payload?.result?.user ?? payload;
  } catch (error) {
    // One unreachable profile must not abandon the rest of the roster.
    console.warn(
      `slack member info lookup failed for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

function readSlackProfilePhotoUrl(user: unknown): string | undefined {
  const profile = (user as { profile?: Record<string, unknown> } | undefined)?.profile;
  if (!profile) {
    return undefined;
  }
  for (const key of ["image_1024", "image_512", "image_192", "image_72"]) {
    const value = profile[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function extractOpenAiOutputText(payload: unknown): string | undefined {
  const record = payload as { output_text?: unknown; output?: unknown } | undefined;
  if (typeof record?.output_text === "string" && record.output_text.trim()) {
    return record.output_text;
  }
  if (!Array.isArray(record?.output)) {
    return undefined;
  }
  for (const item of record.output) {
    const content = (item as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const part of content) {
      const text = (part as { text?: unknown } | undefined)?.text;
      if (typeof text === "string" && text.trim()) {
        return text;
      }
    }
  }
  return undefined;
}

async function reviewPhotoWithOpenAi(
  imageUrl: string,
): Promise<Omit<ProfilePhotoReviewResult, "photoUrl">> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not set");
  }
  const model = process.env.ADMINBOT_PROFILE_PHOTO_REVIEW_MODEL?.trim() || "gpt-4.1-mini";
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: "Assess this Slack profile photo for these exact rules: big enough headshot; face visible and preferably front-facing; clean background (blurred/single-color or easy to clean via BG remover). Respond as strict JSON schema only.",
            },
            { type: "input_image", image_url: imageUrl },
          ],
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "profile_photo_review",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              compliant: { type: "boolean" },
              issues: { type: "array", items: { type: "string" } },
              summary: { type: "string" },
            },
            required: ["compliant", "issues", "summary"],
          },
        },
      },
      max_output_tokens: 350,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`OpenAI review failed with HTTP ${response.status}`);
  }
  const payload = (await response.json()) as unknown;
  const text = extractOpenAiOutputText(payload);
  if (!text) {
    throw new Error("OpenAI review returned no text");
  }
  const parsed = JSON.parse(text) as {
    compliant?: unknown;
    issues?: unknown;
    summary?: unknown;
  };
  return {
    compliant: parsed.compliant === true,
    issues: Array.isArray(parsed.issues)
      ? parsed.issues.map((entry) => String(entry).trim()).filter(Boolean)
      : [],
    summary: typeof parsed.summary === "string" ? parsed.summary : "",
    source: "ai",
  };
}

function createSlackProfilePhotoReviewer(repoRoot: string) {
  return async function reviewSlackProfilePhoto(params: {
    slackUserId: string;
  }): Promise<ProfilePhotoReviewResult> {
    const user = await fetchSlackMemberInfo(repoRoot, params.slackUserId);
    const photoUrl = readSlackProfilePhotoUrl(user);
    if (!photoUrl) {
      return {
        compliant: false,
        issues: ["missing_photo"],
        summary: "No Slack profile photo found.",
        source: "heuristic",
      };
    }
    try {
      const reviewed = await reviewPhotoWithOpenAi(photoUrl);
      return { ...reviewed, photoUrl };
    } catch (error) {
      return {
        compliant: false,
        issues: ["review_failed"],
        summary: `Automated review failed: ${error instanceof Error ? error.message : String(error)}`,
        photoUrl,
        source: "heuristic",
      };
    }
  };
}

async function polishPhotoWithOpenAi(params: {
  imageUrl: string;
  instructions: string;
}): Promise<{ image_data_url: string; note?: string }> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not set");
  }
  const model = process.env.ADMINBOT_PROFILE_PHOTO_POLISH_MODEL?.trim() || "gpt-image-1";
  const response = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      image: params.imageUrl,
      prompt:
        `Polish this profile photo to satisfy these rules while preserving identity: ${params.instructions}. ` +
        "Keep realistic skin tone and clothing. Frame as chest-up with visible shoulders where possible.",
      size: "1024x1024",
      quality: "high",
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`OpenAI image edit failed with HTTP ${response.status}`);
  }
  const payload = (await response.json()) as {
    data?: Array<{ b64_json?: string; revised_prompt?: string }>;
  };
  const imageBase64 = payload.data?.[0]?.b64_json;
  if (!imageBase64) {
    throw new Error("OpenAI image edit returned no image");
  }
  return {
    image_data_url: `data:image/png;base64,${imageBase64}`,
    note: payload.data?.[0]?.revised_prompt,
  };
}

function createSlackProfilePhotoPolisher(repoRoot: string) {
  return async function polishSlackProfilePhoto(params: {
    slackUserId: string;
    instructions: string;
    iteration: number;
  }): Promise<{ image_data_url: string; note?: string }> {
    const user = await fetchSlackMemberInfo(repoRoot, params.slackUserId);
    const photoUrl = readSlackProfilePhotoUrl(user);
    if (!photoUrl) {
      throw new Error("No Slack profile photo found to polish");
    }
    const polished = await polishPhotoWithOpenAi({
      imageUrl: photoUrl,
      instructions: params.instructions,
    });
    return {
      ...polished,
      note:
        polished.note ??
        `AI polished iteration ${params.iteration}: face visibility, headshot framing, and cleaner background.`,
    };
  };
}

function dataUrlToBuffer(dataUrl: string): { buffer: Buffer; contentType: string } {
  const match = /^data:([^;,]+);base64,(.+)$/u.exec(dataUrl.trim());
  if (!match?.[1] || !match[2]) {
    throw new Error("image_data_url must be a base64 data URL");
  }
  return {
    contentType: match[1].trim(),
    buffer: Buffer.from(match[2], "base64"),
  };
}

function createSlackProfilePhotoUpdateExecutor(): AdminBotActionExecutor {
  return {
    async execute(proposal) {
      if (proposal.type !== "slack.profile_photo_update") {
        return { handled: false };
      }
      const payload = proposal.proposed_payload as {
        target?: unknown;
        image_data_url?: unknown;
      };
      const target = typeof payload?.target === "string" ? payload.target.trim() : "";
      const dataUrl =
        typeof payload?.image_data_url === "string" ? payload.image_data_url.trim() : "";
      if (!target) {
        throw new Error("slack.profile_photo_update payload missing target");
      }
      if (!dataUrl) {
        throw new Error("slack.profile_photo_update payload missing image_data_url");
      }
      const token = process.env.ADMINBOT_SLACK_USER_TOKEN?.trim();
      if (!token) {
        throw new Error("ADMINBOT_SLACK_USER_TOKEN is not configured");
      }
      const { buffer, contentType } = dataUrlToBuffer(dataUrl);
      if (!contentType.startsWith("image/")) {
        throw new Error(`unsupported image content type: ${contentType}`);
      }
      const form = new FormData();
      form.append(
        "image",
        new Blob([new Uint8Array(buffer)], { type: contentType }),
        "profile-photo.png",
      );
      form.append("user", target);
      const response = await fetch("https://slack.com/api/users.setPhoto", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        throw new Error(`Slack users.setPhoto failed with HTTP ${response.status}`);
      }
      const body = (await response.json()) as { ok?: boolean; error?: string };
      if (body.ok !== true) {
        throw new Error(`Slack users.setPhoto error: ${body.error ?? "unknown_error"}`);
      }
      return { handled: true };
    },
  };
}

/**
 * How many Slack member lookups may be in flight at once.
 *
 * Each lookup is its own `openclaw.mjs` subprocess (see fetchSlackMemberInfo), so a roster's worth
 * of them run in a small pool rather than strictly one after another. Done serially, ~90 members
 * took longer than the member-map refresh's caller allows and the nightly pass timed out at five
 * minutes every single run; a handful at a time finishes in well under a minute. Capped so the box
 * is never handed dozens of Node processes at once.
 */
const SLACK_MEMBER_LOOKUP_CONCURRENCY = 8;

/**
 * Run `worker` over `items` with at most `limit` in flight, results in input order.
 *
 * A fixed set of runners share one cursor. `next++` is synchronous -- there is no await between
 * reading and incrementing it -- so no two runners ever take the same index, and the only
 * concurrency is the deliberate one `limit` sets.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const runner = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await worker(items[index]);
    }
  };
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, runner);
  await Promise.all(runners);
  return results;
}

/**
 * Reads each member's location from their Slack profile via the OpenClaw CLI, the same seam the
 * message executor uses. Slack reports `tz` (an IANA zone, whose city is what the map wants) for
 * every active account; a workspace "location" profile field wins when one is configured. A member
 * Slack knows nothing about simply gets no entry, and the map falls back to their roster location.
 */
export function createSlackLocationReader(repoRoot: string) {
  return async function fetchSlackLocations(
    slackUserIds: readonly string[],
  ): Promise<Map<string, string>> {
    const infos = await mapWithConcurrency(
      slackUserIds,
      SLACK_MEMBER_LOOKUP_CONCURRENCY,
      (userId) => fetchSlackMemberInfo(repoRoot, userId),
    );
    const located = new Map<string, string>();
    slackUserIds.forEach((userId, index) => {
      const user = infos[index] as
        | { profile?: { fields?: Record<string, unknown> }; tz?: unknown }
        | undefined;
      const fields = user?.profile?.fields ?? {};
      const fieldLocation = Object.values(fields).find(
        (field: unknown) =>
          typeof (field as { value?: unknown })?.value === "string" &&
          (field as { value: string }).value.trim(),
      ) as { value?: string } | undefined;
      const location = fieldLocation?.value ?? user?.tz;
      if (typeof location === "string" && location.trim()) {
        located.set(userId, location.trim());
      }
    });
    return located;
  };
}

/**
 * Reads each member's IANA timezone (`tz`, e.g. `America/Toronto`) straight from their Slack
 * account -- unlike createSlackLocationReader this never substitutes a workspace "location"
 * profile field, since the profile timezone selector needs the raw zone, not a city name.
 */
export function createSlackTimezoneReader(repoRoot: string) {
  return async function fetchSlackTimezones(
    slackUserIds: readonly string[],
  ): Promise<Map<string, string | null>> {
    const infos = await mapWithConcurrency(
      slackUserIds,
      SLACK_MEMBER_LOOKUP_CONCURRENCY,
      (userId) => fetchSlackMemberInfo(repoRoot, userId),
    );
    const timezones = new Map<string, string | null>();
    slackUserIds.forEach((userId, index) => {
      const user = infos[index] as { tz?: unknown } | undefined;
      // fetchSlackMemberInfo answers `undefined` only when the lookup itself failed. Leaving the
      // key out says "we could not ask"; `null` says Slack answered and had no zone. The caller
      // clears on the second and never on the first.
      if (user === undefined) {
        return;
      }
      timezones.set(userId, typeof user.tz === "string" && user.tz.trim() ? user.tz.trim() : null);
    });
    return timezones;
  };
}

/**
 * Counts how many messages each member sent across the workspace in the activity window.
 *
 * One pass over the channels AdminBot already tracks (the same channel ids the naming sweep works
 * from), reading recent messages per channel and tallying by author. That direction matters: Slack
 * has no "messages by user" endpoint a bot token can call, so the only way to this number is to
 * read channels and count. Doing it once per channel rather than once per member keeps the cost at
 * ~45 calls instead of ~45 x 159.
 *
 * Every member the sweep managed to read for gets a key, including a zero -- that is a real
 * measurement, and the service treats it differently from an absent key. If the whole read fails,
 * no keys come back at all and the service leaves the previous readings alone rather than marking
 * the entire lab inactive on one bad night.
 */
export function createSlackMessageCounter(repoRoot: string) {
  return async function fetchSlackMessageCounts(
    slackUserIds: readonly string[],
    channelIds: readonly string[],
  ): Promise<Map<string, number>> {
    const wanted = new Set(slackUserIds);
    const counts = new Map<string, number>();
    const since = Date.now() - adminBotSlackActivityWindowDays * 86_400_000;
    let readAny = false;
    for (const channelId of channelIds) {
      const messages = await readSlackChannel(repoRoot, channelId);
      if (messages === undefined) {
        continue;
      }
      readAny = true;
      for (const message of messages) {
        const author = typeof message.user === "string" ? message.user : "";
        if (!author || !wanted.has(author)) {
          continue;
        }
        // Slack timestamps are seconds with a microsecond fraction.
        const sentMs = Number.parseFloat(String(message.ts ?? "0")) * 1000;
        if (!Number.isFinite(sentMs) || sentMs < since) {
          continue;
        }
        counts.set(author, (counts.get(author) ?? 0) + 1);
      }
    }
    if (!readAny) {
      return new Map();
    }
    // A member the sweep read for and never saw really did send nothing; that is a zero, not a gap.
    for (const userId of wanted) {
      if (!counts.has(userId)) {
        counts.set(userId, 0);
      }
    }
    return counts;
  };
}

/** Recent messages in one Slack channel, or undefined when the read failed. */
async function readSlackChannel(
  repoRoot: string,
  channelId: string,
): Promise<Array<Record<string, unknown>> | undefined> {
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        path.join(repoRoot, "openclaw.mjs"),
        "message",
        "read",
        "--channel",
        "slack",
        "--target",
        channelId,
        "--limit",
        String(SLACK_HISTORY_LIMIT),
        "--json",
      ],
      { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
    );
    const payload = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
    const messages = payload?.messages ?? payload?.result?.messages ?? payload?.result ?? [];
    return Array.isArray(messages) ? (messages as Array<Record<string, unknown>>) : [];
  } catch (error) {
    // One unreadable channel must not abandon the rest of the workspace.
    console.warn(
      `slack history read failed for ${channelId}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

// Deep enough to cover a busy week in an active channel without paging. A channel that outruns it
// undercounts rather than failing, which is the safer direction for a badge.
const SLACK_HISTORY_LIMIT = 400;

/**
 * Resolves Slack user ids for members the roster has never linked to Slack, by email against the
 * workspace directory. The read-only helper resolves SecretRefs through the launcher seam;
 * members never need to enter a Slack id.
 * One directory listing covers the whole workspace, so this never scales with roster size the way
 * a per-member CLI call would.
 */
export function createSlackDirectoryEmailResolver(repoRoot: string) {
  return async function resolveSlackUserIdsByEmail(
    emails: readonly string[],
  ): Promise<Map<string, string>> {
    const wanted = new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean));
    const resolved = new Map<string, string>();
    if (wanted.size === 0) {
      return resolved;
    }
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          "--import",
          "tsx",
          path.join(repoRoot, "scripts/adminbot-slack-email-lookup.ts"),
          JSON.stringify([...wanted]),
        ],
        { cwd: repoRoot, timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 },
      );
      const entries = JSON.parse(stdout.trim().split("\n").at(-1) ?? "[]") as Array<{
        id?: string;
        raw?: { profile?: { email?: string } };
      }>;
      for (const entry of entries) {
        const email = entry.raw?.profile?.email?.trim().toLowerCase();
        if (!email || !wanted.has(email)) {
          continue;
        }
        // Directory entries prefix the channel-native id (e.g. "user:U0123456789") to keep it
        // distinct from other channels' ids; the roster wants the bare Slack user id.
        const bareId = entry.id?.replace(/^user:/, "").trim();
        if (bareId) {
          resolved.set(email, bareId);
        }
      }
    } catch {
      // Do not print child stderr or config details: credential resolution errors can be sensitive.
      throw new Error(
        "Slack directory lookup failed; check the configured account and users:read.email permission",
      );
    }
    return resolved;
  };
}

// Private/loopback/link-local ranges (including Tailscale's 100.64.0.0/10 CGNAT block) never
// resolve to a meaningful public location, and sending them to a public geolocation API would
// either fail or return the API provider's own location -- worse than leaving the field alone.
const NON_ROUTABLE_IP_PATTERNS: readonly RegExp[] = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^::1$/,
  /^f[cd][0-9a-f]{2}:/i,
  /^fe80:/i,
];

export function isNonRoutableIp(ip: string): boolean {
  return NON_ROUTABLE_IP_PATTERNS.some((pattern) => pattern.test(ip));
}

/**
 * Geolocates a login's source IP to a human-readable "City, Region, Country" string via ipapi.co
 * (free tier, no API key). Returns undefined for anything that should not overwrite the member's
 * existing location -- a private/loopback address, a network error, or a provider-side failure --
 * so a flaky lookup can never blank out a value that was previously set.
 */
export function createIpLocationResolver() {
  return async function geolocateIp(ip: string): Promise<string | undefined> {
    if (isNonRoutableIp(ip)) {
      return undefined;
    }
    try {
      const res = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) {
        return undefined;
      }
      const data = (await res.json()) as {
        error?: boolean;
        city?: string;
        region?: string;
        country_name?: string;
      };
      if (data.error) {
        return undefined;
      }
      const parts = [data.city, data.region, data.country_name]
        .map((part) => part?.trim())
        .filter((part): part is string => Boolean(part));
      return parts.length > 0 ? parts.join(", ") : undefined;
    } catch (error) {
      console.warn(
        `ip geolocation lookup failed for ${ip}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  };
}

/**
 * The CV digest's destination, or nothing when none is configured.
 *
 * Fails closed rather than defaulting to a document id: publishing a roster's career history into
 * whichever doc happened to be hardcoded is worse than the job being unavailable, and the route
 * already answers 503 with the variable name when this is absent.
 */
function createCvDigestPublisher(): AdminBotCvDigestPublisher | undefined {
  const documentId = process.env.ADMINBOT_CV_DIGEST_DOC_ID?.trim();
  if (!documentId) {
    return undefined;
  }
  const tab = process.env.ADMINBOT_CV_DIGEST_DOC_TAB?.trim();
  return {
    documentUrl: `https://docs.google.com/document/d/${documentId}/edit`,
    publish: (markdown) => writeGogDocMarkdown(documentId, markdown, tab ? { tab } : {}),
  };
}

/**
 * The private location-history sheet, or undefined when not configured.
 *
 * ADMINBOT_LOCATION_SHEET_ID names the spreadsheet and ADMINBOT_LOCATION_SHEET_TAB its tab.
 * ADMINBOT_LOCATION_SHEET_ALLOWED_EMAILS lists every account allowed any access to the file; the
 * sync refuses to write while anyone else can open it. ADMINBOT_LOCATION_SHEET_GOG_ACCOUNT picks
 * the Google account gog writes as (it must be on the allowlist), defaulting to GOG_ACCOUNT.
 * All three of id, tab and allowlist are required: a partial configuration is no job at all.
 */
function locationSheetSyncFromEnv(env: NodeJS.ProcessEnv): LocationSheetSyncConfig | undefined {
  const spreadsheetId = env.ADMINBOT_LOCATION_SHEET_ID?.trim();
  const tab = env.ADMINBOT_LOCATION_SHEET_TAB?.trim();
  const allowedEmails = (env.ADMINBOT_LOCATION_SHEET_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  if (!spreadsheetId || !tab || allowedEmails.length === 0) {
    return undefined;
  }
  const account = env.ADMINBOT_LOCATION_SHEET_GOG_ACCOUNT?.trim();
  const gogEnv = account ? { ...env, GOG_ACCOUNT: account } : env;
  // A tab title can hold spaces and parentheses, so it is always quoted in the A1 range.
  const range = `'${tab.replaceAll("'", "''")}'!A:I`;
  return {
    allowedEmails,
    io: {
      readRows: () => readGogSheetRows(spreadsheetId, { env: gogEnv, range }),
      appendRows: (rows) => appendGogSheetRows(spreadsheetId, rows, { env: gogEnv, range }),
      readPermissions: () => readGogDrivePermissions(spreadsheetId, { env: gogEnv }),
    },
  };
}

/** Builds the AdminBot service with every executor wired. */
export function createAdminBotHost(deps: AdminBotHostDeps) {
  const { repoRoot } = deps;
  const profilePhotoUpdateExecutor = createSlackProfilePhotoUpdateExecutor();
  const cvDigestPublisher = createCvDigestPublisher();
  const locationSheetSync = locationSheetSyncFromEnv(process.env);
  // The working-groups slide (docs/operations/slides-working-groups.md). Absent unless a deck is
  // named; ADMINBOT_SLIDES_WRITE=1 is the separate switch that lets approved plans reach it.
  const slidesWorkingGroups = slidesWorkingGroupsFromEnv(process.env);
  return createAdminBotMockService({
    databasePath: path.join(repoRoot, "state/adminbot.sqlite"),
    // Every new DCS username is checked live against apps0's /etc/passwd before it is written to
    // the roster sheet. Wired here rather than defaulted in the server so no test run can SSH to
    // the department by omission. ADMINBOT_DCS_PASSWD_HOST overrides the host.
    dcsDepartmentUsernames: createApps0PasswdReader(
      process.env.ADMINBOT_DCS_PASSWD_HOST ? { host: process.env.ADMINBOT_DCS_PASSWD_HOST } : {},
    ),
    auditRetentionDays: AUDIT_RETENTION_DAYS,
    executor: createCompositeAdminBotExecutor([
      createAdminBotOverleafExecutor(),
      createAdminBotSocialExecutor(),
      createAdminBotSlackAdminExecutor(),
      createAdminBotMessageExecutor({
        command: process.execPath,
        commandArgsPrefix: [path.join(repoRoot, "openclaw.mjs")],
      }),
      profilePhotoUpdateExecutor,
      createGogAdminBotExecutor(),
      // Reviewing-cycle reminders post through OpenReview's own message invitations.
      // ADMINBOT_OPENREVIEW_SEND is the deploy-time kill switch: without it every approved
      // reminder is composed and validated but not delivered.
      createAdminBotOpenReviewExecutor({
        scriptPath: path.join(repoRoot, "scripts/adminbot-openreview.py"),
        send: process.env.ADMINBOT_OPENREVIEW_SEND === "1",
      }),
      ...(slidesWorkingGroups ? [slidesWorkingGroups.executor] : []),
    ]),
    ...(slidesWorkingGroups ? { slidesWorkingGroups: slidesWorkingGroups.source } : {}),
    // Lets a LinkedIn draft use the Drive copy the paper already names instead of demanding the
    // author upload the same PDF again. Same gog binary, same account, as every other Google read.
    readDrivePdfBase64: (fileId: string) => readDriveFileBase64(fileId),
    // Turns a pasted Drive link into something checkable: the evidence pass asks whether the file
    // is really there rather than trusting that a URL of the right shape means a real artifact.
    // A metadata read, so nothing is downloaded and no copy of a paper lands on disk.
    driveProbe: createGogDriveProbe(),
    // The 1:1 folder check's reads: each member's folder name and sharing. Nothing acts on them
    // until the lab switches the check on in its settings.
    oneOnOneFolderReader: createGogOneOnOneFolderReader(),
    ...(deps.inviteToSlackConnect ? { inviteToSlackConnect: deps.inviteToSlackConnect } : {}),
    sensitiveInfoPath: path.join(os.homedir(), ".openclaw/adminbot-sensitive-information.md"),
    emailAutomationRunner: deps.runEmailAutomation,
    reimbursementWorkflow: createAdminBotReimbursementWorkflow({
      formScriptPath: path.join(repoRoot, "scripts/adminbot-reimbursement-from-email.py"),
      mpiScriptPath: path.join(repoRoot, "scripts/adminbot_mpi_reimbursement.py"),
    }),
    cvScanDeps: createAdminBotCvScanDeps({
      // Four at a time cuts a full read of the roster to roughly a quarter of the one-by-one time,
      // while leaving the shared local model room for everyone else's requests.
      concurrency: 4,
      extractScriptPath: path.join(repoRoot, "scripts/adminbot-cv-extract.py"),
    }),
    ...(cvDigestPublisher ? { cvDigestPublisher } : {}),
    ...(locationSheetSync ? { locationSheetSync } : {}),
    notificationDraftScriptPath: path.join(
      repoRoot,
      "scripts/openreview-notifications/adminbot_bridge.py",
    ),
    openReviewScriptPath: path.join(repoRoot, "scripts/adminbot-openreview.py"),
    // The paper OpenReview sync. The sync cron posts the snapshot it finds at the results cron's
    // path; this path is read only when a caller (the UI, a manual run) posts none.
    openReviewResultsPath:
      process.env.ADMINBOT_OPENREVIEW_RESULTS_JSON ||
      path.join(repoRoot, "state/openreview-author-results.json"),
    fetchSlackLocations: createSlackLocationReader(repoRoot),
    fetchSlackTimezones: createSlackTimezoneReader(repoRoot),
    fetchSlackMessageCounts: createSlackMessageCounter(repoRoot),
    resolveSlackUserIdsByEmail: createSlackDirectoryEmailResolver(repoRoot),
    // Reads the workspace's public channel names for the project form's "already exists" check.
    // Built here rather than in api/server.ts for the same reason the readers above are: reaching
    // Slack is a composition-layer concern, and the token lives in this process's environment.
    // The token is read per call, so a deployment that adds SLACK_BOT_TOKEN later starts working
    // without a restart -- and one without it fails the call, which the route turns into a 503
    // the form can explain rather than a silent pass.
    // The RA List (Settings > applicant sheet) and its comments, for the onboarding and
    // offboarding requests an admin then approves. Off until Settings turns it on.
    raListGoogle: createGogRaListGoogle(),
    readCalendarMembership: createGogCalendarMembershipReader(),
    readCalendarAccess: createGogCalendarAccessReader(),
    readCheckinCalendar: createGogCheckinCalendarReader(),
    readActiveChannels: createActiveChannelReader(),
    readPublicChannels: createPublicChannelInactivityReader(),
    readSlackDirectory: createSlackUserDirectoryReader(),
    readExternalSlackUsers: createExternalSlackUserReader(),
    readMailThreads: createGogMailThreadReader(),
    readSlackConversation: createSlackConversationReader({
      token: () => adminBotSlackBotToken(process.env),
    }),
    readSlackReactions: createSlackReactionReader({
      token: () => adminBotSlackBotToken(process.env),
    }),
    slackPlaceholderUserIds: slackPlaceholderUserIds(),
    fetchSlackChannelNames: () =>
      listSlackChannelNames(
        adminBotSlackBotToken(process.env),
        globalThis.fetch as Parameters<typeof listSlackChannelNames>[1],
      ),
    checkSlackChannels: (names) => checkSlackChannels(adminBotSlackBotToken(process.env), names),
    reviewSlackProfilePhoto: createSlackProfilePhotoReviewer(repoRoot),
    polishSlackProfilePhoto: createSlackProfilePhotoPolisher(repoRoot),
    // No `geolocateIp` here on purpose. PR #17 replaced the city-level ipapi.co lookup below with
    // the provider api/server.ts selects itself (ADMINBOT_GEOIP_MMDB_PATH, then IPINFO_TOKEN).
    // The old resolver wrote "City, Region, Country" straight into the member's `location` field —
    // the self-reported one — which the new contract explicitly forbids inferred data from
    // touching. createIpLocationResolver is now unwired; it and its tests can go once nothing
    // else wants a city-level lookup.
    slackChannelNamingSweepIntervalMs: 60 * 60 * 1000,
    meetupSweepIntervalMs: 60 * 60 * 1000,
    // Due retries of failed Slack and email sends; the backoff itself is 2, 10 and 30 minutes.
    deliveryRetryIntervalMs: 60 * 1000,
    // Under the views' one-minute freshness, so a viewer is always handed a kept view.
    sheetViewWarmIntervalMs: 50 * 1000,
    cvSweepCheckIntervalMs: 60 * 60 * 1000,
    // Every five minutes, so a moved meeting or a new Zoom room reaches its link and invite well
    // before the next start. A pass is one calendar read; an invite already current writes nothing.
    checkinCalendarIntervalMs: 5 * 60 * 1000,
    locationSheetSyncIntervalMs: 60 * 60 * 1000,
    deviceTokenIssuer: createDeviceTokenIssuer(deps),
    devicePairingApprover: createDevicePairingApprover(deps),
  });
}

/** Builds the service, starts listening, and keeps the process alive when launched detached. */
export async function startAdminBotHost(deps: AdminBotHostDeps): Promise<void> {
  loadOpenClawEnv();
  console.log(`AdminBot NVIDIA NIM configured: ${process.env.NVIDIA_API_KEY ? "yes" : "no"}`);
  // Said once here rather than per sign-in: with no provider configured, sign-ins are simply not
  // located, and the only place anyone would notice is a member map with no login-placed pins.
  console.log(
    `AdminBot IP geolocation: ${
      selectIpGeolocator({
        mmdbPath: process.env.ADMINBOT_GEOIP_MMDB_PATH,
        ipinfoToken: process.env.IPINFO_TOKEN,
      }).summary
    }`,
  );
  const port = resolveServicePort();
  const service = createAdminBotHost(deps);
  await service.listen(port, SERVICE_HOST);
  console.log(
    `AdminBot service with live gog/social/overleaf/message/openreview execution running on http://${SERVICE_HOST}:${port}`,
  );
  // Keep the service alive even when launched detached without an interactive stdin.
  setInterval(() => {}, 2 ** 31 - 1);
}
