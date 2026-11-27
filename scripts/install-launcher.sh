#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
target_user="${SUDO_USER:-${USER:-yisal}}"
if [[ "$(id -u)" -eq 0 ]]; then
  target_user="${SUDO_USER:-yisal}"
fi
target_home="$(getent passwd "$target_user" | cut -d: -f6)"
if [[ -z "$target_home" ]]; then
  echo "cannot resolve home for $target_user" >&2
  exit 1
fi

bin_dir="$target_home/.local/bin"
app_dir="$target_home/.local/share/applications"
icon_dir="$target_home/.local/share/icons/hicolor"
desktop_src="$root/scripts/rumble-sync.desktop"
icon_svg="$root/assets/rumble-sync.svg"
icon_png="$root/assets/rumble-sync.png"

mkdir -p "$bin_dir" "$app_dir" \
  "$icon_dir/scalable/apps" \
  "$icon_dir/256x256/apps" \
  "$icon_dir/128x128/apps"

ln -sfn "$root/scripts/rumble-sync-launch.sh" "$bin_dir/rumble-sync"
chmod +x "$root/scripts/rumble-sync-launch.sh"

tmp_dir="$(mktemp -d)"
tmp_desktop="$tmp_dir/rumble-sync.desktop"
sed \
  -e "s|^Exec=.*|Exec=$bin_dir/rumble-sync|" \
  -e "s|^TryExec=.*|TryExec=$bin_dir/rumble-sync|" \
  "$desktop_src" > "$tmp_desktop"
if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$tmp_desktop"
fi
install -m 644 "$tmp_desktop" "$app_dir/rumble-sync.desktop"
rm -rf "$tmp_dir"

install -m 644 "$icon_svg" "$icon_dir/scalable/apps/rumble-sync.svg"
if command -v rsvg-convert >/dev/null 2>&1; then
  rsvg-convert -w 256 -h 256 "$icon_svg" -o "$icon_dir/256x256/apps/rumble-sync.png"
  rsvg-convert -w 128 -h 128 "$icon_svg" -o "$icon_dir/128x128/apps/rumble-sync.png"
elif [[ -f "$icon_png" ]]; then
  install -m 644 "$icon_png" "$icon_dir/256x256/apps/rumble-sync.png"
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$app_dir" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$icon_dir" >/dev/null 2>&1 || true
fi

if [[ "$(id -u)" -eq 0 ]]; then
  chown -h "$target_user:$target_user" "$bin_dir/rumble-sync"
  chown "$target_user:$target_user" \
    "$app_dir/rumble-sync.desktop" \
    "$icon_dir/scalable/apps/rumble-sync.svg" \
    "$icon_dir/256x256/apps/rumble-sync.png" \
    "$icon_dir/128x128/apps/rumble-sync.png" 2>/dev/null || true
fi

echo "Installed launcher for $target_user"
echo "  $bin_dir/rumble-sync"
echo "  $app_dir/rumble-sync.desktop"
