#!/usr/bin/env bash
# Run in the server's AITikTalk Compose directory. The restricted SSH key sends only a digest on stdin.
set -euo pipefail
umask 077
die() { printf '%s\n' "$1" >&2; exit 1; }
valid_image() { [[ $1 =~ ^ghcr\.io/adminsisitery/aitiktalk@sha256:[0-9a-f]{64}$ ]]; }
[[ -z ${SSH_ORIGINAL_COMMAND:-} ]] || die 'Remote commands are not accepted.'
case $# in
  0) IFS= read -r image || die 'Missing release digest.' ;;
  1) image=$1 ;;
  *) die 'Expected one release digest.' ;;
esac
valid_image "$image" || die 'Invalid AITikTalk release digest.'
[[ -f compose.yaml && -f .env && ! -L .env ]] || die 'Missing Compose file or regular .env file.'
exec 9>.deploy.lock
flock -w 120 9 || die 'Another deployment holds the lock.'
# Only this unquoted variable is managed here. Never evaluate or print the rest of the file.
[[ $(grep -c '^AITIKTALK_IMAGE=' .env) == 1 ]] || die 'Expected exactly one AITIKTALK_IMAGE entry.'
old=$(sed -n 's/^AITIKTALK_IMAGE=//p' .env); old=${old%$'\r'}
[[ -z $old ]] || valid_image "$old" || die 'Existing release is not pinned by digest.'
if [[ -n $old ]]; then
  docker volume inspect aitiktalk_pgdata >/dev/null || die 'Missing aitiktalk_pgdata volume. Verify the existing project before upgrading.'
fi
tmp=$(mktemp ./.env.release.XXXXXXXX)
phase=preparing
compose() {
  local ref=$1; shift
  env -u POSTGRES_PASSWORD -u APP_PASSWORD -u REDIS_PASSWORD -u REDIS_IMAGE -u PG_IMAGE \
    -u ADMIN_TOKEN -u PORT -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_ENV_FILES \
    -u COMPOSE_PROJECT_NAME -u COMPOSE_DISABLE_ENV_FILE AITIKTALK_IMAGE="$ref" \
    docker compose -p aitiktalk -f ./compose.yaml --env-file ./.env "$@" >&2
}
start_web() { compose "$1" up -d --no-deps --wait --wait-timeout 120 web; }
finish_deployment() {
  local rc=$?
  trap - EXIT
  trap '' HUP INT TERM
  # Once rename succeeds the temporary path no longer exists and .env names the new release.
  if [[ $phase == switching && -e $tmp ]]; then
    rc=1
    if [[ -n $old ]]; then
      printf 'Release interrupted or unhealthy. Restoring %s\n' "$old" >&2
      start_web "$old" || printf 'Rollback failed. Inspect service health before retrying.\n' >&2
    else
      compose "$image" stop web || printf 'Could not stop unsuccessful first release.\n' >&2
    fi
  fi
  rm -f -- "$tmp"
  exit "$rc"
}
trap finish_deployment EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
awk -v ref="$image" '/^AITIKTALK_IMAGE=/{print "AITIKTALK_IMAGE=" ref; next} {print}' .env > "$tmp"
compose "$image" config --quiet
compose "$image" pull web
phase=switching
start_web "$image"
mv -f -- "$tmp" .env
phase=committed
printf 'Healthy release %s\n' "$image"
