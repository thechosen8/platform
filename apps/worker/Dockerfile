FROM oven/bun:1.4.5-alpine AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/config/package.json packages/config/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/demo/package.json apps/demo/package.json
COPY games/conquest/rules/package.json games/conquest/rules/package.json
COPY games/conquest/bots/package.json games/conquest/bots/package.json
COPY tools/sim/package.json tools/sim/package.json

RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HEARTBEAT_FILE=/tmp/worker-heartbeat

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/worker/node_modules ./apps/worker/node_modules
COPY package.json ./
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/worker/src ./apps/worker/src

HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "const fs=require('node:fs'); const ts=Number(fs.readFileSync(process.env.HEARTBEAT_FILE ?? '/tmp/worker-heartbeat','utf8')); process.exit(Number.isFinite(ts) && Date.now() - ts < 30000 ? 0 : 1);"

CMD ["bun", "apps/worker/src/main.ts"]
