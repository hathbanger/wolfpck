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
for arg in "$@"; do
  case "$arg" in
    --root|--root=*) exec "$resources/wolfpack-node" server/ctl.ts "$@" ;;
  esac
done
exec "$resources/wolfpack-node" server/ctl.ts --root "${WOLFPACK_ROOT:-$HOME/Library/Application Support/wolfpack-desktop}" "$@"
