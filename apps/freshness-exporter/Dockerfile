# freshness-exporter image (plan S5-11, TL decision D21). The build context is the repository root:
#   docker build -f apps/freshness-exporter/Dockerfile --build-arg VERSION=0.1.0 --build-arg GIT_SHA=<commit> -t flashmart-freshness-exporter .
ARG NODE_IMAGE=node:26.15.0-alpine

# Production dependencies of the exporter and of the workspaces it uses, nothing else. Only manifests
# are copied, so this layer is rebuilt when dependencies change, not on every code change.
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/freshness-exporter/package.json apps/freshness-exporter/
COPY packages/telemetry/package.json packages/telemetry/
RUN npm ci --omit=dev --workspace=@flashmart/freshness-exporter --ignore-scripts --no-audit --no-fund

FROM ${NODE_IMAGE}
ARG VERSION=0.0.0-dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="flashmart-freshness-exporter" \
      org.opencontainers.image.source="https://github.com/Chibao78-code/devops4" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
# flashmart_build_info reads VERSION and GIT_SHA (architecture.md section 7.7).
ENV NODE_ENV=production \
    VERSION=${VERSION} \
    GIT_SHA=${GIT_SHA} \
    BIND_HOST=0.0.0.0 \
    INTERNAL_PORT=9405
WORKDIR /app
COPY --from=deps /app ./
COPY packages/telemetry/src packages/telemetry/src
COPY apps/freshness-exporter/src apps/freshness-exporter/src
# npm ci links a workspace dependency even when its folder is missing; that would only fail at
# runtime. Every link must point at a manifest and code copied above.
RUN for link in node_modules/@flashmart/*; do \
      [ -f "$link/package.json" ] && [ -d "$link/src" ] || { echo "$link is not in the image" >&2; exit 1; }; \
    done
WORKDIR /app/apps/freshness-exporter
USER node
EXPOSE 9405
# Ready once a comparison finished in the last three intervals; a CDN or origin failure is a
# measurement (flashmart_cdn_probe_success 0), not an unhealthy exporter.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --start-interval=2s --retries=3 \
  CMD wget -q -T 2 -O /dev/null "http://127.0.0.1:${INTERNAL_PORT}/readyz" || exit 1
# Exec form: node is PID 1 and receives SIGTERM itself (architecture.md section 7.6).
CMD ["node", "src/main.ts"]
