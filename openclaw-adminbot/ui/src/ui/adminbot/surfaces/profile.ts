// My Profile: the member's own record, and the location prompt above it.
//
// Cut from renderApp in app-render.ts: the tab's view and the wiring from its callbacks to the
// controllers. See scope.ts for what every surface is handed.

import { html, nothing } from "lit";
import type { AppViewState } from "../../app-view-state.ts";
import { createLazyView, notifyLazyViewHost, renderLazyView } from "../../lazy-view.ts";
import type { MemberFinancialSupportNeed } from "../api/members.ts";
import { loadAdminBotRoster } from "../controllers/admin.ts";
import { saveAdminBotOwnProfile } from "../controllers/members.ts";
import {
  applyAdminBotOwnProfilePhoto,
  polishAdminBotOwnProfilePhoto,
} from "../controllers/profile.ts";
import { loadAdminBotRecentEdits } from "../controllers/recent-edits.ts";
import { submitOwnBadgeNomination, submitOwnBadgeSuggestion } from "../data/badges.ts";
import "../views/api-tokens.ts";
import "../views/financial-needs.ts";
import { renderLocationPrompt } from "../views/location-prompt.ts";
import { renderOwnPreciseLocation } from "../views/precise-location.ts";
import { findOwnMember } from "../views/profile-fields.ts";
import { isProfileBlocked } from "../views/profile-gate.ts";
import { renderMeetupToggleSurface } from "./events.ts";
import type { AdminBotSurfaceScope } from "./scope.ts";

// The page's view loads on first visit rather than in the first bundle.
const lazyProfile = createLazyView(() => import("../views/profile.ts"), notifyLazyViewHost, {
  tabs: ["profile"],
});

export function renderProfileSurface(state: AppViewState, scope: AdminBotSurfaceScope) {
  const { requestHostUpdate } = scope;
  // While required profile fields are missing the page is the only one open: no location prompt
  // over it, and no badge actions that would call routes the service refuses until it is done.
  const profileBlocked = isProfileBlocked(state);
  return html`${state.tab === "profile" && !profileBlocked
    ? renderLocationPrompt({
        drift: state.adminBotLocationDrift ?? null,
        saving: state.adminBotLocationSaving ?? false,
        error: state.adminBotLocationError ?? null,
        onConfirm: (answer) => {
          void state.answerLocationPrompt?.(answer);
        },
        onDismiss: () => {
          void state.answerLocationPrompt?.({});
        },
      })
    : nothing}${state.tab === "profile"
    ? html`
        ${state.cliLoginOpen && !profileBlocked
          ? html`<adminbot-cli-login
              @cli-login-done=${() => {
                state.cliLoginOpen = false;
                requestHostUpdate?.();
              }}
            ></adminbot-cli-login>`
          : nothing}
        ${renderLazyView(lazyProfile, (m) =>
          m.renderProfile(state, {
            badgesDisabled: profileBlocked,
            onSave: (memberId, fields) => void saveAdminBotOwnProfile(state, memberId, fields),
            onLoadRecentEdits: (subject, id) => {
              void loadAdminBotRecentEdits(state, subject, id).finally(() => requestHostUpdate?.());
            },
            onPolishPhoto: () => void polishAdminBotOwnProfilePhoto(state),
            onApplyPolishedPhoto: (variantId) =>
              void applyAdminBotOwnProfilePhoto(state, variantId),
            onSubmitBadgeNomination: (badgeId, evidence, memberId) =>
              void submitOwnBadgeNomination(state, badgeId, evidence, memberId),
            onPickBadgeNominee: (memberId) => {
              state.profileBadgeNomineeId = memberId;
              requestHostUpdate?.();
            },
            onOpenBadgeNominee: () => {
              // ponytail: At 10k members this fetches the full summary roster (~9 MB). A
              // paged server-search picker can replace this when needed.
              void loadAdminBotRoster(state).finally(() => requestHostUpdate?.());
            },
            onSubmitBadgeSuggestion: (input) =>
              void submitOwnBadgeSuggestion(state, input).finally(() => requestHostUpdate?.()),
            onToggleBadgeSuggestForm: (open) => {
              state.profileBadgeSuggestOpen = open;
              // Shutting the form drops the last result with it: a success banner left over a
              // collapsed form reads as applying to whatever is opened next.
              if (!open) {
                state.badgeSuggestionNotice = null;
              }
              requestHostUpdate?.();
            },
            onNavigateToTab: (tab) => state.setTab(tab),
            preciseLocation: renderOwnPreciseLocation(state, requestHostUpdate),
          }),
        )}
        ${profileBlocked ? nothing : renderMeetupToggleSurface(state, scope)}
        ${profileBlocked ? nothing : renderFinancialNeeds(state)}
        ${profileBlocked
          ? nothing
          : html`<adminbot-api-tokens
              @cli-login-open=${() => {
                // The /device page, for a member who landed on a bare /profile link.
                state.openCliDevicePage();
                requestHostUpdate?.();
              }}
            ></adminbot-api-tokens>`}
      `
    : nothing}`;
}

// Own section with its own Save (see views/financial-needs.ts). saveAdminBotOwnProfile reports a
// refusal through adminBotNotice rather than throwing, so the element is told the outcome here and
// keeps the member's unsaved rows when the save did not land.
function renderFinancialNeeds(state: AppViewState) {
  const member = findOwnMember(state);
  const memberId = member?.id;
  if (!member || !memberId) {
    return nothing;
  }
  return html`<adminbot-financial-needs
    .entries=${member.financial_support_needs}
    .onSave=${async (entries: MemberFinancialSupportNeed[]) => {
      await saveAdminBotOwnProfile(state, memberId, {
        financial_support_needs: entries,
      });
      return state.adminBotNotice?.kind !== "error";
    }}
  ></adminbot-financial-needs>`;
}
