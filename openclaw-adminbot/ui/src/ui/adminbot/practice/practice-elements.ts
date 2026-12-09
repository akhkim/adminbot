// Practice mode, the visible parts: the header banner, the one dialog (confirm a real send / what
// was not sent / the practice log and checklist), the member's own switch, an admin's switch for a
// member, and the "Practice: won't be sent" label for send buttons.
//
// Each element subscribes to practice-store.ts itself, so a view only has to place the tag; nothing
// is threaded through app-render. All render into the light DOM so styles/practice.css applies.
import { LitElement, html, nothing, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import type { PracticeNotSent, RealSendPreview } from "./practice-fetch.ts";
import {
  describeRecipients,
  loadPracticeAccounts,
  practiceAccount,
  practiceAccountsLoaded,
  practiceState,
  refreshPractice,
  setMemberPractice,
  setOwnPractice,
  subscribePractice,
  type PracticeLogEntry,
  type PracticeWouldSend,
} from "./practice-store.ts";

abstract class PracticeAware extends LitElement {
  private unsubscribe?: () => void;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribePractice(() => this.requestUpdate());
  }

  override disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }
}

// --- The dialog ----------------------------------------------------------------------------------

type DialogMode =
  | { kind: "confirm"; preview: RealSendPreview; resolve: (go: boolean) => void }
  | { kind: "not-sent"; notSent: PracticeNotSent }
  | { kind: "log" };

function renderWouldSend(send: PracticeWouldSend | undefined): TemplateResult | typeof nothing {
  if (!send) {
    return nothing;
  }
  const recipients = send.recipients ?? [];
  return html`<dl class="practice-payload">
    ${send.path
      ? html`<dt>Request</dt>
          <dd><code>${send.method ?? "POST"} ${send.path}</code></dd>`
      : nothing}
    ${recipients.length
      ? html`<dt>To (${recipients.length})</dt>
          <dd>
            <ul class="practice-payload__recipients">
              ${recipients.map((recipient) => html`<li>${recipient}</li>`)}
            </ul>
          </dd>`
      : nothing}
    ${send.subject
      ? html`<dt>Subject</dt>
          <dd>${send.subject}</dd>`
      : nothing}
    ${send.body
      ? html`<dt>Message</dt>
          <dd class="practice-payload__body">${send.body}</dd>`
      : nothing}
    <dt>Payload</dt>
    <dd>
      <details>
        <summary>Show the request as sent</summary>
        <pre class="practice-payload__raw">${JSON.stringify(send.payload ?? {}, null, 2)}</pre>
      </details>
    </dd>
  </dl>`;
}

function renderLogEntry(entry: PracticeLogEntry): TemplateResult {
  const send = entry.details.would_send;
  const count = send?.recipient_count ?? 0;
  const when = new Date(entry.timestamp);
  return html`<li class="practice-log__entry">
    <details>
      <summary>
        <span class="practice-log__what"
          >${send?.subject ?? `${entry.details.method ?? ""} ${entry.details.path ?? ""}`}</span
        >
        <span class="practice-log__meta"
          >${count ? `${count} ${count === 1 ? "person" : "people"} · ` : ""}${Number.isNaN(
            when.getTime(),
          )
            ? entry.timestamp
            : when.toLocaleString()}</span
        >
      </summary>
      ${renderWouldSend(send)}
    </details>
  </li>`;
}

@customElement("adminbot-practice-dialog")
export class PracticeDialog extends PracticeAware {
  @state() private mode: DialogMode | null = null;
  @query("dialog") private dialog?: HTMLDialogElement;

  open(mode: DialogMode): void {
    // A confirm still waiting is answered "no" before anything replaces it.
    if (this.mode?.kind === "confirm") {
      this.mode.resolve(false);
    }
    this.mode = mode;
    void this.updateComplete.then(() => {
      if (this.dialog && !this.dialog.open) {
        this.dialog.showModal();
      }
    });
  }

  private close(go = false): void {
    if (this.mode?.kind === "confirm") {
      this.mode.resolve(go);
    }
    this.mode = null;
    this.dialog?.close();
  }

  private renderConfirm(preview: RealSendPreview): TemplateResult {
    const count = preview.recipient_count;
    return html`<h2 class="practice-dialog__title">This will really be sent</h2>
      <p class="practice-dialog__lead">
        ${count
          ? html`It goes to <strong>${count} ${count === 1 ? "person" : "people"}</strong>.`
          : html`It goes out from your account.`}
        Turn on practice mode to try it safely.
      </p>
      ${renderWouldSend({ ...preview, payload: undefined })}
      <div class="practice-dialog__actions">
        <button class="btn" type="button" data-testid="practice-confirm-cancel" @click=${() => this.close(false)}>
          Cancel
        </button>
        ${practiceState().can_toggle
          ? html`<button
              class="btn"
              type="button"
              data-testid="practice-confirm-practice"
              @click=${async () => {
                this.close(false);
                await setOwnPractice(true);
              }}
            >
              Turn on practice mode
            </button>`
          : nothing}
        <button
          class="btn btn--primary"
          type="button"
          data-testid="practice-confirm-send"
          @click=${() => this.close(true)}
        >
          Send${count ? ` to ${count}` : ""}
        </button>
      </div>`;
  }

  private renderNotSent(notSent: PracticeNotSent): TemplateResult {
    return html`<h2 class="practice-dialog__title">${notSent.message}</h2>
      <p class="practice-dialog__lead">
        Practice mode is on, so nothing left AdminBot and nothing was saved. It is in your practice log.
      </p>
      ${renderWouldSend(notSent.would_send)}
      <div class="practice-dialog__actions">
        <button class="btn" type="button" @click=${() => this.open({ kind: "log" })}>
          Open practice log
        </button>
        <button class="btn btn--primary" type="button" data-testid="practice-dialog-close" @click=${() => this.close()}>
          OK
        </button>
      </div>`;
  }

  private renderLog(): TemplateResult {
    const current = practiceState();
    return html`<h2 class="practice-dialog__title">Practice log</h2>
      <p class="practice-dialog__lead">
        ${current.enabled
          ? "Practice mode is on. Everything you try is stopped and listed here."
          : "Practice mode is off. Earlier practice attempts are listed here."}
      </p>
      <h3 class="practice-dialog__subtitle">Try these in practice mode</h3>
      <ul class="practice-checklist" data-testid="practice-checklist">
        ${current.checklist.map(
          (item) =>
            html`<li class="practice-checklist__item ${item.done ? "is-done" : ""}" data-item=${item.id}>
              <span class="practice-checklist__tick" aria-hidden="true">${item.done ? "✓" : ""}</span>
              <span>${item.label}</span>
              <span class="sr-only">${item.done ? "done" : "not yet"}</span>
            </li>`,
        )}
      </ul>
      <h3 class="practice-dialog__subtitle">What was not sent</h3>
      ${current.log.length
        ? html`<ul class="practice-log">${current.log.map(renderLogEntry)}</ul>`
        : html`<p class="muted">Nothing yet.</p>`}
      <div class="practice-dialog__actions">
        <button class="btn btn--primary" type="button" @click=${() => this.close()}>Close</button>
      </div>`;
  }

  override render() {
    const mode = this.mode;
    return html`<dialog
      class="practice-dialog"
      aria-label="Practice mode"
      @cancel=${(event: Event) => {
        event.preventDefault();
        this.close(false);
      }}
    >
      ${mode?.kind === "confirm"
        ? this.renderConfirm(mode.preview)
        : mode?.kind === "not-sent"
          ? this.renderNotSent(mode.notSent)
          : mode?.kind === "log"
            ? this.renderLog()
            : nothing}
    </dialog>`;
  }
}

function dialogElement(): PracticeDialog {
  let element = document.querySelector<PracticeDialog>("adminbot-practice-dialog");
  if (!element) {
    element = document.createElement("adminbot-practice-dialog") as PracticeDialog;
    document.body.append(element);
  }
  return element;
}

// The confirmation waits at most this long for names; past it, it shows the ids.
const NAMES_WAIT_MS = 600;

export async function confirmRealSend(preview: RealSendPreview): Promise<boolean> {
  const recipients = await Promise.race([
    describeRecipients(preview.recipients).catch(() => preview.recipients),
    new Promise<string[]>((resolve) => setTimeout(() => resolve(preview.recipients), NAMES_WAIT_MS)),
  ]);
  return new Promise((resolve) =>
    dialogElement().open({ kind: "confirm", preview: { ...preview, recipients }, resolve }),
  );
}

export function showPracticeNotSent(notSent: PracticeNotSent): void {
  dialogElement().open({ kind: "not-sent", notSent });
  void refreshPractice();
}

export function openPracticeLog(): void {
  dialogElement().open({ kind: "log" });
  void refreshPractice();
}

// --- The banner, in the header bar ----------------------------------------------------------------

@customElement("adminbot-practice-banner")
export class PracticeBanner extends PracticeAware {
  @state() private busy = false;
  @state() private error = "";

  override render() {
    const current = practiceState();
    this.toggleAttribute("active", current.enabled);
    if (!current.enabled) {
      return nothing;
    }
    return html`<div class="practice-banner" role="status" data-testid="practice-banner">
      <strong class="practice-banner__label">PRACTICE MODE — nothing you do is sent</strong>
      ${this.error ? html`<span class="practice-banner__error">${this.error}</span>` : nothing}
      <span class="practice-banner__actions">
        <button class="practice-banner__link" type="button" @click=${() => openPracticeLog()}>
          Practice log
        </button>
        ${current.can_toggle
          ? html`<button
              class="btn btn--sm practice-banner__off"
              type="button"
              data-testid="practice-banner-off"
              ?disabled=${this.busy}
              @click=${async () => {
                this.busy = true;
                const result = await setOwnPractice(false);
                this.busy = false;
                this.error = result.ok ? "" : (result.message ?? "");
              }}
            >
              Turn off
            </button>`
          : html`<span class="practice-banner__managed">An admin manages this</span>`}
      </span>
    </div>`;
  }
}

// --- The member's own switch, on My Profile ------------------------------------------------------

@customElement("adminbot-practice-switch")
export class PracticeSwitch extends PracticeAware {
  @state() private busy = false;
  @state() private error = "";

  override connectedCallback(): void {
    super.connectedCallback();
    if (!practiceState().loaded) {
      void refreshPractice();
    }
  }

  override render() {
    const current = practiceState();
    return html`<section class="profile__section practice-switch" data-testid="practice-switch">
      <h2 class="profile__section-title">Practice mode</h2>
      <label class="practice-switch__row">
        <input
          type="checkbox"
          role="switch"
          aria-label="Practice mode for your account"
          data-testid="practice-switch-input"
          .checked=${current.enabled}
          ?disabled=${this.busy || !current.can_toggle}
          @change=${async (event: Event) => {
            const input = event.target as HTMLInputElement;
            this.busy = true;
            const result = await setOwnPractice(input.checked);
            this.busy = false;
            this.error = result.ok ? "" : (result.message ?? "");
            input.checked = practiceState().enabled;
          }}
        />
        <span>
          <strong>${current.enabled ? "On: nothing you do is sent" : "Off: actions really go out"}</strong>
          <small class="muted"
            >Try emails, nudges, invites and edits without anything leaving AdminBot. Each attempt
            is shown back to you and kept in your practice log.</small
          >
        </span>
      </label>
      ${current.can_toggle
        ? nothing
        : html`<p class="muted practice-switch__note">An admin manages practice mode for your account.</p>`}
      ${this.error ? html`<p class="practice-switch__error" role="alert">${this.error}</p>` : nothing}
      <button class="btn btn--sm btn--ghost" type="button" @click=${() => openPracticeLog()}>
        Open practice log
      </button>
    </section>`;
  }
}

// --- An admin's switch for one member (Members page, member profile) ------------------------------

@customElement("adminbot-practice-member-switch")
export class PracticeMemberSwitch extends PracticeAware {
  @property({ attribute: "member-id" }) memberId = "";
  @property() name = "";
  @state() private busy = false;
  @state() private error = "";

  override connectedCallback(): void {
    super.connectedCallback();
    if (!practiceAccountsLoaded()) {
      void loadPracticeAccounts();
    }
  }

  private async patch(patch: { enabled?: boolean; allow_self_toggle?: boolean }) {
    this.busy = true;
    const result = await setMemberPractice(this.memberId, patch);
    this.busy = false;
    this.error = result.ok ? "" : (result.message ?? "");
  }

  // Marks a practising member's row so the switch stays visible instead of showing on hover only.
  override updated(): void {
    this.toggleAttribute("practising", practiceAccount(this.memberId)?.enabled === true);
  }

  override render() {
    if (!this.memberId) {
      return nothing;
    }
    const account = practiceAccount(this.memberId);
    const enabled = account?.enabled === true;
    const selfToggle = account?.allow_self_toggle !== false;
    const who = this.name || "this member";
    return html`<span class="practice-member-switch" data-testid=${`practice-member-${this.memberId}`}>
      <label class="practice-member-switch__item" title=${`Practice mode for ${who}: nothing they do is sent`}>
        <input
          type="checkbox"
          role="switch"
          aria-label=${`Practice mode for ${who}`}
          data-testid=${`practice-member-${this.memberId}-enabled`}
          .checked=${enabled}
          ?disabled=${this.busy || !practiceAccountsLoaded()}
          @change=${(event: Event) =>
            this.patch({ enabled: (event.target as HTMLInputElement).checked })}
        />
        <span>Practice</span>
      </label>
      <label class="practice-member-switch__item" title=${`Let ${who} turn practice mode on and off`}>
        <input
          type="checkbox"
          aria-label=${`Let ${who} switch practice mode`}
          data-testid=${`practice-member-${this.memberId}-self`}
          .checked=${selfToggle}
          ?disabled=${this.busy || !practiceAccountsLoaded()}
          @change=${(event: Event) =>
            this.patch({ allow_self_toggle: (event.target as HTMLInputElement).checked })}
        />
        <span>Can switch it</span>
      </label>
      ${this.error ? html`<span class="practice-switch__error" role="alert">${this.error}</span>` : nothing}
    </span>`;
  }
}

// --- "Practice: won't be sent", inside a send button ---------------------------------------------

@customElement("adminbot-practice-label")
export class PracticeLabel extends PracticeAware {
  override render() {
    const on = practiceState().enabled;
    this.toggleAttribute("active", on);
    return on ? html`<span class="practice-label">Practice: won't be sent</span>` : nothing;
  }
}
