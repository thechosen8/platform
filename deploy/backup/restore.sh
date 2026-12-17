#!/bin/sh
# Restores one listed backup into a database and checks it against the manifest.
#
#   /backup/restore.sh <takenAt> <target-db> [--force]
#
# The target must hold nothing outside the system schemas unless --force is given (FR-029). The
# restore is one transaction: it is applied whole or not at all. `restore_completed` is printed
# only after the schema version and the row count of every table match the manifest.
# Like a backup and a drill, one restore runs at a time on a volume (a lock), and the whole run
# is bounded by BACKUP_TIMEOUT_SECONDS; a restore the limit ends is rolled back.
set -eu
set -o pipefail

. "$(dirname "$0")/lib.sh"

# The script's own stderr, kept on fd 9 for the failure line (a signal can arrive while a tool
# runs with its stderr sent to a private file).
exec 9>&2

WORK_DIR=""

fail() {
  # $1: reason, then optional KEY VALUE pairs for the failure line
  trap - EXIT
  trap '' INT TERM
  _reason="$1"
  shift 1
  log_line error restore_failed error "$_reason" "$@" >&9 || printf '{"level":"error","msg":"restore_failed"}\n' >&9
  stop_children
  [ -z "$WORK_DIR" ] || rm -rf "$WORK_DIR" 2>/dev/null || true
  release_lock
  exit "${EXIT_CODE:-1}"
}

time_or() {
  if [ "$2" = "124" ] || [ "$(now_epoch)" -ge "$DEADLINE" ]; then
    printf 'time_limit_exceeded'
  else
    printf '%s' "$1"
  fi
}

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "Usage: /backup/restore.sh <takenAt> <target-db> [--force]" >&2
  exit 1
fi

TAKEN_AT="$1"
TARGET_DB="$2"
FORCE="false"
if [ "${3:-}" = "--force" ]; then
  FORCE="true"
elif [ "$#" -eq 3 ]; then
  fail unknown_option
fi

use_password || fail missing_POSTGRES_PASSWORD
start_time_limit || fail invalid_BACKUP_TIMEOUT_SECONDS
take_lock restore || fail restore_already_running
trap 'EXIT_CODE=130; fail interrupted' INT
trap 'EXIT_CODE=143; fail interrupted' TERM

STEM=$(printf '%s' "$TAKEN_AT" | tr -d ':')
is_stem "$STEM" || fail invalid_takenAt
MANIFEST="$BACKUP_DIR/$STEM.json"
[ -f "$MANIFEST" ] || fail manifest_not_found takenAt "$TAKEN_AT"
# A manifest that is not JSON, or has no row counts to check against, restores nothing.
manifest_valid "$STEM" || fail manifest_invalid takenAt "$TAKEN_AT"

EXPECTED_SHA=$(jq -r '.sha256' "$MANIFEST")
EXPECTED_SCHEMA=$(jq -r '.schemaVersion' "$MANIFEST")
DUMP_PATH="$BACKUP_DIR/$STEM.dump"
[ -f "$DUMP_PATH" ] || fail dump_file_missing takenAt "$TAKEN_AT"
ACTUAL_SHA=$({ sha256sum "$DUMP_PATH"; } 2>/dev/null | awk '{print $1}') || fail dump_file_unreadable
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] || fail checksum_mismatch takenAt "$TAKEN_AT"

remove_dead_work_dirs c8-restore.work
WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/c8-restore.work.$$.XXXXXX") || fail work_dir_failed
TOOL_ERR="$WORK_DIR/tool.err"
TOOL_OUT="$WORK_DIR/tool.out"
trap 'fail unexpected_exit' EXIT

# Anything at all outside the system schemas makes the target non-empty: tables, views,
# sequences and indexes of every schema (not only `public`), and also functions, types and
# further schemas, which hold no rows but would be restored over.
NOT_SYSTEM="n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'"
rc=0
run_limited psql "$(conninfo "$TARGET_DB")" -X -q -At -v ON_ERROR_STOP=1 -c \
  "SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE $NOT_SYSTEM)
        + (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE $NOT_SYSTEM)
        + (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE $NOT_SYSTEM AND t.typrelid = 0 AND t.typcategory <> 'A')
        + (SELECT count(*) FROM pg_namespace n WHERE $NOT_SYSTEM AND n.nspname <> 'public');" \
  >"$TOOL_OUT" 2>"$TOOL_ERR" || rc=$?
[ "$rc" = "0" ] || fail "$(time_or "$(classify_failure "$TOOL_ERR" target_unreachable)" "$rc")" targetDb "$TARGET_DB"
OBJECTS=$(awk 'NR == 1 { print }' "$TOOL_OUT")
is_whole_number "$OBJECTS" || fail target_unreachable targetDb "$TARGET_DB"

if [ "$OBJECTS" -gt 0 ] && [ "$FORCE" != "true" ]; then
  fail target_not_empty targetDb "$TARGET_DB" objects "$OBJECTS" hint "pass --force to restore over it"
fi

rc=0
if [ "$FORCE" = "true" ]; then
  run_limited pg_restore -d "$(conninfo "$TARGET_DB")" --single-transaction --clean --if-exists --no-owner --no-privileges "$DUMP_PATH" \
    >/dev/null 2>"$TOOL_ERR" || rc=$?
else
  run_limited pg_restore -d "$(conninfo "$TARGET_DB")" --single-transaction --no-owner --no-privileges "$DUMP_PATH" \
    >/dev/null 2>"$TOOL_ERR" || rc=$?
fi
[ "$rc" = "0" ] || fail "$(time_or "$(classify_failure "$TOOL_ERR" pg_restore_failed)" "$rc")" targetDb "$TARGET_DB"

# The restored schema version and the row count of every table, against the manifest.
printf '%s\n%s\n' "$SCHEMA_VERSION_SQL" "$ROW_COUNT_SQL" >"$WORK_DIR/verify.sql" || fail work_dir_failed
rc=0
run_limited psql "$(conninfo "$TARGET_DB")" -X -q -At -v ON_ERROR_STOP=1 -f "$WORK_DIR/verify.sql" >"$TOOL_OUT" 2>"$TOOL_ERR" || rc=$?
[ "$rc" = "0" ] || fail "$(time_or "$(classify_failure "$TOOL_ERR" verification_query_failed)" "$rc")" targetDb "$TARGET_DB"

RESTORED_SCHEMA=$(first_marked 'SCHEMA:' "$TOOL_OUT")
[ "$RESTORED_SCHEMA" = "$EXPECTED_SCHEMA" ] || fail schema_version_mismatch targetDb "$TARGET_DB"

ACTUAL_COUNTS=$(counts_from_output "$TOOL_OUT") || fail row_count_missing targetDb "$TARGET_DB"
# With --force the target may keep tables the backup does not know; they are not the backup's to
# count. Without it the target was empty, so the two sets of tables must be the same.
if [ "$FORCE" = "true" ]; then
  COMPARE='.rowCounts as $expected | ($actual | with_entries(select(.key as $t | $expected | has($t)))) == $expected'
else
  COMPARE='.rowCounts == $actual'
fi
if ! jq -e --argjson actual "$ACTUAL_COUNTS" "$COMPARE" "$MANIFEST" >/dev/null 2>&1; then
  DIFFERING=$(jq -r --argjson actual "$ACTUAL_COUNTS" '
    .rowCounts as $expected
    | [($expected | keys[]), ($actual | keys[])] | unique
    | map(select(. as $t | $expected[$t] != $actual[$t])) | join(", ")
  ' "$MANIFEST" 2>/dev/null || true)
  fail row_count_mismatch targetDb "$TARGET_DB" tables "$DIFFERING"
fi

TABLES=$(jq '.rowCounts | length' "$MANIFEST")
trap - EXIT INT TERM
rm -rf "$WORK_DIR" 2>/dev/null || true
release_lock
log_line info restore_completed takenAt "$TAKEN_AT" targetDb "$TARGET_DB" schemaVersion "$RESTORED_SCHEMA" tables "$TABLES"
