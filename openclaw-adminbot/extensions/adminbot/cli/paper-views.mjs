import { ApiError } from "./client.mjs";

function handle(value) {
  if (typeof value !== "string") return null;
  const match = value
    .trim()
    .match(/^(?:https?:\/\/(?:www\.)?(?:x|twitter)\.com\/|@)?([A-Za-z0-9_]{1,15})\/?$/i);
  return match ? "@" + match[1] : null;
}

function credits(paper) {
  const links = paper.author_links ?? [];
  const names = paper.authors ?? [];
  return names.map((name, i) => {
    // Never attach a handle to the wrong person when links are sparse or reordered.
    const link =
      names.indexOf(name) === names.lastIndexOf(name) &&
      links.filter((item) => item.name === name).length === 1
        ? links.find((item) => item.name === name)
        : null;
    return {
      position: i + 1,
      name: typeof name === "string" && !name.includes("@") ? name.trim() || null : null,
      linked_member: Boolean(link?.member_id),
      paper_x_handle: handle(link?.twitter),
    };
  });
}

export function paperView(view, result) {
  if (view === "social") {
    if (!Array.isArray(result?.papers)) throw new Error("Missing paper overview");
    const papers = result.papers.flatMap((p) => {
      if (p.closed || p.cycle_closed || typeof p.paper_id !== "string") return [];
      const tasks = (p.social_queue ?? []).flatMap(({ platform, stage, status }) => {
        if (
          !["x", "linkedin"].includes(platform) ||
          !["proofread", "draft", "circulated", "approved", "finalized"].includes(status)
        )
          return [];
        return [
          {
            platform,
            status,
            stage: ["arxiv", "attendance", "acceptance", "poster"].includes(stage) ? stage : null,
          },
        ];
      });
      return tasks.length ? [{ paper_id: p.paper_id, tasks }] : [];
    });
    return { paper_count: papers.length, papers };
  }
  if (view === "authors" && result?.paper?.id && Array.isArray(result.drafts)) {
    const { paper, drafts, missing_acceptance_details } = result;
    return {
      id: paper.id,
      title: paper.title,
      credits: credits(paper),
      decision: paper.venue_decision ?? null,
      accepted_venue: paper.accepted_venue ?? null,
      accepted_year: paper.accepted_year ?? null,
      presentation_type: paper.presentation_type ?? null,
      missing_acceptance_details: missing_acceptance_details ?? null,
      social_drafts: drafts
        .filter((d) => d.status !== "superseded")
        .map((d) => ({
          platform: d.platform,
          stage: d.x_thread?.stage ?? null,
          status: d.status,
        })),
    };
  }
  if (view === "follow-ups" && Array.isArray(result?.papers) && Array.isArray(result.drafts)) {
    if (!result.venue && Array.isArray(result.venues)) {
      return {
        venues: result.venues.map(({ label, accepted, pending }) => ({ label, accepted, pending })),
      };
    }
    return {
      venue: result.venue,
      paper_count: result.paper_count,
      acceptance_sheet_configured: result.acceptance_sheet_configured,
      papers: result.papers.map(({ id, title, summary }) => ({
        id,
        title,
        has_summary: Boolean(summary?.trim()),
      })),
      outreach: result.drafts.map(({ label, stage, channel, paper_ids, sendable, needs_edit }) => ({
        label,
        stage,
        channel,
        paper_ids,
        sendable,
        needs_edit,
      })),
    };
  }
  throw new ApiError("INVALID_RESPONSE", "Expected a paper or conference response from AdminBot.");
}

function address(value) {
  if (typeof value !== "string") return null;
  const email = value.trim();
  return /^[^\s@,;/<>]+@[^\s@,;/<>]+\.[a-z]{2,}$/i.test(email) ? email : null;
}

function contactReview(paper, people, contacts) {
  return credits(paper).map((credit) => {
    const name = credit.name;
    const links = (paper.author_links ?? []).filter((a) => a.name === name);
    const link =
      links.length === 1 && paper.authors.filter((n) => n === name).length === 1 ? links[0] : null;
    const member = link?.member_id ? people.get(link.member_id) : null;
    const email = link?.member_id
      ? address(member?.correspondence_email || member?.email)
      : address(link?.email);
    const drive = link?.member_id
      ? address(member?.calendar_email || member?.email || member?.correspondence_email)
      : email;
    const profile = handle(member?.twitter_url);
    const conflict = Boolean(
      profile &&
      credit.paper_x_handle &&
      profile.toLowerCase() !== credit.paper_x_handle.toLowerCase(),
    );
    const x = conflict ? null : (credit.paper_x_handle ?? profile);
    const gaps = [];
    if (!email) gaps.push("contact email");
    if (credit.position <= 2 && !drive) gaps.push("Google account for the shared Doc");
    if (!x) gaps.push(conflict ? "conflicting X handles" : "X handle or preference for name only");
    return {
      position: credit.position,
      name,
      member_id: member?.id ?? null,
      email_on_file: Boolean(email),
      ...(credit.position <= 2 ? { doc_address_on_file: Boolean(drive) } : {}),
      x_handle: x,
      check: gaps,
      ...(contacts
        ? { contact_email: email, ...(credit.position <= 2 ? { doc_address: drive } : {}) }
        : {}),
    };
  });
}

function checklist(row, drafts) {
  if (!row) return null;
  const { provided_count: done, required_count: total, missing_slots: missing } = row;
  const paused = row.closed || row.cycle_closed || row.dormant;
  const fields = [];
  const approval = [];
  if (!paused)
    for (const slot of missing) {
      const platform = slot === "x_draft" ? "x" : slot === "linkedin_draft" ? "linkedin" : null;
      if (platform && drafts.some((d) => d.platform === platform)) approval.push(platform);
      else fields.push(slot);
    }
  return {
    done,
    total,
    percent: total > 0 ? Math.round((100 * done) / total) : null,
    status: paused
      ? "closed_or_dormant"
      : fields.length
        ? "actionable"
        : approval.length
          ? "review"
          : total > 0 && done === total
            ? "checklist_complete"
            : "waiting",
    actionable: fields,
    review_saved_drafts: approval,
  };
}

export async function conferencePlan(result, values, read) {
  const summary = paperView("follow-ups", result);
  if (!summary.venue || summary.paper_count !== summary.papers.length)
    throw new ApiError("INVALID_RESPONSE", "Conference list is incomplete. Refresh the venue.");
  const offset = Number(values.offset ?? 0);
  const page = summary.papers.slice(offset, offset + 15);
  const papers = [];
  const requestsByMember = new Map();
  if (page.length) {
    // Keep authorization on the service. No alternate identity, retries or write calls.
    const overview = await read("get-papers-slot-overview");
    const directory = await read("get-lab-members");
    const people = new Map(directory.members.map((person) => [person.id, person]));
    for (const entry of page) {
      const raw = await read("get-papers-by-papers-id-slots", { papers_id: entry.id });
      if (
        raw?.paper?.id !== entry.id ||
        raw.paper.title !== entry.title ||
        raw.paper.venue_decision !== "accept"
      )
        throw new ApiError(
          "INVALID_RESPONSE",
          "A paper changed during the read. Refresh the venue.",
        );
      const detail = paperView("authors", raw);
      const credits = contactReview(raw.paper, people, values.contacts);
      const progress = checklist(
        overview.papers.find((row) => row.paper_id === entry.id),
        detail.social_drafts,
      );
      const follow_up_drafts = [];
      if (progress && progress.status !== "closed_or_dormant") {
        const lead = credits[0]?.member_id;
        const byRecipient = new Map();
        for (const credit of credits) {
          if (!credit.check.length || !credit.name) continue;
          const recipient = credit.member_id ?? lead;
          if (!recipient) continue;
          const requests = byRecipient.get(recipient) ?? [];
          requests.push(
            (credit.member_id ? "your" : credit.name + "’s") + " " + credit.check.join(" and "),
          );
          byRecipient.set(recipient, requests);
        }
        for (const [recipient_member_id, requests] of byRecipient) {
          const existing = requestsByMember.get(recipient_member_id) ?? [];
          existing.push({ paper_id: entry.id, title: entry.title, requests });
          requestsByMember.set(recipient_member_id, existing);
          follow_up_drafts.push({
            recipient_member_id,
            message:
              "Hi! For “" +
              entry.title +
              "”, could you confirm " +
              requests.join(", ") +
              " in AdminBot? Thanks!",
          });
        }
      }
      papers.push({
        ...entry,
        progress,
        arxiv_on_file: /^https:\/\/arxiv\.org\/abs\/\d{4}\.\d{4,5}(v\d+)?$/.test(
          raw.paper.artifacts?.arxiv_url ?? "",
        ),
        credits,
        missing_acceptance_details: detail.missing_acceptance_details,
        social_drafts: detail.social_drafts,
        follow_up_drafts,
      });
    }
  }
  return {
    ...summary,
    papers,
    offset,
    next_offset: offset + page.length < summary.paper_count ? offset + page.length : null,
    repeated_recipients: [...requestsByMember]
      .filter(([, items]) => items.length > 1)
      .map(([member_id, items]) => ({ member_id, paper_ids: items.map((item) => item.paper_id) })),
    review: [
      "Review past outreach and combine requests per recipient across all pages. Drafts are unsent.",
      "Confirm public links, figures, author order and institutional credits before approval.",
      "Keep event details separate until confirmed.",
    ],
  };
}
