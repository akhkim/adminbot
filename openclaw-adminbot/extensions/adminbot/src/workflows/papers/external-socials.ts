import { createHash } from "node:crypto";
import { adminBotNormalizeXHandle, type AdminBotPaperAuthorLink } from "../../contracts/actions.js";

export const profileFields = ["twitter", "linkedin_url", "github_url", "bluesky_url"] as const;
export type PublicProfiles = Pick<AdminBotPaperAuthorLink, (typeof profileFields)[number]>;

const urls = {
  linkedin_url: /^https:\/\/(?:www\.)?linkedin\.com\/in\/[\w-]+\/?$/iu,
  github_url: /^https:\/\/github\.com\/[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/?$/iu,
  bluesky_url: /^https:\/\/bsky\.app\/profile\/[a-z\d-]+(?:\.[a-z\d-]+)+\/?$/iu,
};

export function publicProfiles(link: PublicProfiles): PublicProfiles {
  const result: PublicProfiles = {};
  const x = adminBotNormalizeXHandle(link.twitter);
  if (
    x &&
    !/^(?:home|intent|search|settings|explore|login|messages|share|i|notifications|compose|hashtag)$/iu.test(
      x,
    )
  ) {
    result.twitter = x;
  }
  for (const key of ["linkedin_url", "github_url", "bluesky_url"] as const) {
    const value = link[key];
    if (typeof value === "string" && value.length <= 250 && urls[key].test(value.trim())) {
      result[key] = value.trim().replace(/\/$/u, "");
    }
  }
  return result;
}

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
