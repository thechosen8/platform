ARG RUNTIME=bun
ARG GIT_SHA=dev

FROM oven/bun:1.4.5-alpine AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY apps ./apps
COPY packages ./packages
COPY games ./games
COPY tools ./tools

RUN bun install --frozen-lockfile --production --filter @chosen8/server

FROM oven/bun:1.4.5-alpine AS runtime-bun
ARG GIT_SHA=dev
WORKDIR /app
ENV NODE_ENV=production
ENV SERVER_RUNTIME=bun
ENV PORT=3000
ENV APP_VERSION=0.1.0+${GIT_SHA}

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/server/node_modules ./apps/server/node_modules
# The workspace packages: `apps/server/node_modules/@chosen8/*` are links into `packages/`, so
# without them the server cannot start (it imports `@chosen8/db` and `@chosen8/platform` since
# feature 003). Taken from the `deps` stage, so each package's own `node_modules` comes along.
COPY --from=deps /app/packages ./packages
# The game rules and bots the games registry imports (`packages/games-registry`; the match rooms of
# feature 004 run them), each with its own `node_modules`. Not `games/*/ui`: the server never loads
# a game's pages. A game added to the registry adds its two lines here, in both runtime stages.
COPY --from=deps /app/games/refbid/rules ./games/refbid/rules
COPY --from=deps /app/games/refbid/bots ./games/refbid/bots
COPY --from=deps /app/games/conquest/rules ./games/conquest/rules
COPY --from=deps /app/games/conquest/bots ./games/conquest/bots
COPY package.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/server/src ./apps/server/src

USER bun
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT ?? '3000') + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/src/main.ts"]

FROM node:24.24.0-alpine AS runtime-node
ARG GIT_SHA=dev
WORKDIR /app
ENV NODE_ENV=production
ENV SERVER_RUNTIME=node
ENV PORT=3000
ENV APP_VERSION=0.1.0+${GIT_SHA}

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/server/node_modules ./apps/server/node_modules
# The workspace packages: `apps/server/node_modules/@chosen8/*` are links into `packages/`, so
# without them the server cannot start (it imports `@chosen8/db` and `@chosen8/platform` since
# feature 003). Taken from the `deps` stage, so each package's own `node_modules` comes along.
COPY --from=deps /app/packages ./packages
# The game rules and bots the games registry imports (`packages/games-registry`; the match rooms of
# feature 004 run them), each with its own `node_modules`. Not `games/*/ui`: the server never loads
# a game's pages. A game added to the registry adds its two lines here, in both runtime stages.
COPY --from=deps /app/games/refbid/rules ./games/refbid/rules
COPY --from=deps /app/games/refbid/bots ./games/refbid/bots
COPY --from=deps /app/games/conquest/rules ./games/conquest/rules
COPY --from=deps /app/games/conquest/bots ./games/conquest/bots
COPY package.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/server/src ./apps/server/src

USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT ?? '3000') + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/src/main.ts"]

FROM runtime-${RUNTIME} AS final
