import { createHash } from "node:crypto";
import type { AdminBotPaperAuthorLink } from "../../contracts/actions.js";
import { profileFields, publicProfiles, type PublicProfiles } from "./public-profiles.js";

// Neither a printed name nor a shared inbox identifies a person by itself. Keep
// identity keys server-side and avoid making a second address book of raw emails.
export function externalKey(link: AdminBotPaperAuthorLink): string | undefined {
  if (!link || typeof link.name !== "string" || typeof link.email !== "string") {
    return undefined;
  }
  if (link.member_id || !link.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(link.email.trim())) {
    return;
  }
  const name = link.name
    .normalize("NFC")
    .trim()
    .replace(/[*†‡]+$/u, "")
    .trim()
    .toLowerCase();
  if (!name || name.includes("@")) {
    return;
  }
  return createHash("sha256")
    .update(JSON.stringify([name, link.email.trim().toLowerCase()]))
    .digest("hex");
}

export function fillNewExternalProfiles(
  links: AdminBotPaperAuthorLink[],
  prior: readonly AdminBotPaperAuthorLink[] | undefined,
  lookup: (key: string) => PublicProfiles[],
) {
  const existing = new Map((prior ?? []).map((row) => [externalKey(row), row]));
  return links.map((link) => {
    const key = externalKey(link);
    if (!key) {
      return link;
    }
    const previous = existing.get(key);
    if (previous) {
      // The current picker only edits X. Preserve other networks on an X-only edit.
      const { twitter: _twitter, ...others } = publicProfiles(previous);
      return { ...others, ...link };
    }
    const choices = lookup(key);
    const result = { ...link };
    for (const field of profileFields) {
      if (result[field]) {
        continue;
      }
      const values = new Map<string, string>();
      for (const choice of choices) {
        const value = choice[field];
        if (value) {
          values.set(value.toLowerCase(), value);
        }
      }
      if (values.size === 1) {
        result[field] = values.values().next().value;
      }
    }
    return result;
  });
}
