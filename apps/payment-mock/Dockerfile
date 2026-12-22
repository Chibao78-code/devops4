# payment-mock image (plan S1-11, TL decision D21). The build context is the repository root:
#   docker build -f apps/payment-mock/Dockerfile --build-arg VERSION=0.1.0 --build-arg GIT_SHA=<commit> -t flashmart-payment-mock .
ARG NODE_IMAGE=node:26.15.0-alpine

# Production dependencies of payment-mock and of the workspaces it uses, nothing else. Only manifests
# are copied, so this layer is rebuilt when dependencies change, not on every code change.
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/payment-mock/package.json apps/payment-mock/
COPY packages/telemetry/package.json packages/telemetry/
RUN npm ci --omit=dev --workspace=@flashmart/payment-mock --ignore-scripts --no-audit --no-fund

FROM ${NODE_IMAGE}
ARG VERSION=0.0.0-dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="flashmart-payment-mock" \
      org.opencontainers.image.source="https://github.com/Chibao78-code/devops4" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
# flashmart_build_info reads VERSION and GIT_SHA (architecture.md section 7.7).
ENV NODE_ENV=production \
    VERSION=${VERSION} \
    GIT_SHA=${GIT_SHA} \
    BIND_HOST=0.0.0.0 \
    PORT=4002 \
    INTERNAL_PORT=9404
WORKDIR /app
COPY --from=deps /app ./
COPY packages/telemetry/src packages/telemetry/src
COPY apps/payment-mock/src apps/payment-mock/src
# npm ci links a workspace dependency even when its folder is missing; that would only fail at
# runtime. Every link must point at a manifest and code copied above.
RUN for link in node_modules/@flashmart/*; do \
      [ -f "$link/package.json" ] && [ -d "$link/src" ] || { echo "$link is not in the image" >&2; exit 1; }; \
    done
WORKDIR /app/apps/payment-mock
USER node
EXPOSE 4002 9404
# payment-mock has no dependency to check: ready until shutdown starts.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --start-interval=2s --retries=3 \
  CMD wget -q -T 2 -O /dev/null "http://127.0.0.1:${INTERNAL_PORT}/readyz" || exit 1
# Exec form: node is PID 1 and receives SIGTERM itself (architecture.md section 7.6).
# register-tracing starts OpenTelemetry only when OTEL_EXPORTER_OTLP_ENDPOINT is set (plan 13.1).
CMD ["node", "--import", "@flashmart/telemetry/register-tracing", "src/main.ts"]
