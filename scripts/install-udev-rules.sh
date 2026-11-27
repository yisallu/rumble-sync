#!/usr/bin/env bash
set -euo pipefail

src="$(cd "$(dirname "$0")" && pwd)/99-rumble-sync-gamepads.rules"
dest="/etc/udev/rules.d/99-rumble-sync-gamepads.rules"

if [[ ! -f "$src" ]]; then
  echo "missing $src" >&2
  exit 1
fi

if [[ "$(id -u)" -eq 0 ]]; then
  install -m 644 "$src" "$dest"
  udevadm control --reload-rules
  udevadm trigger --subsystem-match=input
else
  sudo install -m 644 "$src" "$dest"
  sudo udevadm control --reload-rules
  sudo udevadm trigger --subsystem-match=input
fi

echo "Installed $dest"
echo "Unplug and replug the controller if it is already connected."
