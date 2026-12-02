FROM node:22.22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/app-spec/package.json packages/app-spec/

FROM base AS web
COPY packages/web/package.json packages/web/
RUN pnpm install --frozen-lockfile --filter @boglya/web...
COPY tsconfig.base.json ./
COPY packages/app-spec packages/app-spec
COPY packages/web packages/web
RUN pnpm --filter @boglya/web build

FROM base AS production-deps
COPY packages/server/package.json packages/server/
# Better Auth has optional browser/test peers in the shared lockfile.
RUN pnpm install --frozen-lockfile --prod --no-optional --filter @boglya/server...

FROM node:22.22-bookworm-slim AS runtime
ARG BOGLYA_VERSION
ARG BOGLYA_COMMIT
ENV BOGLYA_VERSION=${BOGLYA_VERSION} BOGLYA_COMMIT=${BOGLYA_COMMIT}
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
WORKDIR /app
# Preserve uid 1000 ownership used by the staging spike's data volume.
RUN groupmod -n boglya node && usermod -l boglya -d /home/boglya -m node \
    && mkdir /data && chown boglya:boglya /data
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=production-deps /app/packages ./packages
COPY packages/server/src packages/server/src
# The letter tile font of App icons (docs/install.md), with its licence.
COPY packages/server/assets packages/server/assets
COPY packages/app-spec/src packages/app-spec/src
COPY packages/app-spec/schema packages/app-spec/schema
# The package index imports the built-in Templates and the Recipes, so the server needs them at start.
COPY packages/app-spec/templates packages/app-spec/templates
COPY packages/app-spec/recipes packages/app-spec/recipes
COPY --from=web /app/packages/web/dist packages/web/dist
RUN chmod +x packages/server/src/cli.ts && ln -s /app/packages/server/src/cli.ts /usr/local/bin/boglya
USER boglya
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e 'fetch("http://127.0.0.1:" + process.env.PORT + "/healthz").then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))'
CMD ["boglya", "serve"]
