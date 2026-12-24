# syntax=docker/dockerfile:1
# Web image (ADR 0009): Caddy serves the built app and proxies /api; non-root, read-only root file system.

# The build base can be swapped for a local one (e.g. behind a proxy); the runtime base is always the pinned one.
# Node is pinned in a FROM line: Dependabot does not update versions in ARG.
ARG BUILD_IMAGE=node-base
FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS node-base

FROM ${BUILD_IMAGE} AS build
WORKDIR /repo
COPY package.json ./
RUN npm install --global --ignore-scripts "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @rxf/web build

# Caddy from source with current Go and dependencies (owner decision 16.12.2026): the official 2.11.9 binary
# links x/net, stdlib and compress versions with known vulnerabilities. go.mod and go.sum pin every module.
FROM golang:1.27.5-alpine@sha256:5f45016684b61f62471a0fb44e9f5db16a4583df2cd2897c8e601123415c124d AS caddy
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src
COPY infrastructure-v2/caddy/go.mod infrastructure-v2/caddy/go.sum infrastructure-v2/caddy/main.go ./
RUN go mod download && go mod verify && go build -trimpath -ldflags "-s -w" -o /out/caddy .

FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS runtime
# Alpine security fixes newer than the pinned base (the image job fails on fixable HIGH/CRITICAL findings).
# OS_UPGRADE=0 only for local builds without access to the Alpine mirrors.
ARG OS_UPGRADE=1
RUN if [ "$OS_UPGRADE" = 1 ]; then apk upgrade --no-cache; fi
ENV XDG_CONFIG_HOME=/tmp/caddy-config \
  XDG_DATA_HOME=/tmp/caddy-data
COPY --from=caddy /out/caddy /usr/bin/caddy
COPY infrastructure-v2/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
RUN rm -f /srv/.vite/manifest.json && rmdir /srv/.vite
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
