#!/bin/sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-postgres}"

if [ -z "${POSTGRES_PASSWORD:-}" ]; then
  echo '{"level":"error","msg":"drill_failed","error":"Missing required environment variable: POSTGRES_PASSWORD"}' >&2
  exit 1
fi
export PGPASSWORD="$POSTGRES_PASSWORD"

RAN_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
RAN_STEM=$(echo "$RAN_AT" | tr -d ':')
SCRATCH_DB="restore_drill_${RAN_STEM}"

write_result() {
  backup_ts="$1"
  ok_val="$2"
  chk_sum="$3"
  chk_schema="$4"
  chk_rows="$5"
  err_msg="$6"

  if [ -z "$err_msg" ]; then
    err_json="null"
  else
    err_json=$(jq -n --arg e "$err_msg" '$e')
  fi

  jq -n \
    --arg ranAt "$RAN_AT" \
    --arg backup "$backup_ts" \
    --argjson ok "$ok_val" \
    --argjson checksum "$chk_sum" \
    --argjson schemaVersion "$chk_schema" \
    --argjson rowCounts "$chk_rows" \
    --argjson error "$err_json" \
    '{
      ranAt: $ranAt,
      backup: $backup,
      ok: $ok,
      checks: {
        checksum: $checksum,
        schemaVersion: $schemaVersion,
        rowCounts: $rowCounts
      },
      error: $error
    }' > "${BACKUP_DIR}/drill-latest.json.tmp"

  cp "${BACKUP_DIR}/drill-latest.json.tmp" "${BACKUP_DIR}/drill-${RAN_STEM}.json"
  mv "${BACKUP_DIR}/drill-latest.json.tmp" "${BACKUP_DIR}/drill-latest.json"
}

cleanup() {
  dropdb -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" --if-exists --force "$SCRATCH_DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Pick the newest backup manifest.
LATEST_MANIFEST=""
for m in $(ls -1r "${BACKUP_DIR}"/*.json 2>/dev/null || true); do
  base=$(basename "$m")
  case "$base" in
    drill-*.json|backup-error.json) continue ;;
  esac
  LATEST_MANIFEST="$m"
  break
done

if [ -z "$LATEST_MANIFEST" ]; then
  write_result "" false false false false "no_backup_manifest_found"
  echo '{"level":"error","msg":"drill_failed","error":"no_backup_manifest_found"}' >&2
  exit 1
fi

TAKEN_AT=$(jq -r '.takenAt' "$LATEST_MANIFEST")
DUMP_FILE=$(jq -r '.file' "$LATEST_MANIFEST")
EXPECTED_SHA=$(jq -r '.sha256' "$LATEST_MANIFEST")
EXPECTED_SCHEMA=$(jq -r '.schemaVersion // ""' "$LATEST_MANIFEST")
DUMP_PATH="${BACKUP_DIR}/${DUMP_FILE}"

# 1. Checksum check
if [ ! -f "$DUMP_PATH" ]; then
  write_result "$TAKEN_AT" false false false false "dump_file_missing"
  exit 1
fi
ACTUAL_SHA=$(sha256sum "$DUMP_PATH" | awk '{print $1}')
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  write_result "$TAKEN_AT" false false false false "checksum_mismatch"
  exit 1
fi

# 2. Restore into scratch database
if ! createdb -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$SCRATCH_DB"; then
  write_result "$TAKEN_AT" false true false false "createdb_failed"
  exit 1
fi

if ! pg_restore -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$SCRATCH_DB" --no-owner --no-privileges "$DUMP_PATH"; then
  write_result "$TAKEN_AT" false true false false "pg_restore_failed"
  exit 1
fi

# 3. Verify schemaVersion
RESTORED_SCHEMA=$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$SCRATCH_DB" -X -At -c \
  "SELECT COALESCE((SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 1), '');" 2>/dev/null || echo "")

if [ "$RESTORED_SCHEMA" != "$EXPECTED_SCHEMA" ]; then
  write_result "$TAKEN_AT" false true false false "schema_version_mismatch"
  exit 1
fi

# 4. Verify per-table rowCounts
for tbl in $(jq -r '.rowCounts | keys[]' "$LATEST_MANIFEST"); do
  expected_cnt=$(jq -r --arg t "$tbl" '.rowCounts[$t]' "$LATEST_MANIFEST")
  actual_cnt=$(psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$SCRATCH_DB" -X -At -c \
    "SELECT count(*) FROM public.\"${tbl}\";" 2>/dev/null || echo "-1")
  if [ "$actual_cnt" != "$expected_cnt" ]; then
    write_result "$TAKEN_AT" false true true false "row_count_mismatch:${tbl}"
    exit 1
  fi
done

write_result "$TAKEN_AT" true true true true ""
echo "{\"level\":\"info\",\"msg\":\"drill_passed\",\"ranAt\":\"${RAN_AT}\",\"backup\":\"${TAKEN_AT}\"}"
