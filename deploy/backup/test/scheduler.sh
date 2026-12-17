#!/bin/sh
# The scheduler for real, with a short tick, on volumes of its own under /tmp. Needs the
# database, so it runs inside the backup service's container:
#
#   docker compose cp backup/test backup:/tmp/backup-test
#   docker compose exec -T backup sh /tmp/backup-test/scheduler.sh
set -eu

HERE="$(dirname "$0")"
SCRIPTS="${BACKUP_SCRIPT_DIR:-/backup}"
unset BACKUP_OFFSITE_CMD || true
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/c8-scheduler.XXXXXX")
export BACKUP_DIR="$ROOT/unset"
. "$SCRIPTS/lib.sh"
. "$HERE/common.sh"

SCHED_PID=""
LOG=""

# start_scheduler NAME [VAR=VALUE]...: a scheduler on the volume $ROOT/NAME whose time has
# always passed (00:00), looking at the clock every second.
start_scheduler() {
  BACKUP_DIR="$ROOT/$1"
  export BACKUP_DIR
  mkdir -p "$BACKUP_DIR"
  LOG="$ROOT/$1.log"
  HEARTBEAT="$ROOT/$1.heartbeat"
  shift
  : >"$LOG"
  env BACKUP_TIME_UTC=00:00 SCHEDULE_TICK_SECONDS=1 BACKUP_RETRY_SECONDS=4 HEARTBEAT_FILE="$HEARTBEAT" "$@" \
    "$SCRIPTS/schedule.sh" >"$LOG" 2>&1 &
  SCHED_PID=$!
}

# wait_for PATTERN COUNT SECONDS: until the log holds the pattern on COUNT lines.
wait_for() {
  _t=0
  while [ "$_t" -lt "$3" ]; do
    [ "$(count_lines "$1" "$LOG")" -lt "$2" ] || return 0
    sleep 1
    _t=$((_t + 1))
  done
  return 1
}

stop_scheduler() {
  kill -TERM "$SCHED_PID" 2>/dev/null || true
  STOP_RC=0
  wait "$SCHED_PID" || STOP_RC=$?
  SCHED_PID=""
}

trap 'kill "$SCHED_PID" 2>/dev/null || true' EXIT

echo "-- a fresh volume: the backup, then the first drill, then nothing more"
start_scheduler fresh
must "a backup is taken" wait_for '"msg":"backup_completed"' 1 60
must "and then drilled" wait_for '"msg":"drill_passed"' 1 60
sleep 8
same "one backup, not one a tick" 1 "$(count_lines '"msg":"backup_completed"' "$LOG")"
same "one drill, not one a tick" 1 "$(count_lines '"msg":"drill_passed"' "$LOG")"
same "the backup came first" backup_completed \
  "$(grep -o -e '"msg":"backup_completed"' -e '"msg":"drill_passed"' "$LOG" | sed -n '1s/.*"msg":"\([a-z_]*\)".*/\1/p')"
AGE=$(($(now_epoch) - $(cat "$HEARTBEAT")))
must "the heartbeat is fresh (${AGE}s)" test "$AGE" -le 10
must "a manifest and a passing drill result are on the volume" jq -e '.ok == true' "$BACKUP_DIR/drill-latest.json"
stop_scheduler
same "a stop signal ends it with exit 0" 0 "$STOP_RC"
must "and it says so" grep -q '"msg":"backup_scheduler_stopping"' "$LOG"

echo "-- the same volume again, its latest drill interrupted: drilled at once, without a new backup"
make_drill_result false "$(now_iso)" interrupted
start_scheduler fresh
must "the drill runs again" wait_for '"msg":"drill_passed"' 1 60
same "and no backup was needed for it" 0 "$(count_lines '"msg":"backup_completed"' "$LOG")"
stop_scheduler

echo "-- a backup that fails is tried again after the wait, not at every tick, and is not drilled"
start_scheduler failing POSTGRES_PASSWORD=made_up_wrong_password
must "it fails and a retry is set" wait_for '"msg":"backup_retry_scheduled"' 2 60
FAILS=$(count_lines '"msg":"backup_failed"' "$LOG")
must "it was tried again ($FAILS failures so far)" test "$FAILS" -ge 2
sleep 6
FAILS=$(count_lines '"msg":"backup_failed"' "$LOG")
must "but only every few seconds ($FAILS failures by now)" test "$FAILS" -le 6
same "nothing to drill" 0 "$(count_lines '"msg":"drill_' "$LOG")"
must "the failure is recorded" jq -e '.error == "database_auth_failed"' "$BACKUP_DIR/backup-error.json"
stop_scheduler

echo "-- a drill that fails is tried again after the wait, not at every tick"
BACKUP_DIR="$ROOT/baddrill"
mkdir -p "$BACKUP_DIR"
TODAY_STEM="$(day_of "$(now_epoch)")T000001Z"
make_backup "$TODAY_STEM"
start_scheduler baddrill
must "the made-up dump cannot be restored, and a retry is set" wait_for '"msg":"drill_retry_scheduled"' 2 60
sleep 6
DRILLS=$(count_lines '"msg":"drill_failed"' "$LOG")
must "the drill was tried again, every few seconds ($DRILLS failures)" test "$DRILLS" -ge 2 -a "$DRILLS" -le 6
same "no backup was taken: the day had one" 0 "$(count_lines '"msg":"backup_completed"' "$LOG")"
stop_scheduler

echo "-- a malformed time is refused at start"
for bad in 2:00 24:00 0200 02:60; do
  RC=0
  BACKUP_TIME_UTC="$bad" "$SCRIPTS/schedule.sh" >"$ROOT/bad.log" 2>&1 || RC=$?
  same "BACKUP_TIME_UTC=$bad exits 1" 1 "$RC"
done

trap - EXIT
if [ "$FAILED" != "0" ]; then
  # What each scheduler wrote, to see why.
  for _log in "$ROOT"/*.log; do
    printf -- '--- %s\n' "${_log##*/}"
    cat "$_log"
  done
fi
rm -rf "$ROOT"
finish
