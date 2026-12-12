import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import { t } from "../../../i18n/index.ts";
import { buildExternalLinkRel, EXTERNAL_LINK_TARGET } from "../../external-link.ts";
import { renderSkeleton } from "../../loading/skeleton.ts";
import type {
  MeetingAttendanceNudgePreview,
  MeetingAttendanceNudgeResult,
  MeetingAttendee,
  MeetingCheckin,
  MeetingCheckinAttendance,
  MeetingCheckinBoard,
  MeetingCheckinEntries,
  MeetingCheckinException,
  MeetingCheckinExceptionInput,
  MeetingCheckinLink,
  MeetingCheckinLinkInput,
  MeetingCheckinSetupRow,
  MeetingCheckinSyncFlag,
  MeetingCheckinSyncResult,
  MeetingCheckinUpcoming,
  MeetingRecord,
  MeetingRosters,
  MeetingSeries,
  MeetingSeriesPages,
} from "../api/meetings.ts";
// Meeting Recordings: what was recorded, who was there, and what the local model made of it.
//
// Recordings are grouped by the meeting they belong to: one dropdown per recurring title ("Weekly
// Lab Meeting", "Reading Group"), the lab's weekly meeting first and the rest newest first (the
// service orders them), each holding every recording of that meeting newest first. A flat list
// made a weekly meeting's history a scroll through everyone else's, and made a once-a-term meeting
// impossible to find at all.
//
// The tab is still a catch-up surface first. The first series opens on arrival with its newest
// recording unfolded, so somebody who missed Tuesday sees the recording and the summary without a
// click; every other series is read only when it is opened. Attendance is secondary and folded
// into a <details>. Two audiences share one view -- a member sees their own attendance line and a
// headcount, an admin sees the roster and can correct it -- and the difference comes from what the
// service returned, not from a branch here. `viewerIsAdmin` only decides whether the editing
// affordances render; it is never what keeps a roster off a member's screen.
//
// The forms are uncontrolled and read through FormData on submit. Every other draft in this UI is
// held in AppViewState so a re-render cannot wipe half-typed input, but that rule exists for
// surfaces that re-render underneath the typist (a roster reloading, a notice arriving). Nothing
// polls here: the list is fetched once when the tab opens, so the DOM is a safe place for the two
// fields of an admin's recovery form.
import { renderDateControl } from "../date-control.ts";

export type MeetingsRosterMember = { id: string; name: string };

export type AdminBotMeetingsProps = {
  /** The index of recurring meetings, the weekly meeting first and then newest first. */
  series: MeetingSeries[];
  /** Each opened series' recordings so far, by series key. */
  seriesPages: MeetingSeriesPages;
  /** A series' dropdown was opened: read its recordings if they have not been read. */
  onOpenSeries: (key: string) => void;
  /** Read the next page of a series' older recordings. */
  onShowOlder: (key: string) => void;
  loading: boolean;
  saving: boolean;
  error: string | null;
  viewerIsAdmin: boolean;
  viewerMemberId: string | null;
  /** The lab roster, for the admin attendance editor. Empty for a member, who never sees one. */
  members: MeetingsRosterMember[];
  /**
   * Admin only: the rosters read so far this session, by meeting id. An admin's list rows carry a
   * headcount and no roster, so the editor draws its ticks from here.
   */
  rosters?: MeetingRosters;
  /**
   * Admin only: a meeting's attendance is about to be looked at (`opened` false -- pointer or focus
   * on its summary) or has just been unfolded (`opened` true). Fired on intent so the roster read
   * is usually back before the fold opens.
   */
  onRosterIntent?: (meetingId: string, opened: boolean) => void;
  onToggleAttendance: (meetingId: string, attendee: MeetingAttendee) => void;
  onFileMeeting: (draft: {
    topic: string;
    started_at: string;
    share_url: string;
    passcode?: string;
  }) => void;
  /**
   * The attendance nudge, admin-only. Undefined until the panel has been opened once: working out
   * who has been missing meetings reads the calendar, so it is not something to do on every load
   * of a tab most people open to watch a recording.
   */
  /**
   * Admin only: each series' check-in link (`<baseUrl>/m/<id>`) and who checked in on its latest
   * meeting day. Read when the series opens; a member's view has no such section.
   */
  checkins?: {
    entries: MeetingCheckinEntries;
    /** The AdminBot service address the public link lives on. */
    baseUrl: string;
    onLoad: (topic: string) => void;
    onSaveLink: (input: MeetingCheckinLinkInput) => void;
    onMap: (topic: string, checkinId: string, memberId: string) => void;
    /** Remove a check-in: the page is public, so a junk name can land on the list. */
    onDelete: (topic: string, checkinId: string) => void;
    /** Move or cancel one meeting; without `input`, put it back on its usual day and time. */
    onException: (topic: string, occurrenceDate: string, input?: MeetingCheckinShift) => void;
  };
  /**
   * Admin only: every series' check-in link at once -- which have one, a draft for the rest with a
   * button that creates them all -- and attendance by series and by member. Read on first open.
   */
  checkinBoard?: {
    board: MeetingCheckinBoard | undefined;
    baseUrl: string;
    onOpen: () => void;
    onCreateAll: () => void;
    /** Read the lab calendar against every link. */
    onSync: () => void;
    /** Answer a calendar flag by moving or cancelling the meeting it is about. */
    onResolve: (topic: string, occurrenceDate: string, input: MeetingCheckinShift) => void;
  };
  nudge?: {
    preview: MeetingAttendanceNudgePreview | null;
    result: MeetingAttendanceNudgeResult | null;
    busy: boolean;
    error: string | null;
    onPreview: () => void;
    onSend: () => void;
  };
};

/** A one-week move or cancellation, as the admin picks it. */
export type MeetingCheckinShift = Omit<MeetingCheckinExceptionInput, "topic" | "occurrence_date">;

function formatStart(startedAt: string): string {
  const parsed = new Date(startedAt);
  return Number.isNaN(parsed.getTime())
    ? startedAt
    : parsed.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/**
 * How long the recording runs.
 *
 * Three sources, most exact first: the length the Zoom notice stated, the transcript's own, and a
 * meeting length typed by hand. The first two are seconds and are rendered as such, because the
 * lab's recordings are routinely short -- a 98-second clip rounded to minutes reads "2 min", and
 * one under thirty seconds rounds to nothing at all and disappears from the card.
 *
 * `duration_minutes` stays the last resort rather than the first: it is the length of the
 * *meeting* somebody filed by hand, which is a different number from the length of the recording.
 */
function formatDuration(meeting: MeetingRecord): string | undefined {
  const seconds = meeting.duration_seconds ?? meeting.transcript?.duration_seconds;
  if (seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours
      ? t("adminbotMeetings.durationHours", { hours: String(hours), minutes: String(minutes) })
      : t("adminbotMeetings.duration", {
          minutes: String(minutes),
          seconds: String(seconds % 60),
        });
  }
  return meeting.duration_minutes
    ? t("adminbotMeetings.minutes", { minutes: String(meeting.duration_minutes) })
    : undefined;
}

/**
 * The passcode, rendered as text next to the link rather than appended to it.
 *
 * Zoom's own share mail puts them side by side, and a passcode pasted into the URL only works for
 * some link shapes. Showing it plainly is the version that works every time -- and it is already
 * behind a member session, so nothing is being revealed here that the page has not already earned.
 */
function renderRecordingLinks(meeting: MeetingRecord) {
  return html`
    <div class="meetings__links">
      ${meeting.recording.share_url
        ? html`<a
            class="btn btn--sm"
            href=${meeting.recording.share_url}
            target="_blank"
            rel="noreferrer noopener"
            >${t("adminbotMeetings.openZoom")}</a
          >`
        : nothing}
      ${meeting.recording.drive_url
        ? html`<a
            class="btn btn--sm"
            href=${meeting.recording.drive_url}
            target="_blank"
            rel="noreferrer noopener"
            >${t("adminbotMeetings.openDrive")}</a
          >`
        : nothing}
      ${meeting.recording.passcode
        ? html`<span class="muted"
            >${t("adminbotMeetings.passcode")}
            <code class="ab-num">${meeting.recording.passcode}</code></span
          >`
        : nothing}
    </div>
  `;
}

function renderSummary(meeting: MeetingRecord) {
  if (!meeting.summary) {
    return html`<p class="muted">
      ${meeting.transcript
        ? t("adminbotMeetings.summaryPending")
        : t("adminbotMeetings.noTranscript")}
    </p>`;
  }
  const summary = meeting.summary;
  return html`
    <p class="meetings__overview">${summary.overview}</p>
    ${summary.decisions.length
      ? html`
          <h4 class="meetings__subhead">${t("adminbotMeetings.decisions")}</h4>
          <ul class="meetings__list">
            ${summary.decisions.map((decision) => html`<li>${decision}</li>`)}
          </ul>
        `
      : nothing}
    ${summary.action_items.length
      ? html`
          <h4 class="meetings__subhead">${t("adminbotMeetings.actionItems")}</h4>
          <ul class="meetings__list">
            ${summary.action_items.map(
              (item) => html`
                <li>
                  ${item.text}
                  ${item.owner_name
                    ? html`<span class="muted"> — ${item.owner_name}</span>`
                    : nothing}
                </li>
              `,
            )}
          </ul>
        `
      : nothing}
    <!-- Said plainly, every time. A reader who does not know a summary is machine-written will
         take a transcription error for a quote from a colleague. -->
    <p class="muted meetings__provenance">
      ${t("adminbotMeetings.generatedBy", { model: summary.model })}
    </p>
  `;
}

function attendanceSourceLabel(source: MeetingAttendee["source"]): string {
  if (source === "participant_report") {
    return t("adminbotMeetings.sourceReport");
  }
  if (source === "video_snapshot") {
    return t("adminbotMeetings.sourceSnapshot");
  }
  if (source === "checkin") {
    return t("adminbotMeetings.sourceCheckin");
  }
  return source === "transcript"
    ? t("adminbotMeetings.sourceTranscript")
    : t("adminbotMeetings.sourceManual");
}

/** The member's own view: were you there, and how many people were. */
function renderOwnAttendance(meeting: MeetingRecord) {
  const own = meeting.attendees?.find((attendee) => attendee.present);
  const count = meeting.attendee_count;
  return html`
    <p class="muted">
      ${own ? t("adminbotMeetings.youAttended") : t("adminbotMeetings.youDidNotAttend")}
      ${typeof count === "number"
        ? html` · ${t("adminbotMeetings.headcount", { count: String(count) })}`
        : nothing}
    </p>
  `;
}

/**
 * Members the search can add, keyed by the text the datalist offers.
 *
 * The roster has people who share a name, and a datalist can only hand back the text that was
 * picked, so a shared name carries the member id to stay unambiguous.
 */
function addableMembers(members: readonly MeetingsRosterMember[]) {
  const counts = new Map<string, number>();
  for (const member of members) {
    const key = member.name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(
    members.map((member) => [
      (counts.get(member.name.toLowerCase()) ?? 0) > 1
        ? `${member.name} (${member.id})`
        : member.name,
      member,
    ]),
  );
}

function addAttendee(
  event: SubmitEvent,
  props: AdminBotMeetingsProps,
  meetingId: string,
  addable: ReadonlyMap<string, MeetingsRosterMember>,
) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const input = form.elements.namedItem("member") as HTMLInputElement;
  const typed = input.value.trim().toLowerCase();
  const member = [...addable].find(([label]) => label.toLowerCase() === typed)?.[1];
  if (!member) {
    // A typed name that is nobody on the roster would otherwise be dropped without a word.
    input.setCustomValidity(t("adminbotMeetings.pickMember"));
    input.reportValidity();
    return;
  }
  props.onToggleAttendance(meetingId, {
    member_id: member.id,
    display_name: member.name,
    source: "manual",
    present: true,
  });
  form.reset();
}

/**
 * The admin roster editor: who was there, and a search to add whoever is missing.
 *
 * Only the people recorded as present are listed. The checklist of every member it replaced made
 * a forty-person meeting a scroll through the whole lab to find the one person an import missed;
 * that person is now added by name instead. The source beside each line is what tells an admin
 * which lines are worth checking -- a transcript-sourced roster is a list of who talked, nothing
 * more. Removing a line saves the same manual correction an unticked box did: absent, so a later
 * import cannot quietly put it back.
 *
 * The search is a native datalist, so it filters as the admin types without this view holding any
 * state -- the same uncontrolled-form rule as the rest of the tab.
 */
function renderRosterEditor(props: AdminBotMeetingsProps, meeting: MeetingRecord) {
  // The roster comes from its own read; a row that still carries one (an older service) is used
  // as is. Until one of them has it, the fold stays empty rather than saying nobody came, and
  // nothing can be added to a roster built from nothing.
  const attendees = props.rosters?.[meeting.id]?.attendees ?? meeting.attendees;
  if (!attendees) {
    return nothing;
  }
  const names = new Map(props.members.map((member) => [member.id, member.name]));
  const present = attendees
    .filter((attendee) => attendee.member_id && attendee.present)
    .map((attendee) => ({
      attendee,
      name: names.get(attendee.member_id as string) ?? attendee.display_name,
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const presentIds = new Set(present.map(({ attendee }) => attendee.member_id));
  const addable = addableMembers(props.members.filter((member) => !presentIds.has(member.id)));
  const listId = `meetings-add-${meeting.id}`;
  const guests = attendees.filter((attendee) => !attendee.member_id && attendee.present);
  return html`
    ${present.length
      ? html`<ul class="meetings__attendees">
          ${present.map(
            ({ attendee, name }) => html`
              <li class="meetings__attendee">
                <span>${name}</span>
                <span class="muted">
                  ${attendanceSourceLabel(attendee.source)}
                  ${attendee.minutes
                    ? html` ·
                      ${t("adminbotMeetings.minutes", { minutes: String(attendee.minutes) })}`
                    : nothing}
                </span>
                <button
                  class="btn btn--sm"
                  type="button"
                  aria-label=${t("adminbotMeetings.removeAttendeeNamed", { name })}
                  ?disabled=${props.saving}
                  @click=${() =>
                    props.onToggleAttendance(meeting.id, {
                      member_id: attendee.member_id,
                      display_name: attendee.display_name,
                      source: "manual",
                      present: false,
                    })}
                >
                  ${t("adminbotMeetings.removeAttendee")}
                </button>
              </li>
            `,
          )}
        </ul>`
      : html`<p class="muted">${t("adminbotMeetings.noAttendees")}</p>`}
    <form
      class="adminbot-form meetings__add-attendee"
      @submit=${(event: SubmitEvent) => addAttendee(event, props, meeting.id, addable)}
    >
      <input
        name="member"
        type="search"
        list=${listId}
        autocomplete="off"
        placeholder=${t("adminbotMeetings.addAttendeePlaceholder")}
        aria-label=${t("adminbotMeetings.addAttendeeLabel")}
        ?disabled=${props.saving}
        @input=${(event: Event) => (event.currentTarget as HTMLInputElement).setCustomValidity("")}
      />
      <datalist id=${listId}>
        ${[...addable.keys()].map((label) => html`<option value=${label}></option>`)}
      </datalist>
      <button class="btn btn--sm" type="submit" ?disabled=${props.saving}>
        ${t("adminbotMeetings.addAttendee")}
      </button>
    </form>
    ${guests.length
      ? html`<p class="muted">
          ${t("adminbotMeetings.guests", {
            names: guests.map((guest) => guest.display_name).join(", "),
          })}
        </p>`
      : nothing}
    ${renderSnapshotProvenance(meeting)}
  `;
}

/**
 * Which machine read the recording, and how much of it.
 *
 * Said for the same reason the summary names its model: a misread tile label looks exactly like a
 * correct one, and "0 of 3 frames showed tiles" is how an admin learns the dropped file was the
 * speaker view after all.
 */
function renderSnapshotProvenance(meeting: MeetingRecord) {
  const snapshots = meeting.snapshots;
  if (!snapshots) {
    return nothing;
  }
  return html`<p class="muted meetings__provenance">
    ${t("adminbotMeetings.snapshotsReadBy", {
      tiled: String(snapshots.gallery_frames),
      total: String(snapshots.checkpoints_seconds.length),
      model: snapshots.model,
    })}
  </p>`;
}

/** The prefetch handler, or none: a member's fold has nothing to read, so it listens for nothing. */
function intent(props: AdminBotMeetingsProps, meetingId: string, opened: boolean) {
  return props.viewerIsAdmin && props.onRosterIntent
    ? () => props.onRosterIntent?.(meetingId, opened)
    : undefined;
}

/**
 * One recording inside its series.
 *
 * The row leads with what someone scanning a meeting's history looks for -- when, how long, and
 * the button that plays it -- and folds the summary and attendance beneath, since a dropdown of
 * forty weeks with every summary open is a wall. `expanded` unfolds the newest recording of the
 * newest series, the one a reader catching up came for.
 */
function renderRecording(props: AdminBotMeetingsProps, meeting: MeetingRecord, expanded: boolean) {
  const duration = formatDuration(meeting);
  return html`
    <li class="meetings__recording" data-testid="meetings-recording">
      <div class="meetings__recording-head">
        <span class="meetings__recording-when">${formatStart(meeting.started_at)}</span>
        ${duration ? html`<span class="muted">${duration}</span>` : nothing}
      </div>
      ${renderRecordingLinks(meeting)}
      <details class="meetings__recording-details" ?open=${expanded}>
        <summary>${t("adminbotMeetings.recordingDetails")}</summary>
        ${renderSummary(meeting)}
        <details
          class="meetings__attendance"
          @pointerenter=${intent(props, meeting.id, false)}
          @focusin=${intent(props, meeting.id, false)}
          @toggle=${(event: Event) => {
            if ((event.currentTarget as HTMLDetailsElement).open) {
              intent(props, meeting.id, true)?.();
            }
          }}
        >
          <summary>${t("adminbotMeetings.attendance")}</summary>
          ${props.viewerIsAdmin ? renderRosterEditor(props, meeting) : renderOwnAttendance(meeting)}
        </details>
        ${meeting.notes ? html`<p class="muted">${meeting.notes}</p>` : nothing}
      </details>
    </li>
  `;
}

/** "Oct 19, 2026": the series header names a day, not a minute. */
function formatDay(startedAt: string): string {
  const parsed = new Date(startedAt);
  return Number.isNaN(parsed.getTime())
    ? startedAt
    : parsed.toLocaleDateString([], { dateStyle: "medium" });
}

/**
 * One recurring meeting: its title, how many recordings it has and when it last met, and -- once
 * opened -- every recording of it, newest first.
 *
 * The count and date come from the index, so a closed dropdown already answers "how often does
 * this meet, and did it meet this week" without reading a single recording.
 *
 * `?open` is bound to "is this the first series" rather than to held state. lit only writes the
 * attribute when that value changes, so a reader who closes the newest series keeps it closed
 * across re-renders, and one who opens an older series keeps it open.
 */
function renderSeries(props: AdminBotMeetingsProps, series: MeetingSeries, index: number) {
  const page = props.seriesPages[series.key];
  const meetings = page?.meetings ?? [];
  return html`
    <details
      class="card adminbot-card adminbot-card--wide meetings__series"
      data-testid="meetings-series"
      ?open=${index === 0}
      @toggle=${(event: Event) => {
        if ((event.currentTarget as HTMLDetailsElement).open) {
          props.onOpenSeries(series.key);
          if (props.checkins && !props.checkins.entries[series.topic]) {
            props.checkins.onLoad(series.topic);
          }
        }
      }}
    >
      <summary class="meetings__series-head">
        <span class="meetings__series-title">${series.topic}</span>
        <span class="muted meetings__series-meta">
          ${series.count === 1
            ? t("adminbotMeetings.seriesCountOne")
            : t("adminbotMeetings.seriesCount", { count: String(series.count) })}
          · ${t("adminbotMeetings.seriesLatest", { date: formatDay(series.latest_started_at) })}
        </span>
      </summary>
      ${props.checkins ? renderCheckinSection(props, props.checkins, series.topic) : nothing}
      ${page?.error ? html`<p class="callout danger" role="alert">${page.error}</p>` : nothing}
      ${!page || (page.loading && meetings.length === 0)
        ? renderSkeleton({
            count: 3,
            label: t("adminbotMeetings.seriesLoading"),
            testId: "meetings-series-loading",
          })
        : nothing}
      ${meetings.length
        ? html`<ol class="meetings__recordings">
            ${repeat(
              meetings,
              (meeting) => meeting.id,
              (meeting, position) => renderRecording(props, meeting, index === 0 && position === 0),
            )}
          </ol>`
        : nothing}
      ${page?.next_cursor
        ? html`<button
            class="btn btn--sm meetings__more"
            type="button"
            data-testid="meetings-show-older"
            ?disabled=${page.loading}
            aria-busy=${page.loading ? "true" : "false"}
            @click=${() => props.onShowOlder(series.key)}
          >
            ${page.loading
              ? t("adminbotMeetings.seriesLoading")
              : t("adminbotMeetings.showOlder", {
                  remaining: String(Math.max(0, series.count - meetings.length)),
                })}
          </button>`
        : nothing}
    </details>
  `;
}

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/** "Mondays", "Mondays and Thursdays", "Every other Monday" -- what the series' link answers to. */
export function checkinScheduleLabel(
  link: Pick<MeetingCheckinLink, "weekday" | "weekdays" | "every_weeks">,
): string {
  const days = (link.weekdays?.length ? link.weekdays : [link.weekday]).map(
    (day) => WEEKDAY_NAMES[day] ?? "",
  );
  if ((link.every_weeks ?? 1) === 2) {
    return t("adminbotMeetings.checkin.everyOther", { days: joinAnd(days) });
  }
  return joinAnd(days.map((day) => `${day}s`));
}

function joinAnd(items: string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(", ")} ${t("adminbotMeetings.checkin.and")} ${items.at(-1)}`
    : (items[0] ?? "");
}

/** "09:30" shifted by `delta` minutes, clamped to the day. */
function shiftClock(time: string, delta: number): string {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(time);
  if (!match) {
    return time;
  }
  const total = Math.min(
    24 * 60 - 1,
    Math.max(0, Number(match[1]) * 60 + Number(match[2]) + delta),
  );
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** The public address an admin pastes into the invite. */
export function meetingCheckinUrl(baseUrl: string, id: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}/m/${encodeURIComponent(id)}`;
}

function copyCheckinUrl(event: Event, url: string) {
  const button = event.currentTarget as HTMLButtonElement;
  void navigator.clipboard?.writeText(url).then(() => {
    button.textContent = t("adminbotMeetings.checkin.copied");
    setTimeout(() => {
      button.textContent = t("adminbotMeetings.checkin.copy");
    }, 1500);
  });
}

function meetingClock(iso: string, timezone: string): string {
  const options = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  try {
    return new Date(iso).toLocaleTimeString([], { ...options, timeZone: timezone });
  } catch {
    return new Date(iso).toLocaleTimeString([], options);
  }
}

/** "Mon 7 Dec" for a "YYYY-MM-DD" calendar day, whatever the viewer's zone. */
export function shortDay(date: string): string {
  const at = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(at.getTime())) {
    return date;
  }
  return at.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/**
 * The series' next meetings, each with what an admin can do to it: move it (another day, another
 * start, another Zoom room) or cancel it, and undo either. Rows and hairlines like the checklist;
 * the move form folds out under its own row so the list stays one line per week.
 */
function renderUpcoming(
  checkins: NonNullable<AdminBotMeetingsProps["checkins"]>,
  topic: string,
  link: MeetingCheckinLink,
  upcoming: readonly MeetingCheckinUpcoming[],
  busy: boolean,
) {
  if (!upcoming.length) {
    return nothing;
  }
  const row = (entry: MeetingCheckinUpcoming) => {
    const from = shortDay(entry.occurrence_date);
    const change =
      entry.state === "cancelled"
        ? html`<span class="meetings__upcoming-change cancelled">
            ${t("adminbotMeetings.checkin.cancelled")}
          </span>`
        : entry.state === "moved"
          ? html`<span class="meetings__upcoming-change moved">
              ${entry.date === entry.occurrence_date
                ? t("adminbotMeetings.checkin.movedTime", { time: entry.time })
                : t("adminbotMeetings.checkin.movedTo", {
                    day: shortDay(entry.date),
                    time: entry.time,
                  })}
              ${entry.zoom_join_url && entry.zoom_join_url !== link.zoom_join_url
                ? html` · ${t("adminbotMeetings.checkin.otherZoom")}`
                : nothing}
            </span>`
          : html`<span class="muted">${entry.time}</span>`;
    const source =
      entry.state !== "scheduled" && entry.source === "calendar"
        ? html`<span class="muted meetings__upcoming-source">
            ${t("adminbotMeetings.checkin.fromCalendar")}
          </span>`
        : nothing;
    const submitMove = (event: Event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget as HTMLFormElement);
      const value = (name: string) => {
        const field = data.get(name);
        return typeof field === "string" ? field.trim() : "";
      };
      const zoom = value("zoom_join_url");
      checkins.onException(topic, entry.occurrence_date, {
        kind: "moved",
        date: value("date") || entry.occurrence_date,
        time: value("time") || entry.time,
        ...(zoom ? { zoom_join_url: zoom } : {}),
      });
    };
    const actions =
      entry.state === "scheduled"
        ? html`<details class="meetings__upcoming-move">
              <summary class="btn btn--sm" data-testid="meetings-upcoming-move">
                ${t("adminbotMeetings.checkin.move")}
              </summary>
              <form
                class="adminbot-form"
                aria-label=${t("adminbotMeetings.checkin.moveTitle", { day: from })}
                @submit=${submitMove}
              >
                <div class="meetings__checkin-fields">
                  <label class="adminbot-form__field">
                    <span>${t("adminbotMeetings.checkin.moveDate")}</span>
                    ${renderDateControl(
                      html`<input
                        name="date"
                        type="date"
                        required
                        .value=${live(entry.occurrence_date)}
                      />`,
                    )}
                  </label>
                  <label class="adminbot-form__field">
                    <span>${t("adminbotMeetings.checkin.moveTime")}</span>
                    <input name="time" type="time" required .value=${live(entry.time)} />
                  </label>
                </div>
                <label class="adminbot-form__field">
                  <span>${t("adminbotMeetings.checkin.moveZoom")}</span>
                  <input name="zoom_join_url" type="url" placeholder=${link.zoom_join_url} />
                  <small class="muted">${t("adminbotMeetings.checkin.moveZoomHint")}</small>
                </label>
                <div class="adminbot-form__actions">
                  <button class="btn btn--sm primary" type="submit" ?disabled=${busy}>
                    ${t("adminbotMeetings.checkin.moveSave")}
                  </button>
                </div>
              </form>
            </details>
            <button
              class="btn btn--sm"
              type="button"
              data-testid="meetings-upcoming-cancel"
              ?disabled=${busy}
              @click=${() =>
                checkins.onException(topic, entry.occurrence_date, { kind: "cancelled" })}
            >
              ${t("adminbotMeetings.checkin.cancel")}
            </button>`
        : html`<button
            class="btn btn--sm"
            type="button"
            data-testid="meetings-upcoming-undo"
            ?disabled=${busy}
            @click=${() => checkins.onException(topic, entry.occurrence_date)}
          >
            ${t("adminbotMeetings.checkin.undo")}
          </button>`;
    return html`<li
      class="meetings__upcoming-row"
      data-state=${entry.state}
      data-testid="meetings-upcoming-row"
    >
      <span class="meetings__upcoming-day">${from}</span>
      ${change} ${source}
      <span class="meetings__upcoming-actions">${actions}</span>
    </li>`;
  };
  return html`<div class="meetings__checkin-group" data-testid="meetings-checkin-upcoming">
    <h5 class="meetings__checkin-grouphead">${t("adminbotMeetings.checkin.upcoming")}</h5>
    <ul class="meetings__upcoming">
      ${repeat(
        upcoming,
        (entry) => entry.occurrence_date,
        (entry) => row(entry),
      )}
    </ul>
  </div>`;
}

/**
 * The day's checklist: who came on time, who came late, and which lab members have not checked in.
 * "Not checked in" is the roster minus the matched check-ins, so an unmatched name stays on it
 * until an admin matches it.
 */
function renderCheckinChecklist(
  props: AdminBotMeetingsProps,
  checkins: NonNullable<AdminBotMeetingsProps["checkins"]>,
  topic: string,
  date: string,
  list: readonly MeetingCheckin[],
  busy: boolean,
  timezone: string,
  exception?: MeetingCheckinException,
) {
  const head = html`<h4 class="meetings__subhead">
    ${t("adminbotMeetings.checkin.day", { date })}
  </h4>`;
  // A cancelled week has no checklist: nobody is missing from a meeting that did not happen.
  if (exception?.kind === "cancelled") {
    return html`${head}
      <p class="meetings__checkin-shifted cancelled" data-testid="meetings-checkin-cancelled">
        ${t("adminbotMeetings.checkin.dayCancelled")}
      </p>`;
  }
  const movedLine =
    exception?.kind === "moved"
      ? html`<p class="meetings__checkin-shifted moved" data-testid="meetings-checkin-moved">
          ${t("adminbotMeetings.checkin.dayMoved", {
            day: shortDay(exception.date ?? date),
            time: exception.time ?? "",
          })}
        </p>`
      : nothing;
  const onTime = list.filter((checkin) => checkin.status !== "late");
  const late = list.filter((checkin) => checkin.status === "late");
  const arrived = new Set(
    list.flatMap((checkin) => (checkin.member_id ? [checkin.member_id] : [])),
  );
  const missing = props.members.filter((member) => !arrived.has(member.id));
  const group = (key: "onTime" | "late", rows: readonly MeetingCheckin[]) => html`<div
    class="meetings__checkin-group"
    data-testid=${`meetings-checkin-${key}`}
  >
    <h5 class="meetings__checkin-grouphead ${key}">
      ${t(`adminbotMeetings.checkin.${key}Group`, { count: String(rows.length) })}
    </h5>
    ${rows.length
      ? html`<ul class="meetings__checkins">
          ${repeat(
            rows,
            (checkin) => checkin.id,
            (checkin) => renderCheckinRow(props, checkins, topic, checkin, busy, timezone),
          )}
        </ul>`
      : html`<p class="muted meetings__checkin-none">${t("adminbotMeetings.checkin.nobody")}</p>`}
  </div>`;
  // Said in the open rather than in a tooltip, which a phone never shows.
  const locationNote = list.some((checkin) => checkin.location)
    ? html`<p class="muted" data-testid="meetings-checkin-location-note">
        ${t("adminbotMeetings.checkin.locationNote")}
      </p>`
    : nothing;
  return html`${head} ${movedLine} ${locationNote} ${group("onTime", onTime)} ${group("late", late)}
    <div class="meetings__checkin-group" data-testid="meetings-checkin-missing">
      <h5 class="meetings__checkin-grouphead missing">
        ${t("adminbotMeetings.checkin.missingGroup", { count: String(missing.length) })}
      </h5>
      ${missing.length
        ? html`<p class="meetings__checkin-missing">
            ${missing.map((member) => member.name).join(", ")}
          </p>`
        : html`<p class="muted meetings__checkin-none">
            ${t("adminbotMeetings.checkin.everyone")}
          </p>`}
    </div>`;
}

function renderCheckinRow(
  props: AdminBotMeetingsProps,
  checkins: NonNullable<AdminBotMeetingsProps["checkins"]>,
  topic: string,
  checkin: MeetingCheckin,
  busy: boolean,
  timezone: string,
) {
  // The meeting's own clock, as the person checking in saw it on the confirmation.
  const time = meetingClock(checkin.checked_in_at, timezone);
  const status =
    checkin.status === "late"
      ? t("adminbotMeetings.checkin.late")
      : t("adminbotMeetings.checkin.onTime");
  // A matched row shows the roster name; the typed text stays for rows nobody has matched yet.
  const matched = checkin.member_id
    ? props.members.find((entry) => entry.id === checkin.member_id)
    : undefined;
  const name = matched?.name ?? checkin.display_name;
  return html`<li class="meetings__checkin-row" data-testid="meetings-checkin-row">
    <span class="meetings__checkin-name">${name}</span>
    <span class="muted">${time} · ${status}</span>
    ${checkin.location
      ? html`<span class="muted">
          ${checkin.location.latitude.toFixed(4)}, ${checkin.location.longitude.toFixed(4)}
          (±${Math.round(checkin.location.accuracy_m)} m)
        </span>`
      : html`<span class="muted">${t("adminbotMeetings.checkin.noLocation")}</span>`}
    ${checkin.member_id
      ? nothing
      : html`<form
          class="meetings__checkin-map"
          data-testid="meetings-checkin-unmatched"
          @submit=${(event: Event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget as HTMLFormElement).get("member_id");
            if (typeof value === "string" && value) {
              checkins.onMap(topic, checkin.id, value);
            }
          }}
        >
          <select
            name="member_id"
            required
            aria-label=${t("adminbotMeetings.checkin.mapTo", { name: checkin.display_name })}
          >
            <option value="">${t("adminbotMeetings.checkin.unmatched")}</option>
            ${props.members.map(
              (member) => html`<option value=${member.id}>${member.name}</option>`,
            )}
          </select>
          <button class="btn btn--sm" type="submit" ?disabled=${busy}>
            ${t("adminbotMeetings.checkin.map")}
          </button>
        </form>`}
    <button
      class="meetings__checkin-remove"
      type="button"
      data-testid="meetings-checkin-remove"
      aria-label=${t("adminbotMeetings.checkin.removeLabel", { name })}
      ?disabled=${busy}
      @click=${() => {
        if (window.confirm(t("adminbotMeetings.checkin.removeConfirm", { name }))) {
          checkins.onDelete(topic, checkin.id);
        }
      }}
    >
      ${t("adminbotMeetings.checkin.remove")}
    </button>
  </li>`;
}

function renderCheckinForm(
  checkins: NonNullable<AdminBotMeetingsProps["checkins"]>,
  topic: string,
  link: MeetingCheckinOverviewLink,
  busy: boolean,
) {
  const submit = (event: Event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget as HTMLFormElement);
    const field = (name: string): string => {
      const value = data.get(name);
      return typeof value === "string" ? value.trim() : "";
    };
    const zoom = field("zoom_join_url");
    const form = event.currentTarget as HTMLFormElement;
    const weekdays = data
      .getAll("weekdays")
      .map(Number)
      .filter((day) => Number.isInteger(day));
    const firstDay = form.querySelector<HTMLInputElement>('input[name="weekdays"]');
    // A day is the one thing the native `required` cannot say for a checkbox group.
    firstDay?.setCustomValidity(weekdays.length ? "" : t("adminbotMeetings.checkin.pickDay"));
    if (!weekdays.length) {
      firstDay?.reportValidity();
      return;
    }
    if (!zoom) {
      return;
    }
    const everyWeeks = field("every_weeks") === "2" ? 2 : 1;
    const anchor = field("anchor_date");
    checkins.onSaveLink({
      topic,
      zoom_join_url: zoom,
      weekday: weekdays[0],
      weekdays,
      every_weeks: everyWeeks,
      ...(everyWeeks === 2 && anchor ? { anchor_date: anchor } : {}),
      time: field("time"),
      timezone: field("timezone"),
      window_before_min: Number(field("window_before_min")),
      window_after_min: Number(field("window_after_min")),
      ...(link && field("effective_from") ? { effective_from: field("effective_from") } : {}),
    });
  };
  const timezone = link?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const days = link?.weekdays?.length ? link.weekdays : [link?.weekday ?? 1];
  const everyWeeks = link?.every_weeks ?? 1;
  return html`<details class="adminbot-fold meetings__checkin-edit" ?open=${!link}>
    <summary>
      ${link ? t("adminbotMeetings.checkin.edit") : t("adminbotMeetings.checkin.create")}
    </summary>
    <form class="adminbot-form" data-testid="meetings-checkin-form" @submit=${submit}>
      <label class="adminbot-form__field">
        <span>${t("adminbotMeetings.checkin.zoomUrl")}</span>
        <input
          name="zoom_join_url"
          type="url"
          required
          placeholder="https://…zoom.us/j/…"
          .value=${link?.zoom_join_url ?? ""}
        />
      </label>
      <fieldset class="meetings__checkin-days" data-testid="meetings-checkin-days">
        <legend>${t("adminbotMeetings.checkin.weekday")}</legend>
        ${[1, 2, 3, 4, 5, 6, 0].map(
          (day) =>
            html`<label class="meetings__checkin-day">
              <input
                type="checkbox"
                name="weekdays"
                value=${String(day)}
                .checked=${live(days.includes(day))}
                @change=${(event: Event) =>
                  (event.currentTarget as HTMLInputElement).form
                    ?.querySelector<HTMLInputElement>('input[name="weekdays"]')
                    ?.setCustomValidity("")}
              />
              <span>${(WEEKDAY_NAMES[day] ?? "").slice(0, 3)}</span>
            </label>`,
        )}
      </fieldset>
      <div class="meetings__checkin-fields">
        <label class="adminbot-form__field">
          <span>${t("adminbotMeetings.checkin.repeats")}</span>
          <select
            name="every_weeks"
            @change=${(event: Event) => {
              const select = event.currentTarget as HTMLSelectElement;
              const anchor = select.form?.querySelector<HTMLElement>(".meetings__checkin-anchor");
              if (anchor) {
                anchor.hidden = select.value !== "2";
              }
            }}
          >
            <option value="1" ?selected=${everyWeeks === 1}>
              ${t("adminbotMeetings.checkin.everyWeek")}
            </option>
            <option value="2" ?selected=${everyWeeks === 2}>
              ${t("adminbotMeetings.checkin.everyOtherWeek")}
            </option>
          </select>
        </label>
        <label class="adminbot-form__field meetings__checkin-anchor" ?hidden=${everyWeeks !== 2}>
          <span>${t("adminbotMeetings.checkin.anchor")}</span>
          ${renderDateControl(
            html`<input name="anchor_date" type="date" .value=${live(link?.anchor_date ?? "")} />`,
          )}
        </label>
        <label class="adminbot-form__field">
          <span>${t("adminbotMeetings.checkin.time")}</span>
          <input name="time" type="time" required .value=${live(link?.time ?? "09:30")} />
        </label>
        <label class="adminbot-form__field">
          <span>${t("adminbotMeetings.checkin.timezone")}</span>
          <input name="timezone" required .value=${timezone} />
        </label>
        <label class="adminbot-form__field">
          <span>${t("adminbotMeetings.checkin.before")}</span>
          <input
            name="window_before_min"
            type="number"
            min="0"
            max="180"
            .value=${String(link?.window_before_min ?? 10)}
          />
        </label>
        <label class="adminbot-form__field">
          <span>${t("adminbotMeetings.checkin.after")}</span>
          <input
            name="window_after_min"
            type="number"
            min="0"
            max="180"
            .value=${String(link?.window_after_min ?? 5)}
          />
        </label>
      </div>
      ${link
        ? html`<label class="adminbot-form__field meetings__checkin-effective">
            <span>${t("adminbotMeetings.checkin.effectiveFrom")}</span>
            ${renderDateControl(html`<input name="effective_from" type="date" />`)}
            <small class="muted">${t("adminbotMeetings.checkin.effectiveHint")}</small>
          </label>`
        : nothing}
      <div class="adminbot-form__actions">
        <button class="btn btn--sm primary" type="submit" ?disabled=${busy}>
          ${busy ? t("adminbotMeetings.checkin.saving") : t("adminbotMeetings.checkin.save")}
        </button>
      </div>
    </form>
  </details>`;
}

type MeetingCheckinOverviewLink = NonNullable<MeetingCheckinEntries[string]["overview"]>["link"];

/**
 * Admin only: the series' check-in link with a copy button, who checked in on its latest meeting
 * day, and a match control on each name that did not resolve to a member. Rows and a hairline, no
 * box: it sits at the top of the series as the thing an admin does before the meeting.
 */
function renderCheckinSection(
  props: AdminBotMeetingsProps,
  checkins: NonNullable<AdminBotMeetingsProps["checkins"]>,
  topic: string,
) {
  const entry = checkins.entries[topic];
  if (!entry || (entry.loading && !entry.overview)) {
    return nothing;
  }
  const overview = entry.overview;
  const link = overview?.link ?? null;
  const busy = Boolean(entry.busy || entry.loading);
  const url = link ? meetingCheckinUrl(checkins.baseUrl, link.id) : "";
  const list = overview?.checkins ?? [];
  // The schedule before the last permanent change, so an admin sees why older weeks differ.
  const era = link?.history?.at(-1);
  return html`<section class="meetings__checkin" data-testid="meetings-checkin">
    ${entry.error ? html`<p class="callout danger" role="alert">${entry.error}</p>` : nothing}
    ${link
      ? html`<div class="meetings__checkin-link">
            <span class="meetings__checkin-label">${t("adminbotMeetings.checkin.title")}</span>
            <code data-testid="meetings-checkin-url">${url}</code>
            <button
              class="btn btn--sm"
              type="button"
              data-testid="meetings-checkin-copy"
              @click=${(event: Event) => copyCheckinUrl(event, url)}
            >
              ${t("adminbotMeetings.checkin.copy")}
            </button>
          </div>
          <p class="muted meetings__checkin-window">
            ${t("adminbotMeetings.checkin.window", {
              schedule: checkinScheduleLabel(link),
              start: link.time,
              from: shiftClock(link.time, -link.window_before_min),
              to: shiftClock(link.time, link.window_after_min),
              timezone: link.timezone,
            })}
          </p>
          ${era
            ? html`<p class="muted meetings__checkin-window" data-testid="meetings-checkin-was">
                ${t("adminbotMeetings.checkin.was", {
                  until: shortDay(era.until),
                  schedule: checkinScheduleLabel({
                    weekday: era.weekday,
                    weekdays: era.weekdays ?? [],
                    every_weeks: era.every_weeks ?? 1,
                  }),
                  time: era.time,
                })}
              </p>`
            : nothing}
          ${renderUpcoming(checkins, topic, link, overview?.upcoming ?? [], busy)}`
      : nothing}
    ${link && overview?.occurrence_date
      ? renderCheckinChecklist(
          props,
          checkins,
          topic,
          overview.occurrence_date,
          list,
          busy,
          link.timezone,
          overview.exception,
        )
      : nothing}
    ${renderCheckinForm(checkins, topic, link, busy)}
  </section>`;
}

/** Whether the lab calendar keeps this link, and whether its invite carries it yet. */
function renderCalendarState(calendar: MeetingCheckinLink["calendar"]) {
  if (!calendar) {
    return nothing;
  }
  const state = calendar.following ? calendar.invite : "left";
  return html`<span
    class="meetings__board-flag ${state === "left" || state === "waiting" ? "warn" : ""}"
    data-testid="meetings-board-calendar"
    >${t(`adminbotMeetings.board.calendar.${state}`)}</span
  >`;
}

/** One series in the board: its link and schedule, or the draft "create all" would save. */
function renderBoardSeriesRow(row: MeetingCheckinSetupRow, baseUrl: string) {
  if (row.link) {
    const url = meetingCheckinUrl(baseUrl, row.link.id);
    return html`<li class="meetings__board-row" data-testid="meetings-board-linked">
      <span class="meetings__board-topic">${row.topic}</span>
      <span class="muted">${checkinScheduleLabel(row.link)} · ${row.link.time}</span>
      ${renderCalendarState(row.link.calendar)}
      <button
        class="btn btn--sm meetings__board-action"
        type="button"
        @click=${(event: Event) => copyCheckinUrl(event, url)}
      >
        ${t("adminbotMeetings.checkin.copy")}
      </button>
    </li>`;
  }
  const draft = row.draft;
  const schedule = checkinScheduleLabel({
    weekday: draft.weekdays[0] ?? 1,
    weekdays: draft.weekdays,
    every_weeks: draft.every_weeks,
  });
  return html`<li class="meetings__board-row" data-testid="meetings-board-draft">
    <span class="meetings__board-topic">${row.topic}</span>
    <span class="muted">
      ${t("adminbotMeetings.board.draft", { schedule, time: draft.time })}
      ${draft.from_group_meeting ? html` · ${t("adminbotMeetings.board.fromSettings")}` : nothing}
    </span>
    ${!draft.zoom_join_url
      ? html`<span class="meetings__board-flag warn">${t("adminbotMeetings.board.noZoom")}</span>`
      : draft.zoom_from_recording
        ? html`<span class="meetings__board-flag"
            >${t("adminbotMeetings.board.zoomFromRecording")}</span
          >`
        : nothing}
  </li>`;
}

/** A member's last meetings as dots: blue on time, amber late, an empty ring missed. */
function renderAttendanceDots(recent: MeetingCheckinAttendance["members"][number]["recent"]) {
  return html`<span class="meetings__dots" aria-hidden="true">
    ${recent.map(
      (entry) =>
        html`<span
          class="meetings__dot meetings__dot--${entry.status}"
          title=${`${entry.date} · ${entry.topic} · ${t(`adminbotMeetings.board.status.${entry.status}`)}`}
        ></span>`,
    )}
  </span>`;
}

function renderAttendance(attendance: MeetingCheckinAttendance) {
  const members = attendance.members.toSorted(
    (left, right) => (left.rate ?? 2) - (right.rate ?? 2) || left.name.localeCompare(right.name),
  );
  return html`<h4 class="meetings__subhead">
      ${t("adminbotMeetings.board.attendance", { weeks: String(attendance.weeks) })}
    </h4>
    ${attendance.series.length
      ? html`<ul class="meetings__board-list" data-testid="meetings-board-series">
          ${attendance.series.map(
            (series) => html`<li class="meetings__board-row">
              <span class="meetings__board-topic">${series.topic}</span>
              <span class="muted">
                ${t("adminbotMeetings.board.seriesLine", {
                  meetings: String(series.meeting_dates.length),
                  checkins: String(series.checkins),
                  late: String(series.late),
                })}
                ${series.unmatched
                  ? html` ·
                      <span class="meetings__board-flag warn">
                        ${t("adminbotMeetings.board.unmatched", {
                          count: String(series.unmatched),
                        })}
                      </span>`
                  : nothing}
              </span>
            </li>`,
          )}
        </ul>`
      : html`<p class="muted">${t("adminbotMeetings.board.noMeetings")}</p>`}
    ${members.length
      ? html`<table class="meetings__members" data-testid="meetings-board-members">
          <thead>
            <tr>
              <th scope="col">${t("adminbotMeetings.board.member")}</th>
              <th scope="col">${t("adminbotMeetings.board.rate")}</th>
              <th scope="col">${t("adminbotMeetings.board.lateCol")}</th>
              <th scope="col">${t("adminbotMeetings.board.recent")}</th>
            </tr>
          </thead>
          <tbody>
            ${members.map(
              (member) => html`<tr>
                <th scope="row">${member.name}</th>
                <td>
                  ${member.rate === null
                    ? html`<span class="muted">—</span>`
                    : html`<strong>${Math.round(member.rate * 100)}%</strong>
                        <span class="muted">${member.attended}/${member.expected}</span>`}
                </td>
                <td>${member.late || html`<span class="muted">0</span>`}</td>
                <td>${renderAttendanceDots(member.recent)}</td>
              </tr>`,
            )}
          </tbody>
        </table>`
      : nothing}`;
}

/**
 * Admin only: every series' check-in link in one place. Series with a link show their schedule and
 * a copy button; the rest show the draft "Create check-in links for all series" would save, with a
 * flag when the Zoom address came from a recording or is missing. Attendance by series and by
 * member sits under it. A closed fold after the list, read on first open.
 */
function renderCheckinBoard(board: NonNullable<AdminBotMeetingsProps["checkinBoard"]>) {
  const state = board.board;
  const series = state?.series ?? [];
  const drafts = series.filter((row) => !row.link && row.draft.zoom_join_url);
  const created = state?.lastCreate;
  return html`<details
    class="card adminbot-card adminbot-card--wide adminbot-fold meetings__board"
    data-testid="meetings-board"
    @toggle=${(event: Event) => {
      if ((event.currentTarget as HTMLDetailsElement).open && !state?.series && !state?.loading) {
        board.onOpen();
      }
    }}
  >
    <summary>${t("adminbotMeetings.board.title")}</summary>
    ${state?.error ? html`<p class="callout danger" role="alert">${state.error}</p>` : nothing}
    ${state?.loading && !state.series
      ? renderSkeleton({
          shape: "lines",
          count: 4,
          label: t("adminbotMeetings.board.loading"),
          testId: "meetings-board-loading",
        })
      : nothing}
    ${state?.series
      ? html`<ul class="meetings__board-list" data-testid="meetings-board-links">
            ${series.map((row) => renderBoardSeriesRow(row, board.baseUrl))}
          </ul>
          ${drafts.length
            ? html`<div class="adminbot-form__actions">
                <button
                  class="btn btn--sm primary"
                  type="button"
                  data-testid="meetings-board-create-all"
                  ?disabled=${Boolean(state.busy)}
                  @click=${() => board.onCreateAll()}
                >
                  ${state.busy
                    ? t("adminbotMeetings.board.creating")
                    : t("adminbotMeetings.board.createAll", { count: String(drafts.length) })}
                </button>
              </div>`
            : series.length && series.every((row) => row.link)
              ? html`<p class="muted">${t("adminbotMeetings.board.allLinked")}</p>`
              : nothing}
          ${created
            ? html`<p class="muted" data-testid="meetings-board-created" role="status">
                ${t("adminbotMeetings.board.created", { count: String(created.created.length) })}
                ${created.skipped.map((skip) => html`<br />${skip.topic}: ${skip.reason}`)}
              </p>`
            : nothing}`
      : nothing}
    ${state?.series ? renderCalendarSync(board) : nothing}
    ${state?.attendance ? renderAttendance(state.attendance) : nothing}
  </details>`;
}

/**
 * The calendar check: a button, what it applied by itself, and what it would not decide alone,
 * each with the one-click answer it most likely needs (cancel a week with no event, move a week to
 * where a stray event or recording sits).
 */
function renderCalendarSync(board: NonNullable<AdminBotMeetingsProps["checkinBoard"]>) {
  const state = board.board;
  const sync = state?.sync;
  const followed = state?.calendar;
  return html`<div class="meetings__sync" data-testid="meetings-sync">
    ${followed
      ? html`<p class="muted" data-testid="meetings-sync-followed">
            ${t(
              followed.calendar === "read"
                ? "adminbotMeetings.board.followed"
                : "adminbotMeetings.board.followedUnavailable",
              { when: formatStart(followed.checked_at) },
            )}
          </p>
          ${followed.problems.length
            ? html`<h5 class="meetings__checkin-grouphead late">
                  ${t("adminbotMeetings.board.syncFlags", {
                    count: String(followed.problems.length),
                  })}
                </h5>
                <ul class="meetings__sync-list" data-testid="meetings-sync-problems">
                  ${followed.problems.map(
                    (problem) => html`<li class="meetings__sync-row">
                      <span>${problem.message}</span>
                    </li>`,
                  )}
                </ul>`
            : nothing}`
      : nothing}
    <div class="adminbot-form__actions">
      <button
        class="btn btn--sm"
        type="button"
        data-testid="meetings-sync-run"
        ?disabled=${Boolean(state?.syncing)}
        @click=${() => board.onSync()}
      >
        ${state?.syncing ? t("adminbotMeetings.board.syncing") : t("adminbotMeetings.board.sync")}
      </button>
    </div>
    ${sync ? renderSyncResult(board, sync) : nothing}
  </div>`;
}

function renderSyncResult(
  board: NonNullable<AdminBotMeetingsProps["checkinBoard"]>,
  sync: MeetingCheckinSyncResult,
) {
  const clean = !sync.applied.length && !sync.flags.length && !sync.followed?.problems.length;
  return html`<div role="status" data-testid="meetings-sync-result">
    ${sync.calendar === "unavailable"
      ? html`<p class="muted">${t("adminbotMeetings.board.syncUnavailable")}</p>`
      : nothing}
    ${clean ? html`<p class="muted">${t("adminbotMeetings.board.syncClean")}</p>` : nothing}
    ${sync.applied.length
      ? html`<ul class="meetings__sync-list" data-testid="meetings-sync-applied">
          ${sync.applied.map(
            (entry) =>
              html`<li class="meetings__sync-row">
                ${entry.action === "moved"
                  ? t("adminbotMeetings.board.syncApplied", {
                      topic: entry.topic,
                      from: shortDay(entry.occurrence_date),
                      day: shortDay(entry.date),
                      time: entry.time,
                    })
                  : t("adminbotMeetings.board.syncRestored", {
                      topic: entry.topic,
                      from: shortDay(entry.occurrence_date),
                    })}
              </li>`,
          )}
        </ul>`
      : nothing}
    ${sync.flags.length
      ? html`<h5 class="meetings__checkin-grouphead late">
            ${t("adminbotMeetings.board.syncFlags", { count: String(sync.flags.length) })}
          </h5>
          <ul class="meetings__sync-list" data-testid="meetings-sync-flags">
            ${sync.flags.map((flag) => renderSyncFlag(board, flag))}
          </ul>`
      : nothing}
  </div>`;
}

function renderSyncFlag(
  board: NonNullable<AdminBotMeetingsProps["checkinBoard"]>,
  flag: MeetingCheckinSyncFlag,
) {
  const occurrence = flag.occurrence_date;
  const action =
    occurrence && flag.kind === "missing_event"
      ? html`<button
          class="btn btn--sm"
          type="button"
          data-testid="meetings-sync-cancel"
          @click=${() => board.onResolve(flag.topic, occurrence, { kind: "cancelled" })}
        >
          ${t("adminbotMeetings.board.flagCancel", { day: shortDay(occurrence) })}
        </button>`
      : occurrence &&
          flag.time &&
          (flag.kind === "unscheduled_event" || flag.kind === "unscheduled_recording")
        ? html`<button
            class="btn btn--sm"
            type="button"
            data-testid="meetings-sync-move"
            @click=${() =>
              board.onResolve(flag.topic, occurrence, {
                kind: "moved",
                date: flag.date,
                time: flag.time,
              })}
          >
            ${t("adminbotMeetings.board.flagMove", { day: shortDay(occurrence) })}
          </button>`
        : nothing;
  return html`<li class="meetings__sync-row" data-kind=${flag.kind}>
    <span>${flag.message}</span>
    ${action}
  </li>`;
}

/**
 * The admin's recovery form.
 *
 * Present because the automatic path has one failure mode nobody can fix from inside the system: a
 * host whose account never forwarded the notice. Without this the meeting is simply missing from
 * the lab's record, and there is nothing an admin can do about it from here.
 */
function renderFileForm(props: AdminBotMeetingsProps) {
  const submit = (event: Event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    // FormData yields File as well as string; a text field never produces one, but reading it as
    // a string regardless is what turns "[object File]" into an empty field instead of a value.
    const field = (name: string): string => {
      const value = data.get(name);
      return typeof value === "string" ? value.trim() : "";
    };
    const topic = field("topic");
    const startedAt = field("started_at");
    const shareUrl = field("share_url");
    const passcode = field("passcode");
    if (!topic || !startedAt || !shareUrl) {
      return;
    }
    props.onFileMeeting({
      topic,
      // A datetime-local field is wall-clock in the reader's own zone, which is where the meeting
      // happened; converting through Date is what turns it into the instant the record stores.
      started_at: new Date(startedAt).toISOString(),
      share_url: shareUrl,
      ...(passcode ? { passcode } : {}),
    });
    form.reset();
  };
  return html`
    <details class="card adminbot-card adminbot-card--wide adminbot-fold meetings__file">
      <summary>${t("adminbotMeetings.fileManually")}</summary>
      <form class="adminbot-form" @submit=${submit}>
        <label class="adminbot-form__field"
          ><span>${t("adminbotMeetings.topic")}</span> <input name="topic" required
        /></label>
        <label class="adminbot-form__field">
          <span>${t("adminbotMeetings.startedAt")}</span>
          ${renderDateControl(html`<input name="started_at" type="datetime-local" required />`)}
        </label>
        <label class="adminbot-form__field">
          <span>${t("adminbotMeetings.shareUrl")}</span>
          <input name="share_url" type="url" required />
        </label>
        <label class="adminbot-form__field"
          ><span>${t("adminbotMeetings.passcode")}</span> <input name="passcode"
        /></label>
        <div class="adminbot-form__actions">
          <button class="btn btn--sm primary" type="submit" ?disabled=${props.saving}>
            ${t("adminbotMeetings.file")}
          </button>
        </div>
      </form>
    </details>
  `;
}

/**
 * "Who has stopped coming", and the button that tells them.
 *
 * Preview first, always. What this sends is a message naming somebody's absence, delivered to their
 * Slack DM and to their dashboard -- so the list is on screen before anything goes out, and the
 * send button says how many people it is about rather than just "Send".
 *
 * The panel is a <details> and loads nothing until it is opened: resolving the audience reads the
 * lab calendar, which shells out to gog, and most visits to this tab are somebody catching up on a
 * recording.
 */
function renderNudgePanel(nudge: NonNullable<AdminBotMeetingsProps["nudge"]>) {
  const preview = nudge.preview;
  const absent = preview?.absent ?? [];
  const notEnoughMeetings =
    Boolean(preview) && (preview?.meetings.length ?? 0) < (preview?.streak ?? 2);
  return html`
    <details
      class="card adminbot-card adminbot-card--wide adminbot-fold meetings__nudge"
      data-testid="meetings-nudge"
      @toggle=${(event: Event) => {
        // Loaded on first open only. Re-reading on every toggle would re-shell to the calendar
        // each time somebody folded the panel away and opened it again.
        if ((event.currentTarget as HTMLDetailsElement).open && !nudge.preview && !nudge.busy) {
          nudge.onPreview();
        }
      }}
    >
      <summary>${t("adminbotMeetings.nudge.title")}</summary>
      ${nudge.error ? html`<p class="callout danger" role="alert">${nudge.error}</p>` : nothing}
      ${nudge.busy && !preview
        ? renderSkeleton({
            shape: "lines",
            count: 3,
            label: t("adminbotMeetings.nudge.loading"),
            testId: "meetings-nudge-loading",
          })
        : nothing}
      ${preview && !preview.invite_resolved
        ? html`<p class="notice notice--warn" data-testid="meetings-nudge-no-invite">
            ${t("adminbotMeetings.nudge.noInvite")}
          </p>`
        : nothing}
      ${notEnoughMeetings
        ? html`<p class="muted">
            ${t("adminbotMeetings.nudge.notEnough", { streak: String(preview?.streak ?? 2) })}
          </p>`
        : nothing}
      ${preview && !notEnoughMeetings && absent.length === 0
        ? html`<p class="muted">${t("adminbotMeetings.nudge.nobody")}</p>`
        : nothing}
      ${absent.length
        ? html`
            <ul class="meetings__nudge-list" data-testid="meetings-nudge-list">
              ${absent.map(
                (row) => html`
                  <li>
                    <strong>${row.name}</strong>
                    <span class="muted">
                      ${t(
                        row.reason === "invite"
                          ? "adminbotMeetings.nudge.viaInvite"
                          : "adminbotMeetings.nudge.viaFullMember",
                      )}
                      · ${row.missed_topics.join("; ")}
                    </span>
                  </li>
                `,
              )}
            </ul>
            <button
              class="btn btn--sm primary"
              type="button"
              data-testid="meetings-nudge-send"
              ?disabled=${nudge.busy}
              @click=${() => nudge.onSend()}
            >
              ${t("adminbotMeetings.nudge.send", { count: String(absent.length) })}
            </button>
          `
        : nothing}
      ${nudge.result
        ? html`<p class="muted" data-testid="meetings-nudge-result">
            ${t("adminbotMeetings.nudge.sent", {
              count: String(nudge.result.notified.length),
              skipped: String(nudge.result.slack_skipped.length),
            })}
          </p>`
        : nothing}
    </details>
  `;
}

/**
 * Where recordings live outside this tab.
 *
 * This page lists the meetings AdminBot has summaries for. It is not the whole archive: the videos
 * themselves sit in an unlisted YouTube playlist, and #jinesis-share is where they are posted and
 * talked about. Somebody looking for a meeting this tab has no row for was, until now, given no
 * indication either exists.
 *
 * The playlist link renders only when a URL is set. An empty href is a link that looks live and
 * goes nowhere, so the guard stays even now that there is one -- it is what keeps a deployment
 * that blanks this constant from shipping a dead button.
 *
 * Unlisted, not private: the link is the access control, which is why it lives here rather than
 * behind a lookup. Anyone who can read this tab is already a signed-in member.
 */
const MEETING_PLAYLIST_URL =
  "https://www.youtube.com/playlist?list=PLtVBX_ld338VkH1UzdXs03LTKZp8-FBDL";
const MEETING_SHARE_CHANNEL = "#jinesis-share";

function renderArchiveLinks() {
  return html`
    <p class="meetings__archive" data-testid="meetings-archive">
      ${MEETING_PLAYLIST_URL
        ? html`<a
              href=${MEETING_PLAYLIST_URL}
              target=${EXTERNAL_LINK_TARGET}
              rel=${buildExternalLinkRel()}
              data-testid="meetings-playlist-link"
              >${t("adminbotMeetings.archive.playlist")}</a
            >
            · `
        : nothing}${MEETING_SHARE_CHANNEL}
    </p>
  `;
}

export function renderAdminBotMeetings(props: AdminBotMeetingsProps) {
  return html`
    <section class="meetings">
      ${props.error ? html`<p class="callout danger" role="alert">${props.error}</p>` : nothing}
      ${props.loading && props.series.length === 0
        ? renderSkeleton({ label: t("adminbotMeetings.loading") })
        : nothing}
      ${!props.loading && !props.error && props.series.length === 0
        ? html`<p class="muted">${t("adminbotMeetings.empty")}</p>`
        : nothing}
      ${repeat(
        props.series,
        (series) => series.key,
        (series, index) => renderSeries(props, series, index),
      )}
      <!-- Where older meetings live: one link line after the list, not a card ahead of it. -->
      ${renderArchiveLinks()}
      <!-- Admin tools are rare paths: closed folds after the list, never ahead of it. -->
      ${props.viewerIsAdmin && props.checkinBoard
        ? renderCheckinBoard(props.checkinBoard)
        : nothing}
      ${props.viewerIsAdmin && props.nudge ? renderNudgePanel(props.nudge) : nothing}
      ${props.viewerIsAdmin ? renderFileForm(props) : nothing}
    </section>
  `;
}
