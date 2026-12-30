#!/usr/bin/env bash
set -euo pipefail
launcher_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
host_dir="$HOME/.wolfpack/fly-ci/active/private/fly-ci"
if [[ "$1" == produce ]]; then
  # Only run selection from the installed release, using its reviewed manifest.
  # The proposed Git tree supplies file names and data to the scanned export.
  if [[ "$WOLFPACK_FLY_CI_HOST" != 1 || ! -d "$host_dir" ||
        "$launcher_root" != "$(cd "$host_dir/../.." && pwd -P)" ||
        ( "$CI_SCOPE" != full && "$CI_SCOPE" != server ) ]]; then
    printf 'fly_receipt=local\n' >> "$GITHUB_OUTPUT"
    exit 0
  fi
  host_dir="$launcher_root/private/fly-ci"
  for file in scripts/ci-run.sh scripts/ci-selection.mjs scripts/server-test-files.ts; do
    if [[ ! -f "$launcher_root/$file" || "$(git rev-parse --verify "HEAD:$file")" != "$(git hash-object "$launcher_root/$file")" ]]; then
      printf 'Fly selection differs from the installed release in %s. Running locally.\n' "$file"
      printf 'fly_receipt=local\n' >> "$GITHUB_OUTPUT"
      exit 0
    fi
  done
  # Selection uses the scripts in package.json, never its dependencies.
  if ! git show HEAD:package.json | node "$host_dir/manifest.mjs" "$launcher_root/package.json"; then
    printf 'Fly selection differs from the installed release in package.json. Running locally.\n'
    printf 'fly_receipt=local\n' >> "$GITHUB_OUTPUT"
    exit 0
  fi
fi
# Keep a bounded pool on the shared Mac. Start long files first.
workers="${CI_TEST_WORKERS:-$(node -p 'Math.max(1, require("node:os").availableParallelism() - 1)')}"
if [[ ! "$workers" =~ ^[1-9][0-9]*$ ]]; then
  printf 'CI_TEST_WORKERS must be a positive integer.\n' >&2
  exit 1
fi
printf 'Node test workers: %s\n' "$workers"
tests=()
plugins=()
case "$CI_SCOPE" in
  renderer|ios)
    selected=$(node scripts/ci-selection.mjs tests "$CI_SCOPE")
    printf 'Selected tests: %s\n' "$selected"
    read -r -a tests <<< "$selected"
    ;;
  server)
    selected=$(cd "$launcher_root" && node scripts/server-test-files.ts)
    read -r -a tests <<< "$selected"
    plugins=(plugins/*/)
    ;;
  full)
    tests=(tests/*.test.ts)
    plugins=(plugins/*/)
    ;;
  *)
    printf 'Invalid CI scope.\n' >&2
    exit 1
    ;;
esac

# Use only the operator-installed release. Resolve its active path
# once to keep capability detection and execution on the same release.
host_ready=false
if [[ "$WOLFPACK_FLY_CI_HOST" == 1 && -f "$host_dir/run.mjs" && "${#tests[@]}" -ge 24 ]]; then
  host_dir=$(cd "$host_dir" && pwd -P)
  host_ready=true
fi
queue_mode=''
run_host() {
  local frontend=0
  if [[ "$CI_SCOPE" == full ]]; then frontend=1; fi
  local queue_env=()
  if [[ -n "${queue_mode:-}" ]]; then
    queue_env=(WP_CI_QUEUE="$queue_mode" CI_PR_HEAD="${CI_PR_HEAD:-}" GITHUB_RUN_ID="$GITHUB_RUN_ID" GITHUB_RUN_ATTEMPT="$GITHUB_RUN_ATTEMPT" GITHUB_OUTPUT="$GITHUB_OUTPUT")
  fi
  /usr/bin/env -i HOME="$HOME" PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" \
    CI=true GITHUB_ACTIONS=true CI_BASE="${CI_BASE:-}" GITHUB_REPOSITORY="$GITHUB_REPOSITORY" \
    GITHUB_SHA="$GITHUB_SHA" WP_CI_WAIT_FOR_MAC="$1" WP_CI_FRONTEND="$frontend" ${queue_env[@]+"${queue_env[@]}"} \
    "$(command -v node)" "$host_dir/run.mjs" "$workers" "${@:2}"
}
fly_pid=''
gate_open=false
plugin_contract=true
if [[ "$CI_SCOPE" == full || "$CI_SCOPE" == server ]]; then
  plugin_script=$(cd "$launcher_root" && node -p 'JSON.parse(require("node:fs").readFileSync("package.json", "utf8")).scripts["test:plugins"]')
  # shellcheck disable=SC2016 # Compare the literal npm script, including its shell variable.
  if [[ "$plugin_script" != 'for d in plugins/*/; do node server/ctl.ts ext test "$d" || exit 1; done' ]]; then
    plugin_contract=false
  fi
fi
# Both jobs use the same selected units. The Mac only accepts results for this
# workflow run and attempt, and runs unaccounted units locally.
queue_ready=false
if $host_ready && $plugin_contract && [[ -f "$host_dir/queue.mjs" && -f "$host_dir/merge.mjs" ]]; then queue_ready=true; fi
if [[ "$1" == produce ]]; then
  if $queue_ready; then
    queue_mode=produce
    run_host 0 "${tests[@]}" ${plugins[@]+"${plugins[@]}"}
  else
    printf 'fly_receipt=local\n' >> "$GITHUB_OUTPUT"
  fi
  exit
fi
if [[ "$1" != checks ]]; then exit 2; fi
if [[ "$CI_FLY_EARLY" == 1 ]]; then
  # The light runner owns dispatch, even if this Mac lacks a compatible coordinator.
  host_ready=false
elif $host_ready && $plugin_contract && [[ -f "$host_dir/plan.mjs" ]]; then
  gate_dir=$(mktemp -d "${RUNNER_TEMP}/wp-ci-gate.XXXXXX")
  mkfifo "$gate_dir/ready"
  # The child can export and dispatch immediately. Only Mac tests
  # wait for the acknowledgement after their build prerequisites.
  (run_host 1 "${tests[@]}" ${plugins[@]+"${plugins[@]}"} < "$gate_dir/ready") &
  fly_pid=$!
  exec 3>"$gate_dir/ready"
  gate_open=true
  finish_fly() {
    if $gate_open; then
      printf 'stop\n' >&3 || true
      exec 3>&-
    fi
    if [[ -n "$fly_pid" ]]; then wait "$fly_pid" || true; fi
    rm -rf "$gate_dir"
  }
  trap finish_fly EXIT
fi

npm run check
npm run format:check:changed

if [[ "$CI_SCOPE" != server ]]; then
  npm exec --offline -- vite build
  npm exec --offline -- vite build --config vite.council-watch.config.ts
  node scripts/build-app-frame.mjs
  node scripts/build-codex-guard.mjs
fi

if [[ "$CI_FLY_EARLY" == 1 ]] && $queue_ready; then
  queue_mode=consume
  run_host 0 "${tests[@]}" ${plugins[@]+"${plugins[@]}"}
elif [[ -n "$fly_pid" ]]; then
  printf 'ready\n' >&3
  exec 3>&-
  gate_open=false
  wait "$fly_pid"
  fly_pid=''
elif [[ "$CI_SCOPE" == server ]]; then
  node scripts/ci-tests.mjs "$workers" --server
  npm run test:plugins
else
  if $host_ready; then
    run_host 0 "${tests[@]}"
  else
    node scripts/ci-tests.mjs "$workers" "${tests[@]}"
  fi
  if [[ "$CI_SCOPE" == full ]]; then npm run test:plugins; fi
fi
if [[ "$CI_FLY_EARLY" == 1 ]] && ! $queue_ready; then
  printf 'fly_receipt=local\n' >> "$GITHUB_OUTPUT"
fi
