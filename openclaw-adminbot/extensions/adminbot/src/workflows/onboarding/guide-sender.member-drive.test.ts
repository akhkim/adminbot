// The full-member welcome and its catch-up mail: both have to arrive with the member's 1:1 Drive
// folder and the guidebook link.
//
// For a while the member welcome carried neither. guide-sender provisions the folder from what the
// outgoing copy asks for, so with no {drive_folder_link} in it no member got a folder -- and the
// portal's onboarding step went on telling them one had been shared. These tests pin the copy and
// the provisioning together, so the two cannot drift apart silently again.
import { describe, expect, it, vi } from "vitest";
import { findOnboardingTemplate } from "./emails.js";
import { createAdminBotOnboardingSender } from "./guide-sender.js";

const GUIDEBOOK =
  "https://docs.google.com/document/d/1H9Bt4z9uvDtieujh8Wp9YXDeLDhkq7vsKYGUvPnktN8/edit";

// Built here rather than inherited, so the result does not depend on whose machine runs it.
const ENV = {
  ADMINBOT_SLACK_INVITE_URL: "https://join.slack.com/t/jinesis/shared_invite/test",
  ADMINBOT_CONTACT_EMAILS: "lab-admin@example.test",
  ADMINBOT_BOT_EMAIL: "adminbot@example.test",
} as NodeJS.ProcessEnv;

function sender(env: NodeJS.ProcessEnv = ENV) {
  const provisionDriveWorkspace = vi
    .fn()
    .mockResolvedValue({ folderId: "fld", link: "https://drive.example/fld" });
  const sendEmail = vi.fn().mockResolvedValue(undefined);
  const send = createAdminBotOnboardingSender({ env, provisionDriveWorkspace, sendEmail });
  return { send, provisionDriveWorkspace, sendEmail };
}

describe("the full-member welcome", () => {
  it("asks for the Drive folder and the guidebook in its own copy", () => {
    const body = findOnboardingTemplate("member")?.body ?? "";
    expect(body).toContain("{drive_folder_link}");
    expect(body).toContain("{guidebook_link}");
  });

  it("provisions the member's folder with the lab's contents and links both", async () => {
    const { send, provisionDriveWorkspace, sendEmail } = sender();

    const result = await send({
      template_id: "member",
      name: "Ada Lovelace",
      email: "ada@example.test",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(provisionDriveWorkspace).toHaveBeenCalledWith({
      folderName: "Zhijing-AdaLovelace",
      includeContents: true,
    });
    expect(result.payload.body).toContain("https://drive.example/fld");
    expect(result.payload.body).toContain(GUIDEBOOK);
    expect(result.payload.body).not.toContain("{drive_folder_link}");
    expect(result.payload.body).not.toContain("{guidebook_link}");
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });
});

describe("the full-member welcome's lab calendar line", () => {
  const send = async (env: NodeJS.ProcessEnv) => {
    const { send: run } = sender(env);
    const result = await run({
      template_id: "member",
      name: "Ada Lovelace",
      email: "ada@example.test",
    });
    expect(result.ok).toBe(true);
    return result.ok ? result.payload.body : "";
  };

  it("links the one-click add when the lab calendar is configured", async () => {
    const body = await send({ ...ENV, ADMINBOT_LAB_EMAIL: "lab@example.test" });
    expect(body).toContain("https://calendar.google.com/calendar/r?cid=jinesis.lab%40gmail.com");
    expect(body).not.toContain("{lab_calendar_add_link}");
  });

  it("follows a deployment's own calendar id", async () => {
    const body = await send({
      ...ENV,
      ADMINBOT_LAB_EMAIL: "lab@example.test",
      ADMINBOT_LAB_CALENDAR_ID: "cal@example.test",
    });
    expect(body).toContain("cid=cal%40example.test");
  });

  it("leaves the line out, not a dead link, when nobody was shared on the calendar", async () => {
    const body = await send(ENV);
    expect(body).not.toContain("calendar.google.com");
    expect(body).not.toContain("Lab calendar:");
    expect(body).not.toContain("{lab_calendar_add_link}");
    // The neighbouring paragraphs survive intact.
    expect(body).toContain("1:1 Google Drive folder");
    expect(body).toContain("preferred email username");
  });

  it("numbers the first steps 1..9 in order when the calendar is configured", async () => {
    const body = await send({ ...ENV, ADMINBOT_LAB_EMAIL: "lab@example.test" });
    expect(numberedSteps(body)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const order = [
      "1. Member portal",
      "2. Your 1:1 Google Drive folder",
      "3. Lab calendar",
      "4. Slack",
      "5. Lab guidebook",
      "6. Command line",
      "7. What to expect",
      "8. Meetings",
      "9. Keep updated",
    ].map((marker) => body.indexOf(marker));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(body).toContain("linkedin.com/in/zhijing-jin");
  });

  it("renumbers the later steps, leaving no gap, when the calendar step is dropped", async () => {
    const body = await send(ENV);
    expect(numberedSteps(body)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(body).toContain("3. Slack");
    expect(body).toContain("4. Lab guidebook");
    expect(body).toContain("8. Keep updated");
  });
});

function numberedSteps(body: string): number[] {
  return [...body.matchAll(/^(\d+)\. /gmu)].map((m) => Number(m[1]));
}

describe("the Drive-folder catch-up mail", () => {
  it("provisions the same full-member folder and links it with the guidebook", async () => {
    const { send, provisionDriveWorkspace } = sender();

    const result = await send({
      template_id: "member_drive_folder",
      name: "Ada Lovelace",
      email: "ada@example.test",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // Same name as the welcome's, so the provisioner finds the folder a welcome already made.
    expect(provisionDriveWorkspace).toHaveBeenCalledWith({
      folderName: "Zhijing-AdaLovelace",
      includeContents: true,
    });
    expect(result.payload.subject).toBe("Your Jinesis Drive folder and the lab guidebook");
    expect(result.payload.body).toContain("https://drive.example/fld");
    expect(result.payload.body).toContain(GUIDEBOOK);
  });

  it("uses the configured guidebook address when the deployment sets one", async () => {
    const { send } = sender({
      ...ENV,
      ADMINBOT_GUIDEBOOK_URL: "https://docs.google.com/document/d/synthetic-guidebook/edit",
    });

    const result = await send({
      template_id: "member_drive_folder",
      name: "Ada Lovelace",
      email: "ada@example.test",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.payload.body).toContain(
      "https://docs.google.com/document/d/synthetic-guidebook/edit",
    );
    expect(result.payload.body).not.toContain(GUIDEBOOK);
  });
});
