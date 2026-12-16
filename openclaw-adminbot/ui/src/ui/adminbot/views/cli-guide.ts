// AdminBot CLI: what it is, what it may do, and how to set it up, for someone who has never opened a
// terminal as much as for someone who lives in one.
//
// Most of the lab reaches AdminBot through an AI assistant now ("tell Claude to update my weekly
// note"). This page is where a person who only uses the website sees what that means: the assistant
// acts as the member, with the member's own rights, and everything it does lands on the same pages
// they already read. The website stays the record.
//
// Two reads, both small and both started on open: the viewer's own CLI sign-ins (the token list),
// and for admins the lab-wide adoption rollup. The page frame and every word of it draw before
// either lands, so the one-second budget is met by the static page alone. A read that fails or is
// refused hides its section; nothing here is required for the page to make sense.
//
// Rows and hairlines, no cards (ui/DESIGN.md). The command line and the setup block are the
// allowed filled surfaces (code blocks); the request bubble is a chip.
import { LitElement, html, nothing, type TemplateResult } from "lit";
import { state } from "lit/decorators.js";
import { t } from "../../../i18n/index.ts";
import { loadSettings } from "../../storage.ts";
import { authedJson, loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";
import { fetchApiTokenAvailability, type ApiTokenRow } from "./api-tokens.ts";
import type { ApiUsageAdoption } from "./api-usage.ts";

/** The newest CLI release. Its notes carry the exact install command for that package. */
export const CLI_RELEASE_URL = "https://github.com/akhkim/adminbot/releases/latest";

/** What a person pastes into their AI assistant to have it install and sign in the CLI. */
export function assistantSetupPrompt(): string {
  return t("cliGuide.setup.assistantPrompt", { url: CLI_RELEASE_URL });
}

/** One worked example: what the person asks, the command run as them, and where it lands. */
export type DemoScene = {
  key: "weekly" | "profile" | "deadlines";
  run: string;
  question?: boolean;
};

/** Synthetic IDs and data only. */
export const DEMO_SCENES: DemoScene[] = [
  { key: "weekly", run: 'adminbot work update pap_7f3 --note "Ablations done. Slides next."' },
  { key: "profile", run: "adminbot call put-lab-members-by-members-id mem_42a --file cv.json", question: true },
  { key: "deadlines", run: "adminbot call get-deadlines" },
];

/**
 * The website area an API operation belongs to, in the words the sidebar uses.
 *
 * Operation ids are route-shaped (`put-lab-members-by-members-id`), so the area is read off the
 * words in them. Unknown ones fall into "other" and are not listed.
 */
export function areaForOperation(operation: string): string {
  const id = operation.toLowerCase();
  if (id.includes("weekly")) return "weekly";
  if (id.includes("task") || id.includes("progress")) return "tasks";
  if (id.includes("paper") || id.includes("work") || id.includes("project")) return "papers";
  if (id.includes("deadline")) return "deadlines";
  if (id.includes("member") || id.includes("profile")) return "people";
  if (id.includes("calendar") || id.includes("event") || id.includes("meeting")) return "calendar";
  if (id.includes("reimburse")) return "reimbursements";
  if (id.includes("nudge") || id.includes("announce")) return "nudges";
  return "other";
}

/** Requests per area across the lab's most active CLI users, busiest first, "other" left out. */
export function busiestAreas(
  adoption: Pick<ApiUsageAdoption, "power_users">,
  limit = 5,
): Array<{ area: string; requests: number }> {
  const totals = new Map<string, number>();
  for (const user of adoption.power_users) {
    for (const op of user.top_operations) {
      const area = areaForOperation(op.operation);
      if (area === "other") continue;
      totals.set(area, (totals.get(area) ?? 0) + op.requests);
    }
  }
  return [...totals]
    .map(([area, requests]) => ({ area, requests }))
    .toSorted((a, b) => b.requests - a.requests)
    .slice(0, limit);
}

const reducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export class AdminBotCliGuide extends LitElement {
  // Light DOM, so the app's tokens, buttons and fonts apply.
  override createRenderRoot() {
    return this;
  }

  /** Undefined until the token list is read; then whether this member may sign the CLI in. */
  @state() private allowed: boolean | undefined;
  @state() private tokens: ApiTokenRow[] = [];
  @state() private adoption: ApiUsageAdoption | null = null;
  @state() private setupMode: "assistant" | "manual" = "assistant";
  @state() private copied = "";
  @state() private scene = 0;
  /** 0 typing the request, 1 typing the command, 2 the result is on screen. */
  @state() private stage = 0;
  @state() private typed = 0;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    void fetchApiTokenAvailability().then((result) => {
      this.allowed = result.allowed;
      this.tokens = result.tokens;
    });
    void this.loadAdoption();
    if (reducedMotion()) {
      this.stage = 2;
    } else {
      this.tick();
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.timer);
    clearTimeout(this.copiedTimer);
  }

  private async loadAdoption(): Promise<void> {
    const session = loadStoredMemberSession();
    if (!session) return;
    // Admin-only on the server. A member's read comes back 403 and the section stays hidden.
    const result = await authedJson(
      resolveAdminBotBaseUrl(loadSettings()),
      "/usage/adoption?days=30",
      "GET",
      session.sessionToken,
    );
    if (!("unreachable" in result) && result.response.ok) {
      this.adoption = result.body as ApiUsageAdoption;
    }
  }

  // The example types the request, then the command, then shows where it landed, holds, and moves
  // on to the next example.
  private tick = () => {
    const scene = DEMO_SCENES[this.scene];
    const target =
      this.stage === 0 ? t(`cliGuide.demo.${scene.key}.ask`) : this.stage === 1 ? scene.run : "";
    let wait: number;
    if (this.stage < 2 && this.typed < target.length) {
      this.typed += this.stage === 1 ? 2 : 1;
      wait = this.stage === 1 ? 16 : 28;
    } else if (this.stage < 2) {
      this.stage += 1;
      this.typed = 0;
      wait = this.stage === 2 ? 4200 : 450;
    } else {
      this.scene = (this.scene + 1) % DEMO_SCENES.length;
      this.stage = 0;
      this.typed = 0;
      wait = 300;
    }
    this.timer = setTimeout(this.tick, wait);
  };

  private pickScene(index: number) {
    clearTimeout(this.timer);
    this.scene = index;
    this.typed = 0;
    if (reducedMotion()) {
      this.stage = 2;
    } else {
      this.stage = 0;
      this.tick();
    }
  }

  private async copy(id: string, text: string) {
    await navigator.clipboard?.writeText(text).catch(() => {});
    this.copied = id;
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => (this.copied = ""), 1600);
  }

  /** You ask → it acts as you → it shows up here, played through one example at a time. */
  private story() {
    const scene = DEMO_SCENES[this.scene];
    const key = `cliGuide.demo.${scene.key}`;
    const caret = html`<span class="cli-guide__caret" aria-hidden="true"></span>`;
    const ask = t(`${key}.ask`);
    const askText = this.stage === 0 ? ask.slice(0, this.typed) : ask;
    const runText = this.stage === 1 ? scene.run.slice(0, this.typed) : scene.run;
    const step = (n: number, label: string, active: boolean, body: TemplateResult) =>
      html`<li class="cli-guide__beat ${active ? "is-active" : ""}">
        <p class="cli-guide__beat-label"><span class="ab-num">${n}</span>${label}</p>
        ${body}
      </li>`;
    return html`<figure class="cli-guide__story" aria-label=${t("cliGuide.demo.label")}>
      <div class="cli-guide__scenes" role="tablist" aria-label=${t("cliGuide.demo.examples")}>
        ${DEMO_SCENES.map(
          (item, index) =>
            html`<button
              type="button"
              role="tab"
              aria-selected=${index === this.scene ? "true" : "false"}
              class="cli-guide__scene ${index === this.scene ? "is-active" : ""}"
              @click=${() => this.pickScene(index)}
            >
              ${t(`cliGuide.demo.${item.key}.name`)}
            </button>`,
        )}
      </div>
      <ol class="cli-guide__beats" aria-live="off">
        ${step(
          1,
          t("cliGuide.flow.ask"),
          this.stage === 0,
          html`<div class="cli-guide__bubble">${askText}${this.stage === 0 ? caret : nothing}</div>`,
        )}
        ${step(
          2,
          t("cliGuide.flow.acts"),
          this.stage === 1,
          html`<div class="cli-guide__cmd">
            ${this.stage >= 1
              ? html`<span
                  ><span class="cli-guide__cmd-prompt" aria-hidden="true">$</span>${runText}${this
                    .stage === 1
                    ? caret
                    : nothing}</span
                >`
              : html`<span class="cli-guide__cmd-wait" aria-hidden="true">···</span>`}
            ${this.stage === 2 && scene.question
              ? html`<span class="cli-guide__cmd-ask">? ${t(`${key}.question`)}</span>`
              : nothing}
          </div>`,
        )}
        ${step(
          3,
          t("cliGuide.flow.lands"),
          this.stage === 2,
          html`<div class="cli-guide__landed ${this.stage === 2 ? "is-in" : ""}">
            ${this.stage === 2
              ? html`<span class="cli-guide__landed-page">${t(`${key}.page`)}</span>
                  <span class="cli-guide__landed-text">
                    <span class="cli-guide__tick" aria-hidden="true">✓</span>${t(`${key}.land`)}
                  </span>`
              : html`<span class="cli-guide__landed-ghost" aria-hidden="true"></span>
                  <span class="cli-guide__landed-ghost is-short" aria-hidden="true"></span>`}
          </div>`,
        )}
      </ol>
    </figure>`;
  }

  /** One line about where this viewer stands, and the single action that fits it. */
  private status() {
    if (this.allowed === undefined) {
      return html`<p class="cli-guide__status" aria-busy="true">&nbsp;</p>`;
    }
    if (!this.allowed) {
      return html`<p class="cli-guide__status" data-testid="cli-guide-status">
        ${t("cliGuide.status.notAllowed")}
      </p>`;
    }
    if (this.tokens.length) {
      const names = this.tokens.map((token) => token.name.replace(/^adminbot CLI on /, ""));
      return html`<p class="cli-guide__status is-ready" data-testid="cli-guide-status">
        <span class="cli-guide__dot" aria-hidden="true"></span>
        ${this.tokens.length === 1
          ? t("cliGuide.status.readyOne", { device: names[0] })
          : t("cliGuide.status.readyMany", { count: String(this.tokens.length) })}
        <a href="/profile">${t("cliGuide.status.manage")}</a>
      </p>`;
    }
    return html`<p class="cli-guide__status" data-testid="cli-guide-status">
      ${t("cliGuide.status.notYet")}
    </p>`;
  }

  private hero() {
    return html`<header class="cli-guide__hero">
      <div class="cli-guide__hero-copy">
        <h1 class="cli-guide__title">${t("cliGuide.title")}</h1>
        <p class="cli-guide__lede">${t("cliGuide.lede")}</p>
      </div>
      <div class="cli-guide__hero-side">
        ${this.status()}
        ${this.allowed === false
          ? nothing
          : html`<a class="btn primary" href="#cli-setup" @click=${this.toSetup}
              >${this.tokens.length ? t("cliGuide.cta.again") : t("cliGuide.cta.setup")}</a
            >`}
      </div>
    </header>`;
  }

  private toSetup = (event: Event) => {
    event.preventDefault();
    this.querySelector("#cli-setup")?.scrollIntoView({
      behavior: reducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  };

  private rights() {
    const column = (key: "can" | "asks" | "cannot", mark: string, count: number) =>
      html`<div class="cli-guide__rights-col cli-guide__rights-col--${key}">
        <h3>${t(`cliGuide.rights.${key}.title`)}</h3>
        <ul>
          ${Array.from(
            { length: count },
            (_, i) =>
              html`<li>
                <span class="cli-guide__mark" aria-hidden="true">${mark}</span>${t(
                  `cliGuide.rights.${key}.items.${i}`,
                )}
              </li>`,
          )}
        </ul>
      </div>`;
    return html`<section class="cli-guide__section" aria-labelledby="cli-guide-rights">
      <div class="cli-guide__section-head">
        <h2 id="cli-guide-rights">${t("cliGuide.rights.heading")}</h2>
        <p class="cli-guide__sub">${t("cliGuide.rights.sub")}</p>
      </div>
      <div class="cli-guide__rights">
        ${column("can", "✓", 4)} ${column("asks", "?", 3)} ${column("cannot", "✕", 3)}
      </div>
    </section>`;
  }

  private codeBlock(id: string, text: string, label?: string): TemplateResult {
    return html`<div class="cli-guide__code" data-testid=${`cli-guide-code-${id}`}>
      <pre><code>${label ? html`<span class="cli-guide__code-prompt" aria-hidden="true">$ </span>` : nothing}${text}</code></pre>
      <button type="button" class="btn btn--sm" @click=${() => void this.copy(id, text)}>
        ${this.copied === id ? t("cliGuide.copied") : t("cliGuide.copy")}
      </button>
    </div>`;
  }

  private setup() {
    if (this.allowed === false) return nothing;
    const mode = (value: "assistant" | "manual") =>
      html`<button
        type="button"
        role="tab"
        aria-selected=${this.setupMode === value ? "true" : "false"}
        class="cli-guide__mode ${this.setupMode === value ? "is-active" : ""}"
        @click=${() => (this.setupMode = value)}
      >
        ${t(`cliGuide.setup.mode.${value}`)}
      </button>`;
    const manualStep = (n: number, key: string, command?: string) =>
      html`<li class="cli-guide__step">
        <span class="cli-guide__flow-n ab-num">${n}</span>
        <div>
          <h3>${t(`cliGuide.setup.manual.${key}.title`)}</h3>
          <p>
            ${t(`cliGuide.setup.manual.${key}.body`)}
            ${key === "install"
              ? html`<a href=${CLI_RELEASE_URL} target="_blank" rel="noreferrer"
                  >${t("cliGuide.setup.manual.install.link")}</a
                >`
              : nothing}
          </p>
          ${command ? this.codeBlock(key, command, "$") : nothing}
        </div>
      </li>`;
    return html`<section
      class="cli-guide__section"
      id="cli-setup"
      aria-labelledby="cli-guide-setup"
    >
      <div class="cli-guide__section-head">
        <h2 id="cli-guide-setup">${t("cliGuide.setup.heading")}</h2>
        <div class="cli-guide__modes" role="tablist">${mode("assistant")} ${mode("manual")}</div>
      </div>
      ${this.setupMode === "assistant"
        ? html`<div class="cli-guide__assistant">
            <div class="cli-guide__assistant-notes">
              <p class="cli-guide__sub">${t("cliGuide.setup.assistantLead")}</p>
              <p class="cli-guide__fine">
                ${t("cliGuide.setup.assistantAfter")} ${t("cliGuide.setup.updates")}
              </p>
            </div>
            ${this.codeBlock("assistant", assistantSetupPrompt())}
          </div>`
        : html`<ol class="cli-guide__steps">
            ${manualStep(1, "install")} ${manualStep(2, "login", "adminbot login")}
            ${manualStep(3, "skill", "adminbot skill install")}
            ${manualStep(4, "check", "adminbot whoami")}
          </ol>`}
    </section>`;
  }

  /** For admins: how much the lab uses it, and for what. Hidden when the read is refused. */
  private lab() {
    const adoption = this.adoption;
    if (!adoption || !adoption.totals.cli_users_ever) return nothing;
    const weeks = adoption.weekly_cli_users.slice(-12);
    const peak = Math.max(1, ...weeks.map((row) => row.users));
    const areas = busiestAreas(adoption);
    const areaPeak = Math.max(1, ...areas.map((row) => row.requests));
    const stat = (value: number | string, label: string) =>
      html`<div class="cli-guide__stat">
        <span class="cli-guide__stat-value ab-num">${value}</span>
        <span class="cli-guide__stat-label">${label}</span>
      </div>`;
    return html`<section
      class="cli-guide__section"
      aria-labelledby="cli-guide-lab"
      data-testid="cli-guide-lab"
    >
      <div class="cli-guide__section-head">
        <h2 id="cli-guide-lab">${t("cliGuide.lab.heading")}</h2>
        <p class="cli-guide__fine cli-guide__head-end">
          ${t("cliGuide.lab.more")} <a href="/api-usage">${t("tabs.adminbotApiUsage")}</a>
        </p>
      </div>
      <div class="cli-guide__lab-grid">
        <div class="cli-guide__stats">
          ${stat(adoption.totals.cli_users_in_window, t("cliGuide.lab.month"))}
          ${stat(adoption.totals.cli_users_ever, t("cliGuide.lab.ever"))}
          ${stat(adoption.totals.token_holders, t("cliGuide.lab.signedIn"))}
        </div>
        ${weeks.length
          ? html`<figure class="cli-guide__weeks">
              <figcaption>${t("cliGuide.lab.weekly")}</figcaption>
              <div class="cli-guide__bars" role="img" aria-label=${t("cliGuide.lab.weekly")}>
                ${weeks.map(
                  (row) =>
                    html`<span
                      class="cli-guide__bar"
                      style=${`--h:${Math.round((row.users / peak) * 100)}%`}
                      title=${`${row.week}: ${row.users}`}
                    ></span>`,
                )}
              </div>
            </figure>`
          : nothing}
        ${areas.length
          ? html`<figure class="cli-guide__areas">
              <figcaption>${t("cliGuide.lab.areas")}</figcaption>
              <ul>
                ${areas.map(
                  (row) =>
                    html`<li>
                      <span>${t(`cliGuide.lab.area.${row.area}`)}</span>
                      <span
                        class="cli-guide__area-bar"
                        style=${`--w:${Math.round((row.requests / areaPeak) * 100)}%`}
                      ></span>
                    </li>`,
                )}
              </ul>
            </figure>`
          : nothing}
      </div>
    </section>`;
  }

  private commands() {
    const rows: Array<[string, string]> = [
      ["adminbot work list", "cliGuide.commands.workList"],
      ['adminbot work update PAPER_ID --note "…"', "cliGuide.commands.workUpdate"],
      ["adminbot tasks list PAPER_ID", "cliGuide.commands.tasksList"],
      ["adminbot operations", "cliGuide.commands.operations"],
      ["adminbot update", "cliGuide.commands.update"],
      ["adminbot logout", "cliGuide.commands.logout"],
    ];
    return html`<details class="cli-guide__section cli-guide__commands">
      <summary>${t("cliGuide.commands.heading")}</summary>
      <ul class="cli-guide__command-rows">
        ${rows.map(
          ([command, key]) =>
            html`<li>
              <code>${command}</code>
              <span>${t(key)}</span>
            </li>`,
        )}
      </ul>
    </details>`;
  }

  override render() {
    return html`<div class="cli-guide" data-testid="cli-guide">
      ${this.hero()} ${this.story()} ${this.rights()} ${this.setup()} ${this.lab()}
      ${this.commands()}
    </div>`;
  }
}

if (!customElements.get("adminbot-cli-guide")) {
  customElements.define("adminbot-cli-guide", AdminBotCliGuide);
}
