#!/usr/bin/env python3
"""
一键从 Modrinth 官方源下载 Customizable Player Models (CPM) 客户端 Mod (Fabric 1.21.11)
与服务端插件 (Paper/Bukkit 1.21.11)，配合 assets/cpm/gemini_cat_model.cpmproject 启用 3D 猫耳、
纤细渐变猫尾与 8 种面部表情联动！

用法:
  python bot/scripts/setup_cpm.py [--proxy http://127.0.0.1:7890]
"""
import argparse
import json
import os
import urllib.parse
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"


def build_opener(proxy: str | None):
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(*handlers)


def fetch_latest_cpm(opener, loader: str, game_version: str = "1.21.11"):
    params = urllib.parse.urlencode({"loaders": json.dumps([loader])})
    url = f"https://api.modrinth.com/v2/project/custom-player-models/version?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with opener.open(req, timeout=30) as resp:
        versions = json.loads(resp.read().decode("utf-8"))

    # 优先匹配精确 1.21.11，其次匹配最新 1.21.x
    chosen = None
    for v in versions:
        gvs = v.get("game_versions") or []
        if game_version in gvs:
            chosen = v
            break
    if not chosen:
        for v in versions:
            gvs = v.get("game_versions") or []
            if any(str(g).startswith("1.21") for g in gvs):
                chosen = v
                break
    if not chosen or not chosen.get("files"):
        raise RuntimeError(f"未在 Modrinth 找到适用于 {loader} {game_version} 的 CPM 版本")

    primary = next((f for f in chosen["files"] if f.get("primary")), chosen["files"][0])
    return chosen.get("version_number"), primary["filename"], primary["url"]


def download_file(opener, url: str, dest: Path):
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with opener.open(req, timeout=60) as resp, open(dest, "wb") as f:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            f.write(chunk)


def main():
    parser = argparse.ArgumentParser(description="Download CPM Fabric 1.21.11 + Paper plugin")
    parser.add_argument("--proxy", default=os.environ.get("HTTPS_PROXY") or os.environ.get("HTTP_PROXY") or "")
    parser.add_argument("--mc-version", default="1.21.11")
    args = parser.parse_args()

    opener = build_opener(args.proxy.strip() or None)

    mods_dir = REPO_ROOT / "开玩点这里" / ".minecraft" / "mods"
    plugins_dir_121 = REPO_ROOT / "paper_server_1.21.11" / "plugins"
    plugins_dir_legacy = REPO_ROOT / "paper_server" / "plugins"
    fallback_dir = REPO_ROOT / "assets" / "cpm" / "downloads"

    client_out_dir = mods_dir if mods_dir.exists() else fallback_dir / "client_mods"
    if plugins_dir_121.exists():
        server_out_dir = plugins_dir_121
    elif plugins_dir_legacy.exists():
        server_out_dir = plugins_dir_legacy
    else:
        server_out_dir = fallback_dir / "server_plugins"

    for loader, out_dir, label in [
        ("fabric", client_out_dir, "Fabric 客户端 Mod"),
        ("spigot", server_out_dir, "Paper/Bukkit 服务端插件"),
    ]:
        ver, fname, url = fetch_latest_cpm(opener, loader, args.mc_version)
        dest = out_dir / fname
        print(f"[CPM] 正在下载 {label} ({ver}): {fname} -> {dest}")
        download_file(opener, url, dest)
        print(f"[CPM] 下载完成: {dest}")

    print("\n下一步：重启 Paper 私服与 Fabric 1.21.11 客户端，在控制面板三态切换或 CPM 编辑器中载入 assets/cpm/gemini_cat_model.cpmproject（星空和服）或 gemini_cat_starry_dress.cpmproject（设定星空裙）即可！")


if __name__ == "__main__":
    main()
