# The self-hosted Console on Node with SQLite. Build it from the root of the repository:
#   docker build -f packages/console/Dockerfile -t vitehub-console .
# The image keeps its database in /data, so mount a volume there.
# Set VITEHUB_PUBLIC_URL when the container starts. Without Compose, also set BETTER_AUTH_URL to the
# public URL so Auth can start without a request.
FROM node:24-bookworm-slim AS build
WORKDIR /repo
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 VP_GIT_HOOKS=0 VITEHUB_SKIP_DOCS_PREPARE=1 CI=1
RUN corepack enable
COPY . .
RUN --mount=type=cache,id=vitehub-console-pnpm,target=/root/.cache/pnpm \
  pnpm config set store-dir /root/.cache/pnpm/store --location project \
  && pnpm install --frozen-lockfile --filter "@vite-hub/console..."
# No VITEHUB_CONSOLE_PUBLIC_URL at build: the server then reads VITEHUB_PUBLIC_URL when it starts.
ENV VITEHUB_HOST=node VITEHUB_DATA_DIR=/data
WORKDIR /repo/packages/console
RUN pnpm exec vp run -t vite-hub#build \
  && pnpm exec vp run --filter vite-hub build:console-account \
  && pnpm exec vp build \
  && node scripts/build-upgrade-check.mjs
# Nitro traces the JavaScript of libSQL, not the native module of this platform.
RUN mkdir -p .output/server/node_modules/@libsql \
  && cp -rL /repo/node_modules/.pnpm/@libsql+linux-*/node_modules/@libsql/linux-* .output/server/node_modules/@libsql/

FROM node:24-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/vite-hub/vitehub"
LABEL org.opencontainers.image.description="The self-hosted ViteHub Console"
LABEL org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /app
COPY --from=build /repo/packages/console/.output ./.output
COPY --from=build /repo/packages/console/upgrade-check.mjs ./upgrade-check.mjs
RUN mkdir /data && chown node:node /data
USER node
ARG VITEHUB_BUILD_COMMIT
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 VITEHUB_BUILD_COMMIT=$VITEHUB_BUILD_COMMIT
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", ".output/server/index.mjs"]
