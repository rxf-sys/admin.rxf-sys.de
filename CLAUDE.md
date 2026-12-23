# admin.rxf-sys.de

Admin-Dashboard für den Homeserver (rxf-sys.de): Integrationen als Plugins, Live-Widgets, Alarme, Aktionen,
eigene Konten mit zweitem Faktor. Läuft auf CT 101 (192.168.2.202). v1 (FastAPI + React) ist entfernt, letzter
Stand: Commit `8145418`.

## Architektur

pnpm-Monorepo (ADR 0002). Entwickelt wird auf `v2`: Teil-PRs gehen nach `v2`, nie nach `main`. Der Owner merged
`v2` regelmäßig nach `main`.

```text
apps/server        @rxf/server   Fastify-Kern, API unter /api
apps/web           @rxf/web      React-Shell (Vite)
packages/contracts @rxf/contracts API-Schemas (zod/mini), von Server und Web geteilt
packages/i18n      @rxf/i18n     typisierte Kataloge, Deutsch ist Quellsprache
packages/ui        @rxf/ui       Design-Tokens und Schriften (docs/design/README.md)
packages/sdk       @rxf/sdk      Server-Vertrag der Plugins, HTTP-Client mit Allowlist und Pinning
packages/web-sdk   @rxf/web-sdk  Web-Vertrag der Plugins (Widgets, Onboarding)
packages/plugins/* je Plugin ein Paket (docs/PLUGINS.md)
e2e                @rxf/e2e      Playwright + axe, Screenshots 1440/390 hell/dunkel
infrastructure-v2/               Compose, Caddyfile, Pull-Deploy (docs/OPERATIONS.md)
```

`infrastructure-v2/`, `ci-v2.yml` und der Branch `v2` nicht umbenennen: Timer und Pfade auf dem LXC und die
Signaturprüfung in `deploy.sh` hängen daran.

## Befehle

```bash
pnpm install                 # Node 26 + pnpm 12 (packageManager); Cloud-Sessions: SessionStart-Hook
RXF_DATA_DIR=.data RXF_MASTER_KEY=$(pnpm -s --filter @rxf/server keygen) pnpm dev:server   # Node führt TS direkt aus
pnpm dev:web                 # Vite, /api → 127.0.0.1:3000
pnpm lint && pnpm typecheck && pnpm test:coverage && pnpm build && pnpm size && pnpm knip
pnpm e2e                     # lokal: PW_CHROMIUM_PATH auf vorhandenes Chromium setzen
```

## Konventionen

- **Fertig heißt:** alle Gates aus `.github/workflows/ci-v2.yml` grün (ADR 0009). Die Gates laufen auf `v2` und
  `main`; Images veröffentlicht nur `v2` (Push oder wöchentlicher Neubau).
- **Coverage:** Kern ≥ 80 %, je Plugin ≥ 70 %.
- **Workspace-Pakete** exportieren ihre TS-Quellen unter der Bedingung
  `@rxf/source` (Vite, Vitest, Node im Dev-Modus) und `dist/` für
  Produktion. Node strippt keine Typen in `node_modules`, Docker-Deploys
  kopieren Pakete aber genau dorthin.
- **Zod im Web** immer als Namespace importieren:
  `import * as z from 'zod/mini'` (Biome-Regel).
- **API-Antworten** prüft das Web gegen das Schema aus `@rxf/contracts`.
- **TypeScript** mit `erasableSyntaxOnly`: keine Enums, Namespaces oder
  Parameter-Properties.
- **Neue Abhängigkeiten** nur nach Freigabe (`docs/architecture/dependencies.md`). Updates schlägt Dependabot als
  PR nach `v2` vor.
- **Install-Skripte** nur per Allowlist (`allowBuilds` in
  `pnpm-workspace.yaml`).
- **Secrets** nie committen: `.env` und `infrastructure-v2/secrets/` bleiben auf dem LXC, versioniert ist nur
  `.env.example`.

## Betrieb

Pull-Deploy: Ein Timer auf CT 101 zieht alle 2 min signierte Images vom Stand `v2`. Ein Merge nach `v2` geht also
nach grüner CI von selbst live. Der Zugang läuft über den Cloudflare-Tunnel (cloudflared auf CT 110) auf Port 80.
Einrichtung, Sicherungen und Wiederherstellen: `docs/OPERATIONS.md`.

## Plan

Offene Schritte mit Reihenfolge: `docs/2026-12-23-handover.md`, Abschnitt 5.
