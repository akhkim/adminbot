// Subject hints only. No message can authorize a decision, send or archive.
function category(subject) {
  if (
    /\b(?:confidential|internal|password|verification|invitation(?=:)|reviewer|meta.review|rebuttal|decision|openreview|passcode|recovery|reset)\b/iu.test(
      subject,
    )
  )
    return null;
  if (/\b(?:linkedin|social media|twitter|tweet|x (?:post|thread|draft))\b/iu.test(subject))
    return "social";
  if (
    /\b(?:newsletter|research round.up|cs connect|ellis edge|minerva minute|insights blog|arts & science stories|year in review|cooperative ai intro course|founded by u of t alumni)\b/iu.test(
      subject,
    )
  )
    return "newsletter";
  if (
    /\b(?:paper announcement|public paper|publication announcement|new preprint|arxiv announcement)\b/iu.test(
      subject,
    )
  )
    return "paper";
  return null;
}

export function outreachMail(data, source) {
  const member = source === "member";
  const rows = member ? data.threads : data.reviews;
  if (!Array.isArray(rows)) throw new Error("Expected a mail list from AdminBot");
  const groups = { newsletter: [], social: [], paper: [] };
  const seen = new Set();
  let scanned = 0;
  function add(id, thread, subject, date) {
    scanned++;
    if (!id || seen.has(id) || typeof subject !== "string") return;
    seen.add(id);
    const group = category(subject);
    if (group) groups[group].push({ message_id: id, thread_id: thread, subject, date });
  }
  for (const row of rows) {
    if (member) {
      for (const message of row.messages) {
        if (message.from_us === false) add(message.id, row.id, message.subject, message.date);
        else scanned++;
      }
    } else add(row.message_id, row.thread_id, row.subject, row.updated_at);
  }
  return {
    source,
    scanned,
    groups,
    ...(member
      ? { member_id: data.member_id, lookback_days: 365, at_search_limit: scanned >= 60 }
      : { next_offset: data.next_offset ?? null }),
    note: "Private subject matches only. Check the original and confirmed venue decision before drafting. No sends or changes.",
  };
}
