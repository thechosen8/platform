#!/bin/sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"

printf "%-22s %-8s %-12s %-10s %s\n" "TAKEN_AT" "GEN" "SIZE_BYTES" "CHECKSUM" "OFFSITE"
for m in $(ls -1r "${BACKUP_DIR}"/*.json 2>/dev/null || true); do
  base=$(basename "$m")
  case "$base" in
    drill-*.json|backup-error.json) continue ;;
  esac

  taken_at=$(jq -r '.takenAt // ""' "$m")
  gen=$(jq -r '.generation // ""' "$m")
  size=$(jq -r '.sizeBytes // 0' "$m")
  expected_sha=$(jq -r '.sha256 // ""' "$m")
  dump_file=$(jq -r '.file // ""' "$m")
  offsite=$(jq -r 'if .offsite == null then "none" else (.offsite.copiedAt // "yes") end' "$m")

  dump_path="${BACKUP_DIR}/${dump_file}"
  if [ ! -f "$dump_path" ]; then
    status="MISSING"
  else
    actual_sha=$(sha256sum "$dump_path" | awk '{print $1}')
    if [ "$actual_sha" = "$expected_sha" ]; then
      status="OK"
    else
      status="MISMATCH"
    fi
  fi

  printf "%-22s %-8s %-12s %-10s %s\n" "$taken_at" "$gen" "$size" "$status" "$offsite"
done
