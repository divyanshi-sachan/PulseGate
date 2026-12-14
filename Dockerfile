# syntax=docker/dockerfile:1
# Multi-stage build for the PulseGate monorepo (ADR-0029).
# Targets: "gateway" (including the dashboard's static files) and "mock-upstreams". Build with e.g. `docker build --target gateway .`

ARG NODE_VERSION=26.4.0

FROM node:${NODE_VERSION}-slim AS build
# Node 25+ no longer ships corepack, so pnpm is installed from npm at the pinned version.
RUN npm install -g pnpm@11.9.0
WORKDIR /repo

# Install dependencies from manifests only, so source edits don't invalidate this layer.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/gateway/package.json apps/gateway/
COPY apps/playground-api/package.json apps/playground-api/
COPY apps/site/package.json apps/site/
COPY packages/admin-contract/package.json packages/admin-contract/
COPY packages/cache/package.json packages/cache/
COPY packages/cli/package.json packages/cli/
COPY packages/config/package.json packages/config/
COPY packages/design/package.json packages/design/
COPY packages/mcp/package.json packages/mcp/
COPY packages/observability/package.json packages/observability/
COPY packages/playground-core/package.json packages/playground-core/
COPY packages/rate-limiter/package.json packages/rate-limiter/
COPY packages/reliability/package.json packages/reliability/
COPY packages/testing/package.json packages/testing/
COPY packages/shared/package.json packages/shared/
COPY examples/mock-upstreams/package.json examples/mock-upstreams/
RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
COPY examples examples
COPY benchmarks/reports benchmarks/reports
RUN pnpm build
# The website, prerendered, served by the playground backend (ADR-0059). Built before `deploy` (ADR-0029).
RUN pnpm --filter @pulsegate/site build:site && mkdir -p /out && cp -r apps/site/dist /out/site

# Standalone production bundles: dist + prod node_modules (workspace deps copied as dist only).
RUN pnpm --filter @pulsegate/gateway deploy --prod --legacy /out/gateway \
 && pnpm --filter @pulsegate/mock-upstreams deploy --prod --legacy /out/mock-upstreams \
 && pnpm --filter @pulsegate/playground-api deploy --prod --legacy /out/playground-api
# Dashboard files the gateway serves: no source maps or build manifest in the runtime image (ADR-0043).
RUN cp -r apps/dashboard/dist /out/ui \
 && rm -rf /out/ui/.vite \
 && find /out/ui -name '*.map' -delete

FROM node:${NODE_VERSION}-slim AS gateway
LABEL org.opencontainers.image.title="pulsegate" \
      org.opencontainers.image.description="Self-hostable API gateway: auth, rate limiting, caching, retries, circuit breakers" \
      org.opencontainers.image.source="https://github.com/divyanshi-sachan/PulseGate" \
      org.opencontainers.image.licenses="Apache-2.0"
ENV NODE_ENV=production
# The dashboard's static build, served at /admin/ui/ when ADMIN_TOKEN is set (ADR-0040, ADR-0043).
ENV PULSEGATE_ADMIN_UI_DIR=/app/ui
WORKDIR /app
COPY --from=build --chown=node:node /out/gateway ./
# Root-owned and read-only for the node user: the gateway serves these files, never writes them.
COPY --from=build /out/ui ./ui
USER node
# 8080 public listener; 9090 admin listener (only with ADMIN_TOKEN, ADR-0020); 9091 operations listener
# (bound to 127.0.0.1 by default, ADR-0022).
EXPOSE 8080 9090
CMD ["node", "dist/main.js"]

FROM node:${NODE_VERSION}-slim AS mock-upstreams
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/mock-upstreams ./
USER node
CMD ["node", "dist/main.js"]

FROM node:${NODE_VERSION}-slim AS playground-api
ENV NODE_ENV=production
ENV PLAYGROUND_STATIC_DIR=/app/site
WORKDIR /app
COPY --from=build --chown=node:node /out/playground-api ./
COPY --from=build /out/site ./site
USER node
EXPOSE 4100
CMD ["node", "dist/main.js"]
