// Personal API tokens on My Profile, and the card that approves an `adminbot auth login`.
//
// Both talk to /auth/api-tokens* and /auth/device/* (extensions/adminbot/src/api/routes/
// api-tokens.ts); the service decides who may hold a token. Being signed in is enough to mint or
// approve, as with gh and Modal: no password prompt. A new token's secret is held in this element only until the member presses
// Done, and is never written to storage, the URL, or the offline read cache.
// See docs/adminbot/api-tokens.md.
import { css, html, LitElement, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { loadSettings } from "../../storage.ts";
import { memberAuthHeaders } from "../api/device-clock.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";

export type ApiTokenRow = {
  id: string;
  name: string;
  hint: string;
  /** GET and HEAD only: it reads what you can read and changes nothing. */
  read_only?: true;
  created_at: string;
  expires_at: string;
  last_used_at?: string;
  last_used_ip?: string;
  last_used_place?: string;
  ip_count: number;
  current?: boolean;
};

type PendingCliLogin = {
  web_role?: "admin" | "member";
  token_role?: "power_user";
  user_code: string;
  name: string;
  /** Absent: no fixed expiry, the token lives until it sits unused for 90 days. */
  expires_in_days?: number;
  requested_ip?: string;
  expires_at: string;
};

/** A refusal from the member routes, keeping the HTTP status so a caller can word each case. */
class TokenRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** One request to the member routes. Never cached: these answers are about live credentials. */
async function tokenRequest<T>(
  path: string,
  method: "GET" | "POST" | "DELETE",
  body?: unknown,
): Promise<T> {
  const session = loadStoredMemberSession();
  if (!session) {
    throw new Error("Sign in to AdminBot first.");
  }
  let response: Response;
  try {
    response = await fetch(`${resolveAdminBotBaseUrl(loadSettings())}${path}`, {
      method,
      cache: "no-store",
      credentials: "omit",
      headers: {
        ...memberAuthHeaders(session.sessionToken),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error("AdminBot is unreachable. Check your connection and try again.");
  }
  const result = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new TokenRequestError(
      result.error?.message || `AdminBot refused the request (${response.status}).`,
      response.status,
    );
  }
  return result as T;
}

/** Whether this member may hold a CLI token and how many they hold, for the dashboard notice. */
export async function fetchApiTokenAvailability(): Promise<{
  allowed: boolean;
  tokenCount: number;
  tokens: ApiTokenRow[];
}> {
  try {
    const result = await tokenRequest<{ allowed: boolean; tokens: ApiTokenRow[] }>(
      "/auth/api-tokens",
      "GET",
    );
    return { allowed: result.allowed, tokenCount: result.tokens.length, tokens: result.tokens };
  } catch {
    // An older service, a signed-out page or a network error: show nothing rather than guess.
    return { allowed: false, tokenCount: 0, tokens: [] };
  }
}

const day = (iso: string | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "never";

// The server stores "no fixed expiry" as the last instant of year 9999.
const expiry = (iso: string) => (iso.startsWith("9999-") ? "When unused 90 days" : day(iso));

const shared = css`
  :host {
    display: block;
    margin-bottom: var(--space-6);
  }
  /* A section of My Profile like the ones above it: no fill, no frame and no side inset, closed by
     the same hairline (ui/DESIGN.md, "No grey boxes"). */
  section {
    padding: 0 0 var(--space-6);
    border-bottom: 1px solid var(--border);
  }
  h3 {
    margin: 0 0 var(--space-1);
    font-size: 1rem;
  }
  p {
    margin: var(--space-1) 0 var(--space-3);
    color: var(--muted);
    font-size: 0.875rem;
  }
  form {
    display: grid;
    gap: var(--space-3);
    max-width: 420px;
  }
  label {
    display: grid;
    gap: var(--space-1);
    font-size: 0.875rem;
  }
  input,
  select {
    font: inherit;
    padding: var(--space-2);
    border: 1px solid var(--input);
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text);
  }
  button {
    font: inherit;
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg);
    color: var(--text);
    cursor: pointer;
  }
  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-foreground);
  }
  button.danger {
    color: var(--danger);
  }
  .row {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    flex-wrap: wrap;
  }
  [role="alert"] {
    color: var(--danger);
    font-size: 0.875rem;
  }
  code {
    font-family: var(--mono, ui-monospace, monospace);
  }
`;

/** The API tokens section of My Profile. Renders nothing for members who may not hold one. */
export class ApiTokensSection extends LitElement {
  @state() private allowed = false;
  @state() private powerUser = false;
  @state() private tokens: ApiTokenRow[] = [];
  @state() private busy = false;
  @state() private error = "";
  @state() private creating = false;
  // The one time the secret is shown. Cleared by Done, and by leaving the page.
  @state() private issued: { name: string; token: string } | null = null;

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.issued = null;
  }

  private async load() {
    try {
      const result = await tokenRequest<{
        allowed: boolean;
        token_role?: "power_user";
        tokens: ApiTokenRow[];
      }>("/auth/api-tokens", "GET");
      this.allowed = result.allowed;
      this.powerUser = result.token_role === "power_user";
      this.tokens = result.tokens;
    } catch {
      // An older service without these routes, or a signed-out page: show nothing.
      this.allowed = false;
    }
  }

  private async run(action: () => Promise<void>) {
    this.busy = true;
    this.error = "";
    try {
      await action();
    } catch (error) {
      this.error = error instanceof Error ? error.message : "Something went wrong.";
    } finally {
      this.busy = false;
    }
  }

  private create(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim();
    const days = Number(data.get("days"));
    const readOnly = data.get("read_only") === "on";
    void this.run(async () => {
      const result = await tokenRequest<{ token: string; api_token: ApiTokenRow }>(
        "/auth/api-tokens",
        "POST",
        {
          name,
          ...(days > 0 ? { expires_in_days: days } : {}),
          ...(readOnly ? { read_only: true } : {}),
        },
      );
      this.issued = { name: result.api_token.name, token: result.token };
      this.creating = false;
      await this.load();
    });
  }

  private revoke(token: ApiTokenRow) {
    if (!confirm(`Revoke "${token.name}"? Anything using it stops working immediately.`)) {
      return;
    }
    void this.run(async () => {
      await tokenRequest(`/auth/api-tokens/${encodeURIComponent(token.id)}`, "DELETE");
      await this.load();
    });
  }

  private revokeAll() {
    if (!confirm("Revoke every API token? Every CLI and agent using one is signed out.")) {
      return;
    }
    void this.run(async () => {
      await tokenRequest("/auth/api-tokens/revoke-all", "POST");
      await this.load();
    });
  }

  private async copy() {
    if (this.issued) {
      await navigator.clipboard?.writeText(this.issued.token).catch(() => {});
    }
  }

  static styles = [
    shared,
    css`
      /* It follows the page's last section rather than sitting in the page's own column, so it
         brings the gap that column would have given it. */
      :host {
        margin-top: var(--space-6);
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.875rem;
        margin-bottom: var(--space-3);
      }
      th,
      td {
        text-align: left;
        padding: var(--space-2) var(--space-2) var(--space-2) 0;
        border-bottom: 1px solid var(--border);
        vertical-align: top;
      }
      .issued {
        border: 1px solid var(--accent);
        border-radius: var(--radius-lg);
        padding: var(--space-3);
        margin-bottom: var(--space-3);
      }
      .issued .row {
        margin-top: var(--space-2);
      }
      label.check {
        display: flex;
        gap: var(--space-2);
        align-items: flex-start;
      }
      label.check small {
        display: block;
        color: var(--muted);
      }
      .issued input {
        width: 100%;
        box-sizing: border-box;
        font-family: var(--mono, ui-monospace, monospace);
      }
      @media (max-width: 640px) {
        .wide {
          display: none;
        }
      }
    `,
  ];

  render() {
    if (!this.allowed) {
      return nothing;
    }
    return html`<section aria-labelledby="api-tokens-title" data-testid="api-tokens">
      <h3 id="api-tokens-title">API tokens</h3>
      <p>
        Sign a terminal in with
        <code>adminbot auth login</code>, or create a token here for an agent's
        <code>ADMINBOT_TOKEN</code>.
        ${this.powerUser
          ? "CLI tokens use your current web permissions, last up to 30 days and stay off the routes that message others, run paid or model features or change access. Those remain on the website."
          : "Tokens act as you and expire after 90 days of inactivity. You can revoke them here."}
      </p>
      ${this.issued
        ? html`<div class="issued" data-testid="api-token-issued">
            <strong
              >Copy the token for "${this.issued.name}" now. It will not be shown again.</strong
            >
            <p>Keep it out of prompts, chat messages and repositories.</p>
            <input readonly .value=${this.issued.token} aria-label="New API token" />
            <div class="row">
              <button type="button" @click=${() => void this.copy()}>Copy</button>
              <button type="button" class="primary" @click=${() => (this.issued = null)}>
                Done
              </button>
            </div>
          </div>`
        : nothing}
      ${this.tokens.length
        ? html`<table>
            <thead>
              <tr>
                <th>Name</th>
                <th class="wide">Created</th>
                <th>Last used</th>
                <th>Expires</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${this.tokens.map(
                (token) =>
                  html`<tr data-testid="api-token-row">
                    <td>
                      ${token.name} <code>…${token.hint}</code>${token.read_only
                        ? html`<br /><small data-testid="api-token-read-only">Read-only</small>`
                        : nothing}
                    </td>
                    <td class="wide">${day(token.created_at)}</td>
                    <td>
                      ${day(token.last_used_at)}${token.last_used_place
                        ? html`<br /><small>${token.last_used_place}</small>`
                        : nothing}
                    </td>
                    <td>${expiry(token.expires_at)}</td>
                    <td>
                      <button
                        type="button"
                        class="danger"
                        ?disabled=${this.busy}
                        @click=${() => this.revoke(token)}
                      >
                        Revoke
                      </button>
                    </td>
                  </tr>`,
              )}
            </tbody>
          </table>`
        : html`<p>No active tokens.</p>`}
      ${this.creating
        ? html`<form @submit=${this.create}>
            <label
              >Name
              <input name="name" required maxlength="80" placeholder="e.g. Claude on my laptop"
            /></label>
            <label
              >Expires after
              <select name="days">
                <option value=${this.powerUser ? "30" : "0"} selected>
                  ${this.powerUser ? "After 30 days" : "When unused for 90 days"}
                </option>
                <option value="7">After 7 days</option>
                ${this.powerUser
                  ? nothing
                  : html`
                      <option value="30">After 30 days</option>
                      <option value="365">After a year</option>
                    `}
              </select></label
            >
            <label class="check"
              ><input type="checkbox" name="read_only" data-testid="api-token-read-only-input" />
              <span
                >Read-only
                <small
                  >Can read everything you can see on the website, and change nothing. Use it for
                  scripts and tools that only need data.</small
                ></span
              ></label
            >
            <div class="row">
              <button type="submit" class="primary" ?disabled=${this.busy}>
                ${this.busy ? "Creating…" : "Create token"}
              </button>
              <button type="button" @click=${() => (this.creating = false)}>Cancel</button>
            </div>
          </form>`
        : html`<div class="row">
            <button
              type="button"
              data-testid="cli-login-enter-code"
              @click=${() =>
                this.dispatchEvent(
                  new CustomEvent("cli-login-open", { bubbles: true, composed: true }),
                )}
            >
              Enter a terminal code
            </button>
            <button type="button" @click=${() => (this.creating = true)}>New token</button>
            ${this.tokens.length
              ? html`<button
                  type="button"
                  class="danger"
                  ?disabled=${this.busy}
                  @click=${() => this.revokeAll()}
                >
                  Revoke all
                </button>`
              : nothing}
          </div>`}
      ${this.error ? html`<div role="alert">${this.error}</div>` : nothing}
    </section>`;
  }
}

/**
 * The approval card for `adminbot auth login`, like github.com/login/device. The link that opens it
 * carries no code: the member types the code their own terminal shows, and that typed code is the
 * only thing that finds the request and approves it. A link someone else sent therefore approves
 * nothing. Fires `cli-login-done` when the member has answered or dismissed it.
 */
export class CliLoginApproval extends LitElement {
  @state() private pending: PendingCliLogin | null = null;
  /** The code `pending` was found with, sent again on approve or deny. */
  @state() private code = "";
  @state() private busy = false;
  @state() private error = "";
  @state() private outcome: "approved" | "denied" | null = null;
  @state() private typed = "";

  /** XXXX-XXXX from whatever the member typed (any case, spaces, with or without the dash). */
  private typedCode(): string | null {
    const plain = this.typed.toUpperCase().replace(/[^A-Z]/gu, "");
    return /^[A-Z]{8}$/u.test(plain) ? `${plain.slice(0, 4)}-${plain.slice(4)}` : null;
  }

  private lookup() {
    const code = this.typedCode();
    if (!code) {
      this.error = "Type the 8-letter code your terminal shows.";
      return;
    }
    this.busy = true;
    this.error = "";
    void tokenRequest<PendingCliLogin>("/auth/device/lookup", "POST", { user_code: code })
      .then((pending) => {
        this.pending = pending;
        this.code = code;
      })
      .catch((error: unknown) => {
        // Only an unknown or expired code (404) means "check your terminal". Anything else, such as
        // an account that cannot hold tokens (403) or too many wrong codes (429), says why.
        this.error =
          error instanceof TokenRequestError && error.status !== 404
            ? error.message
            : error instanceof Error && !(error instanceof TokenRequestError)
              ? error.message
              : "No sign-in is waiting with that code. Check your terminal, or run adminbot login again.";
      })
      .finally(() => {
        this.busy = false;
      });
  }

  private finish() {
    this.dispatchEvent(new CustomEvent("cli-login-done", { bubbles: true, composed: true }));
  }

  private answer(path: "/auth/device/approve" | "/auth/device/deny") {
    this.busy = true;
    this.error = "";
    void tokenRequest(path, "POST", { user_code: this.code })
      .then(() => {
        this.outcome = path === "/auth/device/approve" ? "approved" : "denied";
      })
      .catch((error: unknown) => {
        this.error = error instanceof Error ? error.message : "That did not work. Try again.";
      })
      .finally(() => {
        this.busy = false;
      });
  }

  static styles = shared;

  private renderRequest(pending: PendingCliLogin) {
    return html`<p>
        <strong>${pending.name}</strong> is asking for
        ${pending.web_role === "admin"
          ? "CLI access with your admin permissions"
          : pending.web_role === "member"
            ? "CLI access to create and edit your projects and manage your own member work"
            : "CLI access with your current web permissions"}
        ${pending.expires_in_days
          ? `for ${pending.expires_in_days} days`
          : "until you revoke it or leave it unused for 90 days"}${pending.requested_ip
          ? html`, from <code>${pending.requested_ip}</code>`
          : nothing}.
      </p>
      <p>
        Approve only if you ran <code>adminbot login</code> yourself just now. If someone sent you a
        code or this link, deny it.
      </p>
      <div class="row">
        <button
          type="button"
          class="primary"
          ?disabled=${this.busy}
          @click=${() => this.answer("/auth/device/approve")}
        >
          Approve
        </button>
        <button
          type="button"
          class="danger"
          ?disabled=${this.busy}
          @click=${() => this.answer("/auth/device/deny")}
        >
          Deny
        </button>
      </div>`;
  }

  private renderCodeEntry() {
    return html`<form
      @submit=${(event: Event) => {
        event.preventDefault();
        this.lookup();
      }}
    >
      <label>
        Type the code your terminal shows
        <input
          data-testid="cli-login-code"
          autocomplete="off"
          spellcheck="false"
          placeholder="XXXX-XXXX"
          .value=${this.typed}
          @input=${(event: Event) => {
            this.typed = (event.target as HTMLInputElement).value;
          }}
        />
      </label>
      <p>Never type a code someone else sent you.</p>
      <div class="row">
        <button type="submit" class="primary" ?disabled=${this.busy || !this.typedCode()}>
          Continue
        </button>
        <button type="button" ?disabled=${this.busy} @click=${() => this.finish()}>Cancel</button>
      </div>
    </form>`;
  }

  render() {
    if (this.outcome) {
      return html`<section role="status" data-testid="cli-login-outcome">
        <h3>${this.outcome === "approved" ? "Signed in" : "Request denied"}</h3>
        <p>
          ${this.outcome === "approved"
            ? "Return to your terminal. You can revoke this token on My Profile, under API tokens."
            : "The terminal that asked will be told no. Nothing was signed in."}
        </p>
        <button type="button" @click=${() => this.finish()}>Close</button>
      </section>`;
    }
    return html`<section aria-labelledby="cli-login-title" data-testid="cli-login">
      <h3 id="cli-login-title">Sign in the AdminBot CLI?</h3>
      ${this.pending ? this.renderRequest(this.pending) : this.renderCodeEntry()}
      ${this.error ? html`<div role="alert">${this.error}</div>` : nothing}
    </section>`;
  }
}

if (!customElements.get("adminbot-api-tokens")) {
  customElements.define("adminbot-api-tokens", ApiTokensSection);
}
if (!customElements.get("adminbot-cli-login")) {
  customElements.define("adminbot-cli-login", CliLoginApproval);
}
