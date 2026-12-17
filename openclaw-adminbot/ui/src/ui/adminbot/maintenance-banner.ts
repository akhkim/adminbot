import { LitElement, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  maintenancePhase,
  type MaintenanceNotice,
} from "../../../../extensions/adminbot/src/contracts/maintenance.js";
import { t } from "../../i18n/index.ts";

/** One quiet line in the signed-in shell, independent of popups and the director's broadcast. */
@customElement("adminbot-maintenance-banner")
export class MaintenanceBanner extends LitElement {
  @property({ attribute: false }) notice?: MaintenanceNotice;
  refresh?: () => Promise<void>;
  private lastRead = Date.now();
  private timer?: number;

  protected override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener("visibilitychange", this.check);
    this.requestUpdate();
  }

  override disconnectedCallback() {
    window.clearTimeout(this.timer);
    document.removeEventListener("visibilitychange", this.check);
    super.disconnectedCallback();
  }

  private check = () => {
    if (document.hidden || !this.isConnected) return;
    this.requestUpdate();
    if (Date.now() - this.lastRead >= 10 * 60_000) {
      this.lastRead = Date.now();
      void this.refresh?.();
    }
  };

  protected override updated() {
    window.clearTimeout(this.timer);
    const notice = this.notice;
    const now = Date.now();
    if (!notice || !this.isConnected || now >= Date.parse(notice.expires_at)) return;
    const edges = [Date.parse(notice.show_at), Date.parse(notice.expires_at)];
    if (notice.starts_at) {
      const start = Date.parse(notice.starts_at);
      edges.push(start - 86_400_000, start);
    }
    const next = Math.min(...edges.filter((at) => at > now));
    // Only scheduled notices need a refresh for changes while the page stays open.
    this.timer = window.setTimeout(
      this.check,
      Math.min(next - now, Math.max(0, this.lastRead + 10 * 60_000 - now)),
    );
  }

  protected override render() {
    const phase = this.notice && maintenancePhase(this.notice, Date.now());
    this.hidden = !phase;
    if (!phase) return nothing;
    return html`<div class="callout ${phase === "restored" ? "success" : "info"}" role="status">
      <strong>${t(`maintenance.${phase}`)}</strong> · ${this.notice?.message}
    </div>`;
  }
}
