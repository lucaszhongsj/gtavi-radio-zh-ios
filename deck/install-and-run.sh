#!/usr/bin/env bash
# install-and-run.sh — Steam Deck 一键安装 + 启动字幕识别（阶段 0）
#
# 用法：
#   bash install-and-run.sh              # 自动选音频源
#   bash install-and-run.sh --device X   # 指定音频源
#   bash install-and-run.sh --install    # 只安装不运行
#
# 依赖：curl、tar、parec（PipeWire/PulseAudio，SteamOS 自带）
set -uo pipefail

ROOT="${HOME}/ps5-sub"
CLI_URL_GHFAST="https://ghfast.top/https://github.com/nightdark-ui/gtavi-radio-zh-ios/releases/download/deck-cli-v1/recognize-linux-x86_64.tar.gz"
CLI_URL_DIRECT="https://github.com/nightdark-ui/gtavi-radio-zh-ios/releases/download/deck-cli-v1/recognize-linux-x86_64.tar.gz"
PACKS_URL_GHFAST="https://ghfast.top/https://github.com/nightdark-ui/gtavi-radio-zh-ios/releases/download/deck-packs-v1/deck-packs-base.tar.gz"
PACKS_URL_DIRECT="https://github.com/nightdark-ui/gtavi-radio-zh-ios/releases/download/deck-packs-v1/deck-packs-base.tar.gz"

DEVICE=""
ONLY_INSTALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --device) DEVICE="${2:-}"; shift 2 ;;
    --install) ONLY_INSTALL=1; shift ;;
    -h|--help)
      sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

info() { printf '\033[1;36m[ps5-sub]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[ps5-sub]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[ps5-sub]\033[0m %s\n' "$*" >&2; exit 1; }

need() {
  command -v "$1" >/dev/null 2>&1 || die "缺少命令: $1"
}

fetch() { # url_fast url_direct out
  local fast="$1" direct="$2" out="$3"
  if [ -s "$out" ]; then
    info "已存在 $(basename "$out")，跳过下载"
    return 0
  fi
  info "下载 $(basename "$out") …"
  if curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -o "$out.part" "$fast"; then
    mv "$out.part" "$out"; return 0
  fi
  warn "镜像失败，改直连 GitHub（可能较慢）"
  if curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -o "$out.part" "$direct"; then
    mv "$out.part" "$out"; return 0
  fi
  rm -f "$out.part"
  die "下载失败：$(basename "$out")"
}

pick_device() {
  local cand
  # 优先：正在播放（RUNNING）的 monitor
  cand=$(pactl list short sources 2>/dev/null | awk '$5=="RUNNING" && $2 ~ /monitor/ {print $2; exit}')
  if [ -z "${cand:-}" ]; then
    cand=$(pactl list short sources 2>/dev/null | awk '$2 ~ /monitor/ {print $2; exit}')
  fi
  printf '%s' "${cand:-}"
}

main() {
  need curl
  need tar

  mkdir -p "$ROOT"
  cd "$ROOT"

  fetch "$CLI_URL_GHFAST" "$CLI_URL_DIRECT" cli.tar.gz
  fetch "$PACKS_URL_GHFAST" "$PACKS_URL_DIRECT" packs.tar.gz

  if [ ! -x recognize ]; then
    info "解压 CLI …"
    tar xzf cli.tar.gz
    chmod +x recognize
  fi

  if [ ! -d packs/radio ]; then
    info "解压字幕包（约 141MB，需要一点时间）…"
    tar xzf packs.tar.gz
  fi

  [ -x recognize ] || die "解压后没找到 recognize"
  [ -d packs/radio ] || die "解压后没找到 packs/radio"

  info "安装完成：$ROOT"

  if [ "$ONLY_INSTALL" = "1" ]; then
    info "已按 --install 退出。运行：bash $ROOT/run.sh"
    exit 0
  fi

  need parec
  if [ -z "$DEVICE" ]; then
    DEVICE=$(pick_device)
  fi
  if [ -z "$DEVICE" ]; then
    warn "没找到 monitor 音频源。请先启动 chiaki-ng 串流，然后执行："
    warn "  pactl list short sources | grep monitor"
    warn "  bash $0 --device <那一串.monitor>"
    exit 1
  fi

  info "音频源：$DEVICE"
  info "开始识别（先启动 chiaki-ng 串流；Ctrl+C 停止）"
  info "------------------------------------------------------------"
  exec parec --format=float32le --rate=48000 --channels=2 --latency-msec=20 \
    --device="$DEVICE" | ./recognize --packs ./packs --verbose
}

main
