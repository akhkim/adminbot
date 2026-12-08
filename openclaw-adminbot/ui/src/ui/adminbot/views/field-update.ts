// "Describe a change": a plain-language field update with a confirmed diff.
//
// The admin writes what changed ("now on leave; GitHub is github.com/ada"). Review sends the
// sentence to the service, which reads it on the local model and answers with the diff; nothing is
// written. Apply, under that diff, is the only write, and it goes through the same save as the
// form. Cancel or a new Review drops the plan.
//
// On a member page the subject is pinned to that member, so the sentence need not name them.
// Closed by default: nothing is read or rendered until the fold is opened.
import { html, LitElement, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { loadSettings } from "../../storage.ts";
import {
  applyFieldUpdate,
  cancelFieldUpdate,
  type FieldUpdatePlan,
  planFieldUpdate,
} from "../api/field-updates.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";

type Notice = { kind: "ok" | "error"; text: string } | null;

function connection(): { token: string; baseUrl: string } | undefined {
  const session = loadStoredMemberSession();
  return session
    ? { token: session.sessionToken, baseUrl: resolveAdminBotBaseUrl(loadSettings()) }
    : undefined;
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

export class FieldUpdate extends LitElement {
  /** Pins the subject (the member page passes its member). Unset: the sentence names it. */
  @property({ type: String }) subjectKind: "member" | "paper" | "" = "";
  @property({ type: String }) subjectId = "";
  @state() private text = "";
  @state() private plan: FieldUpdatePlan | null = null;
  @state() private busy = false;
  @state() private notice: Notice = null;
  protected override createRenderRoot() {
    return this;
  }

  private async review(pick?: { kind: "member" | "paper"; id: string }) {
    const conn = connection();
    const text = this.text.trim();
    if (!conn || !text) {
      return;
    }
    await this.dropPlan();
    this.busy = true;
    this.notice = null;
    const pinned =
      pick ??
      (this.subjectKind && this.subjectId
        ? { kind: this.subjectKind, id: this.subjectId }
        : undefined);
    const result = await planFieldUpdate(
      { text, ...(pinned ? { subject_kind: pinned.kind, subject_id: pinned.id } : {}) },
      conn.token,
      conn.baseUrl,
    );
    this.busy = false;
    if (!result.ok) {
      this.notice = { kind: "error", text: failure(result, "Could not read that change.") };
      return;
    }
    this.plan = result.value;
  }

  private async apply() {
    const conn = connection();
    if (!conn || this.plan?.status !== "planned") {
      return;
    }
    const plan = this.plan;
    this.busy = true;
    const result = await applyFieldUpdate(plan.plan_id, conn.token, conn.baseUrl);
    this.busy = false;
    this.plan = null;
    if (!result.ok || !result.value.applied) {
      this.notice = {
        kind: "error",
        text: result.ok ? "The save was refused." : failure(result, "Not applied."),
      };
      return;
    }
    this.text = "";
    this.notice = { kind: "ok", text: `Saved ${plan.subject.label}.` };
    // The page re-reads the record, so the form below shows (and later autosaves) the new values.
    this.dispatchEvent(new CustomEvent("field-update-applied", { bubbles: true, composed: true }));
  }

  private async dropPlan() {
    const conn = connection();
    if (conn && this.plan?.status === "planned") {
      void cancelFieldUpdate(this.plan.plan_id, conn.token, conn.baseUrl);
    }
    this.plan = null;
  }

  private renderNotes(notes: string[], kind: "consequence" | "problem") {
    return notes.length
      ? html`<ul class="field-update__notes" data-kind=${kind}>
          ${notes.map((note) => html`<li>${note}</li>`)}
        </ul>`
      : nothing;
  }

  private renderPlan(plan: FieldUpdatePlan) {
    switch (plan.status) {
      case "planned":
        return html`<div class="field-update__plan">
          <p class="field-update__subject">Change for <strong>${plan.subject.label}</strong></p>
          <table class="field-update__diff">
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Now</th>
                <th scope="col">After</th>
              </tr>
            </thead>
            <tbody>
              ${plan.diff.map(
                (row) =>
                  html`<tr data-confidential=${row.confidential ? "true" : "false"}>
                    <th scope="row">${row.label}</th>
                    <td class="field-update__before">${row.before}</td>
                    <td class="field-update__after">${row.after}</td>
                  </tr>`,
              )}
            </tbody>
          </table>
          ${this.renderNotes(plan.consequences, "consequence")}
          ${this.renderNotes([...plan.problems, ...plan.unclear], "problem")}
          <div class="conversation-confirm">
            <button
              class="btn btn--sm primary"
              type="button"
              ?disabled=${this.busy}
              @click=${() => void this.apply()}
            >
              Apply
            </button>
            <button
              class="btn btn--sm"
              type="button"
              ?disabled=${this.busy}
              @click=${() => void this.dropPlan()}
            >
              Cancel
            </button>
          </div>
        </div>`;
      case "choose_subject":
        return html`<div class="field-update__plan">
          <p>Which ${plan.kind === "member" ? "person" : "paper"}?</p>
          <div class="conversation-confirm">
            ${plan.candidates.map(
              (candidate) =>
                html`<button
                  class="btn btn--sm"
                  type="button"
                  ?disabled=${this.busy}
                  @click=${() => void this.review({ kind: plan.kind, id: candidate.id })}
                >
                  ${candidate.label}
                </button>`,
            )}
          </div>
        </div>`;
      case "no_subject":
        return html`<p class="conversation-empty">
          No ${plan.kind === "member" ? "member" : "paper"} matches “${plan.subject}”.
        </p>`;
      case "no_changes":
        return html`<div class="field-update__plan">
          <p class="conversation-empty">Nothing to change.</p>
          ${this.renderNotes([...plan.problems, ...plan.unclear], "problem")}
        </div>`;
    }
  }

  override render() {
    return html`<details class="member-conversations__fold field-update" data-no-autosave>
      <summary>Describe a change</summary>
      <div class="conversation-composer">
        <textarea
          rows="2"
          maxlength="2000"
          aria-label="Describe a change"
          placeholder=${this.subjectId
            ? "e.g. now on leave; GitHub is github.com/…"
            : "e.g. Ada is now on leave; the OT paper was accepted at ICLR 2027"}
          .value=${this.text}
          @input=${(event: Event) => {
            this.text = (event.target as HTMLTextAreaElement).value;
          }}
        ></textarea>
        <div class="conversation-confirm">
          <button
            class="btn btn--sm"
            type="button"
            ?disabled=${this.busy || !this.text.trim()}
            @click=${() => void this.review()}
          >
            ${this.busy ? "Reading…" : "Review"}
          </button>
        </div>
        ${this.plan ? this.renderPlan(this.plan) : nothing}
        ${this.notice
          ? html`<p
              class="conversation-notice"
              data-kind=${this.notice.kind}
              role=${this.notice.kind === "error" ? "alert" : "status"}
            >
              ${this.notice.text}
            </p>`
          : nothing}
      </div>
    </details>`;
  }
}

if (!customElements.get("adminbot-field-update")) {
  customElements.define("adminbot-field-update", FieldUpdate);
}
