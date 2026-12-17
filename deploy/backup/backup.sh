#!/bin/sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-postgres}"
PGDATABASE="${PGDATABASE:-chosen8}"

if [ -z "${POSTGRES_PASSWORD:-}" ]; then
  echo '{"level":"error","msg":"backup_failed","error":"Missing required environment variable: POSTGRES_PASSWORD"}' >&2
  exit 1
fi
export PGPASSWORD="$POSTGRES_PASSWORD"

mkdir -p "$BACKUP_DIR"

record_error() {
  reason="$1"
  now_iso=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
  jq -n --arg at "$now_iso" --arg error "$reason" '{at: $at, error: $error}' > "${BACKUP_DIR}/backup-error.json.tmp"
  mv "${BACKUP_DIR}/backup-error.json.tmp" "${BACKUP_DIR}/backup-error.json"
  echo "{\"level\":\"error\",\"msg\":\"backup_failed\",\"error\":\"${reason}\"}" >&2
}

TAKEN_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
STEM=$(echo "$TAKEN_AT" | tr -d ':')
DUMP_FILE="${STEM}.dump"
MANIFEST_FILE="${STEM}.json"
TMP_DUMP="${BACKUP_DIR}/.${DUMP_FILE}.tmp"
TMP_MANIFEST="${BACKUP_DIR}/.${MANIFEST_FILE}.tmp"
TMP_DIR=$(mktemp -d "${BACKUP_DIR}/.snap.XXXXXX")
SNAP_FIFO="${TMP_DIR}/in"
SNAP_OUT="${TMP_DIR}/out"
SNAP_PID=""

cleanup() {
  if [ -n "$SNAP_PID" ]; then
    echo "COMMIT;" > "$SNAP_FIFO" 2>/dev/null || true
    wait "$SNAP_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP_DIR" "$TMP_DUMP" "$TMP_MANIFEST" "${BACKUP_DIR}/.${DUMP_FILE}.age" 2>/dev/null || true
}
trap cleanup EXIT

# Hold a single REPEATABLE READ transaction open, export its snapshot, collect
# schemaVersion and per-table row counts from that exact snapshot, and run pg_dump
# against the same exported snapshot so dump and manifest are 100% consistent.
mkfifo "$SNAP_FIFO"
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -X -v ON_ERROR_STOP=1 -At < "$SNAP_FIFO" > "$SNAP_OUT" &
SNAP_PID=$!

exec 3>"$SNAP_FIFO"
cat >&3 <<'SQL'
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SELECT 'SNAP:' || pg_export_snapshot();
SELECT 'SCHEMA:' || COALESCE((
  SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 1
), '');
SELECT 'TABLES:' || COALESCE((
  SELECT string_agg(tablename, ',' ORDER BY tablename)
  FROM pg_tables
  WHERE schemaname = 'public'
), '');
SQL

# Wait for the three lines from the snapshot transaction.
i=0
while [ "$i" -lt 100 ]; do
  if [ -f "$SNAP_OUT" ] && grep -q '^TABLES:' "$SNAP_OUT"; then
    break
  fi
  i=$((i + 1))
  sleep 0.1
done

if ! grep -q '^SNAP:' "$SNAP_OUT"; then
  record_error "failed_to_export_snapshot"
  exit 1
fi

SNAPSHOT_ID=$(grep '^SNAP:' "$SNAP_OUT" | head -n 1 | sed 's/^SNAP://')
SCHEMA_VERSION=$(grep '^SCHEMA:' "$SNAP_OUT" | head -n 1 | sed 's/^SCHEMA://')
TABLES_CSV=$(grep '^TABLES:' "$SNAP_OUT" | head -n 1 | sed 's/^TABLES://')

# Count rows of every public table inside the same repeatable-read transaction.
ROW_COUNTS_JSON="{}"
if [ -n "$TABLES_CSV" ]; then
  OLD_IFS="$IFS"
  IFS=','
  for tbl in $TABLES_CSV; do
    IFS="$OLD_IFS"
    printf 'SELECT '\''ROW:%s:'\'' || count(*) FROM public."%s";\n' "$tbl" "$tbl" >&3
    j=0
    while [ "$j" -lt 100 ]; do
      if grep -q "^ROW:${tbl}:" "$SNAP_OUT"; then
        break
      fi
      j=$((j + 1))
      sleep 0.05
    done
    cnt=$(grep "^ROW:${tbl}:" "$SNAP_OUT" | head -n 1 | sed "s/^ROW:${tbl}://")
    ROW_COUNTS_JSON=$(echo "$ROW_COUNTS_JSON" | jq --arg t "$tbl" --argjson c "${cnt:-0}" '. + {($t): $c}')
    IFS=','
  done
  IFS="$OLD_IFS"
fi

# Run pg_dump using the exact same snapshot.
if ! pg_dump -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -Fc --snapshot="$SNAPSHOT_ID" -f "$TMP_DUMP"; then
  record_error "pg_dump_failed"
  exit 1
fi

echo "COMMIT;" >&3
exec 3>&-
wait "$SNAP_PID" || true
SNAP_PID=""

SIZE_BYTES=$(wc -c < "$TMP_DUMP" | tr -d ' ')
if [ "${SIZE_BYTES:-0}" -le 0 ]; then
  record_error "empty_dump_file"
  exit 1
fi

SHA256=$(sha256sum "$TMP_DUMP" | awk '{print $1}')
DOW=$(date -u +%u)
if [ "$DOW" = "7" ]; then
  GENERATION="weekly"
else
  GENERATION="daily"
fi

OFFSITE_JSON="null"
if [ -n "${BACKUP_OFFSITE_CMD:-}" ]; then
  if [ -z "${BACKUP_ENCRYPTION_RECIPIENT:-}" ]; then
    record_error "missing_BACKUP_ENCRYPTION_RECIPIENT"
    exit 1
  fi
  ENC_FILE="${BACKUP_DIR}/.${DUMP_FILE}.age"
  if ! age -r "$BACKUP_ENCRYPTION_RECIPIENT" -o "$ENC_FILE" "$TMP_DUMP"; then
    record_error "offsite_encryption_failed"
    exit 1
  fi
  if ! sh -c "$BACKUP_OFFSITE_CMD" -- "$ENC_FILE"; then
    record_error "offsite_copy_failed"
    exit 1
  fi
  rm -f "$ENC_FILE"
  COPIED_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
  OFFSITE_JSON=$(jq -n --arg target "configured" --arg copiedAt "$COPIED_AT" '{target: $target, copiedAt: $copiedAt}')
fi

jq -n \
  --arg takenAt "$TAKEN_AT" \
  --arg file "$DUMP_FILE" \
  --argjson sizeBytes "$SIZE_BYTES" \
  --arg sha256 "$SHA256" \
  --arg schemaVersion "$SCHEMA_VERSION" \
  --argjson rowCounts "$ROW_COUNTS_JSON" \
  --arg generation "$GENERATION" \
  --argjson offsite "$OFFSITE_JSON" \
  '{
    takenAt: $takenAt,
    file: $file,
    sizeBytes: $sizeBytes,
    sha256: $sha256,
    schemaVersion: $schemaVersion,
    rowCounts: $rowCounts,
    generation: $generation,
    offsite: $offsite
  }' > "$TMP_MANIFEST"

mv "$TMP_DUMP" "${BACKUP_DIR}/${DUMP_FILE}"
mv "$TMP_MANIFEST" "${BACKUP_DIR}/${MANIFEST_FILE}"
rm -f "${BACKUP_DIR}/backup-error.json"

# Prune retention ONLY after the new backup has been written and verified:
# keep newest 7 daily and newest 4 weekly.
prune_generation() {
  gen="$1"
  keep="$2"
  count=0
  for m in $(ls -1r "${BACKUP_DIR}"/*.json 2>/dev/null || true); do
    base=$(basename "$m")
    case "$base" in
      drill-*.json|backup-error.json) continue ;;
    esac
    m_gen=$(jq -r '.generation // ""' "$m" 2>/dev/null || echo "")
    if [ "$m_gen" = "$gen" ]; then
      count=$((count + 1))
      if [ "$count" -gt "$keep" ]; then
        dump_name=$(jq -r '.file // ""' "$m" 2>/dev/null || echo "")
        rm -f "$m"
        if [ -n "$dump_name" ]; then
          rm -f "${BACKUP_DIR}/${dump_name}"
        fi
      fi
    fi
  done
}

prune_generation daily 7
prune_generation weekly 4

echo "{\"level\":\"info\",\"msg\":\"backup_completed\",\"takenAt\":\"${TAKEN_AT}\",\"file\":\"${DUMP_FILE}\",\"sizeBytes\":${SIZE_BYTES},\"generation\":\"${GENERATION}\"}"
