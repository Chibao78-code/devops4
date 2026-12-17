# FlashMart Observability

FlashMart is a small flash-sale shop built as the target system for a production-style observability stack on AWS: Prometheus metrics, Grafana dashboards, centralized logs in Loki, SLO-based alerting through Alertmanager, and simulated incidents (game days) with blameless postmortems.

**Status:** Sprint 0, repository foundation. The full README (architecture, screenshots, postmortems) comes in Sprint 7.

## Run locally

Requirements: Node.js 26 (`.nvmrc`), Docker with Compose v2. Pinned versions are listed in [docs/versions.md](docs/versions.md).

```bash
npm ci
cp .env.example .env    # PowerShell: Copy-Item .env.example .env
npm run infra:up        # PostgreSQL, Redis and Mailpit, waits until all are healthy
npm run lint && npm run typecheck && npm test
```

Mailpit's web UI is at <http://localhost:8025>. All ports bind to `127.0.0.1`.

## Documentation

Working documents are in Vietnamese.

- [Project plan](docs/plan.md) and [Sprint 0 task tracker](docs/tasks.md)
- [Architecture](docs/architecture.md) and [architecture decision records](docs/adr/)
- [Contributing guide](CONTRIBUTING.md)

## License

[MIT](LICENSE)
