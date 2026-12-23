#!/usr/bin/env bash
# One pass of the lab manager's weekly update on unanswered reminders, shaped for an OpenClaw cron
# job.
#
# Hourly so the update is reliable rather than frequent: the service sends each channel at most once
# a week, and every other run reports why it stayed quiet. The service token is enough because the
# route takes no recipient, no text and no list from the caller.
set -euo pipefail

# shellcheck source=scripts/lib/adminbot-cron-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "pending update" || exit 1

[[ -n "${ADMINBOT_SERVICE_TOKEN:-}" ]] || {
  printf 'pending update: ADMINBOT_SERVICE_TOKEN is not set in %s\n' "$ADMINBOT_ENV_FILE" >&2
  exit 1
}

PORT="${ADMINBOT_PORT:-8765}"

response="$(
  curl --silent --show-error --max-time 120 \
    --write-out '\n%{http_code}' \
    -X POST \
    -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
    "http://127.0.0.1:${PORT}/nudges/pending-update/run"
)" || {
  adminbot_curl_failure "pending update" "$?" "$PORT"
  exit 1
}

status="${response##*$'\n'}"
body="${response%$'\n'*}"

if [[ "$status" != "200" ]]; then
  printf 'pending update: HTTP %s\n%s\n' "$status" "$body" >&2
  exit 1
fi

python3 - "$body" <<'PY'
import json, sys

try:
    result = json.loads(sys.argv[1])
except json.JSONDecodeError:
    print(f"pending update: unreadable response: {sys.argv[1][:300]}", file=sys.stderr)
    raise SystemExit(1)

outcome = result.get("outcome")
week = result.get("week")
quiet = {
    "disabled": "off on this deployment (ADMINBOT_PENDING_UPDATE_ENABLED=0)",
    "not_yet": f"not time to send for the week of {week}",
    "already_sent": f"already sent for the week of {week}",
    "nothing_pending": f"nobody to list for the week of {week}",
}
if outcome in quiet:
    print(f"pending update: {quiet[outcome]}")
    raise SystemExit(0)

channels = ", ".join(f"{name} {state}" for name, state in (result.get("channels") or {}).items())
print(
    f"pending update: sent to {result.get('recipient_member_id')} for the week of {week} -- "
    f"{result.get('people', 0)} people listed ({channels})"
)
for name in result.get("unavailable_channels") or []:
    print(f"  no {name} address on the roster for them")
PY
