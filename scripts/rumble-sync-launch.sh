#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
cd "$root"

unpacked="$root/release/linux-unpacked/rumble-sync"
appimage="$(ls -1t "$root"/release/Rumble-Sync-*-linux.AppImage 2>/dev/null | head -n 1 || true)"

if [[ -x "$unpacked" ]]; then
  exec "$unpacked" "$@"
fi

if [[ -n "${appimage:-}" && -x "$appimage" ]]; then
  exec "$appimage" "$@"
fi

exec "$root/start-rumble-sync.sh" "$@"
