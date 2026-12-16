#!/usr/bin/env bash
# Daily Slack and calendar membership cleanup; the server computes all removal targets.
#
# The public-channel inactivity sweep rides the same daily slot. It removes people only when the
# lab setting is on AND this host sets ADMINBOT_PUBLIC_CHANNEL_INACTIVITY_ENFORCE=1; without the
# flag it is sent as a preview, which with the setting off reads nothing at all.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "active channel cleanup" || exit 1
: "${ADMINBOT_SERVICE_TOKEN:?ADMINBOT_SERVICE_TOKEN is required}"
# Run every pass even if one connector fails; report failure to the scheduler if any fails.
failed=0
for endpoint in active-channels calendar-membership; do
  curl --fail-with-body --silent --show-error --max-time 840 \
    -X POST -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
    "http://127.0.0.1:${ADMINBOT_PORT:-8765}/members/${endpoint}/sync" || failed=1
done
inactivity_body='{}'
if [[ "${ADMINBOT_PUBLIC_CHANNEL_INACTIVITY_ENFORCE:-}" == "1" ]]; then
  inactivity_body='{"live":true}'
fi
curl --fail-with-body --silent --show-error --max-time 900 \
  -X POST -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
  -H "Content-Type: application/json" --data "$inactivity_body" \
  "http://127.0.0.1:${ADMINBOT_PORT:-8765}/members/public-channel-inactivity/run" || failed=1
exit "$failed"
