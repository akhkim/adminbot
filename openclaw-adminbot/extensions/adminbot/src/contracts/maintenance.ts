/** A single member-facing status line. Missing starts_at means the date is tentative. */
export type MaintenanceNotice = {
  phase: "announcement" | "planned" | "ongoing" | "restored";
  message: string;
  show_at: string;
  expires_at: string;
  starts_at?: string;
};

const day = 86_400_000;

function instant(value: unknown): number {
  return typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/u.test(value)
    ? Date.parse(value)
    : Number.NaN;
}

export function validMaintenanceNotice(value: unknown): value is MaintenanceNotice {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const show = instant(row.show_at);
  const end = instant(row.expires_at);
  const start = instant(row.starts_at);
  return (
    Object.keys(row).every((key) =>
      ["phase", "message", "show_at", "expires_at", "starts_at"].includes(key),
    ) &&
    (row.phase === "announcement" ||
      row.phase === "planned" ||
      row.phase === "ongoing" ||
      row.phase === "restored") &&
    typeof row.message === "string" &&
    row.message.trim().length > 0 &&
    row.message.length <= 320 &&
    show < end &&
    end - show <= 60 * day &&
    (row.starts_at === undefined || (row.phase === "planned" && start >= show && start < end))
  );
}

/** Elapsed time can open a scheduled window, but cannot establish downtime or recovery. */
export function maintenancePhase(notice: MaintenanceNotice, now: number) {
  if (now < Date.parse(notice.show_at) || now >= Date.parse(notice.expires_at)) return null;
  if (!notice.starts_at) return notice.phase;
  const remaining = Date.parse(notice.starts_at) - now;
  return remaining <= 0 ? "window" : remaining <= day ? "soon" : "planned";
}

export type AnnouncementInput = {
  phase?: MaintenanceNotice["phase"];
  message?: string;
  show_at?: string;
  expires_at?: string;
  starts_at?: string;
  clear?: boolean;
  expected_revision?: string;
  dry_run?: boolean;
};

export type AnnouncementState = {
  notice: MaintenanceNotice | null;
  revision: string;
};

export type AnnouncementResult = AnnouncementState & {
  dry_run: boolean;
  website_updated: boolean;
  slack_handoff: { channel: string; text: string; sent: false } | null;
};
