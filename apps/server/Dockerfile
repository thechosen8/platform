ARG RUNTIME=bun

FROM oven/bun:1.4.5-alpine AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY apps ./apps
COPY packages ./packages
COPY games ./games
COPY tools ./tools

RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-alpine AS runtime-bun
WORKDIR /app
ENV NODE_ENV=production
ENV SERVER_RUNTIME=bun
ENV PORT=3000

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/server/node_modules ./apps/server/node_modules
COPY package.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/server/src ./apps/server/src

EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT ?? '3000') + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/src/main.ts"]

FROM node:24-alpine AS runtime-node
WORKDIR /app
ENV NODE_ENV=production
ENV SERVER_RUNTIME=node
ENV PORT=3000

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/server/node_modules ./apps/server/node_modules
COPY package.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/server/src ./apps/server/src

EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT ?? '3000') + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/src/main.ts"]

FROM runtime-${RUNTIME} AS final
