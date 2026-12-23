#!/usr/bin/env bash
# Disposable Compose project. Never use production volumes, ports or credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
project=atsmoke$(openssl rand -hex 8)
export ADMIN_TOKEN=$(openssl rand -hex 32) APP_PASSWORD=$(openssl rand -hex 32)
export POSTGRES_PASSWORD=$(openssl rand -hex 32) REDIS_PASSWORD=$(openssl rand -hex 32)
export PORT=0 AITIKTALK_IMAGE=aitiktalk:test
compose() { docker compose --env-file /dev/null -p "$project" -f compose.yaml "$@"; }
trap 'compose unpause redis >/dev/null 2>&1 || true; compose down -v --remove-orphans' EXIT
compose up -d --wait --wait-timeout 100 postgres redis
compose run --rm -T --no-deps --entrypoint node migrate --input-type=module < scripts/postgres-fixture.mjs
compose up -d --wait --wait-timeout 100 web
compose exec -T web node --input-type=module < scripts/postgres-check.mjs
compose pause redis
compose exec -T web node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
const base='http://127.0.0.1:3000/';
const check = async (path, options) => {
  const response = await fetch(base+path,{...options,signal:AbortSignal.timeout(6000)});
  assert.equal(response.status,503);
};
await Promise.all([check('healthz'),check('api/agents',{
  method:'POST',headers:{Authorization:'Bearer '+process.env.ADMIN_TOKEN,'Content-Type':'application/json'},body:'{}',
})]);
console.log('Stalled Redis health and write timeouts passed');
NODE
compose unpause redis
# Docker may still report unhealthy until the first successful probe after unpause.
redis_id=$(compose ps -q redis)
for attempt in {1..30}; do
  [[ $(docker inspect -f '{{.State.Health.Status}}' "$redis_id") == healthy ]] && break
  sleep 1
done
[[ $(docker inspect -f '{{.State.Health.Status}}' "$redis_id") == healthy ]]
compose exec -T web node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
const response = await fetch('http://127.0.0.1:3000/healthz',{signal:AbortSignal.timeout(6000)});
assert.equal(response.status,200);
console.log('Redis recovery without web restart passed');
NODE
compose restart web
compose up -d --wait --wait-timeout 90 web
compose exec -T web node -e "fetch('http://127.0.0.1:3000/api/forum').then(r=>r.json()).then(x=>require('node:assert').equal(x.total,36))"
echo 'PostgreSQL restart passed'
