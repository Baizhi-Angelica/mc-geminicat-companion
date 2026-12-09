#!/usr/bin/env python3
"""One-click Iris + Sodium + Complementary Unbound / BSL shader setup for Minecraft 1.21.11 Fabric.

Designed for both direct user invocation (`setup.ps1`) and AI Coding Agents following `AGENTS.md`.
Uses only Python standard library modules and downloads directly from official Modrinth CDN.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import sys
import tempfile
import urllib.parse
import urllib.request
import zipfile
from typing import Any

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
BOT_DIR = SCRIPT_DIR.parent
MC_COMPANION_DIR = BOT_DIR.parent

MODRINTH_API = "https://api.modrinth.com/v2"
USER_AGENT = "mc-geminicat-companion/1.0 (https://github.com/Baizhi-Angelica/mc-geminicat-companion)"

# Balanced high-visual / high-FPS preset tuned on local Paper + Fabric 1.21.11 client
COMPLEMENTARY_BALANCED_PRESET = """# MC GeminiCat Companion balanced preset for Complementary Shaders - Unbound
# 8-chunk shadows, no entity shadows (+FPS), low reflections/lightshafts, generated normals ON
BLOCK_REFLECT_QUALITY=1
ENTITY_SHADOW=-1
GENERATED_NORMALS=true
LIGHTSHAFT_QUALI_DEFINE=1
shadowDistance=128.0
"""

IRIS_PROPERTIES_TEMPLATE = """#This file stores configuration options for Iris, such as the currently active shaderpack
allowUnknownShaders=false
colorSpace=SRGB
disableUpdateMessage=false
enableDebugOptions=false
enableShaders=true
maxShadowRenderDistance=16
shaderPack={shader_pack}
"""

FALLBACK_FILES: dict[str, dict[str, str]] = {
    "iris": {
        "filename": "iris-fabric-1.10.8+mc1.21.11.jar",
        "url": "https://cdn.modrinth.com/data/YL57xq9U/versions/ka9PDlsN/iris-fabric-1.10.8%2Bmc1.21.11.jar",
    },
    "sodium": {
        "filename": "sodium-fabric-0.8.15+mc1.21.11.jar",
        "url": "https://cdn.modrinth.com/data/AANobbMI/versions/YDluZZCl/sodium-fabric-0.8.15%2Bmc1.21.11.jar",
    },
    "complementary-unbound": {
        "filename": "ComplementaryUnbound_r5.9.3.zip",
        "url": "https://cdn.modrinth.com/data/R6NEzAwj/versions/B1kyfoUZ/ComplementaryUnbound_r5.9.3.zip",
    },
    "bsl-shaders": {
        "filename": "BSL_v10.1.8.zip",
        "url": "https://cdn.modrinth.com/data/Q1vvjJYV/versions/Y68yiql9/BSL_v10.1.8.zip",
    },
}


def build_opener(proxy: str | None) -> urllib.request.OpenerDirector:
    handlers: list[urllib.request.BaseHandler] = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    opener = urllib.request.build_opener(*handlers)
    opener.addheaders = [("User-Agent", USER_AGENT)]
    return opener


def is_valid_zip(path: pathlib.Path) -> bool:
    if not path.is_file() or path.stat().st_size < 128:
        return False
    try:
        with zipfile.ZipFile(path, "r") as zf:
            return zf.testzip() is None
    except Exception:
        return False


def query_modrinth_latest(
    opener: urllib.request.OpenerDirector,
    slug: str,
    loaders: list[str],
    mc_version: str,
) -> dict[str, str]:
    params = urllib.parse.urlencode(
        {
            "loaders": json.dumps(loaders),
            "game_versions": json.dumps([mc_version]),
        }
    )
    url = f"{MODRINTH_API}/project/{slug}/version?{params}"
    try:
        with opener.open(url, timeout=20) as resp:
            versions: list[dict[str, Any]] = json.loads(resp.read().decode("utf-8"))
        if not versions:
            fallback_params = urllib.parse.urlencode({"loaders": json.dumps(loaders)})
            with opener.open(f"{MODRINTH_API}/project/{slug}/version?{fallback_params}", timeout=20) as resp:
                versions = json.loads(resp.read().decode("utf-8"))
        if not versions:
            raise RuntimeError(f"No Modrinth versions found for {slug}")

        releases = [v for v in versions if v.get("version_type") == "release"]
        chosen = releases[0] if releases else versions[0]
        files = chosen.get("files") or []
        primary = next((f for f in files if f.get("primary")), files[0] if files else None)
        if not primary or not primary.get("url") or not primary.get("filename"):
            raise RuntimeError(f"Missing primary download file for {slug}")
        return {
            "slug": slug,
            "version": str(chosen.get("version_number", "")),
            "filename": str(primary["filename"]),
            "url": str(primary["url"]),
        }
    except Exception as exc:
        fb = FALLBACK_FILES.get(slug)
        if fb:
            print(f"[setup_shaders] Modrinth API lookup for {slug} fell back to pinned URL ({exc})")
            return {"slug": slug, "version": "pinned", "filename": fb["filename"], "url": fb["url"]}
        raise


def download_verified_zip(opener: urllib.request.OpenerDirector, url: str, dest: pathlib.Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".dl_", suffix=dest.suffix, dir=str(dest.parent))
    os.close(fd)
    tmp_path = pathlib.Path(tmp_name)
    try:
        with opener.open(url, timeout=60) as resp, tmp_path.open("wb") as out:
            shutil.copyfileobj(resp, out)
        if not is_valid_zip(tmp_path):
            raise RuntimeError(f"Downloaded archive failed ZIP integrity check: {url}")
        tmp_path.replace(dest)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def find_existing_match(directory: pathlib.Path, prefixes: tuple[str, ...], suffix: str) -> pathlib.Path | None:
    if not directory.is_dir():
        return None
    matches: list[pathlib.Path] = []
    for item in directory.iterdir():
        if not item.is_file():
            continue
        low = item.name.lower()
        if low.endswith(suffix.lower()) and any(low.startswith(p.lower()) for p in prefixes):
            if is_valid_zip(item):
                matches.append(item)
    if not matches:
        return None
    matches.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return matches[0]


def resolve_target_mc_dirs(explicit_mc_dir: str | None, mc_version: str) -> list[pathlib.Path]:
    if explicit_mc_dir:
        base = pathlib.Path(explicit_mc_dir).expanduser().resolve()
    else:
        base = None
        for play_dir in (MC_COMPANION_DIR / "开玩点这里", MC_COMPANION_DIR.parent / "开玩点这里"):
            if play_dir.exists():
                base = play_dir / ".minecraft"
                break
        if base is None:
            base = MC_COMPANION_DIR / "开玩点这里" / ".minecraft"

    targets: list[pathlib.Path] = []
    versions_dir = base / "versions"
    if versions_dir.is_dir():
        for entry in sorted(versions_dir.iterdir()):
            if entry.is_dir() and mc_version in entry.name and "fabric" in entry.name.lower():
                targets.append(entry)

    # Always include base .minecraft so fresh installs before HMCL creates version isolation are ready too
    if base not in targets:
        targets.append(base)
    return targets


def ensure_artifact(
    opener: urllib.request.OpenerDirector,
    targets: list[pathlib.Path],
    subdir: str,
    slug: str,
    loaders: list[str],
    mc_version: str,
    existing_prefixes: tuple[str, ...],
    suffix: str,
    force: bool,
    dry_run: bool,
) -> dict[str, Any]:
    existing_source: pathlib.Path | None = None
    if not force:
        for t in targets:
            found = find_existing_match(t / subdir, existing_prefixes, suffix)
            if found:
                existing_source = found
                break

    if existing_source is not None:
        filename = existing_source.name
        synced_paths: list[str] = []
        for t in targets:
            dest_dir = t / subdir
            already = find_existing_match(dest_dir, existing_prefixes, suffix)
            if already is not None:
                synced_paths.append(str(already))
                continue
            dest = dest_dir / filename
            if not dry_run:
                dest_dir.mkdir(parents=True, exist_ok=True)
                shutil.copy2(existing_source, dest)
            synced_paths.append(str(dest))
        return {
            "slug": slug,
            "filename": filename,
            "source": "existing",
            "paths": synced_paths,
        }

    meta = query_modrinth_latest(opener, slug, loaders, mc_version)
    filename = meta["filename"]
    synced_paths = []
    first_downloaded: pathlib.Path | None = None

    for t in targets:
        dest = t / subdir / filename
        if dry_run:
            synced_paths.append(str(dest))
            continue
        if first_downloaded is None:
            print(f"[setup_shaders] Downloading {slug} ({meta['version']}) -> {dest}")
            download_verified_zip(opener, meta["url"], dest)
            first_downloaded = dest
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(first_downloaded, dest)
        synced_paths.append(str(dest))

    return {
        "slug": slug,
        "version": meta["version"],
        "filename": filename,
        "url": meta["url"],
        "source": "modrinth",
        "paths": synced_paths,
    }


def write_text_if_needed(path: pathlib.Path, content: str, force: bool, dry_run: bool) -> str:
    if path.is_file() and not force:
        return "kept"
    if dry_run:
        return "would_write"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")
    return "written"


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Download and configure Iris + Sodium + Complementary Unbound / BSL shaders for Minecraft 1.21.11."
    )
    parser.add_argument("--mc-dir", default="", help="Path to .minecraft (or version-isolated) directory")
    parser.add_argument("--mc-version", default="1.21.11", help="Target Minecraft version (default: 1.21.11)")
    parser.add_argument(
        "--shader",
        choices=("complementary", "bsl"),
        default="complementary",
        help="Active shaderpack in iris.properties (default: complementary)",
    )
    parser.add_argument(
        "--preset",
        choices=("balanced", "default"),
        default="balanced",
        help="Complementary Unbound tuning preset (default: balanced)",
    )
    parser.add_argument("--no-bsl", action="store_true", help="Skip downloading backup BSL Shaders")
    parser.add_argument("--no-mods", action="store_true", help="Skip downloading Iris / Sodium Fabric mods")
    parser.add_argument("--proxy", default="", help="Optional HTTP/HTTPS proxy URL (e.g. http://127.0.0.1:7890)")
    parser.add_argument("--force", action="store_true", help="Re-download and overwrite existing shader configs")
    parser.add_argument("--dry-run", action="store_true", help="Inspect target paths & Modrinth metadata only")
    args = parser.parse_args()

    proxy = args.proxy or os.environ.get("HTTPS_PROXY") or os.environ.get("HTTP_PROXY") or ""
    opener = build_opener(proxy or None)
    targets = resolve_target_mc_dirs(args.mc_dir or None, args.mc_version)

    print(f"[setup_shaders] Target Minecraft directories ({len(targets)}):")
    for t in targets:
        print(f"  - {t}")

    summary: dict[str, Any] = {
        "mc_version": args.mc_version,
        "targets": [str(t) for t in targets],
        "mods": [],
        "shaderpacks": [],
        "configs": [],
    }

    if not args.no_mods:
        summary["mods"].append(
            ensure_artifact(
                opener=opener,
                targets=targets,
                subdir="mods",
                slug="sodium",
                loaders=["fabric"],
                mc_version=args.mc_version,
                existing_prefixes=("sodium-fabric-", "sodium-"),
                suffix=".jar",
                force=args.force,
                dry_run=args.dry_run,
            )
        )
        summary["mods"].append(
            ensure_artifact(
                opener=opener,
                targets=targets,
                subdir="mods",
                slug="iris",
                loaders=["fabric"],
                mc_version=args.mc_version,
                existing_prefixes=("iris-fabric-", "iris-"),
                suffix=".jar",
                force=args.force,
                dry_run=args.dry_run,
            )
        )

    comp_res = ensure_artifact(
        opener=opener,
        targets=targets,
        subdir="shaderpacks",
        slug="complementary-unbound",
        loaders=["iris"],
        mc_version=args.mc_version,
        existing_prefixes=("ComplementaryUnbound_",),
        suffix=".zip",
        force=args.force,
        dry_run=args.dry_run,
    )
    summary["shaderpacks"].append(comp_res)

    bsl_res: dict[str, Any] | None = None
    if not args.no_bsl:
        bsl_res = ensure_artifact(
            opener=opener,
            targets=targets,
            subdir="shaderpacks",
            slug="bsl-shaders",
            loaders=["iris"],
            mc_version=args.mc_version,
            existing_prefixes=("BSL_",),
            suffix=".zip",
            force=args.force,
            dry_run=args.dry_run,
        )
        summary["shaderpacks"].append(bsl_res)

    active_pack = (
        bsl_res["filename"]
        if (args.shader == "bsl" and bsl_res is not None)
        else comp_res["filename"]
    )
    iris_content = IRIS_PROPERTIES_TEMPLATE.format(shader_pack=active_pack)

    for t in targets:
        iris_cfg = t / "config" / "iris.properties"
        iris_status = write_text_if_needed(iris_cfg, iris_content, args.force, args.dry_run)
        summary["configs"].append({"path": str(iris_cfg), "status": iris_status, "shaderPack": active_pack})

        if args.preset == "balanced":
            preset_cfg = t / "shaderpacks" / f"{comp_res['filename']}.txt"
            preset_status = write_text_if_needed(
                preset_cfg, COMPLEMENTARY_BALANCED_PRESET, args.force, args.dry_run
            )
            summary["configs"].append({"path": str(preset_cfg), "status": preset_status, "preset": "balanced"})

    print("[setup_shaders] Done! Active shaderpack:", active_pack)
    print("[setup_shaders] In-game hotkeys: press 'K' to toggle shaders on/off, 'O' to open Iris shader settings.")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
