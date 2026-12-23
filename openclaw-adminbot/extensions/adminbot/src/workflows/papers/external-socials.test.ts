import { describe, it, expect } from "vitest";
import { externalKey, fillNewExternalProfiles } from "./external-socials.js";
import { publicProfiles } from "./public-profiles.js";

describe("external credits", () => {
  const original = { name: "Ada Example", email: "ada@example.test" };
  const lookup = (key: string) => (key === externalKey(original) ? [{ twitter: "example" }] : []);
  it("never guesses from one identifier or lends a member a second profile", () => {
    const rows = [
      { name: "Ada Example" },
      { ...original, name: "Ada Other" },
      { ...original, email: "other@example.test" },
      { ...original, member_id: "ada" },
    ];
    expect(fillNewExternalProfiles(rows, [], lookup)).toEqual(rows);
  });
  it("keeps explicit edits including clearing X and preserves other platform links", () => {
    expect(
      fillNewExternalProfiles([{ ...original, twitter: "edited" }], [], lookup)[0]?.twitter,
    ).toBe("edited");
    const prior = { ...original, twitter: "example", github_url: "https://github.com/ada" };
    expect(fillNewExternalProfiles([original], [prior], lookup)).toEqual([
      { ...original, github_url: prior.github_url },
    ]);
  });
  it("rejects post URLs, unrelated hosts and tracking parameters", () => {
    expect(
      publicProfiles({
        twitter: "https://x.com/home",
        github_url: "https://github.com/user/repo",
        linkedin_url: "https://www.linkedin.com.example.test/in/user",
        bluesky_url: "https://bsky.app/profile/abc.test?q=x",
      }),
    ).toEqual({});
    expect(
      publicProfiles({ twitter: "@a_b", bluesky_url: "https://bsky.app/profile/ada.test/" }),
    ).toEqual({ twitter: "a_b", bluesky_url: "https://bsky.app/profile/ada.test" });
  });
});
