#!/bin/sh
# Takes one backup: a custom-format dump and its manifest, from one repeatable-read snapshot.
#
# Order of work, and why:
#   1. the dump and the manifest (with `offsite: null`) are written under hidden names, checked,
#      and moved into place: from here the backup is complete and listed;
#   2. retention is applied (only now, after a new backup exists);
#   3. the off-server copy is made, and the manifest is rewritten with its outcome.
# A failure at any step ends with a `backup_failed` line on stderr, an error record in
# `backup-error.json` and a non-zero exit; a failed off-server copy keeps the local backup.
# Nothing waits without a limit: connections time out, a silent server is noticed through TCP
# keepalives, and BACKUP_TIMEOUT_SECONDS (default 7200) bounds the whole run.
set -eu
set -o pipefail

. "$(dirname "$0")/lib.sh"

# The script's own stderr, kept on fd 9: a signal can arrive while a tool runs with its stderr
# sent to a private file, and the failure line must still reach the log.
exec 9>&2

DONE=0
FAILING=0
SNAP_PID=""
SNAP_FD_OPEN=0
WORK_DIR=""
STAGE_DIR=""
TMP_DUMP=""
TMP_MANIFEST=""

remove_temp_files() {
  if [ "$SNAP_FD_OPEN" = "1" ]; then
    exec 3>&-
    SNAP_FD_OPEN=0
  fi
  if [ -n "$SNAP_PID" ]; then
    kill "$SNAP_PID" 2>/dev/null || true
    wait "$SNAP_PID" 2>/dev/null || true
    SNAP_PID=""
  fi
  stop_children
  [ -z "$WORK_DIR" ] || rm -rf "$WORK_DIR" 2>/dev/null || true
  [ -z "$STAGE_DIR" ] || rm -rf "$STAGE_DIR" 2>/dev/null || true
  [ -z "$TMP_DUMP" ] || rm -f "$TMP_DUMP" 2>/dev/null || true
  [ -z "$TMP_MANIFEST" ] || rm -f "$TMP_MANIFEST" 2>/dev/null || true
}

record_error() {
  _at=$(now_iso)
  _body=$(jq -cn --arg at "$_at" --arg error "$1" '{at: $at, error: $error}') || return 1
  # The braces keep the shell's own "can't create" message, which names the path, out of the log.
  if { printf '%s\n' "$_body" >"$BACKUP_DIR/.backup-error.json.tmp"; } 2>/dev/null \
    && mv "$BACKUP_DIR/.backup-error.json.tmp" "$BACKUP_DIR/backup-error.json" 2>/dev/null; then
    return 0
  fi
  rm -f "$BACKUP_DIR/.backup-error.json.tmp" 2>/dev/null || true
  # No room for a second file: overwrite the record in place. On a volume with no room at all
  # this leaves an empty record, which the health endpoint also reads as failing.
  { printf '%s\n' "$_body" >"$BACKUP_DIR/backup-error.json"; } 2>/dev/null
}

# fail REASON [EXIT_CODE]: the failure line first (it needs no disk), then the temporary files
# go (which frees what a partial dump took), then the error record.
fail() {
  FAILING=1
  trap - EXIT
  trap '' INT TERM
  log_line error backup_failed error "$1" >&9 || printf '{"level":"error","msg":"backup_failed"}\n' >&9
  remove_temp_files
  if ! record_error "$1"; then
    log_line error backup_error_not_recorded error "$1" >&9 || true
  fi
  release_lock
  exit "${2:-1}"
}

on_exit() {
  if [ "$DONE" != "1" ] && [ "$FAILING" != "1" ]; then
    fail unexpected_exit
  fi
}

trap on_exit EXIT
trap 'fail interrupted 130' INT
trap 'fail interrupted 143' TERM
# A write to a snapshot session that has died must fail, not kill this script silently.
trap '' PIPE

use_password || fail missing_POSTGRES_PASSWORD
start_time_limit || fail invalid_BACKUP_TIMEOUT_SECONDS

[ -d "$BACKUP_DIR" ] || mkdir -p "$BACKUP_DIR" 2>/dev/null || fail backup_dir_missing

if ! take_lock backup; then
  # A refusal is not a failed backup: the run that holds the lock reports its own outcome, so
  # nothing is recorded here.
  FAILING=1
  trap - EXIT INT TERM
  log_line error backup_failed error backup_already_running >&9 || true
  exit 1
fi

# What an earlier run that was killed left behind. Only one backup runs at a time on this volume,
# from whichever container (the lock), so every hidden backup file here is stale.
remove_dead_work_dirs c8-backup.work
if [ -d "$BACKUP_DIR" ]; then
  rm -rf "$BACKUP_DIR"/.snap.* "$BACKUP_DIR"/.offsite.* 2>/dev/null || true
  rm -f "$BACKUP_DIR"/.$STEM_GLOB.dump.tmp "$BACKUP_DIR"/.$STEM_GLOB.json.tmp \
    "$BACKUP_DIR"/.$STEM_GLOB.dump.age "$BACKUP_DIR"/.backup-error.json.tmp 2>/dev/null || true
fi

WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/c8-backup.work.$$.XXXXXX") || fail work_dir_failed
SNAP_FIFO="$WORK_DIR/in"
SNAP_OUT="$WORK_DIR/out"
SNAP_ERR="$WORK_DIR/snapshot.err"
TOOL_ERR="$WORK_DIR/tool.err"
: >"$SNAP_OUT"
: >"$SNAP_ERR"

# time_or REASON STATUS: the reason of a failed step, or the time limit when that ended it.
time_or() {
  if [ "$2" = "124" ] || [ "$(now_epoch)" -ge "$DEADLINE" ]; then
    printf 'time_limit_exceeded'
  else
    printf '%s' "$1"
  fi
}

# wait_marker PATTERN: waits until the snapshot session has printed the line. Its only limits
# are the session's own end and the backup's overall time limit.
wait_marker() {
  while :; do
    if grep -q "$1" "$SNAP_OUT" 2>/dev/null; then
      return 0
    fi
    if ! kill -0 "$SNAP_PID" 2>/dev/null; then
      # The session ended; one last look at what it wrote before it did.
      grep -q "$1" "$SNAP_OUT" 2>/dev/null && return 0
      return 1
    fi
    if [ "$(now_epoch)" -ge "$DEADLINE" ]; then
      return 124
    fi
    pause 0.2
  done
}

snapshot_failed() {
  # $1: status of wait_marker, $2: the step's own reason
  if [ "$1" = "124" ]; then
    fail time_limit_exceeded
  fi
  fail "$(classify_failure "$SNAP_ERR" "$2")"
}

# --- 1. One repeatable-read transaction: the snapshot, the schema version, the row counts ------

mkfifo "$SNAP_FIFO" || fail work_dir_failed
psql "$(conninfo "$PGDATABASE")" -X -q -At -v ON_ERROR_STOP=1 <"$SNAP_FIFO" >"$SNAP_OUT" 2>"$SNAP_ERR" &
SNAP_PID=$!
exec 3>"$SNAP_FIFO"
SNAP_FD_OPEN=1

send() {
  printf '%s\n' "$1" >&3 2>/dev/null || return 1
}

send "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SELECT 'TAKEN:' || to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"');
SELECT 'SNAP:' || pg_export_snapshot();
SELECT 'READY:';" || snapshot_failed 1 snapshot_failed
rc=0
wait_marker '^READY:' || rc=$?
[ "$rc" = "0" ] || snapshot_failed "$rc" snapshot_failed

TAKEN_AT=$(first_marked 'TAKEN:' "$SNAP_OUT")
SNAPSHOT_ID=$(first_marked 'SNAP:' "$SNAP_OUT")
STEM=$(printf '%s' "$TAKEN_AT" | tr -d ':')
if ! is_stem "$STEM" || [ -z "$SNAPSHOT_ID" ]; then
  fail snapshot_failed
fi

DUMP_FILE="$STEM.dump"
MANIFEST_FILE="$STEM.json"
if [ -e "$BACKUP_DIR/$DUMP_FILE" ] || [ -e "$BACKUP_DIR/$MANIFEST_FILE" ]; then
  # Never overwrite a backup: two transactions started in the same second.
  fail backup_exists_for_timestamp
fi
TMP_DUMP="$BACKUP_DIR/.$DUMP_FILE.tmp"
TMP_MANIFEST="$BACKUP_DIR/.$MANIFEST_FILE.tmp"

send "$SCHEMA_VERSION_SQL
SELECT 'SCHEMA_READ:';" || snapshot_failed 1 schema_version_failed
rc=0
wait_marker '^SCHEMA_READ:' || rc=$?
[ "$rc" = "0" ] || snapshot_failed "$rc" schema_version_failed
SCHEMA_VERSION=$(first_marked 'SCHEMA:' "$SNAP_OUT")

# Every table of the public schema is counted in the same transaction. A count that has to wait
# (a locked table) is waited for; a count that does not arrive fails the backup.
send "$ROW_COUNT_SQL
SELECT 'COUNTED:';" || snapshot_failed 1 row_count_failed
rc=0
wait_marker '^COUNTED:' || rc=$?
[ "$rc" = "0" ] || snapshot_failed "$rc" row_count_failed
ROW_COUNTS_JSON=$(counts_from_output "$SNAP_OUT") || fail row_count_missing

# --- 2. The dump, from the same snapshot --------------------------------------------------------

rc=0
run_limited pg_dump -d "$(conninfo "$PGDATABASE")" -Fc --snapshot="$SNAPSHOT_ID" -f "$TMP_DUMP" 2>"$TOOL_ERR" || rc=$?
if [ "$rc" != "0" ]; then
  fail "$(time_or "$(classify_failure "$TOOL_ERR" pg_dump_failed)" "$rc")"
fi

send "COMMIT;" || true
exec 3>&-
SNAP_FD_OPEN=0
wait "$SNAP_PID" 2>/dev/null || true
SNAP_PID=""

SIZE_BYTES=$({ wc -c <"$TMP_DUMP"; } 2>/dev/null | tr -d ' ') || fail dump_unreadable
if ! is_whole_number "$SIZE_BYTES" || [ "$SIZE_BYTES" -le 0 ]; then
  fail empty_dump_file
fi
# The dump's header and table of contents must read back. This catches a file that is not a
# dump or whose start is damaged; it does not notice a dump cut off in its data. That the data
# is whole rests on pg_dump's exit status above, and is proven by the restore drill.
rc=0
run_limited pg_restore --list "$TMP_DUMP" >/dev/null 2>"$TOOL_ERR" || rc=$?
[ "$rc" = "0" ] || fail "$(time_or dump_unreadable "$rc")"
SHA256=$({ sha256sum "$TMP_DUMP"; } 2>/dev/null | awk '{print $1}') || fail checksum_failed
case "$SHA256" in
  *[!0-9a-f]* | '') fail checksum_failed ;;
esac

# A backup taken on a Sunday (UTC) is the weekly generation, whoever started it.
GENERATION=$(generation_for "${STEM%%T*}")

# write_manifest OFFSITE_JSON: the manifest under its hidden name, then moved into place.
write_manifest() {
  {
    jq -n \
      --arg takenAt "$TAKEN_AT" \
      --arg file "$DUMP_FILE" \
      --argjson sizeBytes "$SIZE_BYTES" \
      --arg sha256 "$SHA256" \
      --arg schemaVersion "$SCHEMA_VERSION" \
      --argjson rowCounts "$ROW_COUNTS_JSON" \
      --arg generation "$GENERATION" \
      --argjson offsite "$1" \
      '{
        takenAt: $takenAt,
        file: $file,
        sizeBytes: $sizeBytes,
        sha256: $sha256,
        schemaVersion: $schemaVersion,
        rowCounts: $rowCounts,
        generation: $generation,
        offsite: $offsite
      }' >"$TMP_MANIFEST"
  } 2>/dev/null || return 1
  jq -e '.takenAt and .sha256' "$TMP_MANIFEST" >/dev/null 2>&1 || return 1
  mv "$TMP_MANIFEST" "$BACKUP_DIR/$MANIFEST_FILE" 2>/dev/null || return 1
}

# The dump takes its real name first and the manifest after it, so a manifest in place always
# has its dump; a dump whose manifest could not be written is taken away again.
mv "$TMP_DUMP" "$BACKUP_DIR/$DUMP_FILE" 2>/dev/null || fail backup_not_written
TMP_DUMP=""
if ! write_manifest null; then
  rm -f "$BACKUP_DIR/$DUMP_FILE" 2>/dev/null || true
  fail manifest_not_written
fi
TMP_MANIFEST=""

# --- 3. Retention, only now that the new backup is in place -----------------------------------

remove_backup() {
  # $1: stem, $2: the message of the log line
  rm -f "$BACKUP_DIR/$1.json" "$BACKUP_DIR/$1.dump" 2>/dev/null || true
  log_line info "$2" backup "$1" || true
}

prune() {
  # One generation per day: the newest whole backup of each day counts. Kept are the newest 7
  # days that have a daily (Monday to Saturday) and the newest 4 that have a weekly (Sundays).
  # The rest of the whole backups go. A manifest whose dump is missing is no backup: it holds
  # no place here and goes with the unreadable files below.
  _listing=""
  for _stem in $(manifest_stems); do
    if whole_backup "$_stem"; then
      _gen=$(jq -r '.generation' "$BACKUP_DIR/$_stem.json" 2>/dev/null || true)
      _listing="${_listing}${_stem} ${_gen}
"
    fi
  done
  _remove=$(printf '%s' "$_listing" | jq -Rrs --argjson daily "$KEEP_DAILY" --argjson weekly "$KEEP_WEEKLY" '
    [split("\n")[] | select(length > 0) | split(" ") | {stem: .[0], gen: .[1], day: .[0][0:10]}] as $all
    | def kept(g; n): [$all[] | select(.gen == g)] | group_by(.day) | map(max_by(.stem)) | sort_by(.stem) | reverse | .[0:n] | map(.stem);
      (kept("daily"; $daily) + kept("weekly"; $weekly)) as $keep
    | $all[] | select(.stem as $s | $keep | index($s) | not) | .stem
  ') || return 1
  for _stem in $_remove; do
    is_stem "$_stem" || continue
    [ "$_stem" != "$STEM" ] || continue
    remove_backup "$_stem" backup_pruned
  done

  # Files that belong to no readable backup, once they are older than the retention window: a
  # manifest that cannot be read, and a dump without a readable manifest.
  find "$BACKUP_DIR" -maxdepth 1 -type f -mtime "+$RETENTION_WINDOW_DAYS" \
    \( -name "$STEM_GLOB.json" -o -name "$STEM_GLOB.dump" \) 2>/dev/null | while IFS= read -r _path; do
    _name="${_path##*/}"
    _stem="${_name%.*}"
    is_stem "$_stem" || continue
    if whole_backup "$_stem"; then
      continue
    fi
    rm -f "$_path" 2>/dev/null || true
    log_line info backup_pruned_unreadable file "$_name" || true
  done
}

prune || log_line warn backup_prune_failed >&2 || true

# --- 4. The off-server copy ---------------------------------------------------------------------

# The copy command is called once per file as `sh -c "$BACKUP_OFFSITE_CMD" backup-offsite <path>`:
# the encrypted file's path is "$1", and its name is the backup's own (<stem>.dump.age, then
# <stem>.json.age). What the command prints is discarded; its exit status decides.
OFFSITE_TARGET="${BACKUP_OFFSITE_TARGET:-offsite}"

offsite_failed() {
  # The local backup stays; its manifest and the error record say that the copy failed.
  log_line error backup_failed error "$1" backup "$TAKEN_AT" >&9 || true
  FAILING=1
  trap - EXIT
  trap '' INT TERM
  TMP_MANIFEST="$BACKUP_DIR/.$MANIFEST_FILE.tmp"
  _label="$OFFSITE_TARGET"
  case "$_label" in
    '' | *[!A-Za-z0-9._-]*) _label="offsite" ;;
  esac
  _off=$(jq -cn --arg target "$_label" --arg error "$1" '{target: $target, copiedAt: null, error: $error}') || _off=null
  write_manifest "$_off" || log_line error backup_manifest_not_updated backup "$TAKEN_AT" >&9 || true
  remove_temp_files
  record_error "$1" || log_line error backup_error_not_recorded error "$1" >&9 || true
  release_lock
  exit "${2:-1}"
}

OFFSITE_STATE="none"
if [ -n "${BACKUP_OFFSITE_CMD:-}" ]; then
  trap 'offsite_failed interrupted 130' INT
  trap 'offsite_failed interrupted 143' TERM
  trap 'offsite_failed unexpected_exit' EXIT

  case "$OFFSITE_TARGET" in
    '' | *[!A-Za-z0-9._-]*) offsite_failed invalid_BACKUP_OFFSITE_TARGET ;;
  esac
  if [ "${#OFFSITE_TARGET}" -gt 64 ]; then
    offsite_failed invalid_BACKUP_OFFSITE_TARGET
  fi
  if [ -z "${BACKUP_ENCRYPTION_RECIPIENT:-}" ]; then
    offsite_failed missing_BACKUP_ENCRYPTION_RECIPIENT
  fi

  STAGE_DIR=$(mktemp -d "$BACKUP_DIR/.offsite.XXXXXX" 2>/dev/null) || offsite_failed offsite_staging_failed
  for _name in "$DUMP_FILE" "$MANIFEST_FILE"; do
    # age's own messages can repeat the recipient, so they are not shown.
    rc=0
    run_limited age -r "$BACKUP_ENCRYPTION_RECIPIENT" -o "$STAGE_DIR/$_name.age" "$BACKUP_DIR/$_name" >/dev/null 2>&1 || rc=$?
    [ "$rc" = "0" ] || offsite_failed "$(time_or offsite_encryption_failed "$rc")"
  done
  for _name in "$DUMP_FILE" "$MANIFEST_FILE"; do
    rc=0
    run_limited sh -c "$BACKUP_OFFSITE_CMD" backup-offsite "$STAGE_DIR/$_name.age" >/dev/null 2>&1 || rc=$?
    [ "$rc" = "0" ] || offsite_failed "$(time_or offsite_copy_failed "$rc")"
  done
  rm -rf "$STAGE_DIR" 2>/dev/null || true
  STAGE_DIR=""

  COPIED_AT=$(now_iso)
  TMP_MANIFEST="$BACKUP_DIR/.$MANIFEST_FILE.tmp"
  _off=$(jq -cn --arg target "$OFFSITE_TARGET" --arg copiedAt "$COPIED_AT" '{target: $target, copiedAt: $copiedAt}') \
    || offsite_failed manifest_not_written
  write_manifest "$_off" || offsite_failed manifest_not_written
  TMP_MANIFEST=""
  OFFSITE_STATE="copied"
fi

# --- Done ---------------------------------------------------------------------------------------

rm -f "$BACKUP_DIR/backup-error.json" 2>/dev/null || true

# The next backup's transaction must start in a later second, or its files would have this name.
TAKEN_EPOCH=$(date -u -d "$(printf '%s' "$TAKEN_AT" | sed 's/T/ /; s/Z$//')" +%s 2>/dev/null || now_epoch)
wait_out_second "$TAKEN_EPOCH"

DONE=1
trap - EXIT INT TERM
remove_temp_files
release_lock
log_line info backup_completed takenAt "$TAKEN_AT" file "$DUMP_FILE" sizeBytes "$SIZE_BYTES" generation "$GENERATION" offsite "$OFFSITE_STATE"
