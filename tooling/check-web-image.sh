#!/usr/bin/env bash
# Asks the web image at the given address for what a browser asks for around a deploy. A file that is gone must
# be a 404 nobody keeps: with the start page in its place, a tab from before the deploy would run that as a script.
set -euo pipefail

site="$1"
failed=0

# expect <path> <status> <cache-control> <content type, up to the first semicolon>
expect() {
  local actual wanted="$2 | $3 | $4 | nosniff"
  actual=$(curl --silent --show-error --output /dev/null --write-out \
    '%{http_code} | %header{cache-control} | %header{content-type} | %header{x-content-type-options}' "$site$1")
  actual=$(sed 's/; *charset=[^ |]*//' <<<"$actual")
  if [[ "$actual" == "$wanted" ]]; then
    echo "ok   $1: $actual"
  else
    echo "FAIL $1: $actual (expected $wanted)"
    failed=1
  fi
}

# Docker accepts connections before the server in the container listens, and resets them.
page=$(curl --silent --show-error --fail --retry 20 --retry-all-errors --retry-delay 1 "$site/")
entry=$(grep -oE '/assets/[^"]+\.js' <<<"$page" | head -n 1)

expect / 200 no-cache text/html
expect /settings/instance 200 no-cache text/html
expect "$entry" 200 'public, max-age=31536000, immutable' text/javascript
expect /assets/gone-12345678.js 404 no-store ''
expect /assets/gone-12345678.css 404 no-store ''
exit "$failed"
