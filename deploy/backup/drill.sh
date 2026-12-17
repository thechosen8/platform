#!/bin/sh
# The restore drill: restores the newest backup into a scratch database, compares it with the
# manifest, records the result and drops the scratch database.
#
# Every way out other than a pass goes through `fail`: a `drill_failed` line on stderr, the
# scratch database dropped, and `drill-latest.json` saying `ok: false` with the reason. That
# includes a manifest that cannot be read, a signal, and the time limit (BACKUP_TIMEOUT_SECONDS).
set -eu
set -o pipefail

. "$(dirname "$0")/lib.sh"

# The script's own stderr, kept on fd 9: a signal can arrive while a tool runs with its stderr
# sent to a private file, and the failure line must still reach the log.
exec 9>&2

RAN_AT=""
RAN_STEM=""
RAN_EPOCH=0
SCRATCH_DB=""
DONE=0
FAILING=0
WORK_DIR=""
BACKUP_TS=""
CHK_SUM=false
CHK_SCHEMA=false
CHK_ROWS=false

write_result() {
  # $1: ok (true or false), $2: the reason, empty on a pass
  {
    jq -n \
      --arg ranAt "$RAN_AT" \
      --arg backup "$BACKUP_TS" \
      --argjson ok "$1" \
      --argjson checksum "$CHK_SUM" \
      --argjson schemaVersion "$CHK_SCHEMA" \
      --argjson rowCounts "$CHK_ROWS" \
      --arg error "$2" \
      '{
        ranAt: $ranAt,
        backup: $backup,
        ok: $ok,
        checks: {checksum: $checksum, schemaVersion: $schemaVersion, rowCounts: $rowCounts},
        error: (if $error == "" then null else $error end)
      }' >"$BACKUP_DIR/.drill-latest.json.tmp"
  } 2>/dev/null || return 1
  cp "$BACKUP_DIR/.drill-latest.json.tmp" "$BACKUP_DIR/drill-$RAN_STEM.json" 2>/dev/null || true
  mv "$BACKUP_DIR/.drill-latest.json.tmp" "$BACKUP_DIR/drill-latest.json" 2>/dev/null || return 1
}

drop_scratch() {
  [ -n "$SCRATCH_DB" ] || return 0
  dropdb --maintenance-db="$(conninfo postgres)" --if-exists --force "$SCRATCH_DB" >/dev/null 2>&1 || true
}

clean_up() {
  stop_children
  drop_scratch
  [ -z "$WORK_DIR" ] || rm -rf "$WORK_DIR" 2>/dev/null || true
  rm -f "$BACKUP_DIR/.drill-latest.json.tmp" 2>/dev/null || true
}

# fail REASON [EXIT_CODE] [KEY VALUE]...: the extra pairs go on the failure line only.
fail() {
  FAILING=1
  trap - EXIT
  trap '' INT TERM
  _reason="$1"
  _code="${2:-1}"
  if [ "$#" -ge 2 ]; then shift 2; else shift 1; fi
  log_line error drill_failed error "$_reason" ranAt "$RAN_AT" backup "$BACKUP_TS" "$@" >&9 \
    || printf '{"level":"error","msg":"drill_failed"}\n' >&9
  clean_up
  if ! write_result false "$_reason"; then
    log_line error drill_result_not_recorded error "$_reason" >&9 || true
  fi
  wait_out_second "$RAN_EPOCH"
  release_lock
  exit "$_code"
}

on_exit() {
  if [ "$DONE" != "1" ] && [ "$FAILING" != "1" ]; then
    fail unexpected_exit
  fi
}

time_or() {
  if [ "$2" = "124" ] || [ "$(now_epoch)" -ge "$DEADLINE" ]; then
    printf 'time_limit_exceeded'
  else
    printf '%s' "$1"
  fi
}

[ -d "$BACKUP_DIR" ] || mkdir -p "$BACKUP_DIR" 2>/dev/null || true
if ! take_lock drill; then
  # Another drill is at work and writes the result; this one changes nothing.
  log_line error drill_failed error drill_already_running >&2
  exit 1
fi

# The drill's time is read with the lock held, and the lock is kept until that second is over
# (see the end and `fail`), so two drills never share a time: each has its own history file and
# its own scratch database.
RAN_EPOCH=$(now_epoch)
RAN_AT=$(date -u -d "@$RAN_EPOCH" +"%Y-%m-%dT%H:%M:%SZ")
RAN_STEM=$(printf '%s' "$RAN_AT" | tr -d ':')
# restore_drill_<14 digits>_<pid>: lower-case letters, digits and underscores only, so the name
# needs no quoting anywhere, and `is_drill_scratch` knows it again.
SCRATCH_DB="restore_drill_$(printf '%s' "$RAN_STEM" | tr -d 'TZ-')_$$"

# The shell runs an EXIT trap only on a normal exit, so the signals are trapped by name.
trap on_exit EXIT
trap 'fail interrupted 130' INT
trap 'fail interrupted 143' TERM

use_password || fail missing_POSTGRES_PASSWORD
start_time_limit || fail invalid_BACKUP_TIMEOUT_SECONDS

# The working folder of a drill that was killed outright.
remove_dead_work_dirs c8-drill.work
WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/c8-drill.work.$$.XXXXXX") || fail work_dir_failed
TOOL_ERR="$WORK_DIR/tool.err"
TOOL_OUT="$WORK_DIR/tool.out"

# --- The newest backup, and a manifest that can be trusted ----------------------------------------

STEM=$(newest_stem)
[ -n "$STEM" ] || fail no_backup_manifest_found
MANIFEST="$BACKUP_DIR/$STEM.json"
BACKUP_TS=$(jq -r 'if type == "object" and (.takenAt | type == "string") then .takenAt else "" end' "$MANIFEST" 2>/dev/null || true)
manifest_valid "$STEM" || fail manifest_invalid
EXPECTED_SHA=$(jq -r '.sha256' "$MANIFEST")
EXPECTED_SCHEMA=$(jq -r '.schemaVersion' "$MANIFEST")
DUMP_PATH="$BACKUP_DIR/$STEM.dump"

# Scratch databases an earlier drill left when it was killed. Only one drill runs at a time, and
# only names the drill itself makes are dropped: a database an operator called `restore_drill_x`
# for a restore by hand is not the drill's.
rc=0
run_limited psql "$(conninfo postgres)" -X -q -At -v ON_ERROR_STOP=1 \
  -c "SELECT datname FROM pg_database WHERE datname LIKE 'restore\\_drill\\_%' ORDER BY datname;" >"$TOOL_OUT" 2>"$TOOL_ERR" || rc=$?
[ "$rc" = "0" ] || fail "$(time_or "$(classify_failure "$TOOL_ERR" database_unreachable)" "$rc")"
while IFS= read -r _stale; do
  is_drill_scratch "$_stale" || continue
  if dropdb --maintenance-db="$(conninfo postgres)" --if-exists --force "$_stale" >/dev/null 2>&1; then
    log_line info drill_stale_scratch_dropped database "$_stale"
  fi
done <"$TOOL_OUT"

# --- 1. Checksum ----------------------------------------------------------------------------------

[ -f "$DUMP_PATH" ] || fail dump_file_missing
ACTUAL_SHA=$({ sha256sum "$DUMP_PATH"; } 2>/dev/null | awk '{print $1}') || fail dump_file_unreadable
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] || fail checksum_mismatch
CHK_SUM=true

# --- 2. Restore into the scratch database -------------------------------------------------------

rc=0
run_limited createdb --maintenance-db="$(conninfo postgres)" "$SCRATCH_DB" >/dev/null 2>"$TOOL_ERR" || rc=$?
[ "$rc" = "0" ] || fail "$(time_or "$(classify_failure "$TOOL_ERR" createdb_failed)" "$rc")"

rc=0
run_limited pg_restore -d "$(conninfo "$SCRATCH_DB")" --no-owner --no-privileges --exit-on-error "$DUMP_PATH" >/dev/null 2>"$TOOL_ERR" || rc=$?
[ "$rc" = "0" ] || fail "$(time_or "$(classify_failure "$TOOL_ERR" pg_restore_failed)" "$rc")"

# --- 3. Schema version and row counts -----------------------------------------------------------

rc=0
printf '%s\n%s\n' "$SCHEMA_VERSION_SQL" "$ROW_COUNT_SQL" >"$WORK_DIR/verify.sql" || fail work_dir_failed
run_limited psql "$(conninfo "$SCRATCH_DB")" -X -q -At -v ON_ERROR_STOP=1 -f "$WORK_DIR/verify.sql" >"$TOOL_OUT" 2>"$TOOL_ERR" || rc=$?
[ "$rc" = "0" ] || fail "$(time_or "$(classify_failure "$TOOL_ERR" verification_query_failed)" "$rc")"

RESTORED_SCHEMA=$(first_marked 'SCHEMA:' "$TOOL_OUT")
[ "$RESTORED_SCHEMA" = "$EXPECTED_SCHEMA" ] || fail schema_version_mismatch
CHK_SCHEMA=true

ACTUAL_COUNTS=$(counts_from_output "$TOOL_OUT") || fail row_count_missing
if ! jq -e --argjson actual "$ACTUAL_COUNTS" '.rowCounts == $actual' "$MANIFEST" >/dev/null 2>&1; then
  DIFFERING=$(jq -r --argjson actual "$ACTUAL_COUNTS" '
    .rowCounts as $expected
    | [($expected | keys[]), ($actual | keys[])] | unique
    | map(select(. as $t | $expected[$t] != $actual[$t])) | join(", ")
  ' "$MANIFEST" 2>/dev/null || true)
  fail row_count_mismatch 1 tables "$DIFFERING"
fi
CHK_ROWS=true

# --- Passed ---------------------------------------------------------------------------------------

clean_up
WORK_DIR=""
if ! write_result true ""; then
  DONE=1
  trap - EXIT INT TERM
  log_line error drill_failed error drill_result_not_recorded ranAt "$RAN_AT" backup "$BACKUP_TS" >&2
  wait_out_second "$RAN_EPOCH"
  release_lock
  exit 1
fi
DONE=1
trap - EXIT INT TERM
wait_out_second "$RAN_EPOCH"
release_lock
log_line info drill_passed ranAt "$RAN_AT" backup "$BACKUP_TS"
