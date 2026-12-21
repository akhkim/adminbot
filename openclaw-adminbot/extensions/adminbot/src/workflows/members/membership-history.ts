import { adminBotIsAlumniMember, type AdminBotLabMember } from "../../contracts/actions.js";

function month(value?: string): string | undefined {
  return value?.match(/^\d{4}-(?:0[1-9]|1[0-2])(?=$|-\d\d$)/u)?.[0];
}

/** Keep prior periods on the stored record. Roster dates span the first join to the latest exit. */
export function reconcileMembershipHistory(
  previous: AdminBotLabMember | undefined,
  next: AdminBotLabMember,
): void {
  // Full profile saves can echo old data. Only the stored row can supply history.
  delete next.membership_history;
  if (!previous) {
    return;
  }
  const history = previous.membership_history ?? [];
  if (history.length) {
    next.membership_history = history;
  }
  const wasAlumni = adminBotIsAlumniMember(previous);
  const alumni = adminBotIsAlumniMember(next);
  const now = next.updated_at.slice(0, 7);
  const start = history.at(-1)?.resumed_month ?? month(previous.joined_month);
  const joined = month(next.joined_month);
  const earliest = month(previous.joined_month);
  const returning = wasAlumni && !alumni && next.status !== "external";
  if ((returning || history.length) && earliest && (!joined || earliest < joined)) {
    next.joined_month = previous.joined_month;
  }
  if (!wasAlumni && alumni) {
    const end = month(next.graduated_month);
    if (!end || end > now || (start && end < start)) {
      next.graduated_month = now;
    }
  }
  if (!returning) {
    return;
  }

  // An old alumni record may have no known exit. Never turn its last profile edit into one.
  const end = month(previous.graduated_month);
  const closed = end && end <= now && (!start || end >= start) ? end : undefined;
  const resumed =
    joined && joined !== earliest && joined <= now && joined >= (closed ?? start ?? "")
      ? joined
      : now;
  next.membership_history = [
    ...history,
    {
      ...(start ? { joined_month: start } : {}),
      ...(closed ? { graduated_month: closed } : {}),
      resumed_month: resumed,
    },
  ];
  // A new planned end can accompany the return. Never reopen the old graduation reminder.
  const planned = month(next.graduated_month);
  if (!planned || planned === end || planned < resumed) {
    next.graduated_month = "";
  }
}
