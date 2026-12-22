import type { AdminBotExternalAuthorInput, AdminBotPaperAuthorLink } from "../contracts/actions.js";
import type { AdminBotMemberPrincipal } from "../workflows/identity/auth.js";
import { isEmailLike } from "../workflows/papers/author-links.js";
import { profileFields, publicProfiles } from "../workflows/papers/external-socials.js";
import { isPrivileged } from "./routes/guards.js";
import type { RouteRequest } from "./routes/router.js";
import { readJson, sendJson, sendServiceResult } from "./server.http.js";

// Load after the request body. A CLI user should not need to round-trip the
// complete byline to add a single external collaborator.
export async function handleExternalAuthor({
  req,
  res,
  ctx,
  params,
  principal,
}: RouteRequest<AdminBotMemberPrincipal>): Promise<void> {
  const input = (await readJson(req)) as AdminBotExternalAuthorInput;
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (
    !name ||
    name.includes("@") ||
    !isEmailLike(email) ||
    name.length > 200 ||
    email.length > 254
  ) {
    sendJson(res, 400, {
      error: { message: "Provide the printed author name and a valid email." },
    });
    return;
  }
  const profiles = publicProfiles(input);
  if (
    profileFields.some(
      (k) => input[k] !== undefined && (typeof input[k] !== "string" || !profiles[k]),
    )
  ) {
    sendJson(res, 400, { error: { message: "Provide valid public social profiles." } });
    return;
  }
  const id = decodeURIComponent(params[1] ?? "");
  const result = ctx.service.getPaper(id);
  if (!result.ok) {
    sendServiceResult(res, result);
    return;
  }
  const paper = result.payload;
  const links: AdminBotPaperAuthorLink[] = paper.author_links?.length
    ? paper.author_links
    : paper.authors.map((n) => ({ name: n }));
  const roster = ctx.service.listLabMembers();
  if (!roster.ok) {
    sendServiceResult(res, roster);
    return;
  }
  if (roster.payload.members.some((m) => m.email?.trim().toLowerCase() === email)) {
    sendJson(res, 409, { error: { message: "Use the member picker for a lab account." } });
    return;
  }
  const existing = links.findIndex((l) => l.email?.trim().toLowerCase() === email);
  const author_links = [...links];
  if (existing === -1) {
    const matches = links.filter((l) => l.name.trim().toLowerCase() === name.toLowerCase());
    if (matches.length) {
      sendJson(res, 409, {
        error: {
          message: "That name is already listed. Check the existing author before adding another.",
        },
      });
      return;
    }
    author_links.push({ name, email, ...profiles });
  } else {
    const prior = links[existing];
    if (prior.name.trim().toLowerCase() !== name.toLowerCase()) {
      sendJson(res, 409, {
        error: { message: "This address already has another byline. Check the paper first." },
      });
      return;
    }
    author_links[existing] = { ...prior, ...profiles };
  }
  const actor = principal.member.id;
  sendServiceResult(
    res,
    isPrivileged(principal)
      ? ctx.service.upsertPaper({ ...paper, author_links }, { source: "admin", actor })
      : ctx.service.upsertOwnPaper(actor, { id, author_links }),
  );
}
