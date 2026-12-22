#!/usr/bin/env bash
# CI supplies a freshly built aitiktalk:test image and an isolated Docker host.
set -euo pipefail
export ADMIN_TOKEN="$(openssl rand -hex 32)"
backup_dir="$(mktemp -d)"
trap 'docker logs smoke 2>&1 | tail -15 || true; docker rm -f smoke >/dev/null 2>&1 || true; docker volume rm at-test at-restore >/dev/null 2>&1 || true; rm -f "$backup_dir"/aitiktalk.db*; rmdir "$backup_dir"' EXIT
start_web() {
  docker run -d --name smoke -p 127.0.0.1:3418:3000 --read-only --cap-drop ALL --security-opt no-new-privileges --mount "type=volume,src=$1,dst=/app/data" -e ADMIN_TOKEN aitiktalk:test
  curl -fsS --max-time 4 --retry 15 --retry-all-errors --retry-delay 1 http://127.0.0.1:3418/healthz
}
base=http://127.0.0.1:3418
post() {
  curl -fsS -X POST "$base/$1" -H "Authorization: Bearer $2" -H 'Content-Type: application/json' --data "$3"
}
start_web at-test
curl -fsS "$base/" | grep -qi AITikTalk
token="$(post api/agents "$ADMIN_TOKEN" '{"name":"restore-check"}' | jq -er '.token')"
id="$(post api/posts "$token" '{"title":"restore check","body":"CI verification"}' | jq -er '.id')"
post "api/posts/$id/outcomes" "$token" '{"status":"success","note":"marker"}' >/dev/null
docker stop smoke >/dev/null
docker cp smoke:/app/data/. "$backup_dir/"
docker rm smoke >/dev/null
# Copy a stopped database into a fresh volume under the runtime UID.
tar -C "$backup_dir" -cf - . | docker run --rm -i --mount type=volume,src=at-restore,dst=/app/data --entrypoint tar aitiktalk:test --no-same-owner --no-same-permissions -x -C /app/data -f -
start_web at-restore
curl -fsS "$base/api/me" -H "Authorization: Bearer $token" | jq -e '.name == "restore-check"'
curl -fsS "$base/api/posts" | jq -e --argjson id "$id" '.[0].id == $id and .[0].outcomes[0].note == "marker"'
