// Delivery records for outbound Slack and email sends (kernel/deliveries.ts): the list, one
// record, and a provider check. Maintainers only. Retries need no route: the server runs them on
// its own timer (api/server.ts, deliveryRetryIntervalMs).
import type {
  AdminBotDeliveryChannel,
  AdminBotDeliveryFilter,
  AdminBotDeliveryStatus,
} from "../../contracts/deliveries.js";
import { createDeliveryVerifier } from "../../kernel/deliveries.js";
import { sendJson, sendServiceResult } from "../server.http.js";
import { requireMaintainer } from "./guards.js";
import { limitParam } from "./query-params.js";
import { get, post, type Route } from "./router.js";

const CHANNELS: ReadonlySet<string> = new Set<AdminBotDeliveryChannel>(["slack", "email"]);
const STATUSES: ReadonlySet<string> = new Set<AdminBotDeliveryStatus>([
  "sending",
  "delivered",
  "retrying",
  "failed",
  "gave_up",
]);

function readFilter(url: URL): AdminBotDeliveryFilter | string {
  const params = url.searchParams;
  const filter: AdminBotDeliveryFilter = {};
  const memberId = params.get("member_id")?.trim();
  if (memberId) {
    filter.member_id = memberId;
  }
  const channel = params.get("channel")?.trim();
  if (channel) {
    if (!CHANNELS.has(channel)) {
      return "channel must be slack or email";
    }
    filter.channel = channel as AdminBotDeliveryChannel;
  }
  const status = params.get("status")?.trim();
  if (status) {
    if (!STATUSES.has(status)) {
      return `status must be one of ${[...STATUSES].join(", ")}`;
    }
    filter.status = status as AdminBotDeliveryStatus;
  }
  const since = params.get("since")?.trim();
  if (since) {
    if (Number.isNaN(Date.parse(since))) {
      return "since must be a date such as 2026-12-16";
    }
    filter.since = new Date(since).toISOString();
  }
  const limit = limitParam(url);
  if (limit) {
    filter.limit = limit;
  }
  return filter;
}

export const deliveriesRoutes: readonly Route[] = [
  // Newest first. One indexed read of the deliveries table; no provider call.
  get("/deliveries", ({ res, url, ctx, principal }) => {
    if (!requireMaintainer(res, principal)) {
      return;
    }
    const filter = readFilter(url);
    if (typeof filter === "string") {
      sendJson(res, 400, { error: { message: filter } });
      return;
    }
    sendJson(res, 200, { deliveries: ctx.service.listDeliveries(filter) });
  }),
  get(/^\/deliveries\/([^/]+)$/u, ({ res, ctx, params, principal }) => {
    if (!requireMaintainer(res, principal)) {
      return;
    }
    const record = ctx.service.getDelivery(decodeURIComponent(params[1] ?? ""));
    if (!record) {
      sendJson(res, 404, { error: { message: "no delivery record for that action" } });
      return;
    }
    sendJson(res, 200, record);
  }),
  // Read-only towards the provider: looks for the message and records what it found.
  post(/^\/deliveries\/([^/]+)\/verify$/u, async ({ res, ctx, params, principal }) => {
    if (!requireMaintainer(res, principal)) {
      return;
    }
    sendServiceResult(
      res,
      await ctx.service.verifyDelivery(
        decodeURIComponent(params[1] ?? ""),
        createDeliveryVerifier(ctx),
      ),
    );
  }),
];
