#!/bin/sh
# Lists the backups, newest first: date, generation, size, whether the checksum verifies, and
# the off-server copy. A manifest that cannot be read gets its own line (UNREADABLE) and does not
# hide the others; a dump without a manifest is shown as NO_MANIFEST.
set -eu
set -o pipefail

. "$(dirname "$0")/lib.sh"

FORMAT='%-22s %-8s %-12s %-11s %s\n'
# shellcheck disable=SC2059
printf "$FORMAT" "TAKEN_AT" "GEN" "SIZE_BYTES" "CHECKSUM" "OFFSITE"

for stem in $(manifest_stems); do
  manifest="$BACKUP_DIR/$stem.json"
  if ! manifest_valid "$stem"; then
    # shellcheck disable=SC2059
    printf "$FORMAT" "$stem" "-" "-" "UNREADABLE" "-"
    continue
  fi

  taken_at=$(jq -r '.takenAt' "$manifest")
  gen=$(jq -r '.generation' "$manifest")
  size=$(jq -r '.sizeBytes' "$manifest")
  expected_sha=$(jq -r '.sha256' "$manifest")
  offsite=$(jq -r '
    if .offsite == null then "none"
    elif (.offsite | type) == "object" and (.offsite.copiedAt | type) == "string" then .offsite.copiedAt
    else "failed" end' "$manifest")

  dump_path="$BACKUP_DIR/$stem.dump"
  if [ ! -f "$dump_path" ]; then
    status="MISSING"
  else
    actual_sha=$(sha256sum "$dump_path" 2>/dev/null | awk '{print $1}') || actual_sha=""
    if [ "$actual_sha" = "$expected_sha" ]; then
      status="OK"
    else
      status="MISMATCH"
    fi
  fi

  # shellcheck disable=SC2059
  printf "$FORMAT" "$taken_at" "$gen" "$size" "$status" "$offsite"
done

for dump in "$BACKUP_DIR"/$STEM_GLOB.dump; do
  [ -f "$dump" ] || continue
  name="${dump##*/}"
  stem="${name%.dump}"
  if [ ! -f "$BACKUP_DIR/$stem.json" ]; then
    # shellcheck disable=SC2059
    printf "$FORMAT" "$stem" "-" "-" "NO_MANIFEST" "-"
  fi
done
