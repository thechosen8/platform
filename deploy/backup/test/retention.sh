#!/bin/sh
# Retention on a made-up volume, by a real backup: 40 days of made-up backups, some stray files,
# then backup.sh once, and exactly the right files must be left. Needs the database, so it runs
# inside the backup service's container:
#
#   docker compose cp backup/test backup:/tmp/backup-test
#   docker compose exec -T backup sh /tmp/backup-test/retention.sh
set -eu

HERE="$(dirname "$0")"
SCRIPTS="${BACKUP_SCRIPT_DIR:-/backup}"
unset BACKUP_OFFSITE_CMD || true
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/c8-retention.XXXXXX")
export BACKUP_DIR="$ROOT/volume"
mkdir -p "$BACKUP_DIR"
. "$SCRIPTS/lib.sh"
. "$HERE/common.sh"

NOW=$(now_epoch)
TODAY=$(day_of "$NOW")

# What must be left is worked out here on its own, walking back from today: of the days that
# have a backup, the newest 7 that are not Sundays and the newest 4 Sundays. Today's place is
# taken by the real backup made below.
dailies=0
weeklies=0
if [ "$(generation_for "$TODAY")" = "weekly" ]; then weeklies=1; else dailies=1; fi
: >"$ROOT/expected"
i=1
while [ "$i" -le 40 ]; do
  day=$(day_of $((NOW - i * 86400)))
  stem="${day}T020000Z"
  make_backup "$stem"
  if [ "$(generation_for "$day")" = "weekly" ]; then
    weeklies=$((weeklies + 1))
    [ "$weeklies" -gt 4 ] || printf '%s\n' "$stem" >>"$ROOT/expected"
  else
    dailies=$((dailies + 1))
    [ "$dailies" -gt 7 ] || printf '%s\n' "$stem" >>"$ROOT/expected"
  fi
  i=$((i + 1))
done

# Yesterday has three: an older whole backup (goes: one generation a day), the 02:00 one above
# (stays), and a newer manifest whose dump is missing (no backup: it must not take the day's
# place from the 02:00 one).
YESTERDAY=$(day_of $((NOW - 86400)))
make_backup "${YESTERDAY}T010000Z"
make_backup "${YESTERDAY}T030000Z" nodump

# Stray files. Older than the 28 days of the retention window they go, younger they stay; a file
# that is not named like a backup is never touched.
OLD=$(date -u -d "@$((NOW - 40 * 86400))" +"%Y-%m-%d %H:%M:%S")
printf 'not json' >"$BACKUP_DIR/2020-01-01T020000Z.json"
printf 'x' >"$BACKUP_DIR/2020-01-01T020000Z.dump"
printf 'x' >"$BACKUP_DIR/2020-01-02T020000Z.dump"
make_backup 2020-01-03T020000Z nodump
printf '{"takenAt":"2031-01-01T00:00:00Z"}' >"$BACKUP_DIR/foo.json"
touch -d "$OLD" "$BACKUP_DIR/2020-01-01T020000Z.json" "$BACKUP_DIR/2020-01-01T020000Z.dump" \
  "$BACKUP_DIR/2020-01-02T020000Z.dump" "$BACKUP_DIR/2020-01-03T020000Z.json" "$BACKUP_DIR/foo.json"
printf 'not json' >"$BACKUP_DIR/2020-02-01T020000Z.json"
printf 'x' >"$BACKUP_DIR/2020-02-02T020000Z.dump"

RC=0
"$SCRIPTS/backup.sh" >"$ROOT/backup.out" 2>"$ROOT/backup.err" || RC=$?
cat "$ROOT/backup.err"
same "the backup itself succeeds" 0 "$RC"
NEW=$(jq -r 'select(.msg == "backup_completed") | .file' "$ROOT/backup.out" | sed 's/\.dump$//')
must "today's backup is whole" whole_backup "$NEW"
same "and is the $(generation_for "$TODAY") of its day" "$(generation_for "$TODAY")" "$(jq -r '.generation' "$BACKUP_DIR/$NEW.json")"

# Every whole backup that is left, apart from today's own.
: >"$ROOT/actual"
for stem in $(manifest_stems); do
  [ "$stem" != "$NEW" ] || continue
  if whole_backup "$stem"; then printf '%s\n' "$stem" >>"$ROOT/actual"; fi
done
same "7 daily and 4 weekly generations are kept, one a day, and no other backup" \
  "$(sort "$ROOT/expected" | tr '\n' ' ')" "$(sort "$ROOT/actual" | tr '\n' ' ')"
same "that is 10 next to today's" 10 "$(wc -l <"$ROOT/actual" | tr -d ' ')"
must "yesterday's whole backup kept its place against a newer manifest without a dump" whole_backup "${YESTERDAY}T020000Z"
must_not "yesterday's older backup is gone" test -e "$BACKUP_DIR/${YESTERDAY}T010000Z.json"
must_not "and its dump with it" test -e "$BACKUP_DIR/${YESTERDAY}T010000Z.dump"
must "the young manifest without a dump is left for now" test -e "$BACKUP_DIR/${YESTERDAY}T030000Z.json"
must "each removal is logged" grep -q '"msg":"backup_pruned"' "$ROOT/backup.out"

must_not "an unreadable manifest older than the window is gone" test -e "$BACKUP_DIR/2020-01-01T020000Z.json"
must_not "with its dump" test -e "$BACKUP_DIR/2020-01-01T020000Z.dump"
must_not "an old dump without a manifest is gone" test -e "$BACKUP_DIR/2020-01-02T020000Z.dump"
must_not "an old manifest without its dump is gone" test -e "$BACKUP_DIR/2020-01-03T020000Z.json"
same "those four removals are logged" 4 "$(count_lines '"msg":"backup_pruned_unreadable"' "$ROOT/backup.out")"
must "a young unreadable manifest stays" test -e "$BACKUP_DIR/2020-02-01T020000Z.json"
must "a young dump without a manifest stays" test -e "$BACKUP_DIR/2020-02-02T020000Z.dump"
must "a file not named like a backup is never touched" test -e "$BACKUP_DIR/foo.json"
same "nothing half-written is left" "" "$(ls -A "$BACKUP_DIR" | grep '^\.' | grep -v '\.lock$' || true)"

rm -rf "$ROOT"
finish
