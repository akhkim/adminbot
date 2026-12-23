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
