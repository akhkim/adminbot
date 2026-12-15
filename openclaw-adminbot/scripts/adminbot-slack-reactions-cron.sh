#!/usr/bin/env bash
# One pass of the Slack reaction reader, shaped for an OpenClaw cron job.
#
# A Slack nudge that asks about one thing ends with "✅ done · ⏳ two more weeks · 🚫 doesn't apply".
# This reads the reaction each member left on such a nudge and records it: an answer that settles
# the one item (a PaperFlow stage closed or skipped, a slot waived, a two-week snooze) is applied
# at once; anything else is filed for an admin. Every answer is a proposal in the audit trail,
# keyed on the nudge and the answer, so a pass never records the same tap twice.
#
# Every 15 minutes. Read-only towards Slack (conversations.history on the member's DM).
#
# ADMINBOT_SLACK_REACTIONS_DRY_RUN=1 lists the answers it found without recording any.
set -euo pipefail

# shellcheck source=scripts/lib/adminbot-cron-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "slack reactions" || exit 1

[[ -n "${ADMINBOT_SERVICE_TOKEN:-}" ]] || {
  printf 'slack reactions: ADMINBOT_SERVICE_TOKEN is not set in %s\n' "$ADMINBOT_ENV_FILE" >&2
  exit 1
}

PORT="${ADMINBOT_PORT:-8765}"
if [[ "${ADMINBOT_SLACK_REACTIONS_DRY_RUN:-0}" == "1" ]]; then
  request='{"dry_run":true}'
else
  request='{"dry_run":false}'
fi

response="$(
  curl --silent --show-error --max-time 300 \
    --write-out '\n%{http_code}' \
    -X POST \
    -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
    -H 'Content-Type: application/json' \
    --data "$request" \
    "http://127.0.0.1:${PORT}/nudges/slack-reactions/run"
)" || {
  adminbot_curl_failure "slack reactions" "$?" "$PORT"
  exit 1
}

status="${response##*$'\n'}"
body="${response%$'\n'*}"

if [[ "$status" != "200" ]]; then
  printf 'slack reactions: HTTP %s\n%s\n' "$status" "$body" >&2
  exit 1
fi

python3 - "$body" <<'PY'
import json, sys

try:
    result = json.loads(sys.argv[1])
except json.JSONDecodeError:
    print(f"slack reactions: unreadable response: {sys.argv[1][:300]}", file=sys.stderr)
    raise SystemExit(1)

answers = result.get("answers", [])
fresh = [a for a in answers if a.get("status") != "already_recorded"]
print(
    f"slack reactions: {result.get('checked', 0)} nudges read, {len(fresh)} new answers,"
    f" {result.get('read_errors', 0)} read errors"
)
for entry in fresh:
    why = f" ({entry['why']})" if entry.get("why") else ""
    print(
        f"  {entry.get('status') or entry.get('mode')}: {entry.get('reaction')} from"
        f" {entry.get('member_id')} on {entry.get('label')}{why}"
    )
if any(entry.get("status") == "failed" for entry in answers):
    raise SystemExit(1)
PY
