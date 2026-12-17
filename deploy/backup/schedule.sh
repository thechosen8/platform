#!/bin/sh
# The backup container's scheduler.
#
# - The nightly backup runs once BACKUP_TIME_UTC has passed and today (UTC) has no completed
#   backup taken at or after that time. So a container started late, or a clock that jumped over
#   the minute, still gets its backup; a failed one (a failed off-server copy included) is tried
#   again after BACKUP_RETRY_SECONDS, default one hour.
# - The restore drill runs only after a good backup: on Sunday, and on any night whose latest
#   drill result is missing, failed or more than 7 days old (so a failed drill is tried again the
#   next night).
# - The heartbeat is written every few seconds, also while a backup or a drill runs.
# - A stop signal ends the work in progress and the scheduler at once, with exit 0.
set -eu
set -o pipefail

. "$(dirname "$0")/lib.sh"

BACKUP_TIME_UTC="${BACKUP_TIME_UTC:-02:00}"
HEARTBEAT_FILE="${HEARTBEAT_FILE:-/tmp/backup-heartbeat}"
BACKUP_RETRY_SECONDS="${BACKUP_RETRY_SECONDS:-3600}"
# How often the clock is looked at; only tests change it.
SCHEDULE_TICK_SECONDS="${SCHEDULE_TICK_SECONDS:-30}"
SCRIPT_DIR="$(dirname "$0")"

case "$BACKUP_TIME_UTC" in
  [01][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
  *)
    log_line error backup_scheduler_refused error invalid_BACKUP_TIME_UTC expected "HH:MM, 00:00 to 23:59" >&2
    exit 1
    ;;
esac
for _setting in BACKUP_RETRY_SECONDS SCHEDULE_TICK_SECONDS BACKUP_TIMEOUT_SECONDS; do
  eval "_value=\${$_setting}"
  if ! is_whole_number "$_value" || [ "$_value" -lt 1 ]; then
    log_line error backup_scheduler_refused error "invalid_$_setting" >&2
    exit 1
  fi
done

# The configured time as HHMM, for comparing with the time in a backup's file name.
TIME_HHMM="${BACKUP_TIME_UTC%:*}${BACKUP_TIME_UTC#*:}"

JOB_PID=""
NEXT_ATTEMPT=0

beat() {
  now_epoch >"$HEARTBEAT_FILE" 2>/dev/null || true
}

on_stop() {
  trap '' INT TERM
  log_line info backup_scheduler_stopping || true
  if [ -n "$JOB_PID" ]; then
    # The backup or the drill cleans up after itself on this signal.
    kill -TERM "$JOB_PID" 2>/dev/null || true
    wait "$JOB_PID" 2>/dev/null || true
  fi
  stop_children
  exit 0
}
trap on_stop INT TERM

# run_job COMMAND...: runs it in the background and keeps the heartbeat going until it ends.
run_job() {
  "$@" &
  JOB_PID=$!
  while kill -0 "$JOB_PID" 2>/dev/null; do
    beat
    pause 5
  done
  _job_rc=0
  wait "$JOB_PID" || _job_rc=$?
  JOB_PID=""
  beat
  return "$_job_rc"
}

# A completed backup of today, taken at or after the configured time.
backup_done_today() {
  for _stem in $(manifest_stems); do
    case "$_stem" in
      "$1"T*) ;;
      *) continue ;;
    esac
    _hhmm=$(printf '%s' "$_stem" | cut -c12-15)
    if [ "$_hhmm" -ge "$TIME_HHMM" ]; then
      if manifest_valid "$_stem" && [ -f "$BACKUP_DIR/$_stem.dump" ]; then
        # With an off-server copy configured, a backup whose copy failed is not done: the retry
        # takes a new backup and copies that.
        if [ -z "${BACKUP_OFFSITE_CMD:-}" ] \
          || jq -e '.offsite | type == "object" and (.copiedAt | type == "string")' "$BACKUP_DIR/$_stem.json" >/dev/null 2>&1; then
          return 0
        fi
      fi
    fi
  done
  return 1
}

# drill_due TODAY DAY_OF_WEEK NOW_EPOCH
drill_due() {
  _latest="$BACKUP_DIR/drill-latest.json"
  [ -f "$_latest" ] || return 0
  # Not passing, unreadable, or older than 7 days: due.
  jq -e --argjson now "$3" '.ok == true and ((.ranAt | fromdateiso8601) > ($now - 7 * 86400))' "$_latest" >/dev/null 2>&1 || return 0
  if [ "$2" = "7" ]; then
    # Sunday: due unless a drill already passed today.
    jq -e --arg today "$1" '.ranAt | startswith($today)' "$_latest" >/dev/null 2>&1 || return 0
  fi
  return 1
}

log_line info backup_scheduler_started backupTimeUtc "$BACKUP_TIME_UTC"

while :; do
  beat
  now=$(now_epoch)
  today=$(date -u +%Y-%m-%d)
  hhmm=$(date -u +%H%M)
  dow=$(date -u +%u)

  if [ "$hhmm" -ge "$TIME_HHMM" ] && [ "$now" -ge "$NEXT_ATTEMPT" ] && ! backup_done_today "$today"; then
    if run_job env BACKUP_SCHEDULED=1 "$SCRIPT_DIR/backup.sh"; then
      if drill_due "$today" "$dow" "$(now_epoch)"; then
        run_job "$SCRIPT_DIR/drill.sh" || true
      fi
    else
      NEXT_ATTEMPT=$(($(now_epoch) + BACKUP_RETRY_SECONDS))
      log_line warn backup_retry_scheduled afterSeconds "$BACKUP_RETRY_SECONDS" >&2 || true
    fi
  fi

  pause "$SCHEDULE_TICK_SECONDS"
done
