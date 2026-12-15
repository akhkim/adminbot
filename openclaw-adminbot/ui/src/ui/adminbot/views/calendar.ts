// The Calendar tab: the lab calendar, an instruction box that writes to it, and an invite list
// built from what the roster already knows about people.
//
// The embed at the top is the same calendar every read and write below uses — the service says
// which one, so the picture and the actions cannot drift apart.
//
// The instruction box does double duty. With nothing selected it composes a new event; with an
// event selected for editing it applies the instruction to that event and shows what the change
// would leave behind. Either way the draft is editable before it goes anywhere.
//
// These buttons write to the shared calendar: the tab is admin-only, so a write files its action,
// records the admin as approver and executes in one request. Changes people can see ask for a
// second click first.
import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { i18n } from "../../../i18n/index.ts";
import type { AppViewState } from "../../app-view-state.ts";
import { buildExternalLinkRel, EXTERNAL_LINK_TARGET } from "../../external-link.ts";
import type { CalendarEvent } from "../api/calendar.ts";
import {
  hasAudienceFilter,
  knownCities,
  knownConferences,
  memberNamesByEmail,
  reconcileAudience,
  selectAudience,
  type AudienceFilter,
  type AudiencePlan,
  type InviteMode,
} from "../calendar-audience.ts";
import { sanitizeEventDescription } from "../calendar-description.ts";
import {
  dayKeyInZone,
  eventDayKey,
  eventTimeLabel,
  eventsByDay,
  monthGrid,
  monthLabel,
  monthStartKey,
  shiftMonth,
} from "../calendar-month.ts";
import {
  attendeeHourVerdict,
  localTimeAt,
  resolveAttendeeZoneAt,
  type AttendeeZoneSource,
} from "../data/attendee-time.ts";
import { tripOnDay, tripRows } from "../data/availability.ts";
import { dateTimeFormat } from "../data/date-format.ts";
import { renderMemberTypeFilter } from "../member-type-filter.ts";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
// How many events a square shows before the rest collapse into "N more". Four is what fits the
// cell height below without the row growing to fit its busiest day, which is what makes a month
// with one heavy day unreadable everywhere else.
const CHIPS_PER_DAY = 4;
const PRIVILEGE_LEVELS = [
  "external_collaborator",
  "trial",
  "member",
  "admin",
  "maintainer",
] as const;
const STATUSES = ["active", "part_time", "on_leave", "alumni", "external"] as const;

function filterOf(state: AppViewState): AudienceFilter {
  return state.calendarAudience ?? {};
}

function inviteModeOf(state: AppViewState): InviteMode {
  return state.calendarInviteMode === "limit" ? "limit" : "add";
}

function setFilter(state: AppViewState, patch: Partial<AudienceFilter>): void {
  state.calendarAudience = { ...filterOf(state), ...patch };
  // A changed filter means a different set of people, so a tick the operator made against the old
  // set is not an opinion about the new one — and a confirmation given for the old set is not
  // consent to mail the new one.
  state.calendarExcludedMemberIds = [];
  state.calendarConfirming = null;
}

function eventDateLabel(event: CalendarEvent): string {
  if (event.all_day) {
    // A bare date is a date, not midnight: formatting it through a timestamp would show the day
    // before for anyone west of UTC.
    return event.start;
  }
  const parsed = new Date(event.start);
  return Number.isNaN(parsed.valueOf())
    ? event.start
    : parsed.toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

/**
 * One event on the grid.
 *
 * Clicking opens its details and selects it, the way a calendar behaves — the invite panel below
 * follows the selection, so picking an event to look at is also picking the one you would invite
 * people to.
 */
function renderChip(state: AppViewState, event: CalendarEvent, timezone: string) {
  return html`
    <button
      type="button"
      class=${`adminbot-calendar__chip${
        state.calendarSelectedEventId === event.id ? " adminbot-calendar__chip--selected" : ""
      }`}
      title=${event.summary}
      data-testid=${`calendar-chip-${event.id}`}
      @click=${() => {
        state.calendarOpenEventId = event.id;
        state.calendarSelectedEventId = event.id;
        state.calendarOpenDay = null;
        clearEventCancellation(state);
      }}
    >
      <span class="adminbot-calendar__chip-time"
        >${eventTimeLabel(event, timezone, i18n.getLocale())}</span
      >
      <span class="adminbot-calendar__chip-name">${event.summary}</span>
    </button>
  `;
}

function clearEventCancellation(state: AppViewState): void {
  state.calendarCancelConfirmation = null;
  state.calendarCancelError = null;
}

/** Closes whichever card is open. Used by the backdrop, the close button and Escape. */
function closeCards(state: AppViewState): void {
  state.calendarOpenDay = null;
  state.calendarOpenEventId = null;
  clearEventCancellation(state);
}

/**
 * The cards that open over the grid: a day's full list, and one event's details.
 *
 * Rendered as one overlay rather than positioned against their cell. Anchoring to a square means
 * clipping at the edges of the month and re-measuring on every resize, and the thing a reader wants
 * — the whole list, or the whole guest list — is often taller than the cell it came from.
 */
function renderCards(state: AppViewState, timezone: string) {
  const events = state.calendarEvents ?? [];
  const openEvent = state.calendarOpenEventId
    ? events.find((event) => event.id === state.calendarOpenEventId)
    : undefined;
  const openDay = state.calendarOpenDay;
  if (!openEvent && !openDay) {
    return nothing;
  }
  const dayEvents = openDay ? (eventsByDay(events, timezone).get(openDay) ?? []) : [];
  return html`
    <div
      class="adminbot-calendar__overlay"
      data-testid="calendar-overlay"
      @click=${(event: Event) => {
        // Only the backdrop itself dismisses; a click that started inside the card is not a
        // request to close it.
        if (event.target === event.currentTarget) {
          closeCards(state);
        }
      }}
      @keydown=${(event: KeyboardEvent) => {
        // Reaches here by bubbling from whatever inside the card has focus, which is why the close
        // button takes focus when the card opens: a handler on a container nothing focuses would
        // never see the key.
        if (event.key === "Escape") {
          closeCards(state);
        }
      }}
    >
      <section
        class="adminbot-calendar__card"
        role="dialog"
        aria-modal="true"
        aria-label=${openEvent ? openEvent.summary : "Events on this day"}
        tabindex="-1"
        data-testid=${openEvent ? "calendar-event-card" : "calendar-day-card"}
      >
        <button
          type="button"
          class="btn btn--sm adminbot-calendar__card-close"
          data-testid="calendar-card-close"
          aria-label="Close"
          autofocus
          @click=${() => closeCards(state)}
        >
          ✕
        </button>
        ${openEvent
          ? renderEventCard(state, openEvent, timezone)
          : renderDayCard(state, openDay ?? "", dayEvents, timezone)}
      </section>
    </div>
  `;
}

/**
 * Who is away from home on a given day, from the trips members logged.
 *
 * Small on purpose: one line at the foot of the day cell, not a chip per person. The grid's job is
 * still the calendar, and this is the piece of context that changes what time you would pick --
 * "two people are in Europe that week" is what makes somebody move a 9am. The names are in the
 * tooltip rather than the cell so a busy month does not become a roster.
 */
function renderDayTrips(state: AppViewState, dayKey: string) {
  const travelling = (state.adminBotData.members ?? []).flatMap((member) => {
    const trip = tripOnDay(tripRows(member.trips), dayKey);
    return trip ? [{ name: member.name, city: trip.city }] : [];
  });
  if (travelling.length === 0) {
    return nothing;
  }
  const label =
    travelling.length === 1 && travelling[0]
      ? `${travelling[0].name} in ${travelling[0].city}`
      : `${travelling.length} away`;
  return html`<span
    class="adminbot-calendar__day-trips"
    data-testid=${`calendar-trips-${dayKey}`}
    title=${travelling.map((entry) => `${entry.name} — ${entry.city}`).join("\n")}
    >✈ ${label}</span
  >`;
}

function renderDayCard(
  state: AppViewState,
  dayKey: string,
  events: readonly CalendarEvent[],
  timezone: string,
) {
  return html`
    <div class="adminbot-calendar__card-head">
      <div class="card-title">${dayCardLabel(dayKey)}</div>
      <div class="card-sub">${events.length} ${events.length === 1 ? "event" : "events"}</div>
    </div>
    <ul class="adminbot-calendar__card-list">
      ${events.map((event) => html`<li>${renderChip(state, event, timezone)}</li>`)}
    </ul>
  `;
}

function focusKeepEvent(element: Element | undefined): void {
  if (element instanceof HTMLButtonElement) {
    queueMicrotask(() => {
      if (element.isConnected) {
        element.focus();
      }
    });
  }
}

function renderEventCancellation(state: AppViewState, event: CalendarEvent, timezone: string) {
  if (!state.cancelCalendarEvent) {
    return nothing;
  }
  // Fresh details require fresh confirmation: a move or rename while the card is open should not
  // silently reuse approval for the older presentation of this event.
  const key = JSON.stringify([event.id, event.summary, event.start, event.end]);
  if (state.calendarCancelConfirmation !== key) {
    return html`
      <button
        type="button"
        class="btn btn--sm"
        data-testid="calendar-event-cancel"
        ?disabled=${state.calendarBusy}
        @click=${() => {
          if (!state.calendarBusy && state.calendarOpenEventId === event.id) {
            state.calendarCancelError = null;
            state.calendarCancelConfirmation = key;
          }
        }}
      >
        Cancel event
      </button>
    `;
  }
  return html`
    <div
      class="adminbot-calendar__cancel-confirmation"
      role="group"
      aria-label="Confirm event cancellation"
    >
      <p class="adminbot-calendar__card-line" role="status" data-testid="calendar-cancel-confirm">
        Cancel <strong>${event.summary}</strong> (${eventCardWhen(event, timezone)})? This removes
        it from the shared calendar without sending a cancellation email.
      </p>
      <div class="adminbot-calendar__actions">
        <button
          type="button"
          class="btn btn--sm"
          data-testid="calendar-keep-event"
          ${ref(focusKeepEvent)}
          @click=${(click: Event) => {
            const card = (click.currentTarget as HTMLElement).closest(".adminbot-calendar__card");
            clearEventCancellation(state);
            queueMicrotask(() =>
              card
                ?.querySelector<HTMLButtonElement>('[data-testid="calendar-event-cancel"]')
                ?.focus(),
            );
          }}
        >
          Keep event
        </button>
        <button
          type="button"
          class="btn btn--sm danger"
          data-testid="calendar-confirm-cancel"
          ?disabled=${state.calendarBusy}
          @click=${() => {
            if (
              !state.calendarBusy &&
              state.calendarOpenEventId === event.id &&
              state.calendarCancelConfirmation === key
            ) {
              // Disarm before dispatch, so a repeat click from this render never starts a new write.
              state.calendarCancelConfirmation = null;
              void state.cancelCalendarEvent?.(event);
            }
          }}
        >
          Confirm cancellation
        </button>
      </div>
    </div>
  `;
}

function renderEventCard(state: AppViewState, event: CalendarEvent, timezone: string) {
  const description = sanitizeEventDescription(event.description);
  const members = state.adminBotData?.members ?? [];
  const names = memberNamesByEmail(members);
  const attendees = event.attendees ?? [];
  return html`
    <div class="adminbot-calendar__card-head">
      <div class="card-title">${event.summary}</div>
      <div class="card-sub">${eventCardWhen(event, timezone)}</div>
    </div>
    ${event.location
      ? html`<p class="adminbot-calendar__card-line" data-testid="calendar-event-location">
          ${event.location}
        </p>`
      : nothing}
    ${description
      ? // Google sends HTML here, so it is rendered as HTML — sanitized first, because anyone who
        // can put an event on this calendar controls the string.
        html`<div class="adminbot-calendar__card-description">${unsafeHTML(description)}</div>`
      : nothing}
    <div class="adminbot-calendar__card-guests">
      <div class="card-sub">
        ${attendees.length
          ? `${attendees.length} ${attendees.length === 1 ? "guest" : "guests"}`
          : "No guests"}
      </div>
      ${attendees.length
        ? html`<ul class="adminbot-calendar__guests" data-testid="calendar-event-guests">
            ${attendees.map((email) => {
              // A name where the roster knows one, the address otherwise — most guests on most
              // events are not lab members.
              const name = names.get(email.trim().toLowerCase());
              return html`<li>
                <span class="adminbot-calendar__guest-name">${name ?? email}</span>
                ${name
                  ? html`<span class="adminbot-calendar__guest-email">${email}</span>`
                  : nothing}
              </li>`;
            })}
          </ul>`
        : nothing}
    </div>
    ${state.calendarCancelError
      ? html`<p class="callout danger" role="alert" data-testid="calendar-cancel-error">
          ${state.calendarCancelError}
        </p>`
      : nothing}
    <div class="adminbot-calendar__actions">
      ${event.html_link
        ? html`<a
            class="btn btn--sm"
            href=${event.html_link}
            target=${EXTERNAL_LINK_TARGET}
            rel=${buildExternalLinkRel()}
            >Open in Google</a
          >`
        : nothing}
      <button
        type="button"
        class="btn btn--sm primary"
        data-testid="calendar-event-change"
        @click=${() => {
          // Aims the assistant at this event and gets out of the way, since the instruction box is
          // below the grid.
          state.calendarEditingEventId = event.id;
          state.calendarSelectedEventId = event.id;
          state.calendarDraft = null;
          state.calendarConfirming = null;
          closeCards(state);
        }}
      >
        Change with a prompt
      </button>
      ${renderEventCancellation(state, event, timezone)}
    </div>
  `;
}

/** "Wednesday, 26 August" for a day card heading. */
function dayCardLabel(dayKey: string): string {
  const parsed = Date.parse(`${dayKey}T00:00:00Z`);
  if (Number.isNaN(parsed)) {
    return dayKey;
  }
  return dateTimeFormat(i18n.getLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(parsed);
}

/** The line under an event's title: the day, and the hours it runs. */
function eventCardWhen(event: CalendarEvent, timezone: string): string {
  const day = dayCardLabel(eventDayKey(event, timezone));
  if (event.all_day || !event.end) {
    return event.all_day ? `${day} · All day` : day;
  }
  const from = eventTimeLabel(event, timezone, i18n.getLocale());
  const to = eventTimeLabel({ start: event.end }, timezone, i18n.getLocale());
  return to ? `${day} · ${from} – ${to}` : `${day} · ${from}`;
}

function renderMonth(state: AppViewState) {
  const source = state.calendarSource ?? null;
  const timezone = source?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const todayKey = dayKeyInZone(Date.now(), timezone);
  const monthKey = state.calendarMonth ?? monthStartKey(todayKey);
  const weeks = monthGrid(monthKey, todayKey);
  const byDay = eventsByDay(state.calendarEvents ?? [], timezone);
  const step = (months: number) => () => {
    state.calendarMonth = shiftMonth(monthKey, months);
    // The first load covered a window, not a month, so moving off it has to fetch what it shows.
    void state.loadCalendarEvents?.();
  };

  return html`
    <section class="card adminbot-card adminbot-calendar__panel" data-testid="calendar-month">
      <div class="adminbot-calendar__panel-head">
        <div>
          <div class="card-title">${monthLabel(monthKey, i18n.getLocale())}</div>
          <div class="card-sub">
            ${source
              ? `${source.id} · ${source.timezone}`
              : "The lab calendar, as the service reads it."}
          </div>
        </div>
        <div class="adminbot-calendar__month-nav">
          <button
            type="button"
            class="btn btn--sm"
            data-testid="calendar-month-prev"
            aria-label="Previous month"
            @click=${step(-1)}
          >
            ‹
          </button>
          <button
            type="button"
            class="btn btn--sm"
            data-testid="calendar-month-today"
            @click=${() => {
              state.calendarMonth = monthStartKey(todayKey);
              void state.loadCalendarEvents?.();
            }}
          >
            Today
          </button>
          <button
            type="button"
            class="btn btn--sm"
            data-testid="calendar-month-next"
            aria-label="Next month"
            @click=${step(1)}
          >
            ›
          </button>
          ${source
            ? html`<a
                class="btn btn--sm"
                href=${source.embed_url}
                target=${EXTERNAL_LINK_TARGET}
                rel=${buildExternalLinkRel()}
                data-testid="calendar-embed-link"
                >Open in Google</a
              >`
            : nothing}
        </div>
      </div>
      ${state.calendarEventsError
        ? html`<div class="callout danger" role="alert">${state.calendarEventsError}</div>`
        : nothing}
      <div class="adminbot-calendar__grid" data-testid="calendar-grid">
        ${WEEKDAYS.map((day) => html`<div class="adminbot-calendar__weekday">${day}</div>`)}
        ${weeks.flat().map((day) => {
          const events = byDay.get(day.key) ?? [];
          return html`
            <div
              class=${`adminbot-calendar__day${day.inMonth ? "" : " adminbot-calendar__day--muted"}${
                day.isToday ? " adminbot-calendar__day--today" : ""
              }`}
              data-testid=${`calendar-day-${day.key}`}
            >
              <span class="adminbot-calendar__day-number">${day.day}</span>
              ${state.adminBotRosterLoadedAt ? renderDayTrips(state, day.key) : nothing}
              ${events.slice(0, CHIPS_PER_DAY).map((event) => renderChip(state, event, timezone))}
              ${events.length > CHIPS_PER_DAY
                ? html`<button
                    type="button"
                    class="adminbot-calendar__more"
                    data-testid=${`calendar-more-${day.key}`}
                    @click=${() => {
                      state.calendarOpenDay = day.key;
                      state.calendarOpenEventId = null;
                      clearEventCancellation(state);
                    }}
                  >
                    ${events.length - CHIPS_PER_DAY} more
                  </button>`
                : nothing}
            </div>
          `;
        })}
      </div>
      ${state.calendarEventsLoading
        ? html`<p class="adminbot-calendar__note">Reading the calendar…</p>`
        : (state.calendarEvents ?? []).length === 0 && !state.calendarEventsError
          ? // An empty grid is ambiguous on its own — it looks the same whether the month is free
            // or the calendar was never read. Naming the calendar and the month turns it into a
            // statement someone can check.
            html`<p class="adminbot-calendar__note" data-testid="calendar-empty-month">
              Nothing on ${source?.id ?? "the lab calendar"} in
              ${monthLabel(monthKey, i18n.getLocale())}. If that looks wrong, the service reads this
              calendar as the AdminBot Google account — it has to be shared with that account.
            </p>`
          : nothing}
    </section>
  `;
}

/**
 * The assistant half: a conversation, and the draft it has produced so far.
 *
 * Laid out like the reimbursement assistant because it is the same act — you describe something in
 * words, a local model answers, and a structured result builds up beside the conversation. Reusing
 * the shape means nobody has to learn a second way of talking to AdminBot.
 */
function renderDraftPanel(state: AppViewState) {
  const draft = state.calendarDraft ?? null;
  const busy = Boolean(state.calendarDraftBusy);
  const editing = state.calendarEditingEventId
    ? (state.calendarEvents ?? []).find((event) => event.id === state.calendarEditingEventId)
    : undefined;
  const messages = state.calendarMessages ?? [];

  return html`
    <div class="adminbot-calendar__workspace">
      <section
        class="card adminbot-card adminbot-calendar__chat"
        aria-label="Calendar assistant"
        data-testid="calendar-draft-panel"
      >
        <div class="adminbot-calendar__chat-heading">
          <div>
            <div class="card-title">Calendar assistant</div>
            <div class="card-sub">
              Say what you want in words. Runs on the local AdminBot model, and nothing reaches the
              calendar until you press the button.
            </div>
          </div>
          <button
            type="button"
            class="btn btn--sm"
            data-testid="calendar-chat-reset"
            ?disabled=${busy}
            @click=${() => {
              state.calendarMessages = [];
              state.calendarDraft = null;
              state.calendarPrompt = "";
              state.calendarEditingEventId = null;
              state.calendarConfirming = null;
            }}
          >
            Start over
          </button>
        </div>
        ${editing
          ? html`<div class="adminbot-calendar__editing" data-testid="calendar-editing">
              <span>Changing "${editing.summary}"</span>
              <button
                type="button"
                class="btn btn--sm"
                data-testid="calendar-editing-clear"
                @click=${() => {
                  state.calendarEditingEventId = null;
                  state.calendarDraft = null;
                }}
              >
                Add a new event instead
              </button>
            </div>`
          : nothing}
        <div class="adminbot-calendar__messages" role="log" aria-live="polite">
          ${messages.length === 0
            ? html`<div
                class="adminbot-calendar__message adminbot-calendar__message--assistant"
                data-testid="calendar-chat-greeting"
              >
                <span>AdminBot</span>
                <p>
                  ${editing
                    ? `Tell me what to change about "${editing.summary}" — for example, "move it to Thursday at 3 and put it in BA 5256".`
                    : 'Describe an event and I will draft it. For example, "lunch with the reading group next Tuesday at 1, in the DCS lounge".'}
                </p>
              </div>`
            : messages.map(
                (message) => html`
                  <div
                    class="adminbot-calendar__message adminbot-calendar__message--${message.role}"
                  >
                    <span>${message.role === "assistant" ? "AdminBot" : "You"}</span>
                    <p>${message.content}</p>
                  </div>
                `,
              )}
          ${busy
            ? html`<div
                class="adminbot-calendar__message adminbot-calendar__message--assistant"
                data-testid="calendar-chat-thinking"
              >
                <span>AdminBot</span>
                <p>Working on it…</p>
              </div>`
            : nothing}
        </div>
        ${state.calendarDraftError
          ? html`<div class="callout danger" role="alert">${state.calendarDraftError}</div>`
          : nothing}
        <form
          class="adminbot-calendar__composer"
          @submit=${(event: Event) => {
            event.preventDefault();
            void state.requestCalendarDraft?.();
          }}
        >
          <label class="adminbot-form__field">
            <span>${editing ? "What should change" : "What is the event"}</span>
            <textarea
              name="prompt"
              rows="3"
              data-testid="calendar-prompt"
              placeholder=${editing
                ? "move it to Thursday at 3, and change the room to BA 5256"
                : "lunch with the reading group next Tuesday at 1, in the DCS lounge"}
              ?disabled=${busy}
              .value=${state.calendarPrompt ?? ""}
              @input=${(event: Event) => {
                state.calendarPrompt = (event.target as HTMLTextAreaElement).value;
              }}
            ></textarea>
          </label>
          <button
            type="submit"
            class="btn btn--sm primary"
            data-testid="calendar-draft-submit"
            ?disabled=${busy || !(state.calendarPrompt ?? "").trim()}
          >
            ${busy ? "Drafting…" : "Send to assistant"}
          </button>
        </form>
      </section>
      ${renderDraftCard(state, draft, editing)}
    </div>
  `;
}

/** The structured result, beside the conversation — the reimbursement draft card's counterpart. */
function renderDraftCard(
  state: AppViewState,
  draft: AppViewState["calendarDraft"],
  editing: CalendarEvent | undefined,
) {
  if (!draft) {
    return html`
      <section class="card adminbot-card adminbot-calendar__draft-card">
        <div class="card-title">Draft</div>
        <p class="adminbot-calendar__note" data-testid="calendar-draft-empty">
          Nothing drafted yet. What the assistant proposes shows up here, editable, before it
          reaches the calendar.
        </p>
      </section>
    `;
  }
  const field = (
    label: string,
    value: string,
    key: "summary" | "start" | "end" | "location",
    testId?: string,
  ) => html`
    <label class="adminbot-form__field">
      <span>${label}</span>
      <input
        data-testid=${testId ?? ""}
        .value=${value}
        @input=${(event: Event) => {
          state.calendarDraft = {
            ...draft,
            [key]: (event.target as HTMLInputElement).value,
          };
        }}
      />
    </label>
  `;
  return html`
    <section class="card adminbot-card adminbot-calendar__draft-card" data-testid="calendar-draft">
      <div class="card-title">${editing ? "After the change" : "Draft"}</div>
      <div class="card-sub">Every field is editable before it reaches the calendar.</div>
      <div class="adminbot-form adminbot-calendar__draft-fields">
        ${field("Title", draft.summary, "summary", "calendar-draft-summary")}
        ${field("Starts", draft.start, "start", "calendar-draft-start")}
        ${field("Ends", draft.end, "end", "calendar-draft-end")}
        ${field("Where", draft.location ?? "", "location")}
        <label class="adminbot-form__field adminbot-calendar__wide">
          <span>Details</span>
          <textarea
            rows="2"
            .value=${draft.description ?? ""}
            @input=${(event: Event) => {
              state.calendarDraft = {
                ...draft,
                description: (event.target as HTMLTextAreaElement).value,
              };
            }}
          ></textarea>
        </label>
      </div>
      ${draft.timezone
        ? html`<p class="adminbot-calendar__note">Times are read as ${draft.timezone}.</p>`
        : nothing}
      <div class="adminbot-calendar__actions">
        ${state.calendarConfirming === "save"
          ? html`<span class="adminbot-calendar__confirm" role="status">
              ${editing
                ? "This updates the event for everyone already on it."
                : "This puts the event on the shared calendar."}
            </span>`
          : nothing}
        <button
          type="button"
          class="btn"
          @click=${() => {
            state.calendarDraft = null;
            state.calendarConfirming = null;
          }}
        >
          Discard
        </button>
        <button
          type="button"
          class="btn primary"
          data-testid="calendar-save-event"
          ?disabled=${Boolean(state.calendarBusy) || !draft.summary.trim()}
          @click=${() => {
            // Two clicks, because the first one is where a typo still costs nothing.
            if (state.calendarConfirming !== "save") {
              state.calendarConfirming = "save";
              return;
            }
            state.calendarConfirming = null;
            void state.saveCalendarEvent?.();
          }}
        >
          ${state.calendarConfirming === "save"
            ? editing
              ? "Confirm update"
              : "Confirm — add it"
            : editing
              ? "Update this event"
              : "Add to calendar"}
          <adminbot-practice-label></adminbot-practice-label>
        </button>
      </div>
    </section>
  `;
}

/**
 * Which event the invites would go to.
 *
 * Not a second picker: the month above is the picker, and two lists of the same events with
 * different selections is how an operator invites people to the wrong one. This states what the
 * calendar currently has selected and sends them back up if it is nothing.
 */
function renderSelectedEvent(state: AppViewState) {
  const selected = (state.calendarEvents ?? []).find(
    (event) => event.id === state.calendarSelectedEventId,
  );
  if (!selected) {
    return html`<p class="adminbot-calendar__note" data-testid="calendar-no-event">
      Pick an event on the calendar above to invite people to it.
    </p>`;
  }
  return html`
    <div class="adminbot-calendar__selected" data-testid="calendar-selected-event">
      <span class="adminbot-calendar__event-when">${eventDateLabel(selected)}</span>
      <span class="adminbot-calendar__event-name">${selected.summary}</span>
      ${selected.location
        ? html`<span class="adminbot-calendar__event-where">${selected.location}</span>`
        : nothing}
      ${selected.attendees?.length
        ? html`<span class="adminbot-calendar__event-where"
            >${selected.attendees.length} already invited</span
          >`
        : nothing}
    </div>
  `;
}

/**
 * Whether the two place filters and the timezone filter narrow together or widen.
 *
 * Drawn as one more field in the same row rather than as a switch above it, because it *is* one
 * more thing about how the audience is chosen, and the alternative -- a control that silently
 * changes what the three selects beside it mean -- is worth exactly one plain label.
 *
 * Hidden until at least two of the three are set: with one filter there is nothing to combine, so
 * the control would be a question with only one answer.
 */
/**
 * Where a zone came from, in words, for the tooltip on an attendee's local time.
 *
 * A map rather than a chain of ternaries so a new source cannot silently inherit another one's
 * label -- which is what "home location" was doing to every source the chain did not name. The
 * wording is the point: "from a sign-in 2 days ago" tells a reader this is inferred and lets them
 * discount it, where "from their timezone" is a fact the member stated.
 */
const ZONE_SOURCE_LABELS: Record<AttendeeZoneSource, string> = {
  trip: "from their logged trip",
  login_city: "guessed from a recent sign-in",
  timezone: "from their timezone",
  current_city: "from the city they say they are in",
  location: "from their home location",
  slack_location: "guessed from their Slack profile",
};

function zoneSourceLabel(source: AttendeeZoneSource): string {
  return ZONE_SOURCE_LABELS[source];
}

function renderPlaceModeSelect(state: AppViewState, filter: AudienceFilter) {
  const set = [filter.currentCity, filter.homeCity, filter.timezone].filter((value) =>
    value?.trim(),
  );
  if (set.length < 2) {
    return nothing;
  }
  return html`
    <label class="adminbot-form__field">
      <span>Combine place &amp; timezone</span>
      <select
        data-testid="calendar-filter-place-mode"
        @change=${(event: Event) => {
          const value = (event.target as HTMLSelectElement).value;
          setFilter(state, { placeMode: value === "or" ? "or" : "and" });
        }}
      >
        <option value="and" ?selected=${(filter.placeMode ?? "and") === "and"}>
          Match all of them
        </option>
        <option value="or" ?selected=${filter.placeMode === "or"}>Match any of them</option>
      </select>
    </label>
  `;
}

function renderFilterSelect(params: {
  label: string;
  testId: string;
  value: string | undefined;
  options: readonly string[];
  anyLabel: string;
  onChange: (value: string | undefined) => void;
}) {
  return html`
    <label class="adminbot-form__field">
      <span>${params.label}</span>
      <select
        data-testid=${params.testId}
        @change=${(event: Event) => {
          const value = (event.target as HTMLSelectElement).value;
          params.onChange(value || undefined);
        }}
      >
        <option value="" ?selected=${!params.value}>${params.anyLabel}</option>
        ${params.options.map(
          (option) => html`
            <option value=${option} ?selected=${params.value === option}>${option}</option>
          `,
        )}
      </select>
    </label>
  `;
}

/**
 * What the event's start reads as on one attendee's clock, and whether that is a civil hour.
 *
 * Rendered next to every name in the invite list because the alternative is what the lab did
 * before: pick a time that suits the room, send it, and find out from the person who took it at
 * 5am. A member the roster cannot place shows nothing rather than a guessed clock face -- an
 * invented local time is indistinguishable from a real one once it is on screen.
 *
 * The drift flag is the second half. A member whose recent sign-ins disagree with their profile
 * has a local time computed from a location nobody has confirmed, so the row says so instead of
 * quietly presenting it as fact.
 */
function renderAttendeeTime(state: AppViewState, memberId: string, startsAt: string | undefined) {
  const member = (state.adminBotData.members ?? []).find((entry) => entry.id === memberId);
  // Resolved against the event's own date, so a member on a logged trip is read in the zone they
  // will actually be in that week rather than the one their profile names.
  const zone = member && startsAt ? resolveAttendeeZoneAt(member, startsAt) : undefined;
  const drift = (state.adminBotLocationDrifts ?? []).find((entry) => entry.member_id === memberId);
  const local = zone && startsAt ? localTimeAt(zone.zone, startsAt) : undefined;
  const verdict = zone && startsAt ? attendeeHourVerdict(zone.zone, startsAt) : undefined;
  if (!local && !drift) {
    return zone
      ? nothing
      : html`<span
          class="adminbot-calendar__match-local muted"
          title="No location or timezone on their profile"
          >local time unknown</span
        >`;
  }
  return html`
    ${local
      ? html`<span
          class="adminbot-calendar__match-local ${verdict === "fine"
            ? ""
            : "adminbot-calendar__match-local--odd"}"
          title=${zone ? `${zone.zone} — ${zoneSourceLabel(zone.source)} (${zone.from})` : ""}
          >${local}${verdict && verdict !== "fine" ? ` (${verdict})` : ""}${zone?.source === "trip"
            ? ` · in ${zone.from}`
            : ""}</span
        >`
      : nothing}
    ${drift
      ? html`<span
          class="adminbot-calendar__match-drift"
          title=${`${drift.observation_count} recent sign-ins from ${drift.observed_country}, unconfirmed`}
          >⚑ may be in ${drift.observed_country}</span
        >`
      : nothing}
  `;
}

/**
 * The plan for the selected event: who joins, who stays, and -- when the send is limited to the
 * chosen list -- who comes off.
 *
 * One function for the panel and for the send, so what an operator reads above the button is the
 * same arithmetic the button performs. Computing them separately is how a confirm line ends up
 * promising four removals and a write performs five.
 *
 * With no event selected there is nothing to reconcile against, so the plan is the additive one:
 * everybody chosen is an invite and nothing is removed.
 */
function invitePlanOf(state: AppViewState): AudiencePlan {
  const members = state.adminBotData?.members ?? [];
  const papers = state.adminBotData?.papers ?? [];
  const selected = (state.calendarEvents ?? []).find(
    (event) => event.id === state.calendarSelectedEventId,
  );
  return reconcileAudience({
    members,
    papers,
    filter: filterOf(state),
    attendees: selected?.attendees ?? [],
    excludedMemberIds: state.calendarExcludedMemberIds ?? [],
    mode: inviteModeOf(state),
    // The calendar the event lives on is routinely listed among its own attendees, and dropping it
    // would take the event off the calendar it belongs to.
    protectedEmails: [selected?.calendar_id, state.calendarSource?.id].filter(
      (email): email is string => Boolean(email),
    ),
  });
}

/**
 * The button's own count, which has to be able to say "nobody joins, three people leave".
 *
 * A single number was enough while the send only ever added people. It is not enough now that the
 * same click can be entirely a removal -- a button reading "Send invites (0)" for a click that
 * uninvites three people is the worst version of this control.
 */
function sendLabel(plan: AudiencePlan): string {
  const parts = [
    plan.invite.length ? `+${plan.invite.length}` : "",
    plan.remove.length ? `−${plan.remove.length}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "no change";
}

const INVITE_MODES: ReadonlyArray<{ value: InviteMode; label: string; hint: string }> = [
  {
    value: "add",
    label: "Add invitees",
    hint: "Invite the people below. Everyone already on the event stays.",
  },
  {
    value: "limit",
    label: "Limit invitees to this list only",
    hint: "Make the people below the whole guest list. Roster members they leave out come off.",
  },
];

/**
 * Whether the send only adds or also takes people off.
 *
 * Two plainly worded choices rather than a checkbox, because the difference is whether somebody
 * gets uninvited, and that should read as a decision rather than as a setting left on. Switching
 * disarms a pending confirm for the same reason a filter change does: the plan it agreed to is no
 * longer the plan the button would send.
 */
function renderInviteModeSelect(state: AppViewState) {
  const mode = inviteModeOf(state);
  return html`
    <fieldset class="adminbot-calendar__mode" data-testid="calendar-invite-mode">
      <legend>When sending</legend>
      ${INVITE_MODES.map(
        (option) => html`
          <label class="adminbot-calendar__mode-option">
            <input
              type="radio"
              name="calendar-invite-mode"
              value=${option.value}
              ?checked=${mode === option.value}
              data-testid=${`calendar-invite-mode-${option.value}`}
              @change=${() => {
                state.calendarInviteMode = option.value;
                state.calendarConfirming = null;
              }}
            />
            <span>
              <strong>${option.label}</strong>
              <small>${option.hint}</small>
            </span>
          </label>
        `,
      )}
    </fieldset>
  `;
}

function renderInvitePanel(state: AppViewState) {
  const members = state.adminBotData?.members ?? [];
  const papers = state.adminBotData?.papers ?? [];
  const filter = filterOf(state);
  const audience = selectAudience(members, papers, filter);
  const excluded = new Set(state.calendarExcludedMemberIds ?? []);
  const events = state.calendarEvents ?? [];
  const selected = events.find((event) => event.id === state.calendarSelectedEventId);
  const plan = invitePlanOf(state);
  const mode = inviteModeOf(state);
  const timezones = [
    ...new Set(members.flatMap((member) => (member.timezone ? [member.timezone] : []))),
  ].toSorted((left, right) => left.localeCompare(right));

  return html`
    <section
      class="card adminbot-card adminbot-calendar__panel"
      data-testid="calendar-invite-panel"
    >
      <div class="adminbot-calendar__panel-head">
        <div>
          <div class="card-title">Invite people to an event</div>
          <div class="card-sub">
            Pick an event, then describe who should be there. Everyone matching every filter is
            listed, with the reason they matched.
          </div>
        </div>
        <button
          type="button"
          class="btn btn--sm"
          data-testid="calendar-refresh"
          ?disabled=${Boolean(state.calendarEventsLoading)}
          @click=${() => void state.loadCalendarEvents?.()}
        >
          Refresh
        </button>
      </div>

      ${renderSelectedEvent(state)}

      <div class="adminbot-form adminbot-calendar__filters">
        ${renderFilterSelect({
          label: "Writing for",
          testId: "calendar-filter-conference",
          value: filter.conference,
          options: knownConferences(papers),
          anyLabel: "Any conference",
          onChange: (conference) => setFilter(state, { conference }),
        })}
        ${renderFilterSelect({
          label: "Currently in",
          testId: "calendar-filter-current-city",
          value: filter.currentCity,
          options: knownCities(members, "current_city"),
          anyLabel: "Anywhere",
          onChange: (currentCity) => setFilter(state, { currentCity }),
        })}
        ${renderFilterSelect({
          label: "Based in",
          testId: "calendar-filter-home-city",
          value: filter.homeCity,
          options: knownCities(members, "location"),
          anyLabel: "Anywhere",
          onChange: (homeCity) => setFilter(state, { homeCity }),
        })}
        ${renderFilterSelect({
          label: "Timezone",
          testId: "calendar-filter-timezone",
          value: filter.timezone,
          options: timezones,
          anyLabel: "Any timezone",
          onChange: (timezone) => setFilter(state, { timezone }),
        })}
        ${renderPlaceModeSelect(state, filter)}
        ${renderFilterSelect({
          label: "Membership",
          testId: "calendar-filter-privilege",
          value: filter.privilegeLevels?.[0],
          options: PRIVILEGE_LEVELS,
          anyLabel: "Any level",
          onChange: (level) => setFilter(state, { privilegeLevels: level ? [level] : undefined }),
        })}
        ${renderFilterSelect({
          label: "Status",
          testId: "calendar-filter-status",
          value: filter.statuses?.[0],
          options: STATUSES,
          anyLabel: "Any status",
          onChange: (status) => setFilter(state, { statuses: status ? [status] : undefined }),
        })}
        <div class="adminbot-form__field adminbot-calendar__wide">
          <span>Member type</span>
          ${renderMemberTypeFilter({
            selected: filter.memberTypes ?? [],
            // Undefined rather than [], so an emptied control reads as "no member-type filter" to
            // hasAudienceFilter rather than as a filter that happens to match nobody.
            onChange: (memberTypes) =>
              setFilter(state, {
                memberTypes: memberTypes.length ? memberTypes : undefined,
              }),
            testIdPrefix: "calendar",
            label: "Member type",
          })}
        </div>
      </div>

      ${audience.matches.length
        ? html`
            <ul class="adminbot-calendar__matches" data-testid="calendar-matches">
              ${audience.matches.map(
                (match) => html`
                  <li>
                    <label>
                      <input
                        type="checkbox"
                        ?checked=${!excluded.has(match.member_id)}
                        @change=${(event: Event) => {
                          const on = (event.target as HTMLInputElement).checked;
                          const next = new Set(state.calendarExcludedMemberIds ?? []);
                          if (on) {
                            next.delete(match.member_id);
                          } else {
                            next.add(match.member_id);
                          }
                          state.calendarExcludedMemberIds = [...next];
                        }}
                      />
                      <span class="adminbot-calendar__match-name">${match.name}</span>
                      <span class="adminbot-calendar__match-email">${match.email}</span>
                      <span class="adminbot-calendar__match-why">${match.reasons.join(" · ")}</span>
                      ${renderAttendeeTime(state, match.member_id, selected?.start)}
                    </label>
                  </li>
                `,
              )}
            </ul>
          `
        : html`<p class="adminbot-calendar__note" data-testid="calendar-no-matches">
            ${hasAudienceFilter(filter)
              ? "Nobody on the roster matches all of those."
              : "Pick at least one filter to see who would be invited."}
          </p>`}
      ${audience.unreachable.length
        ? html`<p class="adminbot-calendar__note" data-testid="calendar-unreachable">
            No address on file for ${audience.unreachable.map((person) => person.name).join(", ")} —
            they cannot be invited until one is added.
          </p>`
        : nothing}
      ${plan.remove.length
        ? html`
            <div class="adminbot-calendar__removals" data-testid="calendar-removals">
              <p class="adminbot-calendar__note">
                Sending makes the filters the whole guest list, so
                ${plan.remove.length === 1 ? "this person comes" : "these people come"} off
                "${selected?.summary}":
              </p>
              <ul class="adminbot-calendar__matches">
                ${plan.remove.map(
                  (person) => html`
                    <li data-testid=${`calendar-removal-${person.member_id}`}>
                      <span class="adminbot-calendar__match-name">${person.name}</span>
                      <span class="adminbot-calendar__match-email">${person.email}</span>
                      <span class="adminbot-calendar__match-why">${person.reason}</span>
                    </li>
                  `,
                )}
              </ul>
            </div>
          `
        : nothing}
      ${plan.undecided.length
        ? html`<p class="adminbot-calendar__note" data-testid="calendar-undecided">
            ${plan.undecided.map((person) => person.name).join(", ")}
            ${plan.undecided.length === 1 ? "has" : "have"} no member type on the roster, so this
            filter cannot say whether they belong — they stay on the event. Fill the field in on
            their profile to have the next send decide.
          </p>`
        : nothing}
      ${mode === "limit" && plan.unrecognized.length
        ? html`<p class="adminbot-calendar__note" data-testid="calendar-kept-guests">
            ${plan.unrecognized.length}
            ${plan.unrecognized.length === 1 ? "address on" : "addresses on"} this event
            ${plan.unrecognized.length === 1 ? "matches" : "match"} nobody on the roster
            (${plan.unrecognized.join(", ")}) — guests and rooms are never removed.
          </p>`
        : nothing}
      ${renderInviteModeSelect(state)}

      <div class="adminbot-calendar__actions">
        ${state.calendarConfirming === "invite" && selected
          ? html`<span
              class="adminbot-calendar__confirm"
              role="status"
              data-testid="calendar-invite-confirm"
            >
              ${plan.invite.length} ${plan.invite.length === 1 ? "person gets" : "people get"} a
              Google Calendar invitation to
              "${selected.summary}"${plan.remove.length
                ? html`, and ${plan.remove.length}
                  ${plan.remove.length === 1 ? "person is" : "people are"} uninvited:
                  ${plan.remove.map((person) => person.name).join(", ")}`
                : nothing}.
            </span>`
          : nothing}
        <button
          type="button"
          class="btn primary"
          data-testid="calendar-send-invite"
          ?disabled=${Boolean(state.calendarBusy) ||
          !selected ||
          (plan.invite.length === 0 && plan.remove.length === 0)}
          @click=${() => {
            // Two clicks, because nothing stands between this button and forty inboxes.
            if (state.calendarConfirming !== "invite") {
              state.calendarConfirming = "invite";
              return;
            }
            state.calendarConfirming = null;
            void state.sendCalendarInvites?.();
          }}
        >
          ${!selected
            ? "Pick an event to invite people to"
            : state.calendarConfirming === "invite"
              ? `Confirm — ${sendLabel(plan)}`
              : mode === "add"
                ? `Add invitees (${sendLabel(plan)})`
                : `Sync guest list (${sendLabel(plan)})`}
          <adminbot-practice-label></adminbot-practice-label>
        </button>
      </div>
    </section>
  `;
}

/**
 * The result of the last write.
 *
 * This tab renders its own, because `renderAdminBot` — where `adminBotNotice` is normally shown —
 * is only mounted for tabs that map to an AdminBot panel, and this one deliberately does not. The
 * controller had been setting the notice all along and nothing was displaying it, so a failed
 * "Add to calendar" looked exactly like a click that did nothing.
 */
function renderNotice(state: AppViewState) {
  const notice = state.adminBotNotice;
  if (!notice || (state.calendarOpenEventId && state.calendarCancelError === notice.text)) {
    return nothing;
  }
  return html`
    <div
      class=${`callout ${notice.kind === "error" ? "danger" : "ok"} adminbot-calendar__notice`}
      role=${notice.kind === "error" ? "alert" : "status"}
      data-testid="calendar-notice"
    >
      <span>${notice.text}</span>
      <button
        type="button"
        class="btn btn--sm"
        data-testid="calendar-notice-dismiss"
        @click=${() => {
          state.adminBotNotice = null;
        }}
      >
        Dismiss
      </button>
    </div>
  `;
}

export function renderAdminBotCalendar(state: AppViewState) {
  return html`
    <div class="adminbot-calendar">
      ${renderNotice(state)} ${renderMonth(state)} ${renderDraftPanel(state)}
      ${state.adminBotRosterLoadedAt ? renderInvitePanel(state) : nothing}
      ${renderCards(
        state,
        state.calendarSource?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      )}
    </div>
  `;
}

/** The addresses and the reason behind the current selection, for the send the controller makes. */
export function calendarInviteSelection(state: AppViewState): {
  event: CalendarEvent | undefined;
  emails: string[];
  /** Roster members on the event that the filters exclude. Empty means this send only adds. */
  remove: string[];
  /**
   * Exactly who is on the event afterwards.
   *
   * Sent whenever anything is removed, because the write that removes has no remove flag -- it
   * replaces the whole attendee list -- so the caller has to name the list it means to leave.
   */
  remaining: string[];
  reason: string;
} {
  const filter = filterOf(state);
  const plan = invitePlanOf(state);
  const parts = [
    filter.conference ? `writing for ${filter.conference}` : "",
    filter.currentCity ? `currently in ${filter.currentCity}` : "",
    filter.homeCity ? `based in ${filter.homeCity}` : "",
    filter.timezone ? `in ${filter.timezone}` : "",
    filter.memberTypes?.length ? `member type ${filter.memberTypes.join("/")}` : "",
    filter.privilegeLevels?.length ? filter.privilegeLevels.join("/") : "",
    filter.statuses?.length ? filter.statuses.join("/") : "",
  ].filter(Boolean);
  const filters = parts.length
    ? `Selected on the Calendar tab: ${parts.join(", ")}.`
    : "Selected on the Calendar tab.";
  return {
    event: (state.calendarEvents ?? []).find((event) => event.id === state.calendarSelectedEventId),
    emails: plan.invite,
    remove: plan.remove.map((person) => person.email),
    remaining: plan.remaining,
    // The removals are the half a reader will question later, so the rationale on the action says
    // the guest list was made exclusive rather than leaving "why was I uninvited" to the diff.
    reason: plan.remove.length
      ? `${filters} The guest list was synced to those filters, so ${plan.remove.length} ${
          plan.remove.length === 1
            ? "person who no longer matches was"
            : "people who no longer match were"
        } removed.`
      : filters,
  };
}
