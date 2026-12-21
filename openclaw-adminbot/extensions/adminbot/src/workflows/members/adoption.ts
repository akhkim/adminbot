// How much of the lab's own record the lab's own members actually wrote.
//
// The roster looks healthier than it is. Most of it was merged in from the spreadsheet in one pass,
// which means "profile 12/12 complete" and "this person has never opened AdminBot" are the same row
// as far as completeness is concerned. Chasing off that number chases the wrong people: the ones
// with gaps are often the ones who have been here and stopped, and the ones who look finished are
// often the ones who have never arrived.
//
// So adoption is measured against provenance, not against emptiness. A field counts toward adoption
// only when a *member* wrote it -- not an admin correcting it for them, not the importer. Two
// deliberate conservatisms:
//
//   - A field with no provenance entry at all counts as not-self. Everything written before this
//     existed is in that state, so adoption starts low and climbs as people touch their profiles,
//     rather than starting high and being wrong.
//   - Only a *change* stamps. Re-saving a form without editing anything, or an importer merging in
//     the value that is already there, leaves the existing stamp alone -- so a nightly sync cannot
//     launder imported data into member-authored data.
import type {
  AdminBotFieldProvenance,
  AdminBotFieldSource,
  AdminBotLabMember,
} from "../../contracts/actions.js";
import type { AdminBotPaperWeeklyUpdate } from "../../contracts/paper-weekly-updates.js";

/**
 * The provenance map after a write, given what was already stored and what is being stored.
 *
 * Compared by serialized value rather than by identity: several of these fields are arrays and
 * objects (`research_topics`, `availability`, `trips`), and every patch rebuilds them, so reference
 * equality would stamp every field on every save and make the whole thing meaningless.
 */
export function stampFieldProvenance(params: {
  existing: AdminBotLabMember | undefined;
  next: Record<string, unknown>;
  source: AdminBotFieldSource;
  at: string;
  actor?: string;
}): Record<string, AdminBotFieldProvenance> {
  const provenance = { ...params.existing?.field_provenance };
  for (const field of changedProfileFields(params.existing, params.next)) {
    provenance[field] = {
      source: params.source,
      at: params.at,
      ...(params.actor ? { actor: params.actor } : {}),
    };
  }
  return provenance;
}

/**
 * The fields this patch actually changes, by the same rules the provenance stamp uses.
 *
 * Shared rather than duplicated because the field-update log and the provenance map have to agree
 * exactly: a field the log calls an edit but provenance does not stamp (or the reverse) is a row
 * that makes the adoption rate and the audit trail contradict each other, and there would be no
 * way to tell which one was lying.
 */
export function changedProfileFields(
  existing: AdminBotLabMember | undefined,
  next: Record<string, unknown>,
): string[] {
  const changed: string[] = [];
  for (const [field, value] of Object.entries(next)) {
    if (SKIP_FIELDS.has(field)) {
      continue;
    }
    // `undefined` in a patch means "not sent", never "clear this". Callers that rebuild the whole
    // record and drop a field on purpose -- updateOwnProfile does exactly that with `availability`,
    // so the stored value survives -- would otherwise have that field stamped as changed by them.
    // Clearing is done with "" or [], both of which are values and do stamp.
    if (value === undefined) {
      continue;
    }
    if (sameValue((existing as Record<string, unknown> | undefined)?.[field], value)) {
      continue;
    }
    changed.push(field);
  }
  return changed;
}

// Fields the service stamps on every write regardless of who asked, so they say nothing about who
// filled the record in. Provenance for them would be noise that makes every save look like an edit.
const SKIP_FIELDS = new Set([
  "id",
  "created_at",
  "updated_at",
  "access",
  "onboarding",
  "membership_history",
  "field_provenance",
  // Written by a merge, never filled in by anybody.
  "former_member_ids",
  "alternate_emails",
  "alternate_slack_user_ids",
  "availability_updated_at",
  "last_login_at",
  "last_seen_at",
  "last_cli_at",
  "last_login_country",
  "last_login_continent",
  "last_login_city",
  "last_login_region",
  "last_login_timezone",
  "device_city",
  "device_region",
  "device_country",
  "device_located_at",
  "location_permission",
  "location_permission_at",
  "slack_location",
  "slack_location_updated_at",
  "slack_messages_7d",
  "slack_activity_checked_at",
  "slack_deactivated_at",
  "profile_photo_review",
  "cv_snapshot",
]);

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  // Both absent, however they are absent: a patch that sends `undefined` for a field the record
  // does not have is not a change.
  if (left == null && right == null) {
    return true;
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/** Whether this member wrote this field themselves. Unknown provenance is not self. */
export function isSelfFilled(member: AdminBotLabMember, field: string): boolean {
  return member.field_provenance?.[field]?.source === "member";
}

/**
 * How many of `fields` the member both filled in and filled in themselves.
 *
 * Both conditions, not just provenance: a member who typed a value and then cleared it has a stamp
 * on an empty field, and an empty field is not adoption of anything.
 */
export function selfFilledFieldCount(member: AdminBotLabMember, fields: readonly string[]): number {
  return fields.filter((field) => {
    if (!isSelfFilled(member, field)) {
      return false;
    }
    const value = (member as Record<string, unknown>)[field];
    if (Array.isArray(value)) {
      return value.some(Boolean);
    }
    return value !== undefined && value !== null && String(value).trim() !== "";
  }).length;
}

/** When this member last changed anything about themselves, across every field. */
export function lastSelfEditAt(member: AdminBotLabMember): string | undefined {
  let latest: string | undefined;
  for (const entry of Object.values(member.field_provenance ?? {})) {
    if (entry.source === "member" && (!latest || entry.at > latest)) {
      latest = entry.at;
    }
  }
  return latest;
}

/**
 * The My Projects & Papers half of adoption: papers the member is on, and how many of those they
 * have written a weekly update on themselves.
 *
 * The weekly update is the right signal because it is the one thing on that page only the author
 * can supply. A paper's title, venue and step are all things an admin files; "what I did on this
 * last week" is not, so a paper with no update from its own author is a paper nobody has adopted.
 */
export function projectAdoption(params: {
  memberId: string;
  paperIds: readonly string[];
  updates: readonly AdminBotPaperWeeklyUpdate[];
}): { total: number; self_updated: number } {
  const own = new Set(
    params.updates
      .filter((update) => update.member_id === params.memberId && update.body.trim())
      .map((update) => update.paper_id),
  );
  return {
    total: params.paperIds.length,
    self_updated: params.paperIds.filter((paperId) => own.has(paperId)).length,
  };
}

/**
 * The lab-wide numbers, for the one line at the top of the Profile Overview page.
 *
 * Two rates rather than one average of averages: "what fraction of all the mandatory fields across
 * the lab were filled in by their own member" is the number that moves when somebody opens their
 * profile, and "how many members have signed in at all" is the number that says whether the tool
 * has landed. Averaging per-member percentages would let one brand-new member with a blank profile
 * swing the lab's figure as hard as a member with forty fields.
 */
export function adoptionSummary(
  rows: ReadonlyArray<{
    self_filled_field_count: number;
    last_login_at?: string;
    projects: { total: number; self_updated: number };
    activity?: { logins: number; profile_edits: number; paper_updates: number };
    /** The derived sighting over every channel, CLI and Slack included. */
    engagement?: { last_active_at?: string };
  }>,
  fieldsPerMember: number,
): {
  members: number;
  /** 0..1. Zero members is 0, not NaN -- this renders as a percentage. */
  profile_rate: number;
  project_rate: number;
  signed_in_ever: number;
  /**
   * Members with any recorded action at all -- signed in, used the CLI, edited themselves, were
   * active on Slack, or touched a paper.
   *
   * Separate from `signed_in_ever` because the two diverge in the direction that matters. Somebody
   * who signed in once and left is counted by both; somebody whose sign-in has aged out of the
   * audit window but who edited a paper last week is counted only here. This is the closest thing
   * the page has to "how many people actually use AdminBot", and it is still a floor.
   */
  active_ever: number;
} {
  const denominator = rows.length * fieldsPerMember;
  const projectTotal = rows.reduce((sum, row) => sum + row.projects.total, 0);
  return {
    members: rows.length,
    profile_rate: denominator
      ? rows.reduce((sum, row) => sum + row.self_filled_field_count, 0) / denominator
      : 0,
    project_rate: projectTotal
      ? rows.reduce((sum, row) => sum + row.projects.self_updated, 0) / projectTotal
      : 0,
    signed_in_ever: rows.filter((row) => row.last_login_at).length,
    active_ever: rows.filter(
      (row) =>
        Boolean(row.last_login_at) ||
        Boolean(row.engagement?.last_active_at) ||
        Boolean(
          row.activity &&
          (row.activity.logins > 0 ||
            row.activity.profile_edits > 0 ||
            row.activity.paper_updates > 0),
        ),
    ).length,
  };
}

/**
 * The shape `upsertLabMember` takes to say who is writing. Absent means the importer.
 *
 * `adminOverride` is set only by an admin's own save of a roster record (saveLabMemberAsAdmin,
 * reached from the members tab or an admin API token). It lets that deliberate write past the
 * guards that exist to steer members and sweeps, such as the personal-correspondence-email refusal.
 * Never derive it from `source: "admin"`: viewed-as edits and paper writes stamp that too.
 */
export type AdminBotWriteOrigin = {
  source?: AdminBotFieldSource;
  actor?: string;
  adminOverride?: boolean;
};

/** Narrowing helper so a route can hand through a value it read off a request. */
export function asFieldSource(value: unknown): AdminBotFieldSource | undefined {
  return value === "member" || value === "admin" || value === "import" ? value : undefined;
}
