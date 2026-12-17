FROM oven/bun:1.4.5-alpine AS build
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

RUN bun install --frozen-lockfile

COPY apps/web ./apps/web
RUN bun run --filter @chosen8/web build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001

COPY --from=build /app/apps/web/build ./build
COPY --from=build /app/apps/web/package.json ./package.json

EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT ?? '3001') + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "build/index.js"]
