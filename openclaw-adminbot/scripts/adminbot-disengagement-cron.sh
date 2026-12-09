#!/usr/bin/env bash
# One disengagement pass, shaped for an OpenClaw cron `command` job.
#
# Two rules in one run, because they overlap on the same people:
#
#   * The onboarding ladder. Five business days after a member's welcome email, if they have
#     neither signed in nor edited anything, they get a Slack reminder; three days later a second;
#     five days after that both reminders go to the professor's desk and AdminBot stops asking.
#
#   * The standing reminder. It stands aside while the ladder is running, so a newly welcomed member
#     is not chased twice about the same thing in different words. Until ADMINBOT_ENGAGEMENT_ENFORCE=1
#     is set in the service's env file, it is the old rule (full members who have never signed in,
#     every three days), and the per-group engagement policy is only previewed: the summary lists
#     who it would remind or escalate, and nothing in that list is sent.
#
# Who the ladder chases comes from `adminBotDormantChaseMemberTypes` in the service; who the policy
# would chase, from contracts/engagement.ts and the `engagement_policy` setting.
#
# Safe to run daily -- and meant to be. The cadences live in the service, so a doubled crontab or a
# manual run cannot turn either rule into a daily nag.
#
# The service token is enough here for the same reason it is on the other sweeps: the run route
# takes no message or recipient list from the caller.
set -euo pipefail

# shellcheck source=scripts/lib/adminbot-cron-env.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/adminbot-cron-env.sh"
adminbot_load_cron_env "disengagement sweep" || exit 1

[[ -n "${ADMINBOT_SERVICE_TOKEN:-}" ]] || {
  printf 'disengagement sweep: ADMINBOT_SERVICE_TOKEN is not set in %s\n' "$ADMINBOT_ENV_FILE" >&2
  exit 1
}

PORT="${ADMINBOT_PORT:-8765}"
# The pass answers only after its last Slack message, about ten seconds apiece: a day with eight
# reminders took 61 seconds on 2026-10-27, one past the old 60-second limit, so the run was marked
# failed while every reminder went out and the sweep was recorded a moment later. Kept under the
# job's timeoutSeconds (config/adminbot-cron.json) so curl reports the timeout rather than the cron
# killing it without a word.
MAX_SECONDS=840

curl_status=0
response="$(
  curl --silent --show-error --max-time "$MAX_SECONDS" \
    --write-out '\n%{http_code}' \
    -X POST \
    -H "Authorization: Bearer ${ADMINBOT_SERVICE_TOKEN}" \
    "http://127.0.0.1:${PORT}/members/disengagement/run"
)" || curl_status=$?
if ((curl_status == 28)); then
  # Not "could not reach": the service took the request and is likely still sending. It finishes the
  # pass and stamps the nudge ledger whether or not curl is still listening, so this is a slow run to
  # look into, not a missed one.
  printf 'disengagement sweep: no answer within %ss; the pass may still be running (look for members.disengagement_swept in the audit log)\n' "$MAX_SECONDS" >&2
  exit 1
elif ((curl_status != 0)); then
  printf 'disengagement sweep: could not reach the AdminBot service on 127.0.0.1:%s\n' "$PORT" >&2
  exit 1
fi

status="${response##*$'\n'}"
body="${response%$'\n'*}"

if [[ "$status" != "200" ]]; then
  printf 'disengagement sweep: HTTP %s\n%s\n' "$status" "$body" >&2
  exit 1
fi

# Summarize for the cron run list. A per-recipient skip (no slack_user_id on file, not on the nudge
# allowlist) is reported but does not fail the run -- one unreachable member must not turn every
# other member's reminder red too.
python3 - "$body" <<'PY'
import json, sys

try:
    result = json.loads(sys.argv[1])
except json.JSONDecodeError:
    print(f"disengagement sweep: unreadable response: {sys.argv[1][:300]}", file=sys.stderr)
    raise SystemExit(1)

reminded = result.get("reminded", [])
escalated = result.get("escalated", [])
dormant = result.get("dormant", [])
skipped = result.get("skipped", [])

print(
    f"disengagement sweep: {len(reminded)} onboarding reminder(s), "
    f"{len(escalated)} escalation(s), {len(dormant)} dormant-account reminder(s), "
    f"{len(skipped)} skipped"
)
for entry in reminded:
    print(
        f"  {entry.get('step')} -> {entry.get('member_id')} "
        f"({entry.get('days')} days since their welcome)"
    )
for entry in escalated:
    print(
        f"  escalated {entry.get('member_id')}: "
        f"{entry.get('notifications')} reminder(s) now on the professor's desk"
    )
for member_id in dormant:
    print(f"  standing reminder: {member_id}")
for entry in result.get("dormant_escalated", []):
    print(
        f"  escalated {entry.get('member_id')} after their standing reminders: "
        f"{entry.get('notifications')} on the professor's desk"
    )
for entry in skipped:
    print(f"  skipped {entry.get('member_id')}: {entry.get('reason')}")
for entry in result.get("flagged", []):
    print(f"  fix the address for {entry.get('member_id')}: {entry.get('problem')}")

# The engagement policy previews until ADMINBOT_ENGAGEMENT_ENFORCE=1 is set in the service's env.
preview = result.get("preview")
if preview is not None:
    would_remind = preview.get("would_remind", [])
    would_escalate = preview.get("would_escalate", [])
    print(
        f"engagement policy (preview only, nothing sent): {len(would_remind)} would be reminded, "
        f"{len(would_escalate)} would be escalated"
    )
    for entry in would_remind:
        print(
            f"  would remind {entry.get('member_id')} "
            f"({entry.get('audience')}, {entry.get('channel')})"
        )
    for entry in would_escalate:
        print(f"  would escalate {entry.get('member_id')} ({entry.get('audience')})")

raise SystemExit(0)
PY
