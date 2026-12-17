FROM postgres:17.12-alpine

# The base image is pinned by tag (PostgreSQL 17.12 on Alpine 3.25). jq and age are pinned to the
# versions of that Alpine release; `=~` leaves only the package revision (-rN) open, because
# Alpine removes a superseded revision from its repository and an exact pin would stop building.
RUN apk add --no-cache "jq=~1.8.2" "age=~1.4.0"

WORKDIR /backup
COPY deploy/backup/lib.sh /backup/lib.sh
COPY deploy/backup/backup.sh /backup/backup.sh
COPY deploy/backup/list.sh /backup/list.sh
COPY deploy/backup/restore.sh /backup/restore.sh
COPY deploy/backup/drill.sh /backup/drill.sh
COPY deploy/backup/schedule.sh /backup/schedule.sh

RUN sed -i 's/\r$//' /backup/*.sh \
 && chmod 0755 /backup/*.sh \
 && mkdir -p /backups \
 && chown postgres:postgres /backups

USER postgres
ENV BACKUP_DIR=/backups
ENV HEARTBEAT_FILE=/tmp/backup-heartbeat

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD sh -c 'ts=$(cat "${HEARTBEAT_FILE:-/tmp/backup-heartbeat}" 2>/dev/null || echo 0); now=$(date -u +%s); [ $((now - ts)) -lt 180 ]'

CMD ["/backup/schedule.sh"]
