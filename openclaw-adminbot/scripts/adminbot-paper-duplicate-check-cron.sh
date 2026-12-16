#!/usr/bin/env bash
# One pass of the duplicate-paper check, shaped for an OpenClaw cron job.
#
# Finds paper records that look like one paper filed twice (one OpenReview forum, one arXiv id, the
# same title, or a near-identical title with a shared author) and emails one author per pair: is
# this the same paper? Their "same" merges the two, their "different" closes the question, and
# anything else goes to the email review queue. Nothing is merged here.
#
# Daily, after the 02:55 OpenReview sync has filled in forum ids. Safe at any cadence: a pair asked
# about or settled before is never asked again, and at most a few questions go out per pass.
#
# ADMINBOT_DUPLICATE_CHECK_DRY_RUN=1 lists the pairs and whom it would ask without sending.
set -euo pipefail

# shellcheck source=scripts/lib/adminbot-cron-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "paper duplicate check" || exit 1

[[ -n "${ADMINBOT_SERVICE_TOKEN:-}" ]] || {
  printf 'paper duplicate check: ADMINBOT_SERVICE_TOKEN is not set in %s\n' "$ADMINBOT_ENV_FILE" >&2
  exit 1
}

PORT="${ADMINBOT_PORT:-8765}"
if [[ "${ADMINBOT_DUPLICATE_CHECK_DRY_RUN:-0}" == "1" ]]; then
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
    "http://127.0.0.1:${PORT}/papers/duplicate-check/run"
)" || {
  adminbot_curl_failure "paper duplicate check" "$?" "$PORT"
  exit 1
}

status="${response##*$'\n'}"
body="${response%$'\n'*}"

if [[ "$status" != "200" ]]; then
  printf 'paper duplicate check: HTTP %s\n%s\n' "$status" "$body" >&2
  exit 1
fi

# Each pair is named with what happened to it, so a question can be traced without the ledger.
python3 - "$body" <<'PY'
import json, sys

try:
    result = json.loads(sys.argv[1])
except json.JSONDecodeError:
    print(f"paper duplicate check: unreadable response: {sys.argv[1][:300]}", file=sys.stderr)
    raise SystemExit(1)

candidates = result.get("candidates", [])
counts = {}
for entry in candidates:
    counts[entry.get("status")] = counts.get(entry.get("status"), 0) + 1
summary = ", ".join(f"{count} {status}" for status, count in sorted(counts.items())) or "none open"
print(f"paper duplicate check: {result.get('papers_considered', 0)} papers; likely duplicates: {summary}")
for entry in candidates:
    who = entry.get("member_name") or "nobody"
    detail = f" ({entry['detail']})" if entry.get("detail") else ""
    print(
        f"  {entry.get('status')}: {entry.get('duplicate_id')} into {entry.get('survivor_id')}"
        f" [{entry.get('reason')}] -> {who}{detail}"
    )
# A question that could not be sent is the one outcome worth a failed run.
if any(entry.get("status") == "failed" for entry in candidates):
    raise SystemExit(1)
PY
