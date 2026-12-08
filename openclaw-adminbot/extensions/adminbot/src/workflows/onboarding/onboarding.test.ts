import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminBotMemberOnboarding } from "../../contracts/actions.js";
import { buildOnboardingSteps, resolveMemberOnboarding } from "./onboarding.js";

beforeEach(() => {
  vi.stubEnv("ADMINBOT_LAB_EMAIL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the lab calendar step", () => {
  const calendarStep = () => buildOnboardingSteps().find((step) => step.id === "calendar_invite");

  // Access does not put the calendar in the member's own list, so the step that says how to add it
  // cannot start folded away as done.
  it("is open, with the link that adds the calendar first", () => {
    vi.stubEnv("ADMINBOT_LAB_EMAIL", "lab@example.com");
    const step = calendarStep();
    expect(step?.status).toBe("remaining");
    expect(step?.links?.map((link) => link.url)).toEqual([
      "https://calendar.google.com/calendar/r?cid=lab%40example.com",
      "https://calendar.google.com/calendar/embed?src=lab%40example.com&ctz=America%2FToronto",
    ]);
  });

  // Not everyone on the checklist holds calendar access, and the follow-up messages people about
  // required steps.
  it("is optional, so nobody is chased for a calendar they cannot open", () => {
    vi.stubEnv("ADMINBOT_LAB_EMAIL", "lab@example.com");
    expect(calendarStep()?.required).toBe(false);
  });

  it("has nothing to do where no lab calendar is configured", () => {
    const step = calendarStep();
    expect(step?.status).toBe("complete");
    expect(step?.links).toEqual([]);
    expect(step?.bullets).toBeUndefined();
  });

  it("stays done for a member whose checklist already records it as done", () => {
    vi.stubEnv("ADMINBOT_LAB_EMAIL", "lab@example.com");
    const onboarding = resolveMemberOnboarding({
      steps: [
        {
          id: "calendar_invite",
          label: "Lab calendar access",
          status: "complete",
          category: "Getting started",
          required: true,
        },
      ],
    });
    const step = onboarding.steps.find((entry) => entry.id === "calendar_invite");
    expect(step?.status).toBe("complete");
    expect(step?.links?.[0]?.label).toBe("Add to my Google Calendar");
  });
});

describe("buildOnboardingSteps", () => {
  it("promotes the first required, non-calendar step to current and leaves the rest remaining", () => {
    const steps = buildOnboardingSteps();
    const current = steps.filter((step) => step.status === "current");
    expect(current).toHaveLength(1);
    expect(current[0]?.required).toBe(true);
    expect(current[0]?.id).not.toBe("calendar_invite");
  });

  it("has exactly one step per onboarding id, each with a non-empty category and some content", () => {
    const steps = buildOnboardingSteps();
    const ids = steps.map((step) => step.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const step of steps) {
      expect(step.category.length).toBeGreaterThan(0);
      const hasContent =
        Boolean(step.detail?.length) ||
        Boolean(step.bullets?.length) ||
        Boolean(step.links?.length);
      expect(hasContent).toBe(true);
    }
  });

  it("no longer includes a dedicated Slack-channels step", () => {
    const steps = buildOnboardingSteps();
    expect(steps.some((step) => step.id === "slack_channels")).toBe(false);
  });

  it("gives social/reference steps clickable links instead of bare URLs in detail text", () => {
    const steps = buildOnboardingSteps();
    for (const id of ["linkedin", "twitter", "luma", "youtube", "compute_canada"]) {
      const step = steps.find((s) => s.id === id);
      expect(step?.links?.length).toBeGreaterThan(0);
    }
  });
});

describe("resolveMemberOnboarding", () => {
  it("keeps the checklist as steps alone, with one current step", () => {
    const onboarding = resolveMemberOnboarding();
    expect(Object.keys(onboarding)).toEqual(["steps"]);
    expect(
      onboarding.steps.filter((step) => step.status === "complete").map((step) => step.id),
    ).toEqual(["calendar_invite"]);
    expect(onboarding.steps.filter((step) => step.status === "current")).toHaveLength(1);
  });

  it("keeps acknowledgements while refreshing step content", () => {
    const onboarding = resolveMemberOnboarding({
      steps: [
        {
          id: "linkedin",
          label: "Stale label",
          status: "complete",
          category: "Stale category",
          required: true,
          acknowledged_at: "2026-07-29T10:00:00Z",
        },
      ],
    });

    const linkedin = onboarding.steps.find((step) => step.id === "linkedin");
    expect(linkedin?.acknowledged_at).toBe("2026-07-29T10:00:00Z");
    expect(linkedin?.status).toBe("complete");
    // Content is owned by the definitions, so the stored copy's wording never survives.
    expect(linkedin?.label).not.toBe("Stale label");
    expect(onboarding.steps.length).toBe(buildOnboardingSteps().length);
  });

  // Checklists seeded before bullets gained nested points stored them as plain strings, which the
  // Control UI renders as empty list items because it reads `bullet.text`.
  it("replaces bullets stored under the pre-structured shape", () => {
    const legacy = {
      steps: [
        {
          id: "calendar_conventions",
          label: "Learn our calendar and meeting conventions",
          status: "remaining",
          category: "Getting started",
          required: true,
          bullets: ["Mandatory events come with a personal email invite."],
        },
      ],
    } as unknown as AdminBotMemberOnboarding;

    const step = resolveMemberOnboarding(legacy).steps.find(
      (entry) => entry.id === "calendar_conventions",
    );
    expect(step?.bullets?.length).toBeGreaterThan(0);
    for (const bullet of step?.bullets ?? []) {
      expect(typeof bullet.text).toBe("string");
      expect(bullet.text.length).toBeGreaterThan(0);
    }
  });
});
