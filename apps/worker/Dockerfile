FROM oven/bun:1.4.5-alpine AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY apps ./apps
COPY packages ./packages
COPY games ./games
COPY tools ./tools

RUN bun install --frozen-lockfile --production --filter @chosen8/worker

FROM oven/bun:1.4.5-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HEARTBEAT_FILE=/tmp/worker-heartbeat

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/worker/node_modules ./apps/worker/node_modules
# The workspace packages, as in the server image: `apps/worker/node_modules/@chosen8/*` are links
# into `packages/`, so a worker that imports one cannot start without them (001 T058). Taken from
# the `deps` stage, so each package's own `node_modules` comes along.
COPY --from=deps /app/packages ./packages
COPY package.json ./
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/worker/src ./apps/worker/src

USER bun
HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "const fs=require('node:fs'); const ts=Number(fs.readFileSync(process.env.HEARTBEAT_FILE ?? '/tmp/worker-heartbeat','utf8')); process.exit(Number.isFinite(ts) && Date.now() - ts < 30000 ? 0 : 1);"

CMD ["bun", "apps/worker/src/main.ts"]
