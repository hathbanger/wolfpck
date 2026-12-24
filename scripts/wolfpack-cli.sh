#!/bin/sh
set -e
self="$0"
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case "$link" in
    /*) self="$link" ;;
    *) self="$(dirname "$self")/$link" ;;
  esac
done
resources="$(cd "$(dirname "$self")/.." && pwd -P)"
cd "$resources/app"
# A later --root in "$@" wins over WOLFPACK_ROOT.
if [ -n "${WOLFPACK_ROOT:-}" ]; then
  exec "$resources/wolfpack-node" server/ctl.ts --root "$WOLFPACK_ROOT" "$@"
fi
# wolfpackctl follows the loaded LaunchAgent and uses the desktop profile only without one.
export WOLFPACK_DEFAULT_ROOT="$HOME/Library/Application Support/wolfpack-desktop"
exec "$resources/wolfpack-node" server/ctl.ts "$@"
