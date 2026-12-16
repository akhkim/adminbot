import { describe, expect, it } from "vitest";
import { cleanNudgeMessage, renderEmailNudge, renderSlackNudge } from "./nudge-format.js";

const sample = {
  title: "About your paper: Causal Probing",
  message: "Two things are missing:\n\n1. The camera-ready PDF\n2. The slides\n\nPlease add them.",
  link: { url: "https://admin.safe.eu/my-work/p1", label: 'Open "Causal Probing" in AdminBot' },
};

describe("nudge rendering", () => {
  it("renders Slack mrkdwn with a bold title, a list and the link, signed AdminBot", () => {
    expect(renderSlackNudge(sample)).toMatchInlineSnapshot(`
      "*About your paper: Causal Probing*

      Two things are missing:

      1. The camera-ready PDF
      2. The slides

      Please add them.

      <https://admin.safe.eu/my-work/p1|Open "Causal Probing" in AdminBot>

      -- AdminBot"
    `);
  });

  it("renders email as plain text plus HTML with a real list and a button", () => {
    expect(renderEmailNudge(sample)).toMatchInlineSnapshot(`
      {
        "body": "Two things are missing:

      1. The camera-ready PDF
      2. The slides

      Please add them.

      Open "Causal Probing" in AdminBot: https://admin.safe.eu/my-work/p1

      -- AdminBot",
        "body_html": "<p>Two things are missing:</p><ol><li>The camera-ready PDF</li><li>The slides</li></ol><p>Please add them.</p><p><a href="https://admin.safe.eu/my-work/p1" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#1f6feb;color:#ffffff;text-decoration:none;font-weight:600">Open &quot;Causal Probing&quot; in AdminBot</a></p><p>-- AdminBot</p>",
      }
    `);
  });
});

describe("cleanNudgeMessage", () => {
  const sender = ["Ayush Nangia"];
  it.each([
    ["Please upload slides.\n\nThanks,\nAyush", "Please upload slides."],
    ["Please upload slides.\n\nThanks, Ayush", "Please upload slides."],
    ["Please upload slides.\n– Ayush", "Please upload slides."],
    ["Please upload slides.\n\nBest,\nAyush Nangia", "Please upload slides."],
    ["Please upload slides.\n\nCheers, Maria", "Please upload slides."],
    ["Hi all, this is Ayush. Please upload the slides.", "Hi all, Please upload the slides."],
  ])("strips the sign-off from %j", (input, expected) => {
    expect(cleanNudgeMessage(input, sender)).toEqual({ message: expected, stripped: true });
  });

  it.each([
    "Steps:\n- Upload Slides\n- Check References",
    "Please do it.\n\nThanks, see you soon",
    "Best paper award needs you.\nBest paper award",
  ])("leaves %j alone", (input) => {
    expect(cleanNudgeMessage(input, sender)).toEqual({ message: input, stripped: false });
  });
});
