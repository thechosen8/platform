#!/bin/sh
# Shared by the backup scripts; sourced, never run. The shell is the image's /bin/sh (BusyBox ash).
#
# Nothing here prints a password, an encryption recipient or a server address: the output of the
# PostgreSQL tools (which names the host) is kept in a private file and only classified.

BACKUP_DIR="${BACKUP_DIR:-/backups}"
PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-postgres}"
PGDATABASE="${PGDATABASE:-chosen8}"
# A connection attempt gives up after this many seconds instead of waiting for the kernel.
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-10}"

# One overall time limit, in seconds, for a backup, a drill and a restore (default 2 hours).
BACKUP_TIMEOUT_SECONDS="${BACKUP_TIMEOUT_SECONDS:-7200}"

# Days after which a file that belongs to no listed backup is removed: the 4 weekly generations.
RETENTION_WINDOW_DAYS=28
KEEP_DAILY=7
KEEP_WEEKLY=4

CHILD_PID=""
SLEEP_PID=""

# log_line LEVEL MSG [KEY VALUE]...: one JSON line on stdout. Values made of digits only are
# written as numbers, `true` and `false` as booleans, everything else as a string.
log_line() {
  jq -cn '
    $ARGS.positional as $a
    | reduce range(2; $a | length; 2) as $i
        ({level: $a[0], msg: $a[1]};
         .[$a[$i]] = ($a[$i + 1]
           | if test("^[0-9]{1,15}$") then tonumber
             elif . == "true" then true
             elif . == "false" then false
             else . end))
  ' --args "$@"
}

now_epoch() {
  date -u +%s
}

now_iso() {
  date -u +"%Y-%m-%dT%H:%M:%SZ"
}

is_whole_number() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
  esac
  return 0
}

# use_password: 1 when POSTGRES_PASSWORD is not set.
use_password() {
  [ -n "${POSTGRES_PASSWORD:-}" ] || return 1
  export PGPASSWORD="$POSTGRES_PASSWORD"
}

# start_time_limit: sets DEADLINE; 1 when BACKUP_TIMEOUT_SECONDS is not a whole number above 0.
start_time_limit() {
  is_whole_number "$BACKUP_TIMEOUT_SECONDS" || return 1
  [ "$BACKUP_TIMEOUT_SECONDS" -ge 1 ] || return 1
  DEADLINE=$(($(now_epoch) + BACKUP_TIMEOUT_SECONDS))
}

# conninfo DBNAME: a libpq connection string without the password (that stays in PGPASSWORD, out
# of the process list). TCP keepalives and tcp_user_timeout end a session whose server has gone
# silent after about a minute instead of never; the `options` ask the server for the same on its
# side, so a backup that vanished does not leave its snapshot open there for hours.
conninfo_quote() {
  printf '%s' "$1" | sed "s/\\\\/\\\\\\\\/g; s/'/\\\\'/g"
}

conninfo() {
  printf "host='%s' port='%s' user='%s' dbname='%s' keepalives=1 keepalives_idle=20 keepalives_interval=10 keepalives_count=3 tcp_user_timeout=60000 options='-c tcp_keepalives_idle=20 -c tcp_keepalives_interval=10 -c tcp_keepalives_count=3'" \
    "$(conninfo_quote "$PGHOST")" "$(conninfo_quote "$PGPORT")" "$(conninfo_quote "$PGUSER")" "$(conninfo_quote "$1")"
}

# pause SECONDS: a sleep that a trapped signal interrupts at once.
pause() {
  sleep "$1" &
  SLEEP_PID=$!
  wait "$SLEEP_PID" 2>/dev/null || true
  SLEEP_PID=""
}

# run_limited COMMAND...: runs the command in the background and waits for it, so that a trapped
# signal is acted on at once, and ends it when the time limit is reached. Returns the command's
# status, or 124 when the limit ended it. (No `timeout` here: BusyBox's leaves a watcher process
# behind for every call.)
run_limited() {
  if [ "$(now_epoch)" -ge "$DEADLINE" ]; then
    return 124
  fi
  "$@" &
  CHILD_PID=$!
  _polls=0
  while kill -0 "$CHILD_PID" 2>/dev/null; do
    if [ "$(now_epoch)" -ge "$DEADLINE" ]; then
      kill -TERM "$CHILD_PID" 2>/dev/null || true
      _grace=0
      while kill -0 "$CHILD_PID" 2>/dev/null && [ "$_grace" -lt 10 ]; do
        pause 1
        _grace=$((_grace + 1))
      done
      kill -KILL "$CHILD_PID" 2>/dev/null || true
      wait "$CHILD_PID" 2>/dev/null || true
      CHILD_PID=""
      return 124
    fi
    # Short commands end within the first quick looks; a long dump is looked at once a second.
    if [ "$_polls" -lt 20 ]; then
      pause 0.1
    else
      pause 1
    fi
    _polls=$((_polls + 1))
  done
  _rc=0
  wait "$CHILD_PID" || _rc=$?
  CHILD_PID=""
  return "$_rc"
}

stop_children() {
  if [ -n "$CHILD_PID" ]; then
    kill "$CHILD_PID" 2>/dev/null || true
    wait "$CHILD_PID" 2>/dev/null || true
    CHILD_PID=""
  fi
  if [ -n "$SLEEP_PID" ]; then
    kill "$SLEEP_PID" 2>/dev/null || true
    SLEEP_PID=""
  fi
}

# classify_failure FILE DEFAULT: a reason for a failed PostgreSQL tool from its captured output,
# without repeating that output (it names the host).
classify_failure() {
  if [ ! -s "$1" ]; then
    printf '%s' "$2"
  elif grep -q -i -e 'password authentication failed' -e 'no password supplied' -e 'authentication failed' "$1"; then
    printf 'database_auth_failed'
  elif grep -q -i -e 'No space left on device' "$1"; then
    printf 'no_space_left'
  elif grep -q -i -e 'Read-only file system' "$1"; then
    printf 'read_only_volume'
  elif grep -q -i -e 'database "[^"]*" does not exist' "$1"; then
    printf 'database_missing'
  elif grep -q -i -e 'could not translate host name' -e 'Connection refused' -e 'timeout expired' \
    -e 'No route to host' -e 'Network is unreachable' -e 'the database system is' "$1"; then
    printf 'database_unreachable'
  elif grep -q -i -e 'server closed the connection' -e 'terminating connection' -e 'could not receive data' \
    -e 'could not send data' -e 'connection to server was lost' -e 'Connection timed out' -e 'SSL SYSCALL' "$1"; then
    printf 'database_connection_lost'
  else
    printf '%s' "$2"
  fi
}

# --- Manifests -------------------------------------------------------------------------------

# A backup's file stem: its takenAt without the colons, for example 2026-12-18T020004Z.
STEM_GLOB='[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z'

is_stem() {
  case "$1" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) return 0 ;;
  esac
  return 1
}

# Stems of every manifest file, newest first. Only files named by a stem are manifests; a stray
# JSON file in the volume is nobody's backup.
manifest_stems() {
  for _f in "$BACKUP_DIR"/$STEM_GLOB.json; do
    [ -f "$_f" ] || continue
    _b="${_f##*/}"
    printf '%s\n' "${_b%.json}"
  done | sort -r
}

newest_stem() {
  manifest_stems | awk 'NR == 1 { print }'
}

# manifest_valid STEM: the manifest is JSON and every field has the shape of the data model.
manifest_valid() {
  jq -e --arg stem "$1" '
    type == "object"
    and (.takenAt | type == "string") and ((.takenAt | gsub(":"; "")) == $stem)
    and .file == ($stem + ".dump")
    and (.sizeBytes | type == "number") and .sizeBytes > 0
    and (.sha256 | type == "string") and (.sha256 | test("^[0-9a-f]{64}$"))
    and (.schemaVersion | type == "string")
    and (.rowCounts | type == "object") and ([.rowCounts[] | type == "number"] | all)
    and (.generation == "daily" or .generation == "weekly")
  ' "$BACKUP_DIR/$1.json" >/dev/null 2>&1
}

# whole_backup STEM: a manifest that can be trusted and its dump. Only this counts as a backup:
# for the schedule, for retention and for the drill.
whole_backup() {
  manifest_valid "$1" && [ -f "$BACKUP_DIR/$1.dump" ]
}

# generation_for DAY (YYYY-MM-DD): `weekly` for a backup taken on a Sunday (UTC), whoever
# started it, `daily` otherwise.
generation_for() {
  if [ "$(date -u -d "$1 00:00:00" +%u 2>/dev/null || true)" = "7" ]; then
    printf 'weekly'
  else
    printf 'daily'
  fi
}

# The drill's scratch databases: restore_drill_<14 digits of the start time>_<pid>. Nothing else
# is the drill's to drop, whatever it is called.
is_drill_scratch() {
  case "$1" in
    restore_drill_[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]_*)
      is_whole_number "${1#restore_drill_??????????????_}"
      return
      ;;
  esac
  return 1
}

# --- Row counts ------------------------------------------------------------------------------

# SQL for psql that prints `NTABLES:<n>` and one `ROW:{"t":<table>,"c":<count>}` line per table
# of the public schema. The names are quoted by PostgreSQL (format %I and %L) and travel as JSON,
# so a name with a space, a quote or a comma is counted like any other.
ROW_COUNT_SQL="SELECT 'NTABLES:' || count(*) FROM pg_tables WHERE schemaname = 'public';
SELECT format('SELECT %L || json_build_object(%L, %L::text, %L, count(*))::text FROM %I.%I',
              'ROW:', 't', tablename, 'c', schemaname, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \\gexec"

SCHEMA_VERSION_SQL="SELECT 'SCHEMA:' || COALESCE((SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 1), '');"

# first_marked PREFIX FILE: the rest of the first line that starts with PREFIX.
first_marked() {
  awk -v p="$1" 'index($0, p) == 1 { print substr($0, length(p) + 1); exit }' "$2"
}

# counts_from_output FILE: the row counts as one JSON object, or a failure when a count is
# missing. A count is never guessed.
counts_from_output() {
  _n=$(first_marked 'NTABLES:' "$1")
  is_whole_number "$_n" || return 1
  _json=$(sed -n 's/^ROW://p' "$1" | jq -cs 'map({(.t): .c}) | add // {}') || return 1
  _have=$(printf '%s' "$_json" | jq 'length') || return 1
  [ "$_have" = "$_n" ] || return 1
  printf '%s' "$_json"
}

# --- One run at a time -----------------------------------------------------------------------

# take_lock NAME: 0 when taken, 1 when another run holds it. The lock is a kernel lock (flock)
# on `.NAME.lock` in the backup volume, held on fd 8: it is taken in one step, it holds for
# every container that mounts the volume, and it ends with the process that holds it, so there
# is no stale lock to judge or to take over. The file itself stays.
# On a volume where the file cannot be made (read-only, or no room for a name) the run goes on
# without a lock, so that it fails with the volume's own reason.
LOCK_HELD=0
take_lock() {
  _lock="$BACKUP_DIR/.$1.lock"
  if [ ! -e "$_lock" ]; then
    { : >>"$_lock"; } 2>/dev/null || true
  fi
  [ -e "$_lock" ] || return 0
  exec 8<"$_lock"
  if flock -n 8; then
    LOCK_HELD=1
    return 0
  fi
  exec 8<&-
  return 1
}

release_lock() {
  if [ "$LOCK_HELD" = "1" ]; then
    exec 8<&-
    LOCK_HELD=0
  fi
}

# remove_dead_work_dirs PREFIX: working folders in the container's /tmp, named
# PREFIX.<pid>.<random>, whose process is gone.
remove_dead_work_dirs() {
  for _dir in "${TMPDIR:-/tmp}/$1".*; do
    [ -d "$_dir" ] || continue
    _rest="${_dir##*/"$1".}"
    _pid="${_rest%%.*}"
    if is_whole_number "$_pid" && kill -0 "$_pid" 2>/dev/null; then
      continue
    fi
    rm -rf "$_dir" 2>/dev/null || true
  done
}

# wait_out_second EPOCH: returns once the clock has left that second (at most about 2 s), so
# that the next run's files, named by the second, cannot collide with this run's.
wait_out_second() {
  _waited=0
  while [ "$(now_epoch)" -le "$1" ] && [ "$_waited" -lt 10 ]; do
    pause 0.2
    _waited=$((_waited + 1))
  done
}
