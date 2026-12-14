import { randomUUID } from "node:crypto";
import type { AdminBotLabMember, AdminBotPaperRecord } from "../contracts/actions.js";
import {
  adminBotIsAdminOrAbove,
  adminBotIsAlumniMember,
  adminBotMemberTypeTokens,
} from "../contracts/actions.js";
import {
  CONTACTS_EXPORT_MAX_PEOPLE,
  CONTACTS_EXPORT_MEMBER_TYPES,
  contactsExportRow,
  type ContactsExportGroup,
  type ContactsExportGroupKind,
  type ContactsExportGroups,
  type ContactsExportResult,
} from "../contracts/contacts-export.js";
import type { AdminBotServiceStore } from "./service.js";

type ContactsStore = Pick<AdminBotServiceStore, "getLabMember" | "listLabMembers" | "recordAudit">;
type OwnsPaper = (member: AdminBotLabMember, paper: AdminBotPaperRecord) => boolean;

const failure = (status: number, message: string) => ({
  ok: false as const,
  status,
  error: { message },
});

// The directory sync stores channel names as Slack shows them, sometimes with the leading "#".
function channelKey(name: string): string {
  return name.replace(/^#/u, "").trim().toLowerCase();
}

/**
 * Who an export may name.
 *
 * `do_not_contact` is always out: it is the admins' "never message or name this person" flag, and a
 * copied guest list is exactly a way to message them. Alumni are out unless the viewer asks for
 * them, because the everyday use is scheduling the current lab and an old address is the one most
 * likely to bounce; the alumni event is the case for asking. The viewer is out because nobody needs
 * to import themselves.
 */
function contactsExportIncludes(
  member: AdminBotLabMember,
  viewerId: string,
  includeAlumni: boolean,
): boolean {
  return (
    member.id !== viewerId &&
    !member.do_not_contact &&
    (includeAlumni || !adminBotIsAlumniMember(member))
  );
}

// A project still being worked on: once its presentation is confirmed, its group has dispersed.
function ongoing(paper: AdminBotPaperRecord): boolean {
  return !paper.artifacts?.completed_at;
}

/**
 * The Collaborate tab's contacts export.
 *
 * Without a group it answers which groups the viewer may pick. With one of `channel`, `project`,
 * `type` (repeatable) or `member` (repeatable) it answers that group's members with both addresses
 * chosen. `alumni=1` lets alumni in. It reads only the local roster and paper ledger: channel
 * membership is what the Slack directory sync last stored, so this never calls Slack.
 *
 * A member may export a Slack channel or a project only if they are in it themselves. The roster
 * hides who is in which channel, but somebody in a channel can read its member list in Slack, and
 * somebody on a project knows their coauthors, so this reveals nothing new. Admins may pick any.
 * Hand-picked people and member types need no such rule: the roster already shows every member's
 * addresses to every member.
 */
export function exportLabSharingContacts(
  store: ContactsStore,
  ownsPaper: OwnsPaper,
  allPapers: () => readonly AdminBotPaperRecord[],
  memberId: string,
  params: URLSearchParams,
):
  | { ok: true; status: 200; payload: ContactsExportGroups | ContactsExportResult }
  | ReturnType<typeof failure> {
  const viewer = store.getLabMember(memberId);
  if (!viewer) {
    return failure(403, "A member session is required.");
  }
  const asked = {
    channel: params.getAll("channel"),
    project: params.getAll("project"),
    type: params.getAll("type"),
    member: params.getAll("member"),
  };
  const kinds = (Object.keys(asked) as ContactsExportGroupKind[]).filter(
    (kind) => asked[kind].length,
  );
  if (kinds.length > 1) {
    return failure(400, "Pick one kind of group.");
  }
  if (asked.channel.length > 1 || asked.project.length > 1) {
    return failure(400, "Pick one channel or project.");
  }
  if (asked.member.length > CONTACTS_EXPORT_MAX_PEOPLE) {
    return failure(400, `Pick at most ${CONTACTS_EXPORT_MAX_PEOPLE} people.`);
  }
  const includeAlumni = params.get("alumni") === "1";
  const isAdmin = adminBotIsAdminOrAbove(viewer.privilege_level);
  const viewerChannels = new Set((viewer.slack_channels ?? []).map(channelKey));
  const members = store
    .listLabMembers()
    .filter((member) => contactsExportIncludes(member, memberId, includeAlumni));

  const kind = kinds[0];
  if (!kind) {
    const papers = allPapers().filter(
      (paper) => ongoing(paper) && (isAdmin || ownsPaper(viewer, paper)),
    );
    return {
      ok: true,
      status: 200,
      payload: contactsExportGroups(members, papers, ownsPaper, viewerChannels, isAdmin),
    };
  }

  let group: ContactsExportResult["group"];
  let inGroup: AdminBotLabMember[];
  if (kind === "channel") {
    const key = channelKey(asked.channel[0] ?? "");
    if (!key || key.length > 80) {
      return failure(400, "Pick a channel.");
    }
    if (!isAdmin && !viewerChannels.has(key)) {
      return failure(403, "You can export a channel you are in.");
    }
    group = { kind, key, label: `#${key}` };
    inGroup = members.filter((member) =>
      (member.slack_channels ?? []).some((name) => channelKey(name) === key),
    );
  } else if (kind === "project") {
    const id = asked.project[0] ?? "";
    // One answer for "no such project" and "not yours", so ids cannot be probed.
    const paper = allPapers().find((candidate) => candidate.id === id);
    if (!paper || (!isAdmin && !ownsPaper(viewer, paper))) {
      return failure(403, "You can export a project you are on.");
    }
    group = { kind, key: paper.id, label: paper.title };
    inGroup = members.filter((member) => ownsPaper(member, paper));
  } else if (kind === "type") {
    const known = new Map<string, string>(
      CONTACTS_EXPORT_MEMBER_TYPES.map((entry) => [entry.value, entry.label]),
    );
    const wanted = [...new Set(asked.type.map((type) => type.trim().toLowerCase()))];
    if (wanted.some((type) => !known.has(type))) {
      return failure(400, "Unknown member type.");
    }
    group = {
      kind,
      key: wanted.join(","),
      label: wanted.map((type) => known.get(type)).join(", "),
    };
    inGroup = members.filter((member) => {
      const tokens = adminBotMemberTypeTokens(member.member_type);
      return wanted.some((type) => tokens.includes(type));
    });
  } else {
    const wanted = new Set(asked.member);
    group = { kind, key: "people", label: "Chosen people" };
    // Anyone not in `members` (opted out, or alumni without the option) is left out without a
    // word: naming them would tell the viewer who has opted out.
    inGroup = members.filter((member) => wanted.has(member.id));
  }

  const contacts: ContactsExportResult["contacts"] = [];
  const unreachable: ContactsExportResult["unreachable"] = [];
  for (const member of inGroup.toSorted(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  )) {
    const row = contactsExportRow(member);
    if (row) {
      contacts.push(row);
    } else {
      unreachable.push({ id: member.id, name: member.name });
    }
  }
  // Who pulled which group, and how many: enough to answer "who has these addresses" later. The
  // addresses themselves stay out of the log, which is read more widely than the roster.
  store.recordAudit({
    id: `aud_${randomUUID()}`,
    timestamp: new Date().toISOString(),
    type: "lab_contacts.exported",
    actor: memberId,
    details: {
      group_kind: group.kind,
      group: group.key,
      count: contacts.length,
      ...(includeAlumni ? { alumni: true } : {}),
    },
  });
  return { ok: true, status: 200, payload: { group, contacts, unreachable } };
}

function contactsExportGroups(
  members: readonly AdminBotLabMember[],
  papers: readonly AdminBotPaperRecord[],
  ownsPaper: OwnsPaper,
  viewerChannels: ReadonlySet<string>,
  isAdmin: boolean,
): ContactsExportGroups {
  const channelCounts = new Map<string, number>();
  for (const member of members) {
    // A member listed twice under "#x" and "x" still counts once.
    for (const key of new Set((member.slack_channels ?? []).map(channelKey))) {
      if (key && (isAdmin || viewerChannels.has(key))) {
        channelCounts.set(key, (channelCounts.get(key) ?? 0) + 1);
      }
    }
  }
  const channels: ContactsExportGroup[] = [...channelCounts]
    .map(([key, count]) => ({ key, label: `#${key}`, count }))
    .toSorted((a, b) => a.key.localeCompare(b.key));
  const projects: ContactsExportGroup[] = papers
    .map((paper) => ({
      key: paper.id,
      label: paper.title,
      count: members.filter((member) => ownsPaper(member, paper)).length,
    }))
    .filter((group) => group.count > 0)
    .toSorted((a, b) => a.label.localeCompare(b.label));
  const types: ContactsExportGroup[] = CONTACTS_EXPORT_MEMBER_TYPES.map((entry) => ({
    key: entry.value,
    label: entry.label,
    count: members.filter((member) =>
      adminBotMemberTypeTokens(member.member_type).includes(entry.value),
    ).length,
  })).filter((group) => group.count > 0);
  const people = members
    .map((member) => ({ id: member.id, name: member.name }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return { channels, projects, types, people };
}
