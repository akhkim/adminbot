// The member roster, as an editable grid, at the top of the Onboarding tab.
//
// The lab already works in this spreadsheet, so this shows the live sheet rather than a copy of
// it: every open reads it again. Editing writes nothing directly. A save collects the changed
// cells into one `sheet.update_cells` proposal, which lands in Pending Actions with the old value
// beside the new one -- the roster is what the onboarding and nudge sweeps read, and the Member
// Type and address columns decide who can reach what, so a second pair of eyes is the point.
//
// Two people edit this sheet at once, so a conflict is an ordinary event rather than an error: a
// cell that changed in Google since the grid was drawn comes back with both values, and the tab
// keeps the operator's text so they can decide rather than losing what they typed.
//
// It is drawn the way the Lab Members grid is: one scroller that pans by dragging, a sticky
// heading row, and the identifying columns pinned on the left so a row still says who it is
// thirty columns in. Every column the sheet holds is shown, in the sheet's own order after the
// few worth reading first, and a column with no heading is named by its letter rather than
// hidden -- the roster has such columns, and they hold data.
import { html, nothing } from "lit";
import { adminBotMemberTypes } from "../../../../../extensions/adminbot/src/contracts/actions.js";
import type { AppViewState } from "../../app-view-state.ts";
import { memberSheetCellKey } from "../controllers/member-sheet.ts";
import { describeMemberTypeChange } from "../data/member-type-change.ts";
import { startSheetPan } from "./sheet-pan.ts";

/** Columns worth showing first; the rest follow in sheet order. */
const LEADING_HEADERS = [
  "Name",
  "Member Type",
  "Membership",
  "Test Onboard",
  "Member Attributes",
  "Email for correspondence (the more professional the better)",
  "Slack email",
  "Correspondence email",
  "Email",
];

/** Google's own lettering: column 0 is A, column 26 is AA. */
export function columnLetter(index: number): string {
  let remaining = index;
  let letters = "";
  do {
    letters = String.fromCharCode(65 + (remaining % 26)) + letters;
    remaining = Math.floor(remaining / 26) - 1;
  } while (remaining >= 0);
  return letters;
}

/**
 * The column that says who a row is.
 *
 * The roster's first heading cell is blank -- the names sit under an unlabeled column A -- so
 * looking for "Name" finds nothing and the grid used to treat the name like any other column.
 * Column A is the name column unless a heading says otherwise.
 */
export function nameColumn(header: readonly string[]): number {
  const named = header.indexOf("Name");
  return named >= 0 ? named : 0;
}

/** The Member Type column, or -1 when this sheet has no such heading. */
export function memberTypeColumn(header: readonly string[]): number {
  const legacy = header.indexOf("Member Type");
  return legacy >= 0 ? legacy : header.indexOf("Membership");
}

/**
 * What the Member Type dropdown offers: the vocabulary, plus whatever this sheet already says.
 *
 * A closed list would have been wrong here, and quietly. The column is comma-separated, so eleven
 * of the roster's rows carry two roles at once ("full, coauthor-major"), and three tokens the lab
 * actually uses -- the adminbot-admin/developer tags and mailing-list -- postdate the routing table
 * in member-type-template.ts. A select limited to the known list would have made all of those
 * unselectable and, worse, silently rewritten them the first time somebody touched the row.
 *
 * So the sheet's own values are options too. The dropdown stops the typo it was asked to stop --
 * `Full`, `coauthor_major`, a trailing space -- without being able to destroy a value it does not
 * recognize. A combination nobody has used yet is the one thing it cannot express; that is what
 * the free-text fallback below is for.
 */
export function memberTypeOptions(
  rows: readonly { cells: Record<number, string> }[],
  column: number,
  current: string,
): string[] {
  const seen = new Set<string>(adminBotMemberTypes);
  if (column >= 0) {
    for (const row of rows) {
      const value = (row.cells[column] ?? "").trim();
      if (value) {
        seen.add(value);
      }
    }
  }
  const trimmed = current.trim();
  if (trimmed) {
    seen.add(trimmed);
  }
  // Canonical vocabulary in its own meaningful order (most-committed first), then anything the
  // sheet adds, alphabetically so a long tail stays findable.
  const canonical = adminBotMemberTypes.filter((token) => seen.has(token));
  const extra = [...seen].filter((value) => !canonical.includes(value as never)).toSorted();
  return [...canonical, ...extra];
}

export function columnOrder(header: readonly string[]): number[] {
  const name = nameColumn(header);
  const leading = [
    name,
    ...LEADING_HEADERS.map((label) => header.indexOf(label)).filter(
      (index) => index >= 0 && index !== name,
    ),
  ];
  const rest = header.map((_, index) => index).filter((index) => !leading.includes(index));
  return [...leading, ...rest];
}

/** What a column is called on the page: its heading, or its letter when the heading is blank. */
export function columnLabel(header: readonly string[], column: number): string {
  const heading = header[column]?.trim();
  return heading || `Column ${columnLetter(column)}`;
}

/**
 * A rough width for a column from what it holds, so a "tldr" column is wide and a "Twitter"
 * handle is not. Bounded on both ends: the heading alone should stay readable, and a notes
 * column full of paragraphs must not take the whole viewport.
 */
function columnWidth(
  header: readonly string[],
  rows: readonly { cells: string[] }[],
  column: number,
): number {
  const longest = rows.reduce(
    (max, row) => Math.max(max, (row.cells[column] ?? "").length),
    columnLabel(header, column).length,
  );
  return Math.min(420, Math.max(120, longest * 7 + 24));
}

function cellValue(
  state: AppViewState,
  sheetRow: number,
  column: number,
  original: string,
): string {
  return state.memberSheetEdits?.[memberSheetCellKey(sheetRow, column)] ?? original;
}

/**
 * Rows the filter keeps. Matches against every cell, including pending edits, so a row an
 * operator has just retyped does not vanish from under them when it no longer matches its old
 * text.
 */
export function filterRows<Row extends { sheet_row: number; cells: string[] }>(
  rows: readonly Row[],
  filter: string | undefined,
  edits: Record<string, string> | undefined,
): Row[] {
  const needle = (filter ?? "").trim().toLowerCase();
  if (!needle) {
    return [...rows];
  }
  return rows.filter((row) =>
    row.cells.some((cell, column) =>
      (edits?.[memberSheetCellKey(row.sheet_row, column)] ?? cell).toLowerCase().includes(needle),
    ),
  );
}

/** What became of the save: written now on this admin's approval, or why it was not. */
function renderSaveOutcome(result: AppViewState["memberSheetSaveResult"]) {
  if (!result?.proposal) {
    return nothing;
  }
  const execution = result.execution;
  if (execution?.status === "executed") {
    const cells = result.updates.length === 1 ? "1 range" : `${result.updates.length} ranges`;
    return html`<div class="callout success" data-testid="sheet-save-written">
      Saved ${cells} to the sheet.
    </div>`;
  }
  if (execution?.status === "not_executed") {
    return html`<div class="callout danger" role="alert" data-testid="sheet-save-not-written">
      Approved, but not written to the sheet: ${execution.reason}
    </div>`;
  }
  return html`<div class="callout warning" data-testid="sheet-save-queued">
    Not written yet: the edit is waiting in Pending
    Actions${result.touches_access ? ", and it includes an access column" : ""}.
  </div>`;
}

function renderConflicts(state: AppViewState) {
  const conflicts = state.memberSheetSaveResult?.conflicts ?? [];
  if (conflicts.length === 0) {
    return nothing;
  }
  return html`
    <div class="callout warning" role="alert">
      <p>
        ${conflicts.length === 1 ? "One cell" : `${conflicts.length} cells`} changed in the sheet
        while this was open, so ${conflicts.length === 1 ? "it was" : "they were"} not written. Your
        text is still in the grid — reload to take theirs, or save again to keep yours.
      </p>
      <ul>
        ${conflicts.map(
          (conflict) => html`
            <li>
              Row ${conflict.sheet_row}, ${conflict.header || `column ${conflict.column}`}: you were
              editing “${conflict.expected}”, it now holds “${conflict.actual}”.
            </li>
          `,
        )}
      </ul>
    </div>
  `;
}

function renderOnboardResult(state: AppViewState) {
  const result = state.memberSheetOnboardResult;
  if (!result) {
    return nothing;
  }
  const enrolled = result.enrolled ?? [];
  // A row without a status is from a service older than send-on-approval, where all were queued.
  const sent = result.created.filter((mail) => mail.status === "sent").length;
  const queued = result.created.length - sent;
  return html`
    <div
      class="callout ${result.created.length > 0 || enrolled.length > 0 ? "success" : "warning"}"
    >
      ${enrolled.length > 0
        ? html`<p>
            Added ${enrolled.length} ${enrolled.length === 1 ? "person" : "people"} to the roster
            with the access their Member Type grants.
          </p>`
        : nothing}
      ${sent > 0
        ? html`<p data-testid="onboard-result-sent">
            Sent ${sent} onboarding ${sent === 1 ? "email" : "emails"} on your approval.
          </p>`
        : nothing}
      ${queued > 0
        ? html`<p data-testid="onboard-result-queued">
            Queued ${queued} ${queued === 1 ? "email" : "emails"} in Pending Actions.
            ${queued === 1 ? "It has" : "They have"} not been sent yet — approve them there.
          </p>`
        : nothing}
      ${result.skipped.length > 0
        ? html`
            <p>${result.skipped.length} not queued:</p>
            <ul>
              ${result.skipped.map((skip) => html`<li>Row ${skip.sheet_row}: ${skip.reason}</li>`)}
            </ul>
          `
        : nothing}
    </div>
  `;
}

const ADD_ROW_POPOVER = "adminbot-add-sheet-row";

/**
 * The Add row form: a new person onto the roster, onboarded as soon as it is submitted.
 *
 * The form says in plain words that submitting sends mail, because unlike every other control on
 * this tab it does not stop at a proposal: the admin's click is the approval. Field names carry a
 * `row_` prefix so they cannot be mistaken for the old free-form onboarding form this tab dropped.
 */
function renderAddRowForm(state: AppViewState, memberTypes: string[]) {
  const submit = async (event: Event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const text = (key: string) => String(data.get(key) ?? "").trim();
    const slack = text("row_slack_email");
    const attributes = text("row_member_attributes");
    const accepted = await state.addMemberSheetRow?.({
      name: text("row_name"),
      member_type: text("row_member_type"),
      email: text("row_email"),
      ...(slack ? { slack_email: slack } : {}),
      ...(attributes ? { member_attributes: attributes } : {}),
    });
    if (accepted) {
      form.reset();
      form.closest<HTMLElement>("[popover]")?.hidePopover?.();
    }
  };
  return html`
    <article
      class="adminbot-editor-card adminbot-popover"
      id=${ADD_ROW_POPOVER}
      popover
      data-testid="member-sheet-add-row"
    >
      <button
        class="btn btn--sm adminbot-popover__close"
        type="button"
        popovertarget=${ADD_ROW_POPOVER}
        popovertargetaction="hide"
      >
        Close
      </button>
      <div class="card-title">Add row</div>
      <div class="card-sub">
        Adds them to the roster sheet, creates their AdminBot record with the access their Member
        Type grants, and sends their onboarding guide — all as soon as you press Add. Nothing waits
        in Pending Actions; you are the approver.
      </div>
      <form class="adminbot-form" @submit=${submit}>
        <div class="form-grid adminbot-form__grid">
          <label class="adminbot-form__field"
            ><span>Name</span><input name="row_name" required autocomplete="off"
          /></label>
          <label class="adminbot-form__field"
            ><span>Member Type</span
            ><select name="row_member_type" required>
              <option value="" selected disabled>Choose…</option>
              ${memberTypes.map((type) => html`<option value=${type}>${type}</option>`)}
            </select></label
          >
          <label class="adminbot-form__field"
            ><span>Email for correspondence</span
            ><input name="row_email" type="email" required autocomplete="off"
          /></label>
          <label class="adminbot-form__field"
            ><span>Slack email</span><input name="row_slack_email" type="email" autocomplete="off"
          /></label>
          <label class="adminbot-form__field"
            ><span>Member Attributes</span><input name="row_member_attributes" autocomplete="off"
          /></label>
        </div>
        <div class="adminbot-form__actions">
          <button
            class="btn btn--sm primary"
            type="submit"
            data-testid="member-sheet-add-row-submit"
            ?disabled=${Boolean(state.memberSheetBusy)}
          >
            ${state.memberSheetBusy ? "Adding…" : "Add and onboard"}
          </button>
        </div>
      </form>
    </article>
  `;
}

const ADD_ROW_STEP_LABELS = {
  sheet: "Roster sheet row",
  member: "AdminBot record and access",
  onboarding: "Onboarding guide",
} as const;

/** What the last Add row did, one line per step, so a partial success says which part failed. */
function renderAddRowResult(state: AppViewState) {
  const result = state.memberSheetAddRowResult;
  if (!result) {
    return nothing;
  }
  const steps = (["sheet", "member", "onboarding"] as const).map((key) => ({
    key,
    step: result[key],
  }));
  const access = result.member_type_change
    ? describeMemberTypeChange(result.member_id, result.member_type_change)
    : undefined;
  const failed = steps.some(({ step }) => step.status === "failed") || access?.kind === "error";
  return html`
    <div
      class="callout ${failed ? "warning" : "success"}"
      data-testid="member-sheet-add-row-result"
    >
      <p>Added ${result.member_id}${failed ? ", with a step that did not go through:" : "."}</p>
      <ul>
        ${steps.map(({ key, step }) => {
          const label = ADD_ROW_STEP_LABELS[key];
          if (step.status === "done") {
            return html`<li>${label}: done${step.detail ? ` — ${step.detail}` : ""}</li>`;
          }
          if (step.status === "skipped") {
            return html`<li>${label}: skipped — ${step.reason}</li>`;
          }
          return html`<li><strong>${label}: failed</strong> — ${step.reason}</li>`;
        })}
        ${access ? html`<li>Access: ${access.text}</li>` : nothing}
      </ul>
    </div>
  `;
}

/**
 * What pressing the onboard button will do, shown before it is done.
 *
 * Onboarding automates real things -- one composed email per selected member, sent on this click
 * for the standard full-member guide and queued as an approval-gated proposal for every other
 * template -- and the only way to trust an automation is to read what it is about to do. The mails here are the very ones confirming queues: same templates, same addresses,
 * same values, composed by the service on the same code path. Rows that would be skipped are
 * listed with their reasons, so "3 selected, 2 queued" is never a surprise.
 */
function renderOnboardPreview(state: AppViewState) {
  const preview = state.memberSheetOnboardPreview;
  if (!preview) {
    return nothing;
  }
  const busy = Boolean(state.memberSheetBusy);
  const planned = preview.planned;
  const accessOnly = preview.access_only ?? [];
  const actionable = planned.length + accessOnly.length;
  // Mirrors queueNewMemberGuide: the standard full-member guide goes out on this click, every
  // other template waits for approval.
  const sendNow = planned.filter((mail) => mail.template_id === "member").length;
  const queueLater = planned.length - sendNow;
  const mailPlan = [
    sendNow > 0
      ? `${sendNow} ${sendNow === 1 ? "email is" : "emails are"} sent as soon as you confirm.`
      : "",
    queueLater > 0
      ? `${queueLater} ${
          queueLater === 1 ? "email proposal is" : "email proposals are"
        } queued in Pending Actions; nothing is sent until an admin approves them there.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return html`
    <section class="adminbot-onboard-preview" data-testid="onboard-preview">
      <div class="adminbot-onboard-preview__head">
        <strong>Review before onboarding</strong>
        <span>
          ${actionable === 0
            ? "Nothing would be sent or queued for this selection."
            : `Anyone not yet on the roster is added with the access their Member Type grants.${
                mailPlan ? ` ${mailPlan}` : ""
              }`}
        </span>
      </div>
      ${planned.map(
        (mail) => html`
          <details class="adminbot-onboard-preview__mail">
            <summary>
              <span class="adminbot-onboard-preview__who">
                Row ${mail.sheet_row} · ${mail.name || mail.email}
              </span>
              <span class="adminbot-onboard-preview__meta"
                >${mail.template_id} → ${mail.email}</span
              >
            </summary>
            <dl class="adminbot-onboard-preview__fields">
              <dt>To</dt>
              <dd>${mail.email}</dd>
              <dt>Reply-To</dt>
              <dd>${mail.reply_to}</dd>
              <dt>Subject</dt>
              <dd>${mail.subject}</dd>
            </dl>
            <pre class="adminbot-onboard-preview__body">${mail.body}</pre>
          </details>
        `,
      )}
      ${accessOnly.length > 0
        ? html`
            <div class="callout" data-testid="onboard-access-only">
              <p>Onboarded by their access alone, with no email:</p>
              <ul>
                ${accessOnly.map(
                  (row) =>
                    html`<li>
                      Row ${row.sheet_row} · ${row.name || row.email} (${row.member_type})
                    </li>`,
                )}
              </ul>
            </div>
          `
        : nothing}
      ${preview.skipped.length > 0
        ? html`
            <div class="callout warning">
              <p>
                ${preview.skipped.length} of the selected
                ${preview.skipped.length === 1 ? "row" : "rows"} would be skipped:
              </p>
              <ul>
                ${preview.skipped.map(
                  (skip) => html`<li>Row ${skip.sheet_row}: ${skip.reason}</li>`,
                )}
              </ul>
            </div>
          `
        : nothing}
      <div class="adminbot-onboard-preview__actions">
        <button
          class="btn primary"
          type="button"
          data-testid="onboard-confirm"
          ?disabled=${busy || actionable === 0}
          @click=${() => void state.onboardSelectedMemberRows?.()}
        >
          ${actionable === 0
            ? "Nothing to onboard"
            : planned.length === 0
              ? `Onboard ${accessOnly.length} ${accessOnly.length === 1 ? "person" : "people"}`
              : sendNow === 0
                ? `Queue ${planned.length} ${planned.length === 1 ? "email" : "emails"} for approval`
                : queueLater === 0
                  ? `Send ${sendNow} ${sendNow === 1 ? "email" : "emails"}`
                  : `Send ${sendNow}, queue ${queueLater} for approval`}
        </button>
        <button
          class="btn"
          type="button"
          data-testid="onboard-preview-cancel"
          ?disabled=${busy}
          @click=${() => {
            state.memberSheetOnboardPreview = null;
          }}
        >
          Cancel
        </button>
      </div>
    </section>
  `;
}

/**
 * Before the sheet has been read. The tab reads it on open, so this is normally a moment of
 * "Reading…"; the button is for the failure case, where the read is worth a second try without
 * reloading the console.
 */
function renderEmpty(state: AppViewState, busy: boolean) {
  return html`
    <section class="adminbot-member-sheet adminbot-member-roster">
      <header class="adminbot-member-sheet__header">
        <h3>Member roster</h3>
        <button type="button" ?disabled=${busy} @click=${() => void state.loadMemberSheet?.()}>
          ${busy ? "Reading the sheet…" : state.memberSheetError ? "Try again" : "Load the sheet"}
        </button>
      </header>
      ${state.memberSheetError
        ? html`<div class="callout danger" role="alert">${state.memberSheetError}</div>`
        : html`<p class="adminbot-form__hint">
            ${busy
              ? "Reading the lab's spreadsheet from Google."
              : "The lab's own spreadsheet, live. Edits here are proposed for approval, not written straight to Google."}
          </p>`}
    </section>
  `;
}

export function renderMemberSheet(state: AppViewState) {
  const sheet = state.memberSheet;
  const busy = Boolean(state.memberSheetBusy);
  const editCount = Object.keys(state.memberSheetEdits ?? {}).length;
  const selection = state.memberSheetSelection ?? [];

  if (!sheet) {
    return renderEmpty(state, busy);
  }

  const order = columnOrder(sheet.header);
  const name = nameColumn(sheet.header);
  const memberTypes = memberTypeColumn(sheet.header);
  const widths = new Map(
    order.map((column) => [column, columnWidth(sheet.header, sheet.rows, column)]),
  );
  const visible = filterRows(sheet.rows, state.memberSheetFilter, state.memberSheetEdits);
  const filtered = visible.length !== sheet.rows.length;
  const visibleSelected = visible.filter((row) => selection.includes(row.sheet_row)).length;
  const allVisibleSelected = visible.length > 0 && visibleSelected === visible.length;

  const setSelection = (rows: Iterable<number>) => {
    state.memberSheetSelection = [...new Set(rows)].toSorted((a, b) => a - b);
  };

  return html`
    <section class="adminbot-member-sheet adminbot-member-roster">
      <header class="adminbot-member-roster__head">
        <div class="adminbot-member-roster__titles">
          <h3>Member roster</h3>
          <a href=${sheet.url} target="_blank" rel="noopener noreferrer">Open in Google Sheets</a>
        </div>
        <div class="adminbot-member-roster__actions">
          <button
            class="btn"
            type="button"
            ?disabled=${busy}
            @click=${() => void state.loadMemberSheet?.()}
          >
            ${busy ? "Working…" : "Reload"}
          </button>
          <button
            class="btn"
            type="button"
            ?disabled=${busy || editCount === 0}
            @click=${() => void state.saveMemberSheetEdits?.()}
          >
            ${editCount === 0
              ? "No changes"
              : `Propose ${editCount} ${editCount === 1 ? "change" : "changes"}`}
          </button>
          <button
            class="btn primary"
            type="button"
            data-testid="onboard-preview-open"
            ?disabled=${busy || selection.length === 0}
            @click=${() => void state.previewOnboardSelectedRows?.()}
          >
            ${selection.length === 0 ? "Onboard…" : `Preview onboarding (${selection.length})`}
          </button>
          <button
            class="btn primary"
            type="button"
            data-testid="member-sheet-add-row-open"
            popovertarget=${ADD_ROW_POPOVER}
            ?disabled=${busy}
          >
            Add row
          </button>
        </div>
      </header>
      ${renderAddRowForm(state, memberTypeOptions(sheet.rows, memberTypes, ""))}
      ${state.memberSheetError
        ? html`<div class="callout danger" role="alert">${state.memberSheetError}</div>`
        : nothing}
      ${renderAddRowResult(state)} ${renderConflicts(state)} ${renderOnboardResult(state)}
      ${renderOnboardPreview(state)} ${renderSaveOutcome(state.memberSheetSaveResult)}

      <form class="adminbot-member-filters" @submit=${(event: Event) => event.preventDefault()}>
        <label
          ><span>Search</span
          ><input
            name="search"
            type="search"
            placeholder="Any column…"
            .value=${state.memberSheetFilter ?? ""}
            @input=${(event: Event) => {
              state.memberSheetFilter = (event.target as HTMLInputElement).value;
            }}
        /></label>
        <span class="adminbot-member-roster__count" aria-live="polite">
          ${filtered
            ? `${visible.length} of ${sheet.rows.length} rows`
            : `${sheet.rows.length} rows`}
          · ${sheet.header.length} columns
        </span>
      </form>

      <div class="adminbot-member-sheet__scroll" @mousedown=${startSheetPan}>
        <table class="adminbot-member-roster__table">
          <colgroup>
            <col class="adminbot-member-roster__col-pick" />
            <col class="adminbot-member-roster__col-row" />
            ${order.map((column) => html`<col style=${`width: ${widths.get(column)}px`} />`)}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" class="adminbot-member-roster__pick">
                <input
                  type="checkbox"
                  aria-label=${filtered ? "Select every row shown" : "Select every row"}
                  .checked=${allVisibleSelected}
                  .indeterminate=${visibleSelected > 0 && !allVisibleSelected}
                  @change=${(event: Event) => {
                    const on = (event.target as HTMLInputElement).checked;
                    const shown = visible.map((row) => row.sheet_row);
                    setSelection(
                      on
                        ? [...selection, ...shown]
                        : selection.filter((row) => !shown.includes(row)),
                    );
                  }}
                />
              </th>
              <th scope="col" class="adminbot-member-roster__row">Row</th>
              ${order.map(
                (column) => html`
                  <th
                    scope="col"
                    class=${column === name ? "adminbot-member-roster__name" : ""}
                    title=${`Column ${columnLetter(column)}`}
                  >
                    ${columnLabel(sheet.header, column)}
                  </th>
                `,
              )}
            </tr>
          </thead>
          <tbody>
            ${visible.length === 0
              ? html`<tr>
                  <td colspan=${order.length + 2} class="adminbot-member-roster__none">
                    No rows match “${state.memberSheetFilter}”.
                  </td>
                </tr>`
              : nothing}
            ${visible.map(
              (row) => html`
                <tr class=${selection.includes(row.sheet_row) ? "is-selected" : ""}>
                  <td class="adminbot-member-roster__pick">
                    <input
                      type="checkbox"
                      aria-label=${`Onboard sheet row ${row.sheet_row}`}
                      .checked=${selection.includes(row.sheet_row)}
                      @change=${(event: Event) => {
                        const on = (event.target as HTMLInputElement).checked;
                        setSelection(
                          on
                            ? [...selection, row.sheet_row]
                            : selection.filter((picked) => picked !== row.sheet_row),
                        );
                      }}
                    />
                  </td>
                  <th scope="row" class="adminbot-member-roster__row">${row.sheet_row}</th>
                  ${order.map((column) => {
                    const original = row.cells[column] ?? "";
                    const edited =
                      state.memberSheetEdits?.[memberSheetCellKey(row.sheet_row, column)];
                    const classes = [
                      column === name ? "adminbot-member-roster__name" : "",
                      edited === undefined ? "" : "is-edited",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    const value = cellValue(state, row.sheet_row, column, original);
                    const label = `${columnLabel(sheet.header, column)}, row ${row.sheet_row}`;
                    const wasTitle = edited === undefined ? "" : `Was: ${original}`;
                    if (column === memberTypes) {
                      return html`
                        <td class=${classes}>
                          <select
                            class="adminbot-member-roster__type"
                            aria-label=${label}
                            title=${wasTitle}
                            @change=${(event: Event) =>
                              state.editMemberSheetCell?.(
                                row.sheet_row,
                                column,
                                (event.target as HTMLSelectElement).value,
                              )}
                          >
                            <option value="" ?selected=${!value.trim()}>—</option>
                            ${memberTypeOptions(sheet.rows, column, value).map(
                              (option) => html`<option
                                value=${option}
                                ?selected=${option === value.trim()}
                              >
                                ${option}
                              </option>`,
                            )}
                          </select>
                        </td>
                      `;
                    }
                    return html`
                      <td class=${classes}>
                        <input
                          type="text"
                          aria-label=${label}
                          title=${wasTitle}
                          .value=${value}
                          @change=${(event: Event) =>
                            state.editMemberSheetCell?.(
                              row.sheet_row,
                              column,
                              (event.target as HTMLInputElement).value,
                            )}
                        />
                      </td>
                    `;
                  })}
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
      <p class="adminbot-form__hint">
        Read ${sheet.rows.length} rows and ${sheet.header.length} columns from “${sheet.tab}”. Drag
        the grid to pan. Saving writes your edits to the sheet now, approved by you; onboarding
        shows each member's email for review first, and confirming sends them.
      </p>
    </section>
  `;
}
