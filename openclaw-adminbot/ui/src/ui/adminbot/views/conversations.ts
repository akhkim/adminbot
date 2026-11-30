// Reply to email and Slack in place.
//
// `<adminbot-email-reply>` is the composer for one thread or held Email Review item. Writing a
// reply does nothing on its own: "Review" asks the service who it would go to, and only the
// "Send" in the confirmation that names that recipient sends it, through an approved action.
//
// `<adminbot-member-conversations>` puts a member's mail and AdminBot DM on the member page, each
// in a fold that is closed by default and reads only when opened, so the page's first paint is
// unchanged.
import { html, LitElement, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { loadSettings } from "../../storage.ts";
import {
  type EmailReplyPreview,
  fetchMemberMailThreads,
  fetchMemberSlackConversation,
  type MailThread,
  previewEmailReply,
  type ReplyTarget,
  sendEmailReply,
  sendSlackReply,
  type SlackMessage,
} from "../api/conversations.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";

type Notice = { kind: "ok" | "error"; text: string } | null;

function connection(): { token: string; baseUrl: string } | undefined {
  const session = loadStoredMemberSession();
  return session
    ? { token: session.sessionToken, baseUrl: resolveAdminBotBaseUrl(loadSettings()) }
    : undefined;
}

function when(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function failure(result: { kind: string; message?: string }, fallback: string): string {
  if (result.message) {
    return result.message;
  }
  if (result.kind === "forbidden") {
    return "Your session no longer has admin access.";
  }
  return fallback;
}

function renderNotice(notice: Notice) {
  return notice
    ? html`<p
        class="conversation-notice"
        data-kind=${notice.kind}
        role=${notice.kind === "error" ? "alert" : "status"}
      >
        ${notice.text}
      </p>`
    : nothing;
}

export class EmailReply extends LitElement {
  @property({ attribute: false }) target: ReplyTarget | null = null;
  @property({ type: String }) label = "Reply";
  @state() private open = false;
  @state() private text = "";
  @state() private preview: EmailReplyPreview | null = null;
  @state() private busy = false;
  @state() private notice: Notice = null;
  protected override createRenderRoot() {
    return this;
  }
  private reset() {
    this.open = false;
    this.text = "";
    this.preview = null;
  }
  private async review() {
    const conn = connection();
    if (!conn || !this.target || !this.text.trim()) {
      return;
    }
    this.busy = true;
    this.notice = null;
    try {
      const result = await previewEmailReply(this.target, conn.token, conn.baseUrl);
      if (result.ok) {
        this.preview = result.value;
      } else {
        this.notice = { kind: "error", text: failure(result, "The reply could not be checked.") };
      }
    } finally {
      this.busy = false;
    }
  }
  private async send() {
    const conn = connection();
    if (!conn || !this.target || !this.preview) {
      return;
    }
    this.busy = true;
    try {
      const result = await sendEmailReply(this.target, this.text, conn.token, conn.baseUrl);
      if (result.ok && result.value.executed) {
        this.notice = { kind: "ok", text: `Sent to ${this.preview.to}.` };
        this.reset();
        this.dispatchEvent(new CustomEvent("reply-sent", { bubbles: true, composed: true }));
      } else {
        this.preview = null;
        this.notice = {
          kind: "error",
          text: result.ok
            ? `Not sent: ${result.value.reason ?? "the send failed."}`
            : failure(result, "Not sent. Try again."),
        };
      }
    } finally {
      this.busy = false;
    }
  }
  override render() {
    if (!this.open) {
      return html`<button
          class="btn btn--sm"
          type="button"
          @click=${() => {
            this.open = true;
            this.notice = null;
          }}
        >
          ${this.label}
        </button>
        ${renderNotice(this.notice)}`;
    }
    return html`<div class="conversation-composer">
      <textarea
        rows="4"
        aria-label="Reply"
        .value=${this.text}
        ?disabled=${this.busy || this.preview !== null}
        @input=${(event: Event) => {
          this.text = (event.target as HTMLTextAreaElement).value;
        }}
      ></textarea>
      ${this.preview
        ? html`<div class="conversation-confirm" role="group" aria-label="Confirm reply">
            <span>Send to <strong>${this.preview.to}</strong> · ${this.preview.subject}</span>
            <button
              class="btn btn--sm primary"
              type="button"
              ?disabled=${this.busy}
              @click=${() => void this.send()}
            >
              ${this.busy ? "Sending…" : "Send"}
            </button>
            <button
              class="btn btn--sm"
              type="button"
              ?disabled=${this.busy}
              @click=${() => {
                this.preview = null;
              }}
            >
              Edit
            </button>
          </div>`
        : html`<div class="conversation-confirm">
            <button
              class="btn btn--sm primary"
              type="button"
              ?disabled=${this.busy || !this.text.trim()}
              @click=${() => void this.review()}
            >
              Review
            </button>
            <button class="btn btn--sm" type="button" @click=${() => this.reset()}>Cancel</button>
          </div>`}
      ${renderNotice(this.notice)}
    </div>`;
  }
}

export class MemberConversations extends LitElement {
  @property({ type: String }) memberId = "";
  @property({ type: String }) memberName = "";
  @state() private threads: MailThread[] | null = null;
  @state() private mailError = "";
  @state() private slack: { linked: boolean; messages: SlackMessage[] } | null = null;
  @state() private slackError = "";
  @state() private slackText = "";
  @state() private slackThread = "";
  @state() private slackConfirming = false;
  @state() private slackBusy = false;
  @state() private slackNotice: Notice = null;
  protected override createRenderRoot() {
    return this;
  }
  protected override updated(changed: Map<string, unknown>) {
    if (changed.has("memberId") && changed.get("memberId") !== undefined) {
      this.threads = null;
      this.slack = null;
      this.mailError = "";
      this.slackError = "";
    }
  }
  private async loadMail() {
    const conn = connection();
    const memberId = this.memberId;
    if (!conn || !memberId) {
      return;
    }
    const result = await fetchMemberMailThreads(memberId, conn.token, conn.baseUrl);
    if (this.memberId !== memberId) {
      return;
    }
    if (result.ok) {
      this.threads = result.value;
      this.mailError = "";
    } else {
      this.mailError = failure(result, "Mail could not be read.");
    }
  }
  private async loadSlack() {
    const conn = connection();
    const memberId = this.memberId;
    if (!conn || !memberId) {
      return;
    }
    const result = await fetchMemberSlackConversation(memberId, conn.token, conn.baseUrl);
    if (this.memberId !== memberId) {
      return;
    }
    if (result.ok) {
      this.slack = { linked: Boolean(result.value.slack_user_id), messages: result.value.messages };
      this.slackError = "";
    } else {
      this.slackError = failure(result, "Slack could not be read.");
    }
  }
  private async sendSlack() {
    const conn = connection();
    if (!conn || !this.slackText.trim()) {
      return;
    }
    this.slackBusy = true;
    try {
      const result = await sendSlackReply(
        this.memberId,
        this.slackText,
        this.slackThread || undefined,
        conn.token,
        conn.baseUrl,
      );
      this.slackConfirming = false;
      if (result.ok && result.value.executed) {
        this.slackText = "";
        this.slackThread = "";
        this.slackNotice = { kind: "ok", text: `Sent to ${this.memberName} on Slack.` };
        await this.loadSlack();
      } else {
        this.slackNotice = {
          kind: "error",
          text: result.ok
            ? `Not sent: ${result.value.reason ?? "the send failed."}`
            : failure(result, "Not sent. Try again."),
        };
      }
    } finally {
      this.slackBusy = false;
    }
  }
  private renderThread(thread: MailThread) {
    return html`<details class="conversation-thread">
      <summary>
        <span class="conversation-thread__subject">${thread.subject || "(no subject)"}</span>
        <span class="conversation-thread__meta"
          >${thread.messages.length} · ${when(thread.last_at)}</span
        >
      </summary>
      ${thread.messages.map(
        (message) =>
          html`<div class="conversation-message" data-from-us=${String(message.from_us)}>
            <div class="conversation-message__meta">
              ${message.from_us ? "AdminBot" : message.from} · ${when(message.date)}
            </div>
            <div class="conversation-message__body">${message.body}</div>
          </div>`,
      )}
      <adminbot-email-reply
        .target=${{ member_id: this.memberId, thread_id: thread.id }}
        @reply-sent=${() => void this.loadMail()}
      ></adminbot-email-reply>
    </details>`;
  }
  private renderMail() {
    if (this.mailError) {
      return html`<p class="conversation-empty">${this.mailError}</p>`;
    }
    if (!this.threads) {
      return html`<p class="conversation-empty">Loading…</p>`;
    }
    if (this.threads.length === 0) {
      return html`<p class="conversation-empty">No mail with them in the last year.</p>`;
    }
    return this.threads.map((thread) => this.renderThread(thread));
  }
  private renderSlack() {
    if (this.slackError) {
      return html`<p class="conversation-empty">${this.slackError}</p>`;
    }
    if (!this.slack) {
      return html`<p class="conversation-empty">Loading…</p>`;
    }
    if (!this.slack.linked) {
      return html`<p class="conversation-empty">No Slack account on their record.</p>`;
    }
    return html`${this.slack.messages.map(
        (message) =>
          html`<div class="conversation-message" data-from-us=${String(message.from_us)}>
            <div class="conversation-message__meta">
              ${message.from_us ? "AdminBot" : this.memberName} · ${when(message.at)}
              ${message.from_us
                ? nothing
                : html`<button
                    class="btn btn--sm conversation-message__thread"
                    type="button"
                    @click=${() => {
                      this.slackThread = message.thread_ts ?? message.ts;
                    }}
                  >
                    Reply in thread
                  </button>`}
            </div>
            <div class="conversation-message__body">${message.text}</div>
          </div>`,
      )}
      <div class="conversation-composer">
        ${this.slackThread
          ? html`<span class="conversation-thread__meta"
              >In thread ·
              <button
                class="btn btn--sm"
                type="button"
                @click=${() => {
                  this.slackThread = "";
                }}
              >
                Post as new message
              </button></span
            >`
          : nothing}
        <textarea
          rows="3"
          aria-label="Slack message"
          .value=${this.slackText}
          ?disabled=${this.slackBusy || this.slackConfirming}
          @input=${(event: Event) => {
            this.slackText = (event.target as HTMLTextAreaElement).value;
          }}
        ></textarea>
        ${this.slackConfirming
          ? html`<div class="conversation-confirm" role="group" aria-label="Confirm Slack message">
              <span>Send to <strong>${this.memberName}</strong> on Slack</span>
              <button
                class="btn btn--sm primary"
                type="button"
                ?disabled=${this.slackBusy}
                @click=${() => void this.sendSlack()}
              >
                ${this.slackBusy ? "Sending…" : "Send"}
              </button>
              <button
                class="btn btn--sm"
                type="button"
                ?disabled=${this.slackBusy}
                @click=${() => {
                  this.slackConfirming = false;
                }}
              >
                Edit
              </button>
            </div>`
          : html`<div class="conversation-confirm">
              <button
                class="btn btn--sm primary"
                type="button"
                ?disabled=${!this.slackText.trim()}
                @click=${() => {
                  this.slackConfirming = true;
                  this.slackNotice = null;
                }}
              >
                Review
              </button>
            </div>`}
        ${renderNotice(this.slackNotice)}
      </div>`;
  }
  override render() {
    return html`<div class="member-conversations" style="grid-column: 1 / -1" data-no-autosave>
      <details
        class="member-conversations__fold"
        @toggle=${(event: Event) => {
          if ((event.target as HTMLDetailsElement).open && !this.threads) {
            void this.loadMail();
          }
        }}
      >
        <summary>Mail</summary>
        ${this.renderMail()}
      </details>
      <details
        class="member-conversations__fold"
        @toggle=${(event: Event) => {
          if ((event.target as HTMLDetailsElement).open && !this.slack) {
            void this.loadSlack();
          }
        }}
      >
        <summary>Slack</summary>
        ${this.renderSlack()}
      </details>
    </div>`;
  }
}

if (!customElements.get("adminbot-email-reply")) {
  customElements.define("adminbot-email-reply", EmailReply);
}
if (!customElements.get("adminbot-member-conversations")) {
  customElements.define("adminbot-member-conversations", MemberConversations);
}
