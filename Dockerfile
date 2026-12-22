# syntax=docker/dockerfile:1

# One image for the server and the chat extensions (Telegram, Google Chat): the command picks which
# one runs. Nothing here names an architecture, so the same file builds for linux/amd64 and
# linux/arm64.
FROM node:24-bookworm-slim AS pnpm
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable pnpm
WORKDIR /app

FROM pnpm AS build
# Names the web app's build, which open screens compare with the server's (see the runtime stage).
ARG PB_COMMIT=
COPY . .
# --ignore-scripts: the root "prepare" script installs git hooks, and no dependency needs a build.
RUN --mount=type=cache,id=plastic-barrel-pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm-store
RUN PB_COMMIT=${PB_COMMIT} pnpm build:web && pnpm build:docs

# Not `pnpm deploy`: it copies workspace packages into node_modules, where Node.js refuses to strip
# types. The workspace layout stays, and pnpm's symlinks resolve outside node_modules.
FROM pnpm AS prod-deps
COPY . .
RUN --mount=type=cache,id=plastic-barrel-pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --ignore-scripts --prod --store-dir /pnpm-store \
      --filter-prod "@plastic-barrel/api..." --filter-prod "@plastic-barrel/ext-telegram..." \
      --filter-prod "@plastic-barrel/ext-google-chat..."
RUN rm -rf tools docs packages/web packages/docs-site packages/moonraker-sim packages/orca-plugin/tests

FROM node:24-bookworm-slim AS runtime
LABEL org.opencontainers.image.title="plastic-barrel" \
      org.opencontainers.image.source="https://github.com/Obramko/plastic-barrel" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
# pg_dump and pg_restore for the backup command. They must be at least the database's major version,
# PostgreSQL 18, which Debian bookworm does not have, so they come from the PostgreSQL apt repository.
# Only the two programs are taken from postgresql-client-18: the whole package pulls in perl for its
# version wrapper, 65 MB, where these need libpq5 and two compression libraries.
ADD --chmod=644 --checksum=sha256:0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76 \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc /usr/share/keyrings/pgdg.asc
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && echo "deb [signed-by=/usr/share/keyrings/pgdg.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends libpq5 liblz4-1 libzstd1 \
 && cd /tmp \
 && apt-get download postgresql-client-18 \
 && dpkg-deb -x postgresql-client-18_*.deb /tmp/pg \
 && cp /tmp/pg/usr/lib/postgresql/18/bin/pg_dump /tmp/pg/usr/lib/postgresql/18/bin/pg_restore /usr/local/bin/ \
 && rm -rf /tmp/pg /tmp/*.deb /var/lib/apt/lists/* \
 && pg_dump --version && pg_restore --version
ENV NODE_ENV=production
# The commit the image is built from, for the health view and the log export, and the id of the web
# app's build: `docker build --build-arg PB_COMMIT=$(git rev-parse --short HEAD) .`. Without it the
# web build is named by the time it was made.
ARG PB_COMMIT=
ENV PB_COMMIT=${PB_COMMIT}
WORKDIR /app
COPY --from=prod-deps /app ./
COPY --from=build /app/packages/web/dist packages/web/dist
COPY --from=build /app/packages/docs-site/dist packages/docs-site/dist
# The same pages as text, which questions to the documentation search. Screenshots are in the site.
COPY --from=build /app/docs/user/en docs/user/en
COPY --from=build /app/docs/user/uk docs/user/uk
# A new named volume copies this owner, so the server can write to it on the first start.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 8080
CMD ["node", "packages/api/src/main.ts"]
