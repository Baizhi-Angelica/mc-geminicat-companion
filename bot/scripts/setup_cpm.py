#!/usr/bin/env python3
"""
一键从 Modrinth 官方源下载并校验 Customizable Player Models (CPM) 客户端 Mod (Fabric 1.21.11)
与服务端插件 (Paper/Bukkit 1.21.11)，自动兼容仓库内/同级目录布局及 HMCL 版本隔离目录。

用法:
  python bot/scripts/setup_cpm.py [--proxy http://127.0.0.1:7890] [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import tempfile
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
UA = "mc-geminicat-companion/1.0 (https://github.com/Baizhi-Angelica/mc-geminicat-companion)"


def build_opener(proxy: str | None):
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(*handlers)


def is_valid_zip(path: Path) -> bool:
    if not path.is_file() or path.stat().st_size < 128:
        return False
    try:
        with zipfile.ZipFile(path, "r") as zf:
            return zf.testzip() is None
    except Exception:
        return False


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


def download_verified_jar(opener, url: str, dest: Path):
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".cpm_dl_", suffix=dest.suffix, dir=str(dest.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with opener.open(req, timeout=60) as resp, tmp_path.open("wb") as f:
            shutil.copyfileobj(resp, f)
        if not is_valid_zip(tmp_path):
            raise RuntimeError(f"下载的 JAR 未通过 ZIP 完整性校验: {url}")
        tmp_path.replace(dest)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def resolve_client_mods_dirs(game_version: str) -> list[Path]:
    mc_base = None
    for play_dir in (REPO_ROOT / "开玩点这里", REPO_ROOT.parent / "开玩点这里"):
        if play_dir.exists():
            mc_base = play_dir / ".minecraft"
            break
    if mc_base is None:
        return [REPO_ROOT / "assets" / "cpm" / "downloads" / "client_mods"]

    targets: list[Path] = []
    versions_dir = mc_base / "versions"
    if versions_dir.is_dir():
        for entry in sorted(versions_dir.iterdir()):
            if entry.is_dir() and game_version in entry.name and "fabric" in entry.name.lower():
                targets.append(entry / "mods")
    base_mods = mc_base / "mods"
    if base_mods not in targets:
        targets.append(base_mods)
    return targets


def resolve_server_plugins_dir() -> Path:
    candidates = [
        REPO_ROOT / "paper_server_1.21.11" / "plugins",
        REPO_ROOT.parent / "paper_server_1.21.11" / "plugins",
        REPO_ROOT / "paper_server" / "plugins",
        REPO_ROOT.parent / "paper_server" / "plugins",
    ]
    for p in candidates:
        if p.exists():
            return p
    return REPO_ROOT / "assets" / "cpm" / "downloads" / "server_plugins"


def deploy_to_dirs(opener, url: str, fname: str, out_dirs: list[Path], label: str, ver: str, dry_run: bool, force: bool):
    first_ready: Path | None = None
    for out_dir in out_dirs:
        dest = out_dir / fname
        if not force and is_valid_zip(dest):
            print(f"[CPM] 已存在且校验通过，跳过重复下载 {label} ({ver}): {dest}")
            first_ready = dest
            continue
        if dry_run:
            print(f"[CPM] [dry-run] 将部署 {label} ({ver}): {dest}")
            continue
        out_dir.mkdir(parents=True, exist_ok=True)
        # 清理同目录旧版 CPM jar，避免 Fabric/Paper 冲突加载两个版本
        for old in out_dir.glob("CustomPlayerModels*.jar"):
            if old.name != fname:
                old.unlink(missing_ok=True)
        if first_ready is None:
            print(f"[CPM] 正在下载 {label} ({ver}): {fname} -> {dest}")
            download_verified_jar(opener, url, dest)
            first_ready = dest
        else:
            shutil.copy2(first_ready, dest)
        print(f"[CPM] 部署完成并校验通过: {dest}")


def main():
    parser = argparse.ArgumentParser(description="Download & deploy CPM Fabric 1.21.11 + Paper plugin")
    parser.add_argument("--proxy", default=os.environ.get("HTTPS_PROXY") or os.environ.get("HTTP_PROXY") or "")
    parser.add_argument("--mc-version", default="1.21.11")
    parser.add_argument("--force", action="store_true", help="强制重新下载并覆盖已有文件")
    parser.add_argument("--dry-run", action="store_true", help="仅检查目标路径与版本信息，不下载写入")
    args = parser.parse_args()

    opener = build_opener(args.proxy.strip() or None)

    client_dirs = resolve_client_mods_dirs(args.mc_version)
    server_dir = resolve_server_plugins_dir()

    for loader, out_dirs, label in [
        ("fabric", client_dirs, "Fabric 客户端 Mod"),
        ("spigot", [server_dir], "Paper/Bukkit 服务端插件"),
    ]:
        ver, fname, url = fetch_latest_cpm(opener, loader, args.mc_version)
        deploy_to_dirs(opener, url, fname, out_dirs, label, ver, args.dry_run, args.force)

    print(
        "\n下一步：重启 Paper 私服与 Fabric 1.21.11 客户端，在控制面板三态切换或 CPM 编辑器中载入 "
        "assets/cpm/gemini_cat_model.cpmproject（星空和服）或 gemini_cat_starry_dress.cpmproject（设定星空裙）即可！"
    )


if __name__ == "__main__":
    main()
