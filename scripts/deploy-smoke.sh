#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
work=$(mktemp -d "$root/.deploy-smoke.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/bin" "$work/app"
cd "$work/app"
cat > "$work/bin/docker" <<'FAKE'
#!/usr/bin/env bash
set -eu
if [[ $1 == volume ]]; then
  [[ $* == 'volume inspect aitiktalk_pgdata' && $FAIL_ON != missing-volume ]]
  exit
fi
printf '%s %s\n' "$AITIKTALK_IMAGE" "$*" >> "$LOG"
[[ -z ${PORT+x} && -z ${ADMIN_TOKEN+x} && -z ${COMPOSE_FILE+x} ]] || exit 33
if [[ $AITIKTALK_IMAGE == "$CANDIDATE" && $8 == up && $FAIL_ON == interrupted ]]; then
  kill -TERM "$PPID"
elif [[ $AITIKTALK_IMAGE == "$CANDIDATE" && $8 == "$FAIL_ON" ]]; then
  exit 42
fi
FAKE
chmod +x "$work/bin/docker"
[[ $(PATH="$work/bin:/usr/bin:/bin" type -P docker) == "$work/bin/docker" ]] || exit 1
repo=ghcr.io/adminsisitery/aitiktalk
old=$repo@sha256:$(printf '%064d' 1)
new=$repo@sha256:$(printf '%064d' 2)
printf 'services: {}\n' > compose.yaml
fixture() {
  printf '%s\n' '# keep this comment' 'ADMIN_TOKEN=synthetic-only' "AITIKTALK_IMAGE=$1" '' 'OTHER="a=b # keep"'
}
run_case() {
  local name=$1 previous=$2 candidate=$3 mode=$4 failure=$5 expected=$6 status=0 call
  shift 6
  fixture "$previous" > .env
  fixture "$expected" > "$work/expected"
  : > "$work/log"
  local -a args=()
  if [[ $mode == stdin ]]; then
    printf '%s\n' "$candidate" > "$work/input"
  else
    args=("$candidate")
    : > "$work/input"
  fi
  env -i PATH="$work/bin:/usr/bin:/bin" HOME="$work" TMPDIR="$work" LOG="$work/log" \
    PORT=7 ADMIN_TOKEN=fake COMPOSE_FILE=unused CANDIDATE="$candidate" FAIL_ON="$failure" \
    bash "$root/scripts/deploy-release.sh" "${args[@]}" < "$work/input" > "$work/output" 2> "$work/errors" || status=$?
  printf 'Checking %s\n' "$name"
  if [[ ( $failure == none && $status != 0 ) || ( $failure != none && $status == 0 ) ]]; then
    cat "$work/errors" >&2
    exit 1
  fi
  diff -u "$work/expected" .env
  if [[ $status == 0 ]]; then
    [[ $(cat "$work/output") == "Healthy release $candidate" ]]
  else
    [[ ! -s "$work/output" ]]
  fi
  : > "$work/calls"
  for call in "$@"; do
    printf '%s compose -p aitiktalk -f ./compose.yaml --env-file ./.env %s\n' "${call%% *}" "${call#* }" >> "$work/calls"
  done
  diff -u "$work/calls" "$work/log"
}
preflight=("$new config --quiet" "$new pull web")
up='up -d --no-deps --wait --wait-timeout 120 web'
update=("${preflight[@]}" "$new $up")
run_case short-digest "$old" "${new%?}" arg reject "$old"
run_case wrong-repo "$old" "${new/aitiktalk/other}" arg reject "$old"
run_case tag "$old" "$repo:latest" arg reject "$old"
run_case missing-volume "$old" "$new" arg missing-volume "$old"
run_case update "$old" "$new" arg none "$new" "${update[@]}"
run_case rollback "$old" "$new" stdin up "$old" "${update[@]}" "$old $up"
run_case interrupted "$old" "$new" stdin interrupted "$old" "${update[@]}" "$old $up"
run_case pull-failure "$old" "$new" arg pull "$old" "${preflight[@]}"
run_case redeploy "$new" "$new" stdin none "$new" "${update[@]}"
run_case first-failure '' "$new" arg up '' "${update[@]}" "$new stop web"
echo 'Deployment smoke tests passed'
