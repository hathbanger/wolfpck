#!/bin/sh
set -eu

base="${WOLFPACK_DOWNLOAD_BASE:-https://wolfpck.app}"
say() { printf '%s\n' "$*"; }
fail() { printf 'wolfpack: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || fail "Wolfpack runs on macOS."
[ "$(uname -m)" = arm64 ] || fail "Wolfpack needs a Mac with Apple silicon."
major="$(sw_vers -productVersion | cut -d. -f1)"
[ "${major}" -ge 13 ] || fail "Wolfpack needs macOS 13 or later."

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT INT TERM

curl -fsSL "${base}/releases/latest.json" -o "${tmp}/latest.json" || fail "Could not reach ${base}."
field() { /usr/bin/plutil -extract "$1" raw -o - "${tmp}/latest.json"; }
version="$(field version)"
zip="$(field files.zip.name)"
sum="$(field files.zip.sha256)"

say "Downloading Wolfpack ${version}..."
curl -fL --progress-bar "${base}/releases/${version}/${zip}" -o "${tmp}/${zip}"
got="$(shasum -a 256 "${tmp}/${zip}" | cut -d' ' -f1)"
[ "${got}" = "${sum}" ] || fail "Checksum mismatch for ${zip} (expected ${sum}, got ${got})."

/usr/bin/ditto -x -k "${tmp}/${zip}" "${tmp}/unpacked"
[ -d "${tmp}/unpacked/Wolfpack.app" ] || fail "The download did not contain Wolfpack.app."

if [ -n "${WOLFPACK_APP_DIR:-}" ]; then apps="$WOLFPACK_APP_DIR"; mkdir -p "${apps}"
elif [ -w /Applications ]; then apps=/Applications; else apps="$HOME/Applications"; mkdir -p "${apps}"; fi
app="${apps}/Wolfpack.app"
if pgrep -qf "${app}/Contents/MacOS/" 2>/dev/null; then
  say "Quitting the running Wolfpack..."
  osascript -e 'quit app "Wolfpack"' >/dev/null 2>&1 || true
  sleep 3
fi
rm -rf "${app}.previous"
[ -d "${app}" ] && mv "${app}" "${app}.previous"
/usr/bin/ditto "${tmp}/unpacked/Wolfpack.app" "${app}"
rm -rf "${app}.previous"
/usr/bin/xattr -dr com.apple.quarantine "${app}" 2>/dev/null || true

if [ -n "${WOLFPACK_BIN_DIR:-}" ]; then bin="$WOLFPACK_BIN_DIR"; mkdir -p "${bin}"
elif [ -w /usr/local/bin ]; then bin=/usr/local/bin; else bin="$HOME/.local/bin"; mkdir -p "${bin}"; fi
ln -sf "${app}/Contents/Resources/bin/wolfpack" "${bin}/wolfpack"

say "Installed Wolfpack ${version} in ${apps} and the wolfpack command in ${bin}."
case ":$PATH:" in
  *":${bin}:"*) ;;
  *) say "Add ${bin} to your PATH to use the wolfpack command: echo 'export PATH=\"${bin}:\$PATH\"' >> ~/.zprofile" ;;
esac
[ "${WOLFPACK_NO_OPEN:-}" = 1 ] || open "${app}"
