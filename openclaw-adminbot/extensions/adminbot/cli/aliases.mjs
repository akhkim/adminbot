// Human conveniences only. These point at generated operation IDs, contain no
// URLs or schemas, and never implement server business rules.
export const aliases = {
  "mail outreach": { operation: "get-email-threads", mailQueue: "member" },
  "mail review": { operation: "get-automation-email-review", mailQueue: "review" },
  "announcements show": { operation: "get-announcements" },
  "announcements publish": { operation: "post-announcements" },
  "profile admissions": { operation: "put-lab-members-by-members-id", admissions: true },
  "auth login": { operation: "post-auth-login" },
  "auth whoami": { operation: "get-auth-session" },
  permissions: { operation: "get-auth-session" },
  "auth status": { operation: "get-auth-session" },
  "auth logout": { operation: "post-auth-logout" },
  "auth tokens list": { operation: "get-auth-api-tokens" },
  "auth tokens revoke": { operation: "delete-auth-api-tokens-by-api-tokens-id" },
  "auth tokens revoke-all": { operation: "post-auth-api-tokens-revoke-all" },
  "my projects": { operation: "get-my-projects" },
  "my notes": { operation: "get-my-projects-by-projects-id-weekly-updates" },
  "work list": { operation: "get-papers-slot-overview" },
  "work update": {
    operation: "post-papers-by-papers-id-weekly-updates",
    flags: { note: "body", week: "week_start" },
  },
  "work history": { operation: "get-papers-by-papers-id-weekly-updates" },
  "papers plan": { operation: "get-papers-outreach", view: "plan" },
  "papers authors": { operation: "get-papers-by-papers-id-slots", view: "authors" },
  "papers follow-ups": { operation: "get-papers-outreach", view: "follow-ups" },
  "tasks list": { operation: "get-papers-by-papers-id-slots" },
  "tasks update": {
    operation: "put-papers-by-papers-id-slots-by-slots-id",
    flags: { link: "url", value: "value_text", note: "value_note" },
    negativeFlags: { pending: "done" },
  },
  "papers add-external": { operation: "patch-papers-by-papers-id-external-author" },
  "papers progress": {
    operation: "patch-papers-by-papers-id-progress",
    flags: { step: "current_step" },
  },
  // Creating and editing both use POST, so the generic command names otherwise collide.
  "calendar events create": { operation: "post-calendar-events" },
  "calendar events edit": { operation: "post-calendar-events-by-events-id" },
  "proposals approve": {
    operation: "post-approvals-by-approvals-id-approve",
    flags: { hash: "payload_hash" },
  },
  "proposals execute": { operation: "post-actions-by-actions-id-execute" },
};
