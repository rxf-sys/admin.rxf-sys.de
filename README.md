# admin.rxf-sys.de

> **Status:** v2 live on CT 101 since 2026-12-23, v1 retired · **As of:** 2026-12-23 · Part of my [portfolio](https://portfolio.rxf-sys.de/#projects)

Admin dashboard for the **rxf-sys** homeserver. One login shows the state of every service, host and backup,
raises alerts and runs a few carefully scoped actions.

## Features

- **Integrations as plugins:** Uptime (HTTP, TCP, TLS, DNS, ping), Proxmox VE, Proxmox Backup Server, Cloudflare,
  UniFi Network, Docker and Tailscale. Each is set up in the browser with a connection test that also reports missing or
  excessive permissions. Tailscale, Home Assistant and FRITZ!Box follow.
- **Live dashboard:** widgets update through server-sent events; history is kept for up to a year.
- **Alerts:** rules for outages, thresholds and expiry, with templates per plugin and e-mail as the first channel.
- **On every device:** dark or light, calm or dense, chosen per device; installable on the home screen.
- **Accounts:** mandatory second factor (passkey or TOTP), roles admin, operator and viewer, audit log with export.
- **Actions:** off by default, enabled per instance, checked on the server and written to the audit log.

## Architecture

```text
Browser ─▶ Cloudflare ─▶ cloudflared (CT 110) ─▶ CT 101 :80 ─▶ web (Caddy) ─▶ server (Fastify, SQLite)
                                                                                  │
                                            Proxmox VE, PBS, UniFi, Docker, Cloudflare, Tailscale, uptime targets
```

A pnpm monorepo in TypeScript:

```text
apps/server        Fastify core: auth, plugin host, scheduler, storage, live stream, API
apps/web           React shell: login, onboarding, dashboard, settings
packages/          contracts, i18n, ui, sdk, web-sdk and one package per plugin
e2e/               Playwright with axe
infrastructure-v2/ Compose, Caddyfile, pull deploy
docs/              decisions, operations, security, integrations
```

Images are built and signed in CI. The server pulls them itself and checks the signature, so nothing reaches into
the LAN from outside.

## Getting started

```bash
pnpm install                 # Node 26, pnpm 12
RXF_DATA_DIR=.data RXF_MASTER_KEY=$(pnpm -s --filter @rxf/server keygen) pnpm dev:server
pnpm dev:web
```

- Quality gates and conventions: [CLAUDE.md](CLAUDE.md)
- Installing and running it: [docs/OPERATIONS.md](docs/OPERATIONS.md)
- Writing a plugin: [docs/PLUGINS.md](docs/PLUGINS.md)
- Decisions: [docs/adr](docs/adr) · threat model and ASVS status: [docs/SECURITY.md](docs/SECURITY.md)
- Plan and open work: [docs/2026-12-23-handover.md](docs/2026-12-23-handover.md)

## v1

The first generation (FastAPI + React) was removed from the tree after the switch. Its last state is commit
[`8145418`](https://github.com/rxf-sys/admin.rxf-sys.de/tree/8145418).

## License

Apache License 2.0, see [LICENSE](LICENSE).
