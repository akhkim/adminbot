import type { IncomingMessage, ServerResponse } from "node:http";
import { maintenancePhase } from "../contracts/maintenance.js";
import type { AdminBotRouteContext } from "./routes/context.js";

/** Called only for an authenticated member outside view-as, including the separate session route. */
export function attachCliAnnouncement(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AdminBotRouteContext,
) {
  if (!req.headers["user-agent"]?.startsWith("adminbot-cli/")) return;
  const notice = ctx.store.getSettings()?.maintenance_notice;
  const phase = notice && maintenancePhase(notice, Date.now());
  if (notice && phase) {
    const value = { phase, message: notice.message, show_at: notice.show_at };
    res.setHeader(
      "X-AdminBot-Announcement",
      Buffer.from(JSON.stringify(value)).toString("base64url"),
    );
  }
}
