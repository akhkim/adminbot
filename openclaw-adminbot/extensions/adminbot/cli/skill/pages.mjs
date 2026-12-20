// Renders skill/pages.md: every operation in the OpenAPI document, grouped under the website
// page that uses it, so an agent can go from "the Onboarding page" to an operation ID.
// generate-client.mjs writes it and `--check` fails on drift or on a route no page claims.

// [page title, website path, who sees it, path pattern]. First match wins, so specific first.
const PAGES = [
  [
    "API tokens and CLI sign-in (My Profile)",
    "/profile",
    "you",
    /^\/auth\/(api-tokens|device|device-token|pair-device)/u,
  ],
  [
    "Registrations (sign-up approvals)",
    "/registrations",
    "admin; approve/reject = head professor only",
    /^\/auth\/(registrations|signup|claim|roster)/u,
  ],
  ["Account and session", "-", "you", /^\/(auth\/|openapi\.json$|$)/u],
  [
    "Pending actions (approvals queue)",
    "/pending-actions",
    "admin",
    /^\/(proposals|approvals|actions|audit|adminbot|admin\/queue-counts|activity)/u,
  ],
  [
    "Onboarding",
    "/onboarding",
    "admin",
    /^\/(onboarding|membership\/sheet)|^\/lab\/members\/\{[^}]+\}\/onboarding|^\/members\/(dcs-roster|roster-sync|slack-roster)/u,
  ],
  ["Member requests", "/members (requests)", "admin", /^\/lab\/members\/requests/u],
  [
    "OpenReview reports (My Profile)",
    "/profile",
    "admin",
    /^\/lab\/openreview\/(connect|exports|report)$/u,
  ],
  [
    "Profile overview (completeness)",
    "/profile-overview",
    "admin",
    /^\/members\/(profile-overview|mandatory-fields)/u,
  ],
  [
    "Members, roster and member map",
    "/members",
    "member (edits: admin)",
    /^\/(lab\/members|lab\/practice-accounts|lab\/scheduled-member-changes|members|member-map|lab_stats|lab\/location|nudges)/u,
  ],
  [
    "Member page: email replies and plain-language field updates",
    "/members",
    "admin",
    /^\/(email\/threads|field-updates)/u,
  ],
  ["Badges", "/badges", "admin", /^\/badges/u],
  ["Reimbursements", "/reimbursements", "anyone", /^\/reimbursement(s|-claims|-library|-usage)/u],
  [
    "Settings, automation and ops",
    "/settings",
    "admin",
    /^\/(settings|automation|ops|slack|usage|ui\/tab-visits|ui\/errors)/u,
  ],
  [
    "Notification drafts",
    "/notification-drafts",
    "admin",
    /^\/(tools\/notification-drafts|notifications)/u,
  ],
  ["Opportunities", "/opportunities", "anyone", /^\/opportunities/u],
  [
    "Signatures, rec letters, meeting requests (logistics)",
    "/signatures, /rec-letters, /meeting-requests",
    "member (queues: admin)",
    /^\/logistics/u,
  ],
  ["Meetings", "/meetings", "member", /^\/(meetings|meeting-checkins|lab\/meetings|slides|m\/)/u],
  ["Workshop nudges", "/workshop-nudges", "admin", /^\/workshop-nudges/u],
  ["Mailing list", "/mailing-list", "admin", /^\/papers\/(mailing-list|outreach)/u],
  [
    "My work (your papers, weekly notes, checklist)",
    "/my-work",
    "member",
    /^\/(my\/projects|papers\/slot-overview|papers\/slot-reminder|papers\/\{[^}]+\}\/(slots|weekly-updates|progress))/u,
  ],
  ["Talk leaderboard", "/talk-leaderboard", "member", /^\/cv\/talk-leaderboard/u],
  ["Lab projects", "/lab-projects", "admin", /^\/lab\/projects/u],
  [
    "Active papers, OpenReview, announcements, grant report, professor desk",
    "/papers, /announcements, /grant-report, /professor, /arr-eligible-reviewers",
    "admin",
    /^\/(papers|openreview|lab-papers|cv)/u,
  ],
  ["Conference papers", "/conference-papers", "anyone", /^\/(venue-papers|conferences)/u],
  ["Poster printing (Conference papers)", "/conference-papers", "admin", /^\/poster-printing/u],
  // The PDF Reference Checker is part of the PaperMentor page.
  [
    "PaperMentor (review a zip, check references)",
    "/papermentor",
    "member",
    /^\/(papermentor\/reviews|reference-(check|scans))/u,
  ],
  ["Calendar", "/calendar", "admin", /^\/calendar/u],
  [
    "Deadlines",
    "/deadlines",
    "anyone (proposals: member)",
    /^\/(deadlines|deadline-|internal\/deadlines|public\/deadline|venue-picker)/u,
  ],
  ["Collaborator chat requests", "/lab-sharing", "admin", /^\/collaborator-chats/u],
  ["Lab sharing", "/lab-sharing", "member", /^\/lab-sharing/u],
  ["Events and travel", "/events", "full members", /^\/(events|travel)/u],
  ["Chat and guidebook", "/chat", "member", /^\/(local-chat|guidebook|feedback)/u],
  [
    "Profile (your record, photo, location, privacy)",
    "/profile",
    "you",
    /^\/(profile|avatars|privacy|sensitive-info|member-drafts|drive|me\/practice)/u,
  ],
];
const METHODS = new Set(["get", "post", "put", "patch", "delete"]);

export function renderPages(spec) {
  const groups = new Map(PAGES.map(([title]) => [title, []]));
  const unmatched = [];
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (!METHODS.has(method)) {
        continue;
      }
      const page = PAGES.find((rule) => rule[3].test(path));
      const dryRun = JSON.stringify(op).includes('"dry_run"');
      const row = `| \`${op.operationId}\` | ${method.toUpperCase()} \`${path}\`${dryRun ? " (dry-run)" : ""} |`;
      if (page) {
        groups.get(page[0]).push(row);
      } else {
        unmatched.push(`${method.toUpperCase()} ${path}`);
      }
    }
  }
  if (unmatched.length) {
    throw new Error(
      `No skill page claims these routes; add a rule to skill/pages.mjs:\n${unmatched.join("\n")}`,
    );
  }
  let out =
    "# AdminBot pages → API operations\n\n" +
    "Generated by skill/pages.mjs from the CLI's OpenAPI document. Do not edit by hand.\n" +
    "Run any row with `adminbot call OPERATION_ID [flags]`; see its flags with `adminbot schema OPERATION_ID`.\n" +
    '"(dry-run)" = the operation takes `dry_run`; the CLI previews unless you add `--live`.\n' +
    "GET = read. POST/PUT/PATCH/DELETE = change something (except `post-guidebook-ask` and `*-preview`, which only read). " +
    "Paths ending in `/run` start a job that may message people.\n";
  for (const [title, site, who] of PAGES) {
    const rows = groups.get(title);
    if (rows.length) {
      out += `\n## ${title}\n\nWebsite: \`${site}\` · Who: ${who}\n\n| Operation ID | Route |\n| --- | --- |\n${rows.toSorted().join("\n")}\n`;
    }
  }
  return out;
}
