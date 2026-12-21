# syntax=docker/dockerfile:1
# web image (S1-09, TL decisions D19 and D21): the standalone output of Next.js, run as a non-root user.
# Build from the repository root (npm workspaces):
#   docker build -f apps/web/Dockerfile --build-arg VERSION=0.1.0 \
#     --build-arg GIT_SHA=$(git rev-parse --short HEAD) -t flashmart-web .
# apps/web/Dockerfile.dockerignore keeps node_modules, build output, .git and .env files out of the
# build context.

FROM node:26.15.0-alpine AS build
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
# Manifests first: the npm ci layer is reused until a package.json or the lockfile changes.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/telemetry/package.json packages/telemetry/
# Only web, the workspace packages it links and the root tooling (TypeScript for the type check).
RUN npm ci --workspace @flashmart/web --include-workspace-root --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/telemetry/ packages/telemetry/
COPY apps/web/ apps/web/
# No secret is needed: register() never runs during the build (src/instrumentation.ts).
RUN npm run build --workspace @flashmart/web

FROM node:26.15.0-alpine AS runtime
ARG VERSION=0.0.0-dev
ARG GIT_SHA=unknown
# NEXT_MANUAL_SIG_HANDLE: web handles SIGTERM itself (readyz 503, 20 s drain, exit 0; BR-W72).
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_MANUAL_SIG_HANDLE=true \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    BIND_HOST=0.0.0.0 \
    INTERNAL_PORT=9401 \
    VERSION=${VERSION} \
    GIT_SHA=${GIT_SHA}
WORKDIR /app
# server.js sits at apps/web/ because outputFileTracingRoot is the repository root. The node user
# owns .next: Next.js writes the ISR cache under .next/server at runtime.
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone/ ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static/ ./apps/web/.next/static/
COPY --from=build --chown=node:node /repo/apps/web/public/ ./apps/web/public/
USER node
EXPOSE 3000 9401
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.INTERNAL_PORT || 9401) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/web/server.js"]
