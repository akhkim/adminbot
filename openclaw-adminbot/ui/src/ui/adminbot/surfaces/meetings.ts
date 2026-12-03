// Meeting Records: the lab's meetings and who attended.
//
// Cut from renderApp in app-render.ts: the tab's view and the wiring from its callbacks to the
// controllers. See scope.ts for what every surface is handed.

import { nothing } from "lit";
import type { AppViewState } from "../../app-view-state.ts";
import { resolveAdminBotBaseUrl } from "../auth/session.ts";
import {
  createAllAdminBotMeetingCheckinLinks,
  loadAdminBotMeetingCheckinBoard,
  loadAdminBotMeetingCheckins,
  loadAdminBotMeetingRoster,
  deleteAdminBotMeetingCheckin,
  mapAdminBotMeetingCheckin,
  saveAdminBotMeetingCheckinLink,
  setAdminBotMeetingCheckinException,
  syncAdminBotMeetingCheckins,
} from "../controllers/meetings.ts";
import { renderAdminBotMeetings } from "../views/meetings.ts";
import type { AdminBotSurfaceScope } from "./scope.ts";

export function renderMeetingsSurface(state: AppViewState, scope: AdminBotSurfaceScope) {
  const { accessRole, requestHostUpdate } = scope;
  return state.tab === "adminbotMeetings"
    ? renderAdminBotMeetings({
        series: state.adminBotMeetingSeries ?? [],
        seriesPages: state.adminBotMeetingSeriesPages ?? {},
        onOpenSeries: (key) => {
          void state.loadMeetingSeriesPage?.(key).finally(() => requestHostUpdate?.());
        },
        onShowOlder: (key) => {
          void state
            .loadMeetingSeriesPage?.(key, { more: true })
            .finally(() => requestHostUpdate?.());
        },
        loading: state.adminBotMeetingsLoading,
        saving: state.adminBotMeetingsSaving,
        error: state.adminBotMeetingsError,
        viewerIsAdmin: accessRole === "admin",
        viewerMemberId: state.memberId ?? null,
        // Only an admin is offered the roster editor, so only an admin needs the names. A
        // member's own view is built from what the service already redacted for them.
        members:
          accessRole === "admin"
            ? (state.adminBotData.members ?? []).map((member) => ({
                id: member.id,
                name: member.name,
              }))
            : [],
        // An admin's rows come without rosters; each is read when its fold is about to open and
        // kept for the session. A member's row already holds everything their fold shows.
        ...(accessRole === "admin"
          ? {
              rosters: state.adminBotMeetingRosters ?? {},
              onRosterIntent: (meetingId: string, opened: boolean) => {
                void loadAdminBotMeetingRoster(state, meetingId, { report: opened }).finally(() =>
                  requestHostUpdate?.(),
                );
              },
            }
          : {}),
        // Admin-only: each series' check-in link (`/m/<id>`), read when the series opens.
        ...(accessRole === "admin"
          ? {
              checkins: {
                entries: state.adminBotMeetingCheckins ?? {},
                baseUrl: resolveAdminBotBaseUrl(state.settings),
                onLoad: (topic: string) => {
                  void loadAdminBotMeetingCheckins(state, topic).finally(() =>
                    requestHostUpdate?.(),
                  );
                },
                onSaveLink: (input) => {
                  void saveAdminBotMeetingCheckinLink(state, input).finally(() =>
                    requestHostUpdate?.(),
                  );
                },
                onException: (topic, occurrenceDate, input) => {
                  void setAdminBotMeetingCheckinException(
                    state,
                    topic,
                    occurrenceDate,
                    input,
                  ).finally(() => requestHostUpdate?.());
                },
                onDelete: (topic: string, checkinId: string) => {
                  void deleteAdminBotMeetingCheckin(state, topic, checkinId).finally(() =>
                    requestHostUpdate?.(),
                  );
                },
                onMap: (topic: string, checkinId: string, memberId: string) => {
                  void mapAdminBotMeetingCheckin(state, topic, checkinId, memberId).finally(() =>
                    requestHostUpdate?.(),
                  );
                },
              },
              checkinBoard: {
                board: state.adminBotMeetingCheckinBoard,
                baseUrl: resolveAdminBotBaseUrl(state.settings),
                onOpen: () => {
                  void loadAdminBotMeetingCheckinBoard(state).finally(() => requestHostUpdate?.());
                },
                onCreateAll: () => {
                  void createAllAdminBotMeetingCheckinLinks(state).finally(() =>
                    requestHostUpdate?.(),
                  );
                },
                onSync: () => {
                  void syncAdminBotMeetingCheckins(state).finally(() => requestHostUpdate?.());
                },
                onResolve: (topic, occurrenceDate, input) => {
                  void setAdminBotMeetingCheckinException(
                    state,
                    topic,
                    occurrenceDate,
                    input,
                  ).finally(() => requestHostUpdate?.());
                },
              },
            }
          : {}),
        onToggleAttendance: (meetingId, attendee) => {
          void state.toggleMeetingAttendance?.(meetingId, attendee);
        },
        onFileMeeting: (draft) => {
          void state.fileMeeting?.(draft);
        },
        // Admin-only, and only offered when the host can actually run it: under break-glass
        // gateway access there is no member session to authenticate the send with.
        ...(accessRole === "admin" && state.loadMeetingNudges
          ? {
              nudge: {
                preview: state.adminBotMeetingNudgePreview ?? null,
                result: state.adminBotMeetingNudgeResult ?? null,
                busy: state.adminBotMeetingNudgeBusy ?? false,
                error: state.adminBotMeetingNudgeError ?? null,
                onPreview: () => {
                  void state.loadMeetingNudges?.().finally(() => requestHostUpdate?.());
                },
                onSend: () => {
                  void state.sendMeetingNudges?.().finally(() => requestHostUpdate?.());
                },
              },
            }
          : {}),
      })
    : nothing;
}
