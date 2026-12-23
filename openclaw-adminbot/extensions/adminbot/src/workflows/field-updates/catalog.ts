// The fields a plain-language update may touch, and how each one's value is read.
//
// The local model proposes field names; only names in this catalog survive. Anything that is not
// here -- identity plumbing (ids, Slack ids are kept but validated by the server), sweep stamps,
// access grants, onboarding state -- can still be edited on the form, which shows exactly what is
// being changed. The catalog is deliberately the fields an admin would say in a sentence.
import {
  adminBotConfidentialMemberFields,
  adminBotFullMemberOnlyFields,
  adminBotMemberStatuses,
  adminBotPaperPresentationTypes,
  adminBotPaperSteps,
  adminBotPaperVenueDecisions,
} from "../../contracts/actions.js";

export type FieldUpdateSubjectKind = "member" | "paper";

export type FieldKind =
  | { type: "text" }
  | { type: "url" }
  | { type: "email" }
  | { type: "month" }
  | { type: "date" }
  | { type: "number"; integer?: boolean; min?: number; max?: number }
  | { type: "boolean" }
  | { type: "list" }
  | { type: "enum"; values: readonly string[] };

export type FieldSpec = {
  field: string;
  label: string;
  kind: FieldKind;
  /** Other words an admin uses for it. Sent to the model; also matched directly. */
  aliases?: string[];
  /** What else saving this field does, shown under the diff. */
  consequence?: string;
};

const text: FieldKind = { type: "text" };
const url: FieldKind = { type: "url" };

export const memberFieldCatalog: readonly FieldSpec[] = [
  { field: "preferred_name", label: "Preferred name", kind: text, aliases: ["nickname"] },
  {
    field: "member_type",
    label: "Member type",
    kind: text,
    aliases: ["type", "tier", "membership"],
    consequence:
      "Changing the member type also changes their access level, Slack channels and meetings, and may send the guide for the new type, as a form save does.",
  },
  {
    field: "status",
    label: "Status",
    kind: { type: "enum", values: adminBotMemberStatuses },
  },
  { field: "role", label: "Role", kind: text, aliases: ["position", "title"] },
  { field: "email", label: "Email", kind: { type: "email" }, aliases: ["cs email"] },
  { field: "calendar_email", label: "Calendar email", kind: { type: "email" } },
  {
    field: "correspondence_email",
    label: "Correspondence email",
    kind: { type: "email" },
    aliases: ["personal email", "contact email"],
  },
  {
    field: "affiliation",
    label: "Affiliation",
    kind: text,
    aliases: ["university", "institution"],
  },
  { field: "location", label: "Location", kind: text, aliases: ["city", "lives in", "based in"] },
  { field: "current_city", label: "Current city", kind: text, aliases: ["currently in"] },
  { field: "timezone", label: "Timezone", kind: text, aliases: ["time zone"] },
  { field: "research_branch", label: "Research branch", kind: text },
  { field: "research_topics", label: "Research topics", kind: { type: "list" } },
  { field: "projects", label: "Projects", kind: { type: "list" } },
  {
    field: "hours_per_week",
    label: "Hours per week",
    kind: { type: "number", min: 0, max: 80 },
    aliases: ["hours", "commitment"],
  },
  { field: "elevator_pitch", label: "Elevator pitch", kind: text },
  { field: "notes", label: "Notes", kind: text },
  { field: "personal_website", label: "Website", kind: url, aliases: ["homepage"] },
  { field: "github_url", label: "GitHub", kind: url },
  { field: "scholar_url", label: "Google Scholar", kind: url, aliases: ["scholar"] },
  { field: "linkedin_url", label: "LinkedIn", kind: url },
  { field: "twitter_url", label: "X / Twitter", kind: url, aliases: ["twitter", "x"] },
  { field: "openreview_id", label: "OpenReview ID", kind: text, aliases: ["openreview"] },
  { field: "cv_url", label: "CV", kind: url, aliases: ["cv link", "resume"] },
  {
    field: "one_on_one_folder_url",
    label: "1:1 folder",
    kind: url,
    aliases: ["drive folder", "one-on-one folder", "1:1 doc"],
  },
  { field: "joined_month", label: "Joined", kind: { type: "month" }, aliases: ["start month"] },
  { field: "graduated_month", label: "Graduated", kind: { type: "month" }, aliases: ["left"] },
  { field: "next_position", label: "Next position", kind: text },
  { field: "admission_results", label: "Admission results", kind: text },
  { field: "personal_circumstances", label: "Personal circumstances", kind: text },
  { field: "whatsapp", label: "WhatsApp", kind: text, aliases: ["phone"] },
  {
    field: "receives_nudges",
    label: "Receives nudges",
    kind: { type: "boolean" },
    aliases: ["nudges", "reminders"],
  },
  { field: "do_not_contact", label: "Do not contact", kind: { type: "boolean" } },
  { field: "reviewer_exempt", label: "Reviewer exempt", kind: { type: "boolean" } },
];

export const paperFieldCatalog: readonly FieldSpec[] = [
  { field: "title", label: "Title", kind: text },
  { field: "alias", label: "Short name", kind: text, aliases: ["alias", "nickname"] },
  { field: "venue", label: "Venue", kind: text, aliases: ["target venue", "submitting to"] },
  { field: "deadline", label: "Deadline", kind: { type: "date" } },
  {
    field: "current_step",
    label: "Stage",
    kind: { type: "enum", values: adminBotPaperSteps },
    aliases: ["step", "progress"],
  },
  {
    field: "venue_decision",
    label: "Decision",
    kind: { type: "enum", values: adminBotPaperVenueDecisions },
    aliases: ["accepted", "rejected", "outcome"],
  },
  { field: "accepted_venue", label: "Accepted at", kind: text },
  {
    field: "accepted_year",
    label: "Accepted year",
    kind: { type: "number", integer: true, min: 2000, max: 2100 },
  },
  {
    field: "presentation_type",
    label: "Presentation",
    kind: { type: "enum", values: adminBotPaperPresentationTypes },
    aliases: ["oral", "poster", "spotlight"],
  },
  { field: "is_archival", label: "Archival", kind: { type: "boolean" } },
  { field: "notes", label: "Notes", kind: text },
];

export function catalogFor(kind: FieldUpdateSubjectKind): readonly FieldSpec[] {
  return kind === "member" ? memberFieldCatalog : paperFieldCatalog;
}

/** The spec for a field the model named, by exact name, label or alias. */
export function findField(kind: FieldUpdateSubjectKind, name: string): FieldSpec | undefined {
  const wanted = name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/gu, "_");
  const loose = name.trim().toLowerCase();
  return catalogFor(kind).find(
    (spec) =>
      spec.field === wanted ||
      spec.label.toLowerCase() === loose ||
      (spec.aliases ?? []).some((alias) => alias.toLowerCase() === loose),
  );
}

// Members-only fields too: a diff can be posted where external collaborators read it.
const confidential = new Set<string>([
  ...adminBotConfidentialMemberFields,
  ...adminBotFullMemberOnlyFields,
]);

/**
 * Whether a diff must hide this field's values (see adminBotConfidentialMemberFields and
 * adminBotFullMemberOnlyFields).
 */
export function isConfidentialField(kind: FieldUpdateSubjectKind, field: string): boolean {
  return kind === "member" && confidential.has(field);
}

export type CoercedValue = string | number | boolean | string[];

export type FieldOp = "set" | "add" | "remove" | "clear";

/**
 * Turns the model's string into the field's stored shape, against the current value.
 *
 * Returns an error string rather than guessing: "next spring" is not a month, and a plan that
 * quietly drops it would show a diff the admin did not ask for.
 */
export function coerceFieldValue(
  spec: FieldSpec,
  op: FieldOp,
  raw: string,
  current: unknown,
): { ok: true; value: CoercedValue } | { ok: false; error: string } {
  const value = raw.trim();
  if (op === "clear") {
    // The form's own "cleared" shapes: an empty list, an unticked box, an emptied input.
    const type = spec.kind.type;
    return { ok: true, value: type === "list" ? [] : type === "boolean" ? false : "" };
  }
  const kind = spec.kind;
  if (kind.type === "list") {
    const items = value
      .split(/[,;\n]/u)
      .map((item) => item.trim())
      .filter(Boolean);
    if (items.length === 0) {
      return { ok: false, error: `${spec.label}: no items given` };
    }
    const existing = Array.isArray(current)
      ? current.filter((item): item is string => typeof item === "string")
      : [];
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (op === "add") {
      return {
        ok: true,
        value: [...existing, ...items.filter((item) => !existing.some((e) => same(e, item)))],
      };
    }
    if (op === "remove") {
      return { ok: true, value: existing.filter((e) => !items.some((item) => same(e, item))) };
    }
    return { ok: true, value: items };
  }
  if (op === "add" || op === "remove") {
    return { ok: false, error: `${spec.label} is a single value; it can only be set or cleared` };
  }
  if (!value) {
    return { ok: false, error: `${spec.label}: no value given` };
  }
  switch (kind.type) {
    case "text":
      return value.length > 4000
        ? { ok: false, error: `${spec.label} is too long` }
        : { ok: true, value };
    case "url": {
      const withScheme = /^https?:\/\//iu.test(value) ? value : `https://${value}`;
      try {
        const parsed = new URL(withScheme);
        return parsed.hostname.includes(".")
          ? { ok: true, value: parsed.toString() }
          : { ok: false, error: `${spec.label}: "${value}" is not a link` };
      } catch {
        return { ok: false, error: `${spec.label}: "${value}" is not a link` };
      }
    }
    case "email":
      return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(value)
        ? { ok: true, value: value.toLowerCase() }
        : { ok: false, error: `${spec.label}: "${value}" is not an email address` };
    case "month":
      return /^\d{4}-(0[1-9]|1[0-2])$/u.test(value)
        ? { ok: true, value }
        : { ok: false, error: `${spec.label} must be a month like 2026-09` };
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/u.test(value) && !Number.isNaN(Date.parse(value))
        ? { ok: true, value }
        : { ok: false, error: `${spec.label} must be a date like 2026-09-15` };
    case "number": {
      const parsed = Number(value);
      if (
        !Number.isFinite(parsed) ||
        (kind.integer && !Number.isInteger(parsed)) ||
        (kind.min !== undefined && parsed < kind.min) ||
        (kind.max !== undefined && parsed > kind.max)
      ) {
        return { ok: false, error: `${spec.label}: "${value}" is out of range` };
      }
      return { ok: true, value: parsed };
    }
    case "boolean": {
      const lower = value.toLowerCase();
      if (["true", "yes", "on", "1"].includes(lower)) {
        return { ok: true, value: true };
      }
      if (["false", "no", "off", "0"].includes(lower)) {
        return { ok: true, value: false };
      }
      return { ok: false, error: `${spec.label} must be yes or no` };
    }
    case "enum": {
      const normalized = value.toLowerCase().replace(/[\s-]+/gu, "_");
      const match = kind.values.find((candidate) => candidate === normalized);
      return match
        ? { ok: true, value: match }
        : {
            ok: false,
            error: `${spec.label} must be one of ${kind.values.join(", ")}`,
          };
    }
  }
}
