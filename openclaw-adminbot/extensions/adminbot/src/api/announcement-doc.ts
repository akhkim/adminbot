import { randomUUID } from "node:crypto";
import { fingerprint, syncConferenceDrive } from "../connectors/conference-drive.js";
import type { AdminBotRouteContext } from "./routes/context.js";
import { principalActor, adminSessionOnly } from "./routes/guards.js";
import { readJsonOrEmpty, readRecord, sendJson, sendServiceResult } from "./server.http.js";

export type AnnouncementPaper = {
  id: string;
  title: string;
  summary: string;
  authors: string[];
  editors: string[];
  missing: string[];
};
export type AnnouncementPlan = { venue: string; papers: AnnouncementPaper[] };
export function planAnnouncement(
  venue: string,
  papers: { id: string; title: string; summary: string }[],
  store: Pick<AdminBotRouteContext["store"], "getPaper" | "getLabMember">,
): AnnouncementPlan {
  return {
    venue,
    papers: papers
      .map(({ id, title, summary }) => {
        const paper = store.getPaper(id);
        const authors = paper?.authors ?? [];
        const editors: string[] = [];
        const missing: string[] = [];
        if (!authors.length) missing.push("Author list");
        for (const name of authors.slice(0, 2)) {
          const matches = paper?.author_links?.filter((link) => link.name === name) ?? [];
          const link =
            matches.length === 1 && authors.indexOf(name) === authors.lastIndexOf(name)
              ? matches[0]
              : undefined;
          const member = link?.member_id ? store.getLabMember(link.member_id) : undefined;
          const email = (
            link?.member_id
              ? member?.calendar_email?.trim() || member?.email || member?.correspondence_email
              : link?.email
          )
            ?.trim()
            .toLowerCase();
          if (
            !name.trim() ||
            !email ||
            !/^[^\s,;<>@/]+@[^\s,;<>@/]+\.[a-z]{2,}$/i.test(email) ||
            editors.includes(email)
          ) {
            missing.push(name || "Author name");
          } else {
            editors.push(email);
          }
        }
        return {
          id,
          title,
          summary,
          authors: authors.map((name) => (name.includes("@") ? "Confirm name" : name)),
          editors,
          missing,
        };
      })
      .toSorted((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)),
  };
}

// A manually curated Doc is link-only. Never adopt its contents or change its readers.
export function pinnedDocument(venue: string, raw: string | undefined): string | undefined {
  if (!raw) return;
  const docs: unknown = JSON.parse(raw);
  if (!docs || typeof docs !== "object" || Array.isArray(docs))
    throw new Error("Invalid document map");
  const key = venue.trim().toLowerCase();
  const entries = Object.entries(docs).filter(([name]) => name.trim().toLowerCase() === key);
  if (!entries.length) return;
  const id: unknown = entries[0]?.[1];
  if (entries.length !== 1 || typeof id !== "string" || !/^[a-zA-Z0-9_-]{15,}$/.test(id))
    throw new Error("Invalid document ID");
  return "https://docs.google.com/document/d/" + id + "/edit";
}

const running = new Set<string>();
export const announcementDoc = adminSessionOnly(async ({ req, res, principal, ctx }) => {
  if (principal.kind !== "member" || principal.impersonator || principal.apiToken) {
    sendJson(res, 403, { error: { message: "Use your own admin session." } });
    return;
  }
  const body = readRecord(await readJsonOrEmpty(req));
  const venue = typeof body.venue === "string" ? body.venue.trim() : "";
  if (!venue) {
    sendJson(res, 400, { error: { message: "Choose a conference." } });
    return;
  }
  const result = ctx.service.collectPaperOutreach({ venue, config: ctx.outreachConfig });
  if (!result.ok) {
    sendServiceResult(res, result);
    return;
  }
  const data = result.payload;
  if (!data.venue || !data.papers.length) {
    sendJson(res, 409, { error: { message: "No accepted papers for this conference." } });
    return;
  }
  const plan = planAnnouncement(data.venue, data.papers, ctx.store);
  let pinned: string | undefined;
  try {
    pinned = pinnedDocument(plan.venue, process.env.ADMINBOT_ANNOUNCEMENT_DOCS);
  } catch {
    sendJson(res, 503, {
      error: { message: "Check the existing conference document configuration." },
    });
    return;
  }
  if (pinned) {
    if (body.create === true) {
      sendJson(res, 409, { error: { message: "This conference already has a document." } });
      return;
    }
    sendJson(res, 200, { ...plan, url: pinned, revision: "", configured: true });
    return;
  }
  const revision = fingerprint([plan, process.env.ADMINBOT_ANNOUNCEMENT_FOLDER_ID]);
  const configured = Boolean(
    process.env.ADMINBOT_ANNOUNCEMENT_FOLDER_ID && process.env.ADMINBOT_ANNOUNCEMENT_OAUTH_FILE,
  );
  const preview = { ...plan, revision, configured };
  if (body.create !== true) {
    sendJson(res, 200, preview);
    return;
  }
  if (
    body.revision !== revision ||
    plan.papers.some((p) => p.missing.length) ||
    running.has(plan.venue)
  ) {
    sendJson(res, 409, {
      error: { message: "Refresh the preview and check the first two authors before creating." },
    });
    return;
  }
  if (!configured) {
    sendJson(res, 503, {
      error: { message: "Configure the announcement folder and Google account first." },
    });
    return;
  }
  running.add(plan.venue);
  let completed = false;
  try {
    const url = await syncConferenceDrive(plan);
    completed = true;
    sendJson(res, 200, { ...preview, url });
  } catch {
    sendJson(res, 502, {
      error: {
        message:
          "Could not verify the document and permissions. Check the restricted Drive folder and existing author access before retrying.",
      },
    });
  } finally {
    running.delete(plan.venue);
    ctx.store.recordAudit({
      id: "aud_" + randomUUID(),
      timestamp: new Date().toISOString(),
      type: completed ? "announcement_doc.ready" : "announcement_doc.failed",
      actor: principalActor(principal),
      details: { venue: plan.venue, paper_count: plan.papers.length },
    });
  }
});
