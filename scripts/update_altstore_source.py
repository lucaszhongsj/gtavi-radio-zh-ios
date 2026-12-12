#!/usr/bin/env python3
"""从 GitHub Releases 生成 AltStore / SideStore / Feather 兼容的 apps.json。

订阅源指向本仓库的 Release：每次发布 IPA 后运行本脚本即可更新源，
SHA-256 取 GitHub API 返回的资产 digest，缺失时下载 IPA 本地计算。
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import plistlib
import urllib.request
import zipfile
from pathlib import Path

REPO = os.environ.get("GITHUB_REPOSITORY", "lucaszhongsj/gtavi-radio-zh-ios")
MAX_VERSIONS = 8
ROOT = Path(__file__).resolve().parent.parent
OUTPUT_PATH = ROOT / "apps.json"

BUNDLE_ID = "com.gtaviradio.subtitles.ios"
DEVELOPER = "nightdark-ui"
LOCALIZED_DESC = (
    "GTA6 电台 / NPC / 警用电台双语字幕副屏：把 iPad / iPhone 摆在电视或音箱旁，\n"
    "用离线声学指纹识别实时显示游戏台词，不联网、不串流、不上传音频。\n\n"
    "• 离线识别：上游 C++20 指纹引擎原样编入，141 MiB 基础资源包内置\n"
    "• 警用扩展包：可选导入约 2 GB police_pack，112 万条警用变体可识别\n"
    "• 巨幕字幕布局：主字幕按屏宽自适应，最多两行自动缩放\n"
    "• 顶栏状态行：音源指示、票数、识别耗时；点内容区切换显隐\n"
    "• PS5 音频串流（实验）：同一局域网内直连主机采集\n\n"
    "⚠️ 未签名 IPA：下载后用 Sideloadly / AltStore / SideStore / Feather 等工具\n"
    "以自己的 Apple ID 签名安装。免费账号证书 7 天有效。\n\n"
    "Unofficial port of the GTA6 radio subtitle engine (GPL-3.0) to iOS/iPadOS.\n"
    "Unsigned IPA — sign with your own Apple ID via Sideloadly / AltStore."
)


def http_get_bytes(url: str, timeout: int = 30) -> bytes:
    headers = {
        "User-Agent": f"{REPO}-altstore-sync/1.0",
        "Accept": "application/vnd.github+json",
    }
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token and ("api.github.com" in url or "github.com" in url):
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def inspect_ipa_bytes(ipa_bytes: bytes) -> dict:
    """从 IPA 内的 Info.plist 读 bundle id / build 号 / 最低系统版本。"""
    meta: dict = {}
    with zipfile.ZipFile(io.BytesIO(ipa_bytes), "r") as zf:
        info_names = [
            n for n in zf.namelist()
            if n.startswith("Payload/") and n.endswith(".app/Info.plist") and n.count("/") == 2
        ]
        if info_names:
            info = plistlib.loads(zf.read(info_names[0]))
            if info.get("CFBundleVersion"):
                meta["buildVersion"] = str(info["CFBundleVersion"])
            if info.get("MinimumOSVersion"):
                meta["minOSVersion"] = str(info["MinimumOSVersion"])
            if info.get("CFBundleIdentifier"):
                meta["bundleIdentifier"] = str(info["CFBundleIdentifier"])
    return meta


def load_existing_versions() -> dict[str, dict]:
    if not OUTPUT_PATH.exists():
        return {}
    try:
        existing = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        versions = existing.get("apps", [{}])[0].get("versions", [])
        return {v["version"]: v for v in versions if isinstance(v, dict) and "version" in v}
    except Exception:
        return {}


def main() -> None:
    existing_by_ver = load_existing_versions()
    api_url = f"https://api.github.com/repos/{REPO}/releases?per_page=20"
    releases = json.loads(http_get_bytes(api_url).decode("utf-8"))

    versions_out: list[dict] = []
    bundle_id = BUNDLE_ID

    for rel in releases:
        if rel.get("draft") or rel.get("prerelease"):
            continue
        assets = [a for a in rel.get("assets", []) if a.get("name", "").endswith(".ipa")]
        if not assets:
            continue
        asset = assets[0]
        tag = str(rel.get("tag_name") or "").strip()
        version = tag.lstrip("vV")
        if not version:
            continue

        prev = existing_by_ver.get(version, {})
        digest_raw = str(asset.get("digest") or "")
        sha256 = (
            digest_raw.split("sha256:", 1)[1].lower()
            if digest_raw.startswith("sha256:")
            else prev.get("sha256")
        )
        build_ver = prev.get("buildVersion")
        min_os = prev.get("minOSVersion", "17.0")

        # 最新版本（或缺失校验值时）下载 IPA，读取精确 build 号与最低系统版本
        if (len(versions_out) == 0 and not build_ver) or not sha256:
            ipa_bytes = http_get_bytes(asset["browser_download_url"], timeout=300)
            if not sha256:
                sha256 = hashlib.sha256(ipa_bytes).hexdigest()
            ipa_meta = inspect_ipa_bytes(ipa_bytes)
            build_ver = ipa_meta.get("buildVersion") or build_ver
            min_os = ipa_meta.get("minOSVersion") or min_os
            bundle_id = ipa_meta.get("bundleIdentifier") or bundle_id

        entry: dict = {"version": version}
        if build_ver:
            entry["buildVersion"] = build_ver
        entry.update({
            "date": rel.get("published_at") or rel.get("created_at"),
            "localizedDescription": (rel.get("body") or f"GTA6 字幕 v{version}").strip(),
            "downloadURL": asset["browser_download_url"],
            "size": int(asset["size"]),
            "sha256": sha256,
            "minOSVersion": min_os,
        })
        versions_out.append(entry)
        if len(versions_out) >= MAX_VERSIONS:
            break

    if not versions_out:
        raise RuntimeError("No eligible IPA releases found on GitHub.")

    latest = versions_out[0]
    icon_url = f"https://raw.githubusercontent.com/{REPO}/main/App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png"

    app_obj: dict = {
        "name": "GTA6 字幕",
        "bundleIdentifier": bundle_id,
        "developerName": DEVELOPER,
        "subtitle": "GTA6 电台 / NPC / 警用电台双语字幕副屏（离线识别）",
        "localizedDescription": LOCALIZED_DESC,
        "iconURL": icon_url,
        "tintColor": "#E89D28",
        "category": "utilities",
        "screenshots": [],
        "appPermissions": {
            "entitlements": [],
            "privacy": {
                "NSMicrophoneUsageDescription": (
                    "需要麦克风实时采集电视/音箱外放的游戏音频，用于本地离线识别字幕；"
                    "音频不会上传或保存。"
                ),
            },
        },
        "version": latest["version"],
    }
    if "buildVersion" in latest:
        app_obj["buildVersion"] = latest["buildVersion"]
    app_obj.update({
        "versionDate": latest["date"],
        "versionDescription": latest["localizedDescription"],
        "downloadURL": latest["downloadURL"],
        "size": latest["size"],
        "versions": versions_out,
    })

    source_doc = {
        "name": "GTA6 字幕 · 自动更新源",
        "identifier": "com.gtaviradio.subtitles.source",
        "subtitle": "GTA6 电台字幕 iOS 版官方源 (AltStore / SideStore / Feather)",
        "description": (
            "GTA6 电台 / NPC / 警用电台双语字幕副屏（离线指纹识别，未签名 IPA）。"
            "每次 GitHub Release 发布自动同步，内含 SHA-256 校验。"
        ),
        "iconURL": icon_url,
        "website": f"https://github.com/{REPO}",
        "tintColor": "#E89D28",
        "featuredApps": [bundle_id],
        "apps": [app_obj],
        "news": [],
    }

    OUTPUT_PATH.write_text(
        json.dumps(source_doc, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"[OK] Wrote {OUTPUT_PATH} with {len(versions_out)} versions (latest: v{latest['version']}).")


if __name__ == "__main__":
    main()
