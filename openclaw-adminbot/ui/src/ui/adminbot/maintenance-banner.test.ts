import { afterEach, expect, it, vi } from "vitest";
import { MaintenanceBanner } from "./maintenance-banner.ts";

const plan = {
  phase: "planned",
  message: "Compute move. Save checkpoints.",
  show_at: "2030-02-01T10:00:00-05:00",
  starts_at: "2030-02-02T11:00:00-05:00",
  expires_at: "2030-02-03T11:00:00-05:00",
} as const;

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

it("uses the same banner across the heads-up and the window and never infers restoration", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(plan.show_at) - 1000);
  const banner = new MaintenanceBanner();
  const refresh = vi.fn(async () => {});
  banner.refresh = refresh;
  banner.notice = plan;
  document.body.append(banner);
  await banner.updateComplete;
  expect(banner.hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(banner.textContent).toContain("Planned maintenance");
  await vi.advanceTimersByTimeAsync(3600000);
  expect(banner.textContent).toContain("within 24 hours");
  await vi.advanceTimersByTimeAsync(86400000);
  expect(banner.textContent).toContain("Scheduled maintenance window");
  expect(banner.querySelectorAll('[role="status"]')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(86400000);
  expect(banner.hidden).toBe(true);
  expect(banner.textContent).toBe("");
  expect(refresh).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps tentative dates tentative, renders text safely and accepts explicit recovery", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(plan.starts_at));
  const banner = new MaintenanceBanner();
  const tentative = {
    phase: plan.phase,
    show_at: plan.show_at,
    expires_at: plan.expires_at,
    message: "<b>Time pending</b>",
  };
  banner.notice = tentative;
  document.body.append(banner);
  await banner.updateComplete;
  expect(banner.textContent).toContain("Planned maintenance");
  expect(banner.querySelector("b")).toBeNull();
  banner.notice = { ...tentative, phase: "ongoing", message: "Currently offline" };
  await banner.updateComplete;
  expect(banner.textContent).toContain("Maintenance in progress");
  banner.notice = { ...tentative, phase: "restored", message: "Both machines available" };
  await banner.updateComplete;
  expect(banner.textContent).toContain("Service restored");
  banner.remove();
  expect(vi.getTimerCount()).toBe(0);
});
