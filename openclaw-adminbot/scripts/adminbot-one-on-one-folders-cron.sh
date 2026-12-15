#!/usr/bin/env bash
# Daily 1:1 folder check: renames members' 1:1 Drive folders to the lab's naming convention, and
# nudges members whose folder the head professor cannot edit (Slack first, then email). Acts only
# when the lab setting `one_on_one_folder_check_enabled` is on (Admin > Settings); until then
# every run is a preview, which `adminbot call post-members-one-on-one-folders-check` also shows.
set -euo pipefail

# shellcheck source=scripts/lib/adminbot-cron-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "1:1 folder check" || exit 1

[[ -n "${ADMINBOT_SERVICE_TOKEN:-}" ]] || {
  printf '1:1 folder check: ADMINBOT_SERVICE_TOKEN is not set in %s\n' "$ADMINBOT_ENV_FILE" >&2
  exit 1
}

PORT="${ADMINBOT_PORT:-8765}"

response="$(
  curl --silent --show-error --max-time 840 \
    --write-out '\n%{http_code}' \
    -X POST \
    -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
    -H 'Content-Type: application/json' \
    --data '{"live": true}' \
    "http://127.0.0.1:${PORT}/members/one-on-one-folders/check"
)" || {
  adminbot_curl_failure "1:1 folder check" "$?" "$PORT"
  exit 1
}

status="${response##*$'\n'}"
body="${response%$'\n'*}"
if [[ "$status" != "200" ]]; then
  printf '1:1 folder check: HTTP %s\n%s\n' "$status" "$body" >&2
  exit 1
fi

# Folder names and member ids only: the folder links are confidential and stay out of cron logs.
python3 - "$body" <<'PY'
import json, sys

try:
    result = json.loads(sys.argv[1])
except json.JSONDecodeError:
    print(f"1:1 folder check: unreadable response: {sys.argv[1][:300]}", file=sys.stderr)
    raise SystemExit(1)

mode = "live" if result.get("live") else "preview only"
rows = result.get("rows", [])
acting = [row for row in rows if row.get("actions") != ["none"]]
print(f"1:1 folder check ({mode}): {len(rows)} checked, {len(acting)} need a fix")
for row in acting:
    print(f"  {row.get('member_id')}: {', '.join(row.get('actions', []))}")
for entry in result.get("failed", []):
    print(f"  not done {entry.get('member_id')}: {entry.get('reason')}")
PY
