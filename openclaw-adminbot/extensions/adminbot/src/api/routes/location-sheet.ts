// The timer body that mirrors one member's location history into their private Google Sheet.
//
// See workflows/members/location-sheet-sync.ts for the rules the sheet keeps. This file only adds
// the operational wrapper: no overlapping runs, and a trail in the audit log so a sync that has
// stopped working is visible on the admin console instead of failing silently inside a timer.
import { randomUUID } from "node:crypto";
import {
  syncLocationSheet,
  type LocationSheetSyncResult,
} from "../../workflows/members/location-sheet-sync.js";
import type { AdminBotRouteContext } from "./context.js";

export const LOCATION_SHEET_ACTOR = "system:location-sheet";
export const LOCATION_SHEET_SYNCED_EVENT = "location_sheet.synced";
export const LOCATION_SHEET_FAILED_EVENT = "location_sheet.sync_failed";

// A failing sync is retried on every check, but the same failure is written to the audit log at
// most this often, so a sheet that stays mis-shared for a week leaves a few rows, not 168.
const REPEAT_FAILURE_AUDIT_MS = 24 * 60 * 60 * 1000;

export type LocationSheetSyncOutcome =
  | { status: "skipped"; reason: "not_configured" | "running" }
  | LocationSheetSyncResult;

type SyncState = { running: boolean; lastFailure?: { reason: string; at: number } };
const states = new WeakMap<object, SyncState>();

function stateFor(ctx: AdminBotRouteContext): SyncState {
  let state = states.get(ctx.store);
  if (!state) {
    state = { running: false };
    states.set(ctx.store, state);
  }
  return state;
}

export async function runLocationSheetSync(
  ctx: AdminBotRouteContext,
  now: Date = new Date(),
): Promise<LocationSheetSyncOutcome> {
  const config = ctx.locationSheetSync;
  if (!config) {
    return { status: "skipped", reason: "not_configured" };
  }
  const state = stateFor(ctx);
  if (state.running) {
    return { status: "skipped", reason: "running" };
  }
  state.running = true;
  // Whose history: the head professor named in settings, the same single subject the travel
  // history is kept for (see isTravelHistorySubject). Read on every run, so the sheet can never
  // follow a stale id, and with no head professor named nothing is written at all.
  const memberId = ctx.store.getSettings()?.head_professor_member_id?.trim() ?? "";
  try {
    let result: LocationSheetSyncResult;
    try {
      result = memberId
        ? await syncLocationSheet(config, memberId, ctx.store.listMemberLocations(memberId))
        : { ok: false, reason: "no head professor is configured, so there is no history to sync" };
    } catch (error) {
      result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) {
      const last = state.lastFailure;
      if (
        !last ||
        last.reason !== result.reason ||
        now.getTime() - last.at >= REPEAT_FAILURE_AUDIT_MS
      ) {
        ctx.store.recordAudit({
          id: `aud_${randomUUID()}`,
          timestamp: now.toISOString(),
          type: LOCATION_SHEET_FAILED_EVENT,
          actor: LOCATION_SHEET_ACTOR,
          details: { member_id: memberId, reason: result.reason.slice(0, 300) },
        });
        state.lastFailure = { reason: result.reason, at: now.getTime() };
      }
      return result;
    }
    state.lastFailure = undefined;
    // Only a run that changed the sheet is recorded; an hourly "nothing new" would bury the rest.
    if (result.appended > 0) {
      ctx.store.recordAudit({
        id: `aud_${randomUUID()}`,
        timestamp: now.toISOString(),
        type: LOCATION_SHEET_SYNCED_EVENT,
        actor: LOCATION_SHEET_ACTOR,
        details: {
          member_id: memberId,
          appended: result.appended,
          total_rows: result.total_rows,
        },
      });
    }
    return result;
  } finally {
    state.running = false;
  }
}
