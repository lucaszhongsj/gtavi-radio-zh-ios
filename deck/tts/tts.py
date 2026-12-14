#!/usr/bin/env python3
"""tts.py — Deck 字幕朗读（离线 Piper，每频道可独立选音色）

从 stdin 读 recognize 输出的 JSON 行，按频道配置合成并播放。

用法：
  ./recognize --packs ./packs | ./tts.py --config config.toml

配置（config.toml）：
  [general] enabled=true, max_queue=2
  [tts.police] enabled=true, voice="chaowen", speed=1.0
  [tts.npc]    enabled=true, voice="huayan",  speed=1.0
  [tts.radio]  enabled=false, voice="xiao_ya", speed=1.0

频道优先级：police > npc > radio（高优先级打断低优先级）
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

try:
    import tomllib  # Python 3.11+
except ModuleNotFoundError:  # pragma: no cover
    tomllib = None

VOICES = {
    "chaowen": "zh_CN-chaowen-medium.onnx",   # 男声
    "huayan": "zh_CN-huayan-medium.onnx",     # 女声
    "xiao_ya": "zh_CN-xiao_ya-medium.onnx",   # 女声
}

# recognize 的 lib_index -> 频道
LIB_CHANNEL = {0: "radio", 1: "radio", 2: "npc", 3: "police"}
PRIORITY = {"radio": 0, "npc": 1, "police": 2}

DEFAULT_CONFIG = """[general]
enabled = true
max_queue = 2

[tts.police]
enabled = true
voice = "chaowen"
speed = 1.0

[tts.npc]
enabled = true
voice = "huayan"
speed = 1.0

[tts.radio]
enabled = false
voice = "xiao_ya"
speed = 1.0
"""


def log(msg: str) -> None:
    print(f"[tts] {msg}", file=sys.stderr, flush=True)


def load_config(path: str) -> dict:
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as f:
            f.write(DEFAULT_CONFIG)
        log(f"生成默认配置: {path}")
    if tomllib is None:
        log("Python 缺少 tomllib，使用默认配置")
        return {"general": {"enabled": True, "max_queue": 2},
                "tts": {c: {"enabled": c != "radio",
                            "voice": {"police": "chaowen", "npc": "huayan", "radio": "xiao_ya"}[c],
                            "speed": 1.0} for c in PRIORITY}}
    with open(path, "rb") as f:
        return tomllib.load(f)


class Player:
    def __init__(self, piper: str, models: str, config: dict):
        self.piper = piper
        self.models = models
        self.general = config.get("general", {})
        self.tts = config.get("tts", {})
        self.proc: subprocess.Popen | None = None
        self.current_channel = ""
        self.queue: list[tuple[str, str]] = []
        self.last_text = ""
        self.player_cmd = self._pick_player()

    @staticmethod
    def _pick_player() -> list[str] | None:
        for cmd in (["pw-play"], ["paplay"], ["aplay", "-q"]):
            if shutil.which(cmd[0]):
                return cmd
        return None

    def channel_conf(self, channel: str) -> dict:
        return self.tts.get(channel, {})

    def enabled(self, channel: str) -> bool:
        if not self.general.get("enabled", True):
            return False
        return bool(self.channel_conf(channel).get("enabled", False))

    def speak(self, text: str, channel: str) -> None:
        text = text.strip()
        if not text:
            return
        if not self.enabled(channel):
            return
        if text == self.last_text:
            return
        self.last_text = text

        if self.proc is not None and self.proc.poll() is None:
            # 正在朗读
            if PRIORITY[channel] >= PRIORITY.get(self.current_channel, -1):
                self.proc.terminate()
                self.proc = None
            else:
                max_q = int(self.general.get("max_queue", 2))
                self.queue.append((text, channel))
                if len(self.queue) > max_q:
                    self.queue.pop(0)
                return
        self._start(text, channel)

    def _start(self, text: str, channel: str) -> None:
        conf = self.channel_conf(channel)
        voice = conf.get("voice", "huayan")
        speed = float(conf.get("speed", 1.0))
        model = os.path.join(self.models, VOICES.get(voice, VOICES["huayan"]))
        if not os.path.exists(model):
            log(f"音色文件缺失: {model}")
            return
        length_scale = 1.0 / max(speed, 0.1)
        tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        tmp.close()
        try:
            subprocess.run(
                [self.piper, "-m", model, "-f", tmp.name,
                 "--length_scale", f"{length_scale:.3f}", "--", text],
                check=True, capture_output=True,
            )
        except subprocess.CalledProcessError as exc:
            log(f"合成失败: {exc.stderr.decode('utf-8', 'ignore')[:200]}")
            os.unlink(tmp.name)
            return
        self.current_channel = channel
        play = self.player_cmd
        if not play:
            log("找不到播放器（pw-play/paplay/aplay）")
            os.unlink(tmp.name)
            return
        self.proc = subprocess.Popen(play + [tmp.name])
        self._cleanup_later(tmp.name)

    def _cleanup_later(self, path: str) -> None:
        def run():
            while self.proc is not None and self.proc.poll() is None:
                time.sleep(0.1)
            try:
                os.unlink(path)
            except OSError:
                pass
            self.proc = None
            self.current_channel = ""
            if self.queue:
                text, channel = self.queue.pop(0)
                self._start(text, channel)
        import threading
        threading.Thread(target=run, daemon=True).start()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=os.path.expanduser("~/ps5-sub/config.toml"))
    ap.add_argument("--models", default=os.path.expanduser("~/ps5-sub/tts/models"))
    ap.add_argument("--piper", default=os.path.expanduser("~/ps5-sub/tts/piper/piper"))
    args = ap.parse_args()

    config = load_config(args.config)
    player = Player(args.piper, args.models, config)
    log(f"就绪：piper={args.piper} models={args.models}")

    for line in sys.stdin:
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        if ev.get("kind") != "subtitle":
            continue
        channel = LIB_CHANNEL.get(int(ev.get("lib", -1)), "")
        if not channel:
            continue
        player.speak(str(ev.get("text", "")), channel)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
