# web image (S1-09, TL decisions D19 and D21): the standalone output of Next.js. The build context is
# the repository root (the root .dockerignore keeps secrets, node_modules and build output out):
#   docker build -f apps/web/Dockerfile --build-arg VERSION=0.1.0 --build-arg GIT_SHA=<commit> -t flashmart-web .
ARG NODE_IMAGE=node:26.15.0-alpine

# next build needs the dev dependencies (TypeScript for the type check), unlike the Node services:
# install web, the workspaces it links and the root tooling, then build. No secret is needed, because
# register() never runs during the build (src/instrumentation.ts).
FROM ${NODE_IMAGE} AS build
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
# Manifests first: the npm ci layer is reused until a package.json or the lockfile changes.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/telemetry/package.json packages/telemetry/
RUN npm ci --workspace=@flashmart/web --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/telemetry/ packages/telemetry/
COPY apps/web/ apps/web/
RUN npm run build --workspace=@flashmart/web

# Only the traced files: server.js, the bundled code and the node_modules it really loads.
FROM ${NODE_IMAGE}
ARG VERSION=0.0.0-dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="flashmart-web" \
      org.opencontainers.image.source="https://github.com/Chibao78-code/devops4" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
# flashmart_build_info reads VERSION and GIT_SHA (architecture.md section 7.7). The Next.js server reads
# PORT and HOSTNAME; the internal port listens on BIND_HOST. NEXT_MANUAL_SIG_HANDLE: web handles SIGTERM
# itself (readyz 503, 20 s drain, exit 0; web spec BR-W72) instead of Next.js closing at once.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_MANUAL_SIG_HANDLE=true \
    VERSION=${VERSION} \
    GIT_SHA=${GIT_SHA} \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    BIND_HOST=0.0.0.0 \
    INTERNAL_PORT=9401
WORKDIR /app
# server.js sits at apps/web/ because outputFileTracingRoot is the repository root. root owns the code.
# node owns what is inside apps/web/.next (server/ and the build files), not the directory itself, so
# Next.js cannot create .next/cache: nothing needs it, ISR pages stay in memory
# (experimental.isrFlushToDisk: false, D78) and the web does not use next/image. Anonymous paths cannot
# fill the disk.
COPY --from=build /repo/apps/web/.next/standalone/ ./
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone/apps/web/.next/ ./apps/web/.next/
COPY --from=build /repo/apps/web/.next/static/ ./apps/web/.next/static/
COPY --from=build /repo/apps/web/public/ ./apps/web/public/
WORKDIR /app/apps/web
USER node
EXPOSE 3000 9401
# /readyz answers 503 while shutting down; it checks no dependency (web spec BR-W71). busybox wget
# exits non-zero on a 503.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --start-interval=2s --retries=3 \
  CMD wget -q -T 2 -O /dev/null "http://127.0.0.1:${INTERNAL_PORT}/readyz" || exit 1
# Exec form: node is PID 1 and receives SIGTERM itself.
CMD ["node", "server.js"]
