#!/bin/sh
# The rules of the backup scripts that need no database: which day is a weekly, which database
# names are the drill's, when the scheduler wants a backup and a drill, what a refused run leaves
# behind. Run inside the backup image:
#
#   docker run --rm -v "$PWD/deploy/backup/test:/backup-test:ro" <backup image> sh /backup-test/rules.sh
set -eu

HERE="$(dirname "$0")"
export BACKUP_SCRIPT_DIR="${BACKUP_SCRIPT_DIR:-/backup}"
export SCHEDULE_RULES_ONLY=1
export BACKUP_TIME_UTC=23:30
export BACKUP_RETRY_SECONDS=3600
export POSTGRES_PASSWORD=made_up_password
unset BACKUP_OFFSITE_CMD || true
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/c8-rules.XXXXXX")
export BACKUP_DIR="$ROOT/start"
mkdir -p "$BACKUP_DIR"

# The scheduler's rules (and, through it, lib.sh) without its loop.
. "$BACKUP_SCRIPT_DIR/schedule.sh"
trap - INT TERM
. "$HERE/common.sh"

fresh_dir() {
  BACKUP_DIR="$ROOT/$1"
  mkdir -p "$BACKUP_DIR"
  NEXT_ATTEMPT=0
  NEXT_DRILL=0
  RETRY_PENDING=0
}

echo "-- a backup taken on a Sunday (UTC) is the weekly, whoever started it"
same "2026-12-13 is a Sunday" weekly "$(generation_for 2026-12-13)"
same "2026-12-12, a Saturday" daily "$(generation_for 2026-12-12)"
same "2026-12-14, a Monday" daily "$(generation_for 2026-12-14)"

echo "-- only the drill's own scratch databases are the drill's to drop"
must "restore_drill_<14 digits>_<pid>" is_drill_scratch restore_drill_20261217133106_2059
must_not "a database an operator named restore_drill_mine" is_drill_scratch restore_drill_mine
must_not "restore_drill_ with a date but no pid" is_drill_scratch restore_drill_20261217133106_
must_not "restore_drill_ with letters after the time" is_drill_scratch restore_drill_20261217133106_12x
must_not "restore_drill_ with a shorter number" is_drill_scratch restore_drill_2026121713_7
must_not "another database" is_drill_scratch chosen8

# A fixed moment for every rule below: Monday 2026-12-14, with BACKUP_TIME_UTC=23:30.
MON=2026-12-14
SUN=2026-12-13
NOW=$(date -u -d "$MON 23:45:00" +%s)

echo "-- when the scheduler wants a backup"
fresh_dir wanted
must_not "before the time, nothing pending" backup_wanted "$MON" 2329 "$NOW"
must "once the time has passed and the day has no backup" backup_wanted "$MON" 2331 "$NOW"
make_backup "${MON}T220000Z"
must "a backup from before the time does not replace the scheduled one" backup_wanted "$MON" 2331 "$NOW"
make_backup "${MON}T233500Z" nodump
must "a manifest without its dump is not a backup of the day" backup_wanted "$MON" 2340 "$NOW"
make_backup "${MON}T233600Z"
must_not "with a whole backup taken after the time, none is wanted" backup_wanted "$MON" 2340 "$NOW"

echo "-- a retry runs when its wait is over, whatever the time of day"
fresh_dir retry
RETRY_PENDING=1
NEXT_ATTEMPT=$((NOW + 100))
must_not "not before the wait is over" backup_wanted 2026-12-15 0010 "$NOW"
NEXT_ATTEMPT=$((NOW - 1))
must "at 00:30 of the next day, although that is before 23:30" backup_wanted 2026-12-15 0030 "$NOW"
RETRY_PENDING=0
must_not "without a pending retry 00:30 is before the time" backup_wanted 2026-12-15 0030 "$NOW"
RETRY_PENDING=1
make_backup "${MON}T234000Z"
must_not "a pending retry is dropped when the day's backup was made by hand meanwhile" backup_wanted "$MON" 2345 "$NOW"
same "and it is no longer pending" 0 "$RETRY_PENDING"

echo "-- when the scheduler wants a drill"
fresh_dir drill-none
must_not "never without a backup" drill_wanted "$MON" 1 "$NOW"
make_backup "${MON}T020000Z" nodump
must_not "never on a manifest without its dump" drill_wanted "$MON" 1 "$NOW"
fresh_dir drill
make_backup "${MON}T020000Z"
must "a whole backup and no drill yet" drill_wanted "$MON" 1 "$NOW"
make_drill_result true "$(iso_of $((NOW - 3600)))"
must_not "a drill passed an hour ago" drill_wanted "$MON" 1 "$NOW"
make_drill_result false "$(iso_of $((NOW - 3600)))" interrupted
must "the latest drill was interrupted: due at once, not after the next backup" drill_wanted "$MON" 1 "$NOW"
NEXT_DRILL=$((NOW + 100))
must_not "but not before the wait after a failed drill is over" drill_wanted "$MON" 1 "$NOW"
NEXT_DRILL=0
printf 'not json' >"$BACKUP_DIR/drill-latest.json"
must "the latest drill result cannot be read" drill_wanted "$MON" 1 "$NOW"
make_drill_result true "$(iso_of $((NOW - 7 * 86400 - 60)))"
must "the latest pass is older than 7 days" drill_wanted "$MON" 1 "$NOW"
make_drill_result true "$(iso_of $((NOW - 7 * 86400 + 60)))"
must_not "the latest pass is just under 7 days old" drill_wanted "$MON" 1 "$NOW"

fresh_dir drill-sunday
SUN_NOW=$(date -u -d "$SUN 23:45:00" +%s)
make_backup "2026-12-12T233500Z"
make_drill_result true "2026-12-12T23:36:00Z"
must_not "Sunday, before that day's backup exists" drill_wanted "$SUN" 7 "$SUN_NOW"
make_backup "${SUN}T233500Z"
must "Sunday, once that day's backup exists" drill_wanted "$SUN" 7 "$SUN_NOW"
make_drill_result true "${SUN}T23:36:00Z"
must_not "Sunday, after a drill passed that day" drill_wanted "$SUN" 7 "$SUN_NOW"

echo "-- a run that is refused because another holds the lock changes nothing"
fresh_dir refused
: >"$BACKUP_DIR/.backup.lock"
: >"$BACKUP_DIR/.drill.lock"
printf 'half a dump of the run that holds the lock' >"$BACKUP_DIR/.2026-12-14T234500Z.dump.tmp"
flock "$BACKUP_DIR/.backup.lock" sleep 6 &
HOLDER_A=$!
flock "$BACKUP_DIR/.drill.lock" sleep 6 &
HOLDER_B=$!
sleep 1
RC=0
"$BACKUP_SCRIPT_DIR/backup.sh" >"$ROOT/refused.out" 2>"$ROOT/refused.err" || RC=$?
same "backup.sh exits 1" 1 "$RC"
must "and says backup_already_running" grep -q '"error":"backup_already_running"' "$ROOT/refused.err"
must_not "it writes no error record" test -e "$BACKUP_DIR/backup-error.json"
must "it leaves the other run's temporary dump alone" test -s "$BACKUP_DIR/.2026-12-14T234500Z.dump.tmp"
RC=0
"$BACKUP_SCRIPT_DIR/drill.sh" >"$ROOT/refused.out" 2>"$ROOT/refused.err" || RC=$?
same "drill.sh exits 1" 1 "$RC"
must "and says drill_already_running" grep -q '"error":"drill_already_running"' "$ROOT/refused.err"
must_not "it writes no drill result" test -e "$BACKUP_DIR/drill-latest.json"
kill "$HOLDER_A" "$HOLDER_B" 2>/dev/null || true
wait "$HOLDER_A" "$HOLDER_B" 2>/dev/null || true

echo "-- drills that follow each other at once keep a history file each"
fresh_dir history
for _n in 1 2 3; do
  "$BACKUP_SCRIPT_DIR/drill.sh" >/dev/null 2>&1 || true
done
same "three drills, three history files" 3 "$(ls "$BACKUP_DIR" | grep -c '^drill-2')"
must "each recorded as failed for want of a backup" jq -e '.ok == false and .error == "no_backup_manifest_found"' "$BACKUP_DIR/drill-latest.json"

rm -rf "$ROOT"
finish
