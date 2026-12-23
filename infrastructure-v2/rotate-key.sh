#!/usr/bin/env bash
# Replaces the master key (ADR 0006): stops the server, re-encrypts all secrets with a new key, swaps the key
# file and starts the server again. Safe to repeat after an interruption: a leftover rxf_master_key.new is
# used again, and values that already moved are kept.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"

KEY_FILE=secrets/rxf_master_key
NEW_FILE="$KEY_FILE.new"
MOUNTED_NEW=/run/secrets/rxf_master_key_new
JOB=rxf-admin-v2-rotate-key

log() { echo "rxf-rotate-key: $*"; }
is_key() { [[ "$(base64 -d <"$1" 2>/dev/null | wc -c)" == 32 ]]; }

[[ "$(id -u)" == 0 ]] || { log "run this as root"; exit 1; }

# Same lock as deploy.sh, so the timer cannot start the server halfway through.
exec 9>"${RXF_LOCK_FILE:-/run/lock/rxf-admin-v2-deploy.lock}"
flock -n 9 || { log "a deploy or another rotation is running, try again in a few minutes"; exit 1; }

is_key "$KEY_FILE" || { log "$PWD/$KEY_FILE is missing or not a master key"; exit 1; }

if [[ -e "$NEW_FILE" ]]; then
  log "continuing an earlier rotation with $PWD/$NEW_FILE"
else
  # Written to a private temp file and moved into place, so a failed run leaves no broken key behind.
  tmp_key="$(umask 077 && mktemp "$KEY_FILE.XXXXXX")"
  trap 'rm -f -- "$tmp_key"' EXIT
  image="$(sed -n 's/^RXF_SERVER_IMAGE=//p' .env)"
  # No log driver: the key must not end up in the container log.
  docker run --rm --network none --log-driver none --entrypoint node "$image" dist/cli.js keygen >"$tmp_key"
  chown 10001:10001 "$tmp_key"
  chmod 0400 "$tmp_key"
  sync "$tmp_key"
  mv -- "$tmp_key" "$NEW_FILE"
  trap - EXIT
fi
is_key "$NEW_FILE" || { log "$PWD/$NEW_FILE is not a master key, nothing was changed (docs/OPERATIONS.md)"; exit 1; }

# The old key gets its copy before anything changes, so that only a rename is left after the database commit.
retired=""
for file in "$KEY_FILE".retired-*; do
  if [[ -f "$file" ]] && cmp -s "$file" "$KEY_FILE"; then retired="$file"; fi
done
if [[ -z "$retired" ]]; then
  retired="$KEY_FILE.retired-$(date +%Y%m%d-%H%M%S)"
  cp -p -- "$KEY_FILE" "$retired"
fi
# Both keys must survive a power loss from here on.
sync "$NEW_FILE" "$retired" secrets

# Whatever happens next, the server comes back; with the old key unless the swap below was reached.
swapped=0
finish() {
  trap - EXIT
  docker rm -f "$JOB" >/dev/null 2>&1 || true # only left over when this script was interrupted
  local healthy=1
  docker compose up -d --wait --wait-timeout 120 || healthy=0
  if [[ "$swapped" == 0 ]]; then
    log "not finished: fix the problem above and run this script again; keep $PWD/$NEW_FILE until then"
    exit 1
  fi
  log "back up the new key now: $PWD/$KEY_FILE"
  log "older backups open only with $PWD/$retired; delete it once they are gone (docs/OPERATIONS.md)"
  if [[ "$healthy" == 0 ]]; then
    log "the key is replaced, but the server did not become healthy; do not rotate again, see: docker compose logs server"
    exit 1
  fi
  exit 0
}
trap finish EXIT
# With handlers bash waits for the running command first; a dropped SSH session does not interrupt at all.
trap 'exit 130' INT
trap 'exit 143' TERM
trap '' HUP

docker compose stop server
docker compose run --rm --no-deps -T --name "$JOB" -v "$PWD/$NEW_FILE:$MOUNTED_NEW:ro" \
  server node dist/cli.js rotate-key --new "$MOUNTED_NEW"
mv -f -- "$NEW_FILE" "$KEY_FILE"
swapped=1
sync secrets
