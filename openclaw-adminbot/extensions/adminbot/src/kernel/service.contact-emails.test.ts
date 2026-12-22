import { expect, it } from "vitest";
import { redactConfidentialMemberFields } from "../contracts/actions.js";
import { adminBotSlackInviteEmail } from "../contracts/member-outreach-email.js";
import { AdminBotService } from "./service.js";

it("stores private contact addresses separately and restores the Slack fallback on clear", () => {
  const service = new AdminBotService();
  const primary = { email: "login@lab.test", correspondence_email: "mail@lab.test" };
  expect(
    service.upsertLabMember({
      id: "pat",
      name: "Pat Example",
      privilege_level: "member",
      ...primary,
    }).ok,
  ).toBe(true);
  const contacts = {
    safe_eu_forwarding_address: "inbox@example.org",
    slack_email: "chat@lab.test",
    safe_eu_email: "pat@SAFE.EU",
  };
  expect(service.updateOwnProfile("pat", { ...contacts, slack_email: " chat@lab.test " }).ok).toBe(
    true,
  );
  const stored = service.listLabMembers();
  if (!stored.ok) throw new Error(stored.error.message);
  const member = stored.payload.members[0]!;
  expect(member).toMatchObject({ ...primary, ...contacts });
  expect(adminBotSlackInviteEmail(member)).toBe(contacts.slack_email);
  const visible = redactConfidentialMemberFields(member, { isAdmin: false, memberId: "other" });
  for (const key of Object.keys(contacts)) expect(visible).not.toHaveProperty(key);
  expect(
    service.updateOwnProfile("pat", {
      slack_email: "",
      safe_eu_email: "",
      safe_eu_forwarding_address: "",
    }).ok,
  ).toBe(true);
  const cleared = service.listLabMembers();
  if (!cleared.ok) throw new Error(cleared.error.message);
  expect(adminBotSlackInviteEmail(cleared.payload.members[0]!)).toBe(primary.correspondence_email);
  expect(cleared.payload.members[0]?.safe_eu_email).toBeFalsy();
  expect(adminBotSlackInviteEmail({ email: primary.email })).toBe(primary.email);
});

it("rejects malformed addresses and lookalike Safe.eu domains", () => {
  const service = new AdminBotService();
  service.upsertLabMember({ id: "pat", name: "Pat Example", privilege_level: "member" });
  for (const fields of [
    { slack_email: "not-mail" },
    { safe_eu_forwarding_address: "inbox@example.org" },
    { safe_eu_email: "pat@safe.eu", safe_eu_forwarding_address: "not-mail" },
    { safe_eu_email: "pat@safe.eu", safe_eu_forwarding_address: "PAT@safe.eu" },
    { safe_eu_email: "pat@safe.eu.test" },
    { safe_eu_email: "pat@other.test" },
  ]) {
    expect(service.updateOwnProfile("pat", fields)).toMatchObject({ ok: false, status: 400 });
  }
});

it("clears the old inbox when a partial save replaces the alias", () => {
  const service = new AdminBotService();
  service.upsertLabMember({
    id: "pat",
    name: "Pat Example",
    privilege_level: "member",
    safe_eu_email: "pat@safe.eu",
    gmail_forwarding_address: "primary@gmail.com",
  });
  expect(
    service.updateOwnProfile("pat", { safe_eu_forwarding_address: "dest@example.org" }).ok,
  ).toBe(true);
  expect(service.updateOwnProfile("pat", { safe_eu_email: "new@safe.eu" }).ok).toBe(true);
  const saved = service.listLabMembers();
  if (!saved.ok) throw new Error(saved.error.message);
  expect(saved.payload.members[0]?.safe_eu_forwarding_address).toBeFalsy();
  expect(saved.payload.members[0]?.gmail_forwarding_address).toBe("primary@gmail.com");
});
