import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { I18nController, t } from "../../i18n/index.ts";
import { getSafeLocalStorage } from "../../local-storage.ts";
import { icons } from "../icons.ts";
import { type Tab, titleForTab } from "../navigation.ts";

export class MemberTour extends LitElement {
  @property({ attribute: false }) member = "";
  @property({ type: Boolean }) offer = false;
  @property({ attribute: false }) pages: Tab[] = [];
  @property({ attribute: false }) navigate?: (page: Tab) => void;
  @state() private index = 0;
  private offeredTo = "";

  readonly i18nController = new I18nController(this);

  private get panel() {
    return this.shadowRoot?.querySelector("dialog");
  }

  protected override updated(changes: Map<PropertyKey, unknown>) {
    if (changes.has("member")) {
      this.panel?.close?.();
      this.index = 0;
    }
    if (!this.member || !this.offer || !this.pages.length || this.offeredTo === this.member) {
      return;
    }
    this.offeredTo = this.member;
    const key = "adminbot:tour:v1:" + this.member;
    try {
      const storage = getSafeLocalStorage();
      if (storage?.getItem(key) !== "seen" && this.start()) {
        storage?.setItem(key, "seen");
      }
    } catch {
      // Restricted storage must never block sign-in. Replay stays available.
    }
  }

  private start() {
    const panel = this.panel;
    if (!panel?.showModal || panel.open) {
      return false;
    }
    this.index = 0;
    panel.showModal();
    return true;
  }

  override render() {
    const page = this.pages[this.index] ?? this.pages[0];
    if (!this.member || !page) {
      return nothing;
    }
    const last = this.index >= this.pages.length - 1;
    return html`
      <button
        class="help"
        title=${t("memberTour.title")}
        aria-label=${t("memberTour.title")}
        aria-haspopup="dialog"
        @click=${this.start}
      >
        ${icons.book}
      </button>
      <dialog
        aria-labelledby="tour-title"
        @close=${() => this.shadowRoot?.querySelector<HTMLButtonElement>(".help")?.focus()}
      >
        <header>
          <h2 id="tour-title">${t("memberTour.title")}</h2>
          <span>${this.index + 1} / ${this.pages.length}</span>
        </header>
        <nav aria-label=${t("memberTour.title")}>
          ${this.pages.map(
            (tab, i) => html` <button
              aria-current=${page === tab ? "step" : "false"}
              @click=${() => {
                this.index = i;
              }}
            >
              ${titleForTab(tab)}
            </button>`,
          )}
        </nav>
        <section aria-live="polite" aria-atomic="true">
          <h3>${titleForTab(page)}</h3>
          <p>${t("memberTour." + page)}</p>
          <button
            class="open"
            @click=${() => {
              this.panel?.close();
              this.navigate?.(page);
            }}
          >
            ${t("memberTour.open", { page: titleForTab(page) })} →
          </button>
        </section>
        <footer>
          ${last
            ? nothing
            : html`<button @click=${() => this.panel?.close()}>${t("memberTour.skip")}</button>`}
          <button
            class="next"
            @click=${() => {
              if (last) {
                this.panel?.close();
              } else {
                this.index++;
              }
            }}
          >
            ${t(last ? "memberTour.done" : "memberTour.next")}
          </button>
        </footer>
      </dialog>
    `;
  }

  static override styles = css`
    :host {
      display: flex;
      align-items: center;
    }
    button {
      font: inherit;
      color: inherit;
      min-height: 40px;
      padding: 6px 12px;
      background: none;
      border: none;
      border-radius: 10px;
      cursor: pointer;
    }
    button:hover {
      background: var(--bg-hover);
    }
    button:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .help {
      display: grid;
      place-items: center;
      width: 40px;
      padding: 0;
    }
    svg {
      width: 20px;
      height: 20px;
    }
    dialog {
      margin: auto;
      box-sizing: border-box;
      width: min(520px, 94vw);
      max-height: 90dvh;
      padding: clamp(16px, 4vw, 28px);
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 18px;
      font-size: 14px;
      line-height: 1.5;
    }
    dialog::backdrop {
      background: rgb(0 0 0 / 50%);
    }
    header,
    footer,
    nav {
      display: flex;
      align-items: center;
      gap: 8px;
      justify-content: space-between;
    }
    header span {
      white-space: nowrap;
      color: var(--muted);
    }
    h2,
    h3,
    p {
      margin: 0;
    }
    h2 {
      font-size: 20px;
    }
    h3 {
      font-size: 18px;
    }
    nav {
      margin: 20px 0;
      gap: 4px;
      flex-wrap: wrap;
    }
    nav button {
      flex: auto;
      font-size: 13px;
      padding: 4px 8px;
    }
    [aria-current="step"] {
      background: var(--bg-hover);
      box-shadow: inset 0 0 0 1px var(--accent);
      font-weight: 600;
    }
    p {
      margin: 6px 0;
    }
    .open {
      padding-inline: 0;
      text-decoration: underline;
      text-underline-offset: 4px;
    }
    footer {
      border-top: 1px solid var(--border);
      padding-top: 14px;
      margin-top: 18px;
    }
    .next {
      margin-left: auto;
      padding-inline: 22px;
      background: var(--text);
      color: var(--bg);
      font-weight: 600;
    }
    .next:hover {
      background: var(--text-strong);
    }
    @media (max-width: 460px) {
      nav {
        display: grid;
        grid-template-columns: 1fr;
      }
      nav button {
        text-align: left;
      }
    }
  `;
}

if (!customElements.get("adminbot-member-tour")) {
  customElements.define("adminbot-member-tour", MemberTour);
}
