// Caddy built from source with current Go and dependencies (owner decision 16.12.2026): the official image
// links libraries with known vulnerabilities and has no newer release. Same entry point and standard modules
// as caddyserver/caddy's own cmd/caddy/main.go.
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

func main() {
	caddycmd.Main()
}
