# syntax=docker/dockerfile:1

# One image for the server and the Telegram extension: the command picks which one runs. Nothing here
# names an architecture, so the same file builds for linux/amd64 and linux/arm64.
FROM node:24-bookworm-slim AS pnpm
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable pnpm
WORKDIR /app

FROM pnpm AS build
COPY . .
# --ignore-scripts: the root "prepare" script installs git hooks, and no dependency needs a build.
RUN --mount=type=cache,id=plastic-barrel-pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm-store
RUN pnpm build:web

# Not `pnpm deploy`: it copies workspace packages into node_modules, where Node.js refuses to strip
# types. The workspace layout stays, and pnpm's symlinks resolve outside node_modules.
FROM pnpm AS prod-deps
COPY . .
RUN --mount=type=cache,id=plastic-barrel-pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --ignore-scripts --prod --store-dir /pnpm-store \
      --filter-prod "@plastic-barrel/api..." --filter-prod "@plastic-barrel/ext-telegram..."
RUN rm -rf tools packages/web packages/moonraker-sim

FROM node:24-bookworm-slim AS runtime
LABEL org.opencontainers.image.title="plastic-barrel" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app ./
COPY --from=build /app/packages/web/dist packages/web/dist
# A new named volume copies this owner, so the server can write to it on the first start.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 8080
CMD ["node", "packages/api/src/main.ts"]
