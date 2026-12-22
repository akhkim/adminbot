#!/usr/bin/env bash
# One pass of the automatic announcement drafts, shaped for an OpenClaw cron job.
#
# Writes the X and LinkedIn drafts for papers whose PDF has just become available and sends them to
# the coauthors for sign-off. It cannot post anything. Safe at any cadence: a paper that already has
# a draft is never written up again.
set -euo pipefail

# shellcheck source=scripts/lib/adminbot-cron-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "auto social" || exit 1

[[ -n "${ADMINBOT_SERVICE_TOKEN:-}" ]] || {
  printf 'auto social: ADMINBOT_SERVICE_TOKEN is not set in %s\n' "$ADMINBOT_ENV_FILE" >&2
  exit 1
}

PORT="${ADMINBOT_PORT:-8765}"

# The service starts no paper after three minutes and gives one at most six, so this outlasts a slow
# run and still ends before the job's own 600 seconds.
response="$(
  curl --silent --show-error --max-time 570 \
    --write-out '\n%{http_code}' \
    -X POST \
    -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
    "http://127.0.0.1:${PORT}/papers/social-drafts/auto/run"
)" || {
  adminbot_curl_failure "auto social" "$?" "$PORT"
  exit 1
}

status="${response##*$'\n'}"
body="${response%$'\n'*}"

if [[ "$status" != "200" ]]; then
  printf 'auto social: HTTP %s\n%s\n' "$status" "$body" >&2
  exit 1
fi

python3 - "$body" <<'PY'
import json, sys

try:
    result = json.loads(sys.argv[1])
except json.JSONDecodeError:
    print(f"auto social: unreadable response: {sys.argv[1][:300]}", file=sys.stderr)
    raise SystemExit(1)

quiet = {
    "disabled": "off on this deployment (ADMINBOT_AUTO_SOCIAL_ENABLED=0)",
    "not_configured": "OPENROUTER_API_KEY is not set, so nothing was written",
    "nothing_due": "no paper needs a draft",
}
outcome = result.get("outcome")
if outcome in quiet:
    print(f"auto social: {quiet[outcome]}")
    raise SystemExit(0)

items = result.get("items") or []
print(f"auto social: {len(items)} drafts handled, {result.get('remaining_papers', 0)} papers left for later")
for item in items:
    reasons = "; ".join(item.get("reasons") or [])
    print(f"  {item.get('paper_id')} {item.get('platform')}: {item.get('outcome')}" + (f" ({reasons})" if reasons else ""))
PY
