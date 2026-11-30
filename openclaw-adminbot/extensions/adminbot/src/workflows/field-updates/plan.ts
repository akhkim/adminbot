// A parsed sentence plus the record as it is now, turned into the patch to save and the diff the
// admin confirms.
//
// Pure: no store, no model. The route supplies both and keeps the result. The diff is what the
// admin sees and the patch is exactly what gets saved -- they are built from the same coerced
// values, so the confirmation cannot describe a different write from the one that happens.
import {
  type CoercedValue,
  type FieldUpdateSubjectKind,
  coerceFieldValue,
  findField,
  isConfidentialField,
} from "./catalog.js";
import type { ParsedFieldChange } from "./parse.js";

export type FieldDiffRow = {
  field: string;
  label: string;
  /** Display text. "(hidden)" for a confidential field; "(empty)" for nothing. */
  before: string;
  after: string;
  confidential: boolean;
};

export type FieldUpdateDraft = {
  patch: Record<string, CoercedValue>;
  /** The stored values the patch replaces, to detect an edit made between plan and apply. */
  before: Record<string, unknown>;
  diff: FieldDiffRow[];
  /** Changes that were understood but cannot be made, each in a sentence. */
  problems: string[];
  /** What saving does beyond the fields themselves (a member-type change re-onboards). */
  consequences: string[];
};

export function displayValue(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    return "(empty)";
  }
  if (Array.isArray(value)) {
    return value.length ? value.join(", ") : "(empty)";
  }
  if (typeof value === "boolean") {
    return value ? "yes" : "no";
  }
  return String(value);
}

/** Order-insensitive for nothing: list order is meaningful to the forms, so it counts. */
export function sameValue(a: unknown, b: unknown): boolean {
  const empty = (value: unknown) =>
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && !value.length);
  if (empty(a) && empty(b)) {
    return true;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export function draftFieldUpdate(
  kind: FieldUpdateSubjectKind,
  record: Record<string, unknown>,
  changes: readonly ParsedFieldChange[],
): FieldUpdateDraft {
  const patch: Record<string, CoercedValue> = {};
  const before: Record<string, unknown> = {};
  const problems: string[] = [];
  const consequences: string[] = [];
  for (const change of changes) {
    const spec = findField(kind, change.field);
    if (!spec) {
      problems.push(`"${change.field}" is not a ${kind} field that can be changed this way.`);
      continue;
    }
    // A second change to the same field builds on the first ("add X and Y" read as two adds).
    const current = spec.field in patch ? patch[spec.field] : record[spec.field];
    const coerced = coerceFieldValue(spec, change.op, change.value, current);
    if (!coerced.ok) {
      problems.push(coerced.error);
      continue;
    }
    if (!(spec.field in before)) {
      before[spec.field] = record[spec.field];
    }
    patch[spec.field] = coerced.value;
  }
  const diff: FieldDiffRow[] = [];
  for (const [field, value] of Object.entries(patch)) {
    const spec = findField(kind, field);
    if (!spec || sameValue(before[field], value)) {
      delete patch[field];
      delete before[field];
      continue;
    }
    const confidential = isConfidentialField(kind, field);
    diff.push({
      field,
      label: spec.label,
      before: confidential ? maskedState(before[field]) : displayValue(before[field]),
      after: confidential ? maskedState(value) : displayValue(value),
      confidential,
    });
    if (spec.consequence) {
      consequences.push(spec.consequence);
    }
  }
  return { patch, before, diff, problems, consequences };
}

/** Whether a hidden field has something in it, which is all a diff may say about it. */
function maskedState(value: unknown): string {
  return displayValue(value) === "(empty)" ? "(empty)" : "(hidden)";
}

/** Fields whose stored value moved since the plan was drafted. */
export function driftedFields(
  planned: Record<string, unknown>,
  record: Record<string, unknown>,
): string[] {
  return Object.keys(planned).filter((field) => !sameValue(planned[field], record[field]));
}
