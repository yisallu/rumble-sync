#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
log="${TMPDIR:-/tmp}/rumble-sync-launch.log"
cd "$root"

need_cmd() {
  command -v "$1" >/dev/null 2>&1
}

if ! need_cmd npm || ! need_cmd node; then
  echo "未找到 Node.js / npm，请先安装后再运行。" >&2
  exit 1
fi

if [[ ! -d node_modules ]]; then
  echo "正在安装依赖…"
  npm install
fi

if [[ "$(uname -s)" == "Linux" ]]; then
  node "$root/scripts/build-linux-ff.cjs" || true
  writable=0
  shopt -s nullglob
  for event in /dev/input/event*; do
    if [[ -w "$event" ]]; then
      writable=1
      break
    fi
  done
  shopt -u nullglob
  if [[ "$writable" -eq 0 ]]; then
    echo "提示: 当前用户对 /dev/input/event* 没有写权限，手柄可能无法震动。"
    echo "      把用户加入 input 组后重新登录，或运行 scripts/install-udev-rules.sh"
  fi
fi

if need_cmd ss && ss -ltn 2>/dev/null | grep -q ':5173 '; then
  exec node "$root/scripts/run-electron.cjs"
fi

exec npm run desktop:dev
