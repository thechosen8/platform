#!/bin/sh
set -eu

BACKUP_TIME_UTC="${BACKUP_TIME_UTC:-02:00}"
HEARTBEAT_FILE="${HEARTBEAT_FILE:-/tmp/backup-heartbeat}"

LAST_BACKUP_DAY=""
LAST_DRILL_WEEK=""

echo "{\"level\":\"info\",\"msg\":\"backup_scheduler_started\",\"backupTimeUtc\":\"${BACKUP_TIME_UTC}\"}"

trap 'echo "{\"level\":\"info\",\"msg\":\"backup_scheduler_stopping\"}"; exit 0' INT TERM

while true; do
  date -u +%s > "$HEARTBEAT_FILE"

  now_hm=$(date -u +%H:%M)
  today=$(date -u +%Y-%m-%d)
  dow=$(date -u +%u)
  iso_week=$(date -u +%G-W%V)

  if [ "$now_hm" = "$BACKUP_TIME_UTC" ] && [ "$LAST_BACKUP_DAY" != "$today" ]; then
    LAST_BACKUP_DAY="$today"
    /backup/backup.sh || true

    # Weekly restore drill on Sunday right after the nightly backup succeeds.
    if [ "$dow" = "7" ] && [ "$LAST_DRILL_WEEK" != "$iso_week" ]; then
      LAST_DRILL_WEEK="$iso_week"
      /backup/drill.sh || true
    fi
  fi

  sleep 30
done
