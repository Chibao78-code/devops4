# api image (plan S1-11, TL decision D21). The build context is the repository root:
#   docker build -f apps/api/Dockerfile --build-arg VERSION=0.1.0 --build-arg GIT_SHA=<commit> -t flashmart-api .
# The same image runs the migrations and the seed: node src/db/migrate.ts, node src/db/seed.ts.
ARG NODE_IMAGE=node:26.15.0-alpine

# Production dependencies of the api and of the workspaces it uses, nothing else: no dev dependencies,
# no other app. Only manifests are copied, so this layer is rebuilt when dependencies change, not on
# every code change. The lockfile pins every version (npm ci fails if it does not match).
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/jobs/package.json packages/jobs/
RUN npm ci --omit=dev --workspace=@flashmart/api --ignore-scripts --no-audit --no-fund

FROM ${NODE_IMAGE}
ARG VERSION=0.0.0-dev
ARG GIT_SHA=unknown
# Game day images only (.github/workflows/chaos-image.yml, apps/api/src/chaos-variant.ts): oversell
# (GD-3) or cardinality (GD-5). Empty in every normal image, and the api reads empty as unset; a
# variant still acts only with CHAOS_ENABLED=true outside production.
ARG CHAOS_VARIANT=
LABEL org.opencontainers.image.title="flashmart-api" \
      org.opencontainers.image.source="https://github.com/Chibao78-code/devops4" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      io.flashmart.chaos-variant="${CHAOS_VARIANT}"
# flashmart_build_info reads VERSION and GIT_SHA (architecture.md section 7.7). Inside the container
# the service listens on every interface; Compose publishes the ports on 127.0.0.1 only.
ENV NODE_ENV=production \
    VERSION=${VERSION} \
    GIT_SHA=${GIT_SHA} \
    CHAOS_VARIANT=${CHAOS_VARIANT} \
    BIND_HOST=0.0.0.0 \
    PORT=4000 \
    INTERNAL_PORT=9402
WORKDIR /app
# node_modules with the workspace links (node_modules/@flashmart/* -> ../../apps, ../../packages),
# then the code at the paths the links point to. root owns every file; the service only reads them.
COPY --from=deps /app ./
COPY packages/telemetry/src packages/telemetry/src
COPY packages/jobs/src packages/jobs/src
COPY apps/api/src apps/api/src
COPY apps/api/drizzle apps/api/drizzle
# npm ci links a workspace dependency even when its folder is missing; that would only fail at
# runtime. Every link must point at a manifest and code copied above.
RUN for link in node_modules/@flashmart/*; do \
      [ -f "$link/package.json" ] && [ -d "$link/src" ] || { echo "$link is not in the image" >&2; exit 1; }; \
    done
WORKDIR /app/apps/api
USER node
EXPOSE 4000 9402
# Ready means PostgreSQL and Redis answer within 500 ms (architecture.md section 7.5). busybox wget
# exits non-zero on a 503.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --start-interval=2s --retries=3 \
  CMD wget -q -T 2 -O /dev/null "http://127.0.0.1:${INTERNAL_PORT}/readyz" || exit 1
# Exec form: node is PID 1 and receives SIGTERM itself (no npm or shell in between), so the graceful
# shutdown of architecture.md section 7.6 runs.
# register-tracing starts OpenTelemetry only when OTEL_EXPORTER_OTLP_ENDPOINT is set (plan 13.1).
CMD ["node", "--import", "@flashmart/telemetry/register-tracing", "src/main.ts"]
