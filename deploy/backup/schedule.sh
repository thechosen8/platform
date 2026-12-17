#!/bin/sh
# The backup container's scheduler.
#
# - The nightly backup runs once BACKUP_TIME_UTC has passed and today (UTC) has no completed
#   backup taken at or after that time. So a container started late, or a clock that jumped over
#   the minute, still gets its backup. A failed one (a failed off-server copy included) is tried
#   again after BACKUP_RETRY_SECONDS, default one hour, whatever the time of day by then.
# - The restore drill runs whenever a whole backup exists and the latest drill result is
#   missing, failed or more than 7 days old, and on Sunday after that day's backup. A drill that
#   did not pass is tried again after BACKUP_RETRY_SECONDS.
# - One job at a time: the backup first, then the drill.
# - The heartbeat is written every few seconds, also while a backup or a drill runs.
# - A stop signal ends the work in progress and the scheduler at once, with exit 0.
set -eu
set -o pipefail

# Where the scripts are; a test that reads the rules of this file sets it.
SCRIPT_DIR="${BACKUP_SCRIPT_DIR:-$(dirname "$0")}"
. "$SCRIPT_DIR/lib.sh"

BACKUP_TIME_UTC="${BACKUP_TIME_UTC:-02:00}"
HEARTBEAT_FILE="${HEARTBEAT_FILE:-/tmp/backup-heartbeat}"
BACKUP_RETRY_SECONDS="${BACKUP_RETRY_SECONDS:-3600}"
# How often the clock is looked at; only tests change it. The heartbeat does not depend on it.
SCHEDULE_TICK_SECONDS="${SCHEDULE_TICK_SECONDS:-30}"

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
NEXT_DRILL=0
RETRY_PENDING=0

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

# A completed backup of the day $1 (YYYY-MM-DD), taken at or after the configured time.
backup_done_today() {
  for _stem in $(manifest_stems); do
    case "$_stem" in
      "$1"T*) ;;
      *) continue ;;
    esac
    _hhmm=$(printf '%s' "$_stem" | cut -c12-15)
    if [ "$_hhmm" -ge "$TIME_HHMM" ]; then
      if whole_backup "$_stem"; then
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

# backup_wanted TODAY HHMM NOW: the nightly backup is due once the time has passed and the day
# has none. A retry of a failed backup is due when its wait is over, whatever the time of day:
# a backup that failed at 23:30 is tried again at 00:30, although that is "before the time" of
# the new day.
backup_wanted() {
  [ "$3" -ge "$NEXT_ATTEMPT" ] || return 1
  if [ "$RETRY_PENDING" = "1" ]; then
    # Unless a run by hand has made the day's backup in the meantime.
    if [ "$2" -ge "$TIME_HHMM" ] && backup_done_today "$1"; then
      RETRY_PENDING=0
      return 1
    fi
    return 0
  fi
  [ "$2" -ge "$TIME_HHMM" ] || return 1
  ! backup_done_today "$1"
}

# drill_wanted TODAY DAY_OF_WEEK NOW: a drill is due whenever a whole backup exists and the
# latest drill result is missing, unreadable, failed (an interrupted drill is a failed one) or
# older than 7 days; on a Sunday also once that day's backup exists and no drill has passed that
# day. It does not wait for the next backup, so a drill a redeploy interrupted runs again at the
# next look. After a drill that did not pass, the next one waits BACKUP_RETRY_SECONDS.
drill_wanted() {
  [ "$3" -ge "$NEXT_DRILL" ] || return 1
  _newest=$(newest_stem)
  [ -n "$_newest" ] || return 1
  whole_backup "$_newest" || return 1
  _latest="$BACKUP_DIR/drill-latest.json"
  [ -f "$_latest" ] || return 0
  jq -e --argjson now "$3" '.ok == true and ((.ranAt | fromdateiso8601) > ($now - 7 * 86400))' "$_latest" >/dev/null 2>&1 || return 0
  if [ "$2" = "7" ]; then
    case "$_newest" in
      "$1"T*) jq -e --arg today "$1" '.ranAt | startswith($today)' "$_latest" >/dev/null 2>&1 || return 0 ;;
    esac
  fi
  return 1
}

# Tests read the rules above without starting the loop.
if [ "${SCHEDULE_RULES_ONLY:-}" = "1" ]; then
  return 0 2>/dev/null || exit 0
fi

log_line info backup_scheduler_started backupTimeUtc "$BACKUP_TIME_UTC"

while :; do
  beat
  now=$(now_epoch)
  today=$(date -u +%Y-%m-%d)
  hhmm=$(date -u +%H%M)
  dow=$(date -u +%u)

  if backup_wanted "$today" "$hhmm" "$now"; then
    if run_job "$SCRIPT_DIR/backup.sh"; then
      RETRY_PENDING=0
    else
      RETRY_PENDING=1
      NEXT_ATTEMPT=$(($(now_epoch) + BACKUP_RETRY_SECONDS))
      log_line warn backup_retry_scheduled afterSeconds "$BACKUP_RETRY_SECONDS" >&2 || true
    fi
  fi

  if drill_wanted "$(date -u +%Y-%m-%d)" "$(date -u +%u)" "$(now_epoch)"; then
    if ! run_job "$SCRIPT_DIR/drill.sh"; then
      NEXT_DRILL=$(($(now_epoch) + BACKUP_RETRY_SECONDS))
      log_line warn drill_retry_scheduled afterSeconds "$BACKUP_RETRY_SECONDS" >&2 || true
    fi
  fi

  # Until the next look, in steps of at most 30 s so that the heartbeat stays fresh.
  _idle=0
  while [ "$_idle" -lt "$SCHEDULE_TICK_SECONDS" ]; do
    beat
    _step=$((SCHEDULE_TICK_SECONDS - _idle))
    [ "$_step" -le 30 ] || _step=30
    pause "$_step"
    _idle=$((_idle + _step))
  done
done
