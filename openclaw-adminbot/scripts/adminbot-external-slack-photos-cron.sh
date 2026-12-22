#!/usr/bin/env bash
# Quarterly external photo sync: refreshes the profile photos of roster members who are in Slack
# through Slack Connect, whom the daily roster sync's users.list never returns.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "external slack photos" || exit 1
: "${ADMINBOT_SERVICE_TOKEN:?ADMINBOT_SERVICE_TOKEN is required}"
curl --fail-with-body --silent --show-error --max-time 1740 \
  -X POST -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
  -H "Content-Type: application/json" --data '{}' \
  "http://127.0.0.1:${ADMINBOT_PORT:-8765}/members/external-slack-photos/sync"
