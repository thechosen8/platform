#!/bin/sh
# Shared by the checks in this folder; sourced. They run inside the backup image, as the backup
# service's user, against folders of their own under /tmp: never against the real backup volume.
# Every value here is made up.

FAILED=0

pass() {
  printf 'ok    %s\n' "$1"
}

flunk() {
  printf 'FAIL  %s\n' "$1"
  FAILED=1
}

# must DESCRIPTION COMMAND...: the command must succeed.
must() {
  _desc="$1"
  shift
  if "$@" >/dev/null 2>&1; then pass "$_desc"; else flunk "$_desc"; fi
}

# must_not DESCRIPTION COMMAND...: the command must fail.
must_not() {
  _desc="$1"
  shift
  if "$@" >/dev/null 2>&1; then flunk "$_desc"; else pass "$_desc"; fi
}

# same DESCRIPTION EXPECTED ACTUAL
same() {
  if [ "$2" = "$3" ]; then
    pass "$1"
  else
    flunk "$1"
    printf '      expected: %s\n      actual:   %s\n' "$2" "$3"
  fi
}

finish() {
  if [ "$FAILED" = "0" ]; then
    printf 'all checks passed\n'
    exit 0
  fi
  printf 'some checks FAILED\n'
  exit 1
}

iso_of() {
  date -u -d "@$1" +"%Y-%m-%dT%H:%M:%SZ"
}

day_of() {
  date -u -d "@$1" +%Y-%m-%d
}

# make_backup STEM [nodump]: a whole made-up backup in BACKUP_DIR, as backup.sh leaves one; with
# `nodump`, the manifest alone.
make_backup() {
  _dump="$BACKUP_DIR/$1.dump"
  printf 'made-up dump %s' "$1" >"$_dump"
  _sha=$(sha256sum "$_dump" | awk '{print $1}')
  _taken=$(printf '%s' "$1" | sed 's/T\(..\)\(..\)\(..\)Z/T\1:\2:\3Z/')
  jq -n --arg t "$_taken" --arg f "$1.dump" --arg s "$_sha" --arg g "$(generation_for "${1%%T*}")" \
    '{takenAt: $t, file: $f, sizeBytes: 20, sha256: $s, schemaVersion: "made-up", rowCounts: {}, generation: $g, offsite: null}' \
    >"$BACKUP_DIR/$1.json"
  if [ "${2:-}" = "nodump" ]; then
    rm -f "$_dump"
  fi
}

# make_drill_result OK RAN_AT [ERROR]
make_drill_result() {
  jq -n --argjson ok "$1" --arg ranAt "$2" --arg error "${3:-}" \
    '{ranAt: $ranAt, backup: "made-up", ok: $ok, checks: {checksum: $ok, schemaVersion: $ok, rowCounts: $ok},
      error: (if $error == "" then null else $error end)}' >"$BACKUP_DIR/drill-latest.json"
}

# count_lines PATTERN FILE: how many lines of the file hold the pattern; 0 for a file that is not
# there yet.
count_lines() {
  _count=$(grep -c -- "$1" "$2" 2>/dev/null) || true
  printf '%s\n' "${_count:-0}"
}
