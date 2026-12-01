# Syntax: docker build -f docker/web.Dockerfile .
# Build context must be the repository root.
# Requires apps/web/next.config.mjs output: 'standalone'.

FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS base
RUN node --version && test "$(node -v)" = v24.22.3 && npm install -g pnpm@11.22.0 && test "$(pnpm -v)" = 11.22.0
WORKDIR /repo

FROM base AS builder
COPY . .
ENV NX_WORKSPACE_ROOT=
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @vibress/web build

FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime
# Apply Alpine security updates to the pinned runtime base, as in API and Worker.
# CVE-2026-124709 affects the bundled libcrypto3 and libssl3 packages.
RUN apk upgrade --no-cache && node --version && test "$(node -v)" = v24.22.3
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=7778
# Remove the bundled npm CLI (not needed at runtime; carries unpatched
# bundled deps: brace-expansion, tar, undici, ip-address)
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
COPY --from=builder --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /repo/apps/web/.next/static ./.next/static
COPY --from=builder --chown=node:node /repo/apps/web/public ./public
COPY --from=builder --chown=node:node /repo/apps/web/public ./apps/web/public
COPY --from=builder --chown=node:node /repo/apps/web/src/themes ./src/themes
COPY --from=builder --chown=node:node /repo/apps/web/src/themes ./apps/web/src/themes
USER node
EXPOSE 7778
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:7778/ >/dev/null 2>&1 || exit 1
CMD ["node", "apps/web/server.js"]