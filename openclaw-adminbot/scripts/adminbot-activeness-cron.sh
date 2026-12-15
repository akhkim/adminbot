#!/usr/bin/env bash
# Daily activeness sweep. Preview only until ADMINBOT_ACTIVENESS_ENFORCE=1 is set: review the
# preview first (`adminbot call post-members-activeness-run`), then turn it on. Acting live also
# needs the lab setting `activeness_enabled` (Admin > Settings); either one off keeps it a preview.
set -euo pipefail

# shellcheck source=scripts/lib/adminbot-cron-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "activeness sweep" || exit 1

[[ -n "${ADMINBOT_SERVICE_TOKEN:-}" ]] || {
  printf 'activeness sweep: ADMINBOT_SERVICE_TOKEN is not set in %s\n' "$ADMINBOT_ENV_FILE" >&2
  exit 1
}

PORT="${ADMINBOT_PORT:-8765}"
live=false
[[ "${ADMINBOT_ACTIVENESS_ENFORCE:-}" == "1" ]] && live=true

curl_status=0
response="$(
  curl --silent --show-error --max-time 840 \
    --write-out '\n%{http_code}' \
    -X POST \
    -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
    -H 'Content-Type: application/json' \
    --data "{\"live\": ${live}}" \
    "http://127.0.0.1:${PORT}/members/activeness/run"
)" || curl_status=$?
if ((curl_status != 0)); then
  printf 'activeness sweep: no answer from the AdminBot service (curl %s)\n' "$curl_status" >&2
  exit 1
fi

status="${response##*$'\n'}"
body="${response%$'\n'*}"
if [[ "$status" != "200" ]]; then
  printf 'activeness sweep: HTTP %s\n%s\n' "$status" "$body" >&2
  exit 1
fi

python3 - "$body" <<'PY'
import json, sys

result = json.loads(sys.argv[1])
mode = "live" if result.get("live") else "preview only"
actions = result.get("actions", [])
print(f"activeness sweep ({mode}): {len(actions)} member(s)")
for entry in actions:
    print(f"  {entry.get('step')} -> {entry.get('member_id')} {entry.get('reasons')}")
for member_id in result.get("needs_person", []):
    print(f"  no linked Slack, needs a person: {member_id}")
PY
