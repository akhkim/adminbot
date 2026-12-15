// /device: the page `adminbot login` sends a member to, like github.com/login/device. One job only --
// type the code the terminal shows, then approve or deny -- so it stands on its own, outside the app
// shell, in the sign-in page's layout. A signed-out visitor gets the sign-in form first and lands
// back here. The link never carries the code: the member types it from their own terminal.
import { html } from "lit";
import type { AppViewState } from "../../app-view-state.ts";
import { normalizeBasePath } from "../../navigation.ts";
import { agentLogoUrl } from "../../views/agents-utils.ts";
import "./api-tokens.ts";

/** Leaves /device for the app itself; My Profile lists the token just approved. */
function leave(state: AppViewState) {
  state.cliDevicePage = false;
  state.authGateVisible = false;
  state.setTab("profile");
}

async function signOut(state: AppViewState) {
  await state.signOutMember();
  // Back to the sign-in form on this same page, so another account can approve the code.
  state.authGateVisible = true;
  (state as AppViewState & { requestUpdate?: () => void }).requestUpdate?.();
}

export function renderCliDevicePage(state: AppViewState) {
  const name = state.memberDisplayName?.trim();
  return html`
    <div class="login-gate">
      <main class="login-gate__card" data-testid="cli-device-page">
        <div class="login-gate__header">
          <img
            class="login-gate__logo"
            src=${agentLogoUrl(normalizeBasePath(state.basePath ?? ""))}
            alt="AdminBot"
          />
          <div class="login-gate__title">AdminBot</div>
          <div class="login-gate__sub">
            ${name ? html`Signed in as <strong>${name}</strong>. ` : ""}Not you?
            <button
              type="button"
              class="login-gate__mode-toggle session-link"
              data-testid="cli-device-sign-out"
              @click=${() => void signOut(state)}
            >
              Sign out
            </button>
          </div>
        </div>
        <adminbot-cli-login @cli-login-done=${() => leave(state)}></adminbot-cli-login>
      </main>
    </div>
  `;
}
