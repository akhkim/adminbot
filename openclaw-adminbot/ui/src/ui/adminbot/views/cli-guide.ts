// The AdminBot CLI page. One job: get the CLI onto this computer.
//
// The main way is a prompt to paste into a coding agent, which installs the CLI, signs in and then
// asks what to do. The same three commands follow for someone who would rather type them.
//
// The page draws whole before its one read (the viewer's own CLI sign-ins) lands. That read only
// adds a line saying where they are signed in, or replaces the setup for someone who may not use it.
import { LitElement, html, nothing } from "lit";
import { state } from "lit/decorators.js";
import { t } from "../../../i18n/index.ts";
import { fetchApiTokenAvailability, type ApiTokenRow } from "./api-tokens.ts";

/** The release workflow uploads every CLI version under this one name as well, so it never dates. */
export const CLI_INSTALL_COMMAND =
  "npm install --global https://github.com/akhkim/adminbot/releases/latest/download/adminbot-cli.tgz";

const MANUAL_STEPS = [
  { key: "install", command: CLI_INSTALL_COMMAND },
  { key: "login", command: "adminbot login" },
  { key: "try", command: "adminbot my projects" },
] as const;

/** What a person pastes into their coding agent. It ends with the agent asking them for work. */
export function agentSetupPrompt(): string {
  return t("cliGuide.prompt", { install: CLI_INSTALL_COMMAND });
}

export class AdminBotCliGuide extends LitElement {
  // Light DOM, so the app's tokens, buttons and fonts apply.
  override createRenderRoot() {
    return this;
  }

  /** Undefined until the token list is read; then whether this member may sign the CLI in. */
  @state() private allowed: boolean | undefined;
  @state() private tokens: ApiTokenRow[] = [];
  @state() private copied = "";

  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    void fetchApiTokenAvailability().then((result) => {
      this.allowed = result.allowed;
      this.tokens = result.tokens;
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.copiedTimer);
  }

  private async copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The browser refused. Select the text, so one keystroke copies it.
      const code = this.querySelector(`[data-testid="cli-guide-code-${id}"] code`);
      if (code) {
        getSelection()?.selectAllChildren(code);
      }
      return;
    }
    this.copied = id;
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => (this.copied = ""), 2000);
  }

  private copyButton(id: string, text: string, label: string, className: string) {
    return html`<button type="button" class=${className} @click=${() => void this.copy(id, text)}>
      ${this.copied === id ? t("cliGuide.copied") : label}
    </button>`;
  }

  private signedIn() {
    if (!this.tokens.length) {
      return nothing;
    }
    return html`<p class="cli-guide__status" data-testid="cli-guide-status">
      <span class="cli-guide__dot" aria-hidden="true"></span>
      ${this.tokens.length === 1
        ? t("cliGuide.status.readyOne", {
            device: this.tokens[0].name.replace(/^adminbot CLI on /, ""),
          })
        : t("cliGuide.status.readyMany", { count: String(this.tokens.length) })}
      <a href="/profile">${t("cliGuide.status.manage")}</a>
    </p>`;
  }

  private setup() {
    const prompt = agentSetupPrompt();
    return html`<section class="cli-guide__section">
        <div class="cli-guide__code" data-testid="cli-guide-code-prompt">
          <pre><code>${prompt}</code></pre>
        </div>
        ${this.copyButton("prompt", prompt, t("cliGuide.copyPrompt"), "btn primary")}
      </section>
      <section class="cli-guide__section" aria-labelledby="cli-guide-manual">
        <h2 id="cli-guide-manual">${t("cliGuide.manual.heading")}</h2>
        <ol class="cli-guide__steps">
          ${MANUAL_STEPS.map(
            ({ key, command }) =>
              html`<li>
                <p>${t(`cliGuide.manual.${key}`)}</p>
                <div class="cli-guide__code" data-testid=${`cli-guide-code-${key}`}>
                  <pre><code>${command}</code></pre>
                  ${this.copyButton(key, command, t("cliGuide.copy"), "btn btn--sm")}
                </div>
              </li>`,
          )}
        </ol>
      </section>`;
  }

  override render() {
    const refused = this.allowed === false;
    return html`<div class="cli-guide" data-testid="cli-guide">
      <header>
        <h1 class="cli-guide__title">${t("cliGuide.title")}</h1>
        <p class="cli-guide__lede">
          ${refused ? t("cliGuide.status.notAllowed") : t("cliGuide.lede")}
        </p>
        ${this.signedIn()}
      </header>
      ${refused ? nothing : this.setup()}
    </div>`;
  }
}

if (!customElements.get("adminbot-cli-guide")) {
  customElements.define("adminbot-cli-guide", AdminBotCliGuide);
}
