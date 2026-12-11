#!/usr/bin/env python3
"""Build Millenaire_Heritage_1.21.11.zip resource pack & millenaire_blocks_registry.json."""

from __future__ import annotations

import argparse
import io
import json
import os
import pathlib
import re
import shutil
import struct
import urllib.request
import zipfile
import zlib
from typing import Any

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
BOT_DIR = SCRIPT_DIR.parent
MC_COMPANION_DIR = BOT_DIR.parent
WORKSPACE_DIR = MC_COMPANION_DIR.parent.parent

DEFAULT_PACK_ZIP = WORKSPACE_DIR / ".temp" / "[1.21.1]龙与地上村舰长服.zip"
MILLENAIRE_JAR_IN_ZIP = ".minecraft/versions/1.21.1-NeoForge_21.1.264/mods/millenaire-9.0.3-zh-cn.jar"
MILLENAIRE_SITE_URL = "https://www.millenaire.org/"
MILLENAIRE_FALLBACK_JAR_URL = "https://www.millenaire.org/api/downloads/9.1.1~millenaire-9.1.1.jar"
DEFAULT_NOTE_BLOCK_INSTRUMENTS = [
    "harp", "basedrum", "snare", "hat", "bass", "flute", "bell", "guitar",
    "chime", "xylophone", "iron_xylophone", "cow_bell", "didgeridoo", "bit",
    "banjo", "pling", "zombie", "skeleton", "creeper", "dragon", "wither_skeleton",
    "piglin", "custom_head",
]
BLOCKS_JSON_PATH = (
    BOT_DIR / "node_modules" / "minecraft-data" / "minecraft-data" / "data" / "pc" / "1.21.11" / "blocks.json"
)
BLOCKS_REGISTRY_PATH = BOT_DIR / "blueprints" / "millenaire_blocks_registry.json"
PLUGIN_BLOCKS_REGISTRY_PATH = (
    MC_COMPANION_DIR / "paper_plugin_wand" / "src" / "main" / "resources" / "millenaire_blocks_registry.json"
)
FOODS_REGISTRY_PATH = BOT_DIR / "blueprints" / "millenaire_foods_registry.json"
GEAR_REGISTRY_PATH = BOT_DIR / "blueprints" / "millenaire_gear_registry.json"
def resolve_default_resourcepack_out() -> pathlib.Path:
    for base in (MC_COMPANION_DIR / "开玩点这里", MC_COMPANION_DIR.parent / "开玩点这里"):
        if base.exists():
            ver_dir = base / ".minecraft" / "versions" / "1.21.11-Fabric"
            if ver_dir.exists():
                return ver_dir / "resourcepacks" / "Millenaire_Heritage_1.21.11.zip"
            return base / ".minecraft" / "resourcepacks" / "Millenaire_Heritage_1.21.11.zip"
    return (
        MC_COMPANION_DIR
        / "开玩点这里"
        / ".minecraft"
        / "resourcepacks"
        / "Millenaire_Heritage_1.21.11.zip"
    )


RESOURCEPACK_OUT_PATH = resolve_default_resourcepack_out()

# 36 Millénaire architectural full-cube blocks mapped to reserved powered note_block states
BLOCK_SPECS: list[dict[str, str]] = [
    # banjo (1..9)
    {
        "id": "timber_frame_plain",
        "zhName": "白灰泥木筋墙",
        "culture": "norman",
        "instrument": "banjo",
        "note": "1",
        "topTex": "timber_frame_plain",
        "sideTex": "timber_frame_plain_side",
        "frontTex": "timber_frame_plain_side",
    },
    {
        "id": "timber_frame_cross",
        "zhName": "诺曼十字木筋墙",
        "culture": "norman",
        "instrument": "banjo",
        "note": "2",
        "topTex": "timber_frame_cross",
        "sideTex": "timber_frame_cross",
        "frontTex": "timber_frame_cross",
    },
    {
        "id": "thatch",
        "zhName": "金黄茅草块",
        "culture": "norman",
        "instrument": "banjo",
        "note": "3",
        "topTex": "thatch_top",
        "sideTex": "thatch",
        "frontTex": "thatch",
    },
    {
        "id": "dirt_wall",
        "zhName": "夯土泥墙",
        "culture": "norman",
        "instrument": "banjo",
        "note": "4",
        "topTex": "dirt_wall",
        "sideTex": "dirt_wall",
        "frontTex": "dirt_wall",
    },
    {
        "id": "mud_brick",
        "zhName": "晒干泥砖",
        "culture": "indian",
        "instrument": "banjo",
        "note": "5",
        "topTex": "mud_brick",
        "sideTex": "mud_brick",
        "frontTex": "mud_brick",
    },
    {
        "id": "mud_brick_smooth",
        "zhName": "平砌泥砖",
        "culture": "seljuk",
        "instrument": "banjo",
        "note": "6",
        "topTex": "mud_brick_smooth",
        "sideTex": "mud_brick_smooth",
        "frontTex": "mud_brick_smooth",
    },
    {
        "id": "mud_brick_seljuk_decorated",
        "zhName": "塞尔柱彩纹泥砖",
        "culture": "seljuk",
        "instrument": "banjo",
        "note": "7",
        "topTex": "mud_brick_seljuk_decorated",
        "sideTex": "mud_brick_seljuk_decorated",
        "frontTex": "mud_brick_seljuk_decorated",
    },
    {
        "id": "mud_brick_seljuk_ornamented",
        "zhName": "塞尔柱雕花泥砖",
        "culture": "seljuk",
        "instrument": "banjo",
        "note": "8",
        "topTex": "mud_brick_seljuk_ornamented",
        "sideTex": "mud_brick_seljuk_ornamented",
        "frontTex": "mud_brick_seljuk_ornamented",
    },
    {
        "id": "banco_dry",
        "zhName": "晒干班科泥砖",
        "culture": "mayan",
        "instrument": "banjo",
        "note": "9",
        "topTex": "banco_dry",
        "sideTex": "banco_dry",
        "frontTex": "banco_dry",
    },
    # didgeridoo (1..9)
    {
        "id": "banco_painted1",
        "zhName": "彩绘班科砖·纹1",
        "culture": "mayan",
        "instrument": "didgeridoo",
        "note": "1",
        "topTex": "banco_painted1",
        "sideTex": "banco_painted1",
        "frontTex": "banco_painted1",
    },
    {
        "id": "banco_painted2",
        "zhName": "彩绘班科砖·纹2",
        "culture": "mayan",
        "instrument": "didgeridoo",
        "note": "2",
        "topTex": "banco_painted2",
        "sideTex": "banco_painted2",
        "frontTex": "banco_painted2",
    },
    {
        "id": "banco_gold_pillar",
        "zhName": "金饰班科柱",
        "culture": "mayan",
        "instrument": "didgeridoo",
        "note": "3",
        "topTex": "banco_gold_pillar_top",
        "sideTex": "banco_gold_pillar_side",
        "frontTex": "banco_gold_pillar_side",
    },
    {
        "id": "byzantine_tiles",
        "zhName": "拜占庭陶瓦块",
        "culture": "byzantines",
        "instrument": "didgeridoo",
        "note": "4",
        "topTex": "byzantine_tiles_top",
        "sideTex": "byzantine_tiles_side",
        "frontTex": "byzantine_tiles_front",
    },
    {
        "id": "byzantine_stone_tiles",
        "zhName": "拜占庭石砖瓦",
        "culture": "byzantines",
        "instrument": "didgeridoo",
        "note": "5",
        "topTex": "byzantine_stone_tiles",
        "sideTex": "byzantine_stone_tiles",
        "frontTex": "byzantine_stone_tiles",
    },
    {
        "id": "byzantine_sandstone_tiles",
        "zhName": "拜占庭砂岩瓦",
        "culture": "byzantines",
        "instrument": "didgeridoo",
        "note": "6",
        "topTex": "byzantine_sandstone_tiles",
        "sideTex": "byzantine_sandstone_tiles",
        "frontTex": "byzantine_sandstone_tiles",
    },
    {
        "id": "byzantine_stone_ornament",
        "zhName": "拜占庭雕花石砖",
        "culture": "byzantines",
        "instrument": "didgeridoo",
        "note": "7",
        "topTex": "byzantine_stone_ornament",
        "sideTex": "byzantine_stone_ornament",
        "frontTex": "byzantine_stone_ornament",
    },
    {
        "id": "byzantine_sandstone_ornament",
        "zhName": "拜占庭雕花砂岩",
        "culture": "byzantines",
        "instrument": "didgeridoo",
        "note": "8",
        "topTex": "byzantine_sandstone_ornament",
        "sideTex": "byzantine_sandstone_ornament",
        "frontTex": "byzantine_sandstone_ornament",
    },
    {
        "id": "byzantine_mosaic_red",
        "zhName": "拜占庭红底马赛克",
        "culture": "byzantines",
        "instrument": "didgeridoo",
        "note": "9",
        "topTex": "byzantine_mosaic_red",
        "sideTex": "byzantine_mosaic_red",
        "frontTex": "byzantine_mosaic_red",
    },
    # cow_bell (1..9)
    {
        "id": "byzantine_fresco",
        "zhName": "拜占庭壁画砖",
        "culture": "byzantines",
        "instrument": "cow_bell",
        "note": "1",
        "topTex": "byzantine_fresco",
        "sideTex": "byzantine_fresco",
        "frontTex": "byzantine_fresco",
    },
    {
        "id": "chiseled_plaster_light_blue",
        "zhName": "天蓝錾刻灰泥",
        "culture": "seljuk",
        "instrument": "cow_bell",
        "note": "2",
        "topTex": "chiseled_plaster_light_blue",
        "sideTex": "chiseled_plaster_light_blue",
        "frontTex": "chiseled_plaster_light_blue",
    },
    {
        "id": "plaster_bricks_light_blue",
        "zhName": "天蓝灰泥砖",
        "culture": "seljuk",
        "instrument": "cow_bell",
        "note": "3",
        "topTex": "plaster_bricks_light_blue",
        "sideTex": "plaster_bricks_light_blue",
        "frontTex": "plaster_bricks_light_blue",
    },
    {
        "id": "decorated_brick_white",
        "zhName": "拉杰普特白雕砖",
        "culture": "indian",
        "instrument": "cow_bell",
        "note": "4",
        "topTex": "decorated_brick_white",
        "sideTex": "decorated_brick_white",
        "frontTex": "decorated_brick_white",
    },
    {
        "id": "decorated_brick_light_blue",
        "zhName": "天蓝雕花砖",
        "culture": "indian",
        "instrument": "cow_bell",
        "note": "5",
        "topTex": "decorated_brick_light_blue",
        "sideTex": "decorated_brick_light_blue",
        "frontTex": "decorated_brick_light_blue",
    },
    {
        "id": "painted_brick_white",
        "zhName": "粉白彩绘砖",
        "culture": "indian",
        "instrument": "cow_bell",
        "note": "6",
        "topTex": "painted_brick_white",
        "sideTex": "painted_brick_white",
        "frontTex": "painted_brick_white",
    },
    {
        "id": "painted_brick_light_blue",
        "zhName": "浅蓝彩绘砖",
        "culture": "indian",
        "instrument": "cow_bell",
        "note": "7",
        "topTex": "painted_brick_light_blue",
        "sideTex": "painted_brick_light_blue",
        "frontTex": "painted_brick_light_blue",
    },
    {
        "id": "paper_wall",
        "zhName": "和风障子纸格墙",
        "culture": "japanese",
        "instrument": "cow_bell",
        "note": "8",
        "topTex": "paper_wall",
        "sideTex": "paper_wall",
        "frontTex": "paper_wall",
    },
    {
        "id": "gray_tiles",
        "zhName": "和风青灰屋瓦",
        "culture": "japanese",
        "instrument": "cow_bell",
        "note": "9",
        "topTex": "gray_tiles",
        "sideTex": "gray_tiles",
        "frontTex": "gray_tiles",
    },
    # iron_xylophone (1..9)
    {
        "id": "green_tiles",
        "zhName": "翡翠琉璃屋瓦",
        "culture": "japanese",
        "instrument": "iron_xylophone",
        "note": "1",
        "topTex": "green_tiles",
        "sideTex": "green_tiles",
        "frontTex": "green_tiles",
    },
    {
        "id": "red_tiles",
        "zhName": "朱红陶瓦块",
        "culture": "japanese",
        "instrument": "iron_xylophone",
        "note": "2",
        "topTex": "red_tiles",
        "sideTex": "red_tiles",
        "frontTex": "red_tiles",
    },
    {
        "id": "sandstone_carved",
        "zhName": "印度雕花砂岩",
        "culture": "indian",
        "instrument": "iron_xylophone",
        "note": "3",
        "topTex": "sandstone_carved_top",
        "sideTex": "sandstone_carved",
        "frontTex": "sandstone_carved",
    },
    {
        "id": "ochre_sandstone_carved",
        "zhName": "赭黄雕花砂岩",
        "culture": "indian",
        "instrument": "iron_xylophone",
        "note": "4",
        "topTex": "ochre_sandstone_carved_top",
        "sideTex": "ochre_sandstone_carved",
        "frontTex": "ochre_sandstone_carved",
    },
    {
        "id": "red_sandstone_carved",
        "zhName": "红砂岩浮雕",
        "culture": "indian",
        "instrument": "iron_xylophone",
        "note": "5",
        "topTex": "red_sandstone_carved_top",
        "sideTex": "red_sandstone_carved",
        "frontTex": "red_sandstone_carved",
    },
    {
        "id": "mayan_gold_block",
        "zhName": "玛雅神庙金石砖",
        "culture": "mayan",
        "instrument": "iron_xylophone",
        "note": "6",
        "topTex": "mayan_gold_block",
        "sideTex": "mayan_gold_block",
        "frontTex": "mayan_gold_block",
    },
    {
        "id": "ice_brick",
        "zhName": "因纽特坚冰砖",
        "culture": "inuit",
        "instrument": "iron_xylophone",
        "note": "7",
        "topTex": "ice_brick",
        "sideTex": "ice_brick",
        "frontTex": "ice_brick",
    },
    {
        "id": "snow_brick",
        "zhName": "因纽特压雪砖",
        "culture": "inuit",
        "instrument": "iron_xylophone",
        "note": "8",
        "topTex": "snow_brick",
        "sideTex": "snow_brick",
        "frontTex": "snow_brick",
    },
    {
        "id": "sod_spruce",
        "zhName": "因纽特云杉草皮墙",
        "culture": "inuit",
        "instrument": "iron_xylophone",
        "note": "9",
        "topTex": "minecraft:block/spruce_planks",
        "sideTex": "sod_spruce",
        "frontTex": "sod_spruce",
    },
]


def compute_png_avg_rgb(png_bytes: bytes) -> list[int]:
    """Decode a PNG in pure stdlib Python and return average [r, g, b] for opaque pixels."""
    if not png_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return [160, 140, 120]
    pos = 8
    width = height = bit_depth = color_type = 0
    idat_chunks: list[bytes] = []
    palette: list[tuple[int, int, int]] = []

    while pos + 8 <= len(png_bytes):
        length = struct.unpack(">I", png_bytes[pos : pos + 4])[0]
        ctype = png_bytes[pos + 4 : pos + 8]
        cdata = png_bytes[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, _, _, interlace = struct.unpack(">IIBBBBB", cdata)
            if interlace != 0 or bit_depth != 8:
                return [160, 140, 120]
        elif ctype == b"PLTE":
            palette = [(cdata[i], cdata[i + 1], cdata[i + 2]) for i in range(0, len(cdata) - 2, 3)]
        elif ctype == b"IDAT":
            idat_chunks.append(cdata)
        elif ctype == b"IEND":
            break

    if not idat_chunks or width == 0 or height == 0:
        return [160, 140, 120]

    bpp_map = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
    bpp = bpp_map.get(color_type)
    if bpp is None:
        return [160, 140, 120]

    raw = zlib.decompress(b"".join(idat_chunks))
    stride = width * bpp
    prev_row = bytearray(stride)
    idx = 0
    r_sum = g_sum = b_sum = count = 0

    def paeth(a: int, b: int, c: int) -> int:
        p = a + b - c
        pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
        if pa <= pb and pa <= pc:
            return a
        return b if pb <= pc else c

    for _ in range(height):
        ftype = raw[idx]
        idx += 1
        row = bytearray(raw[idx : idx + stride])
        idx += stride
        for x in range(stride):
            left = row[x - bpp] if x >= bpp else 0
            up = prev_row[x]
            up_left = prev_row[x - bpp] if x >= bpp else 0
            if ftype == 1:
                row[x] = (row[x] + left) & 0xFF
            elif ftype == 2:
                row[x] = (row[x] + up) & 0xFF
            elif ftype == 3:
                row[x] = (row[x] + ((left + up) >> 1)) & 0xFF
            elif ftype == 4:
                row[x] = (row[x] + paeth(left, up, up_left)) & 0xFF

        for px in range(width):
            off = px * bpp
            if color_type == 6:
                r, g, b, a = row[off], row[off + 1], row[off + 2], row[off + 3]
                if a < 16:
                    continue
            elif color_type == 2:
                r, g, b = row[off], row[off + 1], row[off + 2]
            elif color_type == 3:
                ci = row[off]
                r, g, b = palette[ci] if ci < len(palette) else (160, 140, 120)
            elif color_type == 4:
                v, a = row[off], row[off + 1]
                if a < 16:
                    continue
                r = g = b = v
            else:
                r = g = b = row[off]
            r_sum += r
            g_sum += g
            b_sum += b
            count += 1
        prev_row = row

    if count == 0:
        return [160, 140, 120]
    return [round(r_sum / count), round(g_sum / count), round(b_sum / count)]


def load_note_block_states() -> tuple[list[str], list[str], list[str]]:
    """Read exact instrument, note, and powered state values for note_block from 1.21.11 blocks.json (with built-in fallback)."""
    if BLOCKS_JSON_PATH.exists():
        blocks = json.loads(BLOCKS_JSON_PATH.read_text(encoding="utf-8"))
        for entry in blocks:
            if entry.get("name") == "note_block":
                by_name = {s["name"]: s for s in entry.get("states", [])}
                instruments = list(by_name["instrument"]["values"])
                notes = list(by_name["note"]["values"])
                powered_vals = ["false", "true"]
                return instruments, notes, powered_vals
    return list(DEFAULT_NOTE_BLOCK_INSTRUMENTS), [str(i) for i in range(25)], ["false", "true"]


def download_official_millenaire_jar(proxy: str = "") -> bytes:
    """Download the latest official Millénaire 9.x (1.21.1 NeoForge) JAR from millenaire.org."""
    handlers = []
    proxy_url = proxy or os.environ.get("HTTPS_PROXY") or os.environ.get("HTTP_PROXY") or ""
    if proxy_url:
        handlers.append(urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url}))
    opener = urllib.request.build_opener(*handlers)
    headers = {"User-Agent": "Mozilla/5.0 (compatible; MC-GeminiCat-Companion/1.0)"}

    jar_url = MILLENAIRE_FALLBACK_JAR_URL
    try:
        req = urllib.request.Request(MILLENAIRE_SITE_URL, headers=headers)
        with opener.open(req, timeout=20) as resp:
            html = resp.read().decode("utf-8", errors="ignore")
        matches = re.findall(r'href=["\'](/api/downloads/9\.[^"\']+\.jar)["\']', html)
        if matches:
            jar_url = "https://www.millenaire.org" + matches[0]
    except Exception as exc:
        print(f"[MillenaireRP] Warning: failed to query {MILLENAIRE_SITE_URL} ({exc}), using fallback URL.")

    print(f"[MillenaireRP] Downloading official Millénaire JAR from {jar_url} ...")
    req = urllib.request.Request(jar_url, headers=headers)
    with opener.open(req, timeout=120) as resp:
        data = resp.read()
    print(f"[MillenaireRP] Downloaded {len(data):,} bytes.")
    return data


def resolve_block_texture_ref(tex: str) -> str:
    """Resolve texture name to a namespaced Minecraft texture reference."""
    return tex if ":" in tex else f"millenaire:block/{tex}"


def build_block_model(spec: dict[str, str]) -> dict[str, Any]:
    """Build Minecraft 1.21.11 block model JSON dict for a Millénaire block."""
    top_t = resolve_block_texture_ref(spec["topTex"])
    side_t = resolve_block_texture_ref(spec["sideTex"])
    front_t = resolve_block_texture_ref(spec["frontTex"])
    if top_t == side_t == front_t:
        return {
            "parent": "minecraft:block/cube_all",
            "textures": {"all": side_t},
        }
    if side_t == front_t:
        return {
            "parent": "minecraft:block/cube_column",
            "textures": {"end": top_t, "side": side_t},
        }
    return {
        "parent": "minecraft:block/cube",
        "textures": {
            "particle": side_t,
            "down": top_t,
            "up": top_t,
            "north": front_t,
            "south": side_t,
            "west": side_t,
            "east": side_t,
        },
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build Millenaire_Heritage_1.21.11.zip resource pack from an official Millénaire 9.x JAR."
    )
    parser.add_argument("--jar", type=pathlib.Path, default=None, help="Path to a local millenaire-9.x.jar file.")
    parser.add_argument("--pack-zip", type=pathlib.Path, default=None, help="Legacy path to a modpack zip containing millenaire jar.")
    parser.add_argument("--download", action="store_true", help="Download official Millénaire 9.x JAR directly from millenaire.org.")
    parser.add_argument("--proxy", type=str, default="", help="Optional HTTP/HTTPS proxy URL (e.g. http://127.0.0.1:7890).")
    parser.add_argument("--out", type=pathlib.Path, default=None, help="Output path for Millenaire_Heritage_1.21.11.zip.")
    parser.add_argument("--no-update-registry", action="store_true", help="Do not overwrite bot/blueprints/millenaire_blocks_registry.json.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    out_path = args.out if args.out is not None else resolve_default_resourcepack_out()
    instruments, notes, powered_vals = load_note_block_states()
    assert len(BLOCK_SPECS) == 36, f"Expected 36 block specs, got {len(BLOCK_SPECS)}"

    foods = json.loads(FOODS_REGISTRY_PATH.read_text(encoding="utf-8"))
    assert len(foods) == 20, f"Expected 20 food specs, got {len(foods)}"

    gear_data = json.loads(GEAR_REGISTRY_PATH.read_text(encoding="utf-8"))
    gear_items = gear_data.get("items", [])
    equipment_sets = gear_data.get("equipmentSets", [])
    assert len(gear_items) >= 40, f"Expected >=40 gear items, got {len(gear_items)}"
    assert len(equipment_sets) >= 7, f"Expected >=7 equipment sets, got {len(equipment_sets)}"

    # Validate reserved note_block states are valid and unique
    reserved_map: dict[tuple[str, str, str], str] = {}
    allowed_instruments = {"banjo", "didgeridoo", "cow_bell", "iron_xylophone"}
    for spec in BLOCK_SPECS:
        inst = spec["instrument"]
        note = spec["note"]
        assert inst in allowed_instruments and inst in instruments, f"Invalid instrument {inst}"
        assert note in notes and 1 <= int(note) <= 24, f"Invalid note {note}"
        key = (inst, note, "true")
        assert key not in reserved_map, f"Duplicate note_block key {key}"
        reserved_map[key] = spec["id"]

    if args.jar is not None:
        jar_bytes = args.jar.read_bytes()
    elif args.pack_zip is not None:
        with zipfile.ZipFile(args.pack_zip, "r") as outer_zip:
            jar_bytes = outer_zip.read(MILLENAIRE_JAR_IN_ZIP)
    elif args.download or not DEFAULT_PACK_ZIP.exists():
        jar_bytes = download_official_millenaire_jar(proxy=args.proxy)
    else:
        with zipfile.ZipFile(DEFAULT_PACK_ZIP, "r") as outer_zip:
            jar_bytes = outer_zip.read(MILLENAIRE_JAR_IN_ZIP)

    blocks_registry: list[dict[str, Any]] = []
    out_path.parent.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(io.BytesIO(jar_bytes), "r") as jar_zip:
        jar_names = set(jar_zip.namelist())

        # Verify all textures exist in Millenaire jar (vanilla namespaced refs use client assets directly)
        needed_block_tex: set[str] = set()
        for spec in BLOCK_SPECS:
            for field in ("topTex", "sideTex", "frontTex"):
                tex = spec[field]
                if ":" in tex:
                    continue
                png_path = f"assets/millenaire/textures/block/{tex}.png"
                assert png_path in jar_names, f"Missing block texture in jar: {png_path}"
                needed_block_tex.add(tex)

        for food in foods:
            png_path = f"assets/millenaire/textures/item/{food['id']}.png"
            assert png_path in jar_names, f"Missing item texture in jar: {png_path}"

        for gear in gear_items:
            png_path = gear["jarTex"]
            assert png_path in jar_names, f"Missing gear texture in jar: {png_path}"
            for pull_tex in gear.get("pullTextures", []):
                assert pull_tex in jar_names, f"Missing bow pull texture in jar: {pull_tex}"

        for eq_set in equipment_sets:
            assert eq_set["layer1"] in jar_names, f"Missing armor layer1 in jar: {eq_set['layer1']}"
            assert eq_set["layer2"] in jar_names, f"Missing armor layer2 in jar: {eq_set['layer2']}"

        # Compute RGB & build registry
        for spec in BLOCK_SPECS:
            if ":" in spec["sideTex"]:
                rgb = [160, 140, 120]
            else:
                side_png = jar_zip.read(f"assets/millenaire/textures/block/{spec['sideTex']}.png")
                rgb = compute_png_avg_rgb(side_png)
            blocks_registry.append(
                {
                    "id": spec["id"],
                    "zhName": spec["zhName"],
                    "culture": spec["culture"],
                    "instrument": spec["instrument"],
                    "note": spec["note"],
                    "powered": "true",
                    "topTex": spec["topTex"],
                    "sideTex": spec["sideTex"],
                    "frontTex": spec["frontTex"],
                    "rgb": rgb,
                }
            )

        if not args.no_update_registry:
            reg_text = json.dumps(blocks_registry, ensure_ascii=False, indent=2)
            for reg_path in (BLOCKS_REGISTRY_PATH, PLUGIN_BLOCKS_REGISTRY_PATH):
                reg_path.parent.mkdir(parents=True, exist_ok=True)
                if not reg_path.exists() or reg_path.read_text(encoding="utf-8") != reg_text:
                    reg_path.write_text(reg_text, encoding="utf-8")

        # Build note_block.json blockstates covering every 1.21.11 combination
        variants: dict[str, dict[str, str]] = {}
        for inst in instruments:
            for note in notes:
                for pw in powered_vals:
                    state_key = f"instrument={inst},note={note},powered={pw}"
                    bid = reserved_map.get((inst, note, pw))
                    if bid:
                        variants[state_key] = {"model": f"millenaire:block/{bid}"}
                    else:
                        variants[state_key] = {"model": "minecraft:block/note_block"}

        with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as out_zip:
            pack_mcmeta = {
                "pack": {
                    "pack_format": 75,
                    "min_format": [64, 0],
                    "max_format": [99, 0],
                    "supported_formats": [64, 99],
                    "description": f"Millénaire Heritage 1.21.11 (36 Blocks + {len(foods)} Foods + {len(gear_items)} Gear & {len(equipment_sets)} Armor Sets)",
                }
            }
            out_zip.writestr("pack.mcmeta", json.dumps(pack_mcmeta, ensure_ascii=False, indent=2))
            out_zip.writestr(
                "assets/minecraft/blockstates/note_block.json",
                json.dumps({"variants": variants}, indent=2),
            )

            # Block textures
            for tex in sorted(needed_block_tex):
                png_src = f"assets/millenaire/textures/block/{tex}.png"
                out_zip.writestr(png_src, jar_zip.read(png_src))
                mcmeta_src = png_src + ".mcmeta"
                if mcmeta_src in jar_names:
                    out_zip.writestr(mcmeta_src, jar_zip.read(mcmeta_src))

            # Block models & 1.21.11 item definitions
            for spec in BLOCK_SPECS:
                bid = spec["id"]
                out_zip.writestr(
                    f"assets/millenaire/models/block/{bid}.json",
                    json.dumps(build_block_model(spec), indent=2),
                )
                out_zip.writestr(
                    f"assets/millenaire/items/{bid}.json",
                    json.dumps(
                        {"model": {"type": "minecraft:model", "model": f"millenaire:block/{bid}"}},
                        indent=2,
                    ),
                )

            # Food textures, models & 1.21.11 item definitions
            for food in foods:
                fid = food["id"]
                png_src = f"assets/millenaire/textures/item/{fid}.png"
                out_zip.writestr(png_src, jar_zip.read(png_src))
                mcmeta_src = png_src + ".mcmeta"
                if mcmeta_src in jar_names:
                    out_zip.writestr(mcmeta_src, jar_zip.read(mcmeta_src))

                out_zip.writestr(
                    f"assets/millenaire/models/item/{fid}.json",
                    json.dumps(
                        {
                            "parent": "minecraft:item/generated",
                            "textures": {"layer0": f"millenaire:item/{fid}"},
                        },
                        indent=2,
                    ),
                )
                out_zip.writestr(
                    f"assets/millenaire/items/{fid}.json",
                    json.dumps(
                        {"model": {"type": "minecraft:model", "model": f"millenaire:item/{fid}"}},
                        indent=2,
                    ),
                )

            # Culture gear textures, models & 1.21.11 item definitions
            for gear in gear_items:
                gid = gear["id"]
                png_src = gear["jarTex"]
                out_png = f"assets/millenaire/textures/item/{gid}.png"
                out_zip.writestr(out_png, jar_zip.read(png_src))
                mcmeta_src = png_src + ".mcmeta"
                if mcmeta_src in jar_names:
                    out_zip.writestr(out_png + ".mcmeta", jar_zip.read(mcmeta_src))

                model_parent = gear.get("modelParent", "minecraft:item/generated")
                out_zip.writestr(
                    f"assets/millenaire/models/item/{gid}.json",
                    json.dumps(
                        {
                            "parent": model_parent,
                            "textures": {"layer0": f"millenaire:item/{gid}"},
                        },
                        indent=2,
                    ),
                )
                pull_textures = gear.get("pullTextures", [])
                if len(pull_textures) == 3:
                    for idx, pull_src in enumerate(pull_textures):
                        pull_id = f"{gid}_pulling_{idx}"
                        out_zip.writestr(f"assets/millenaire/textures/item/{pull_id}.png", jar_zip.read(pull_src))
                        out_zip.writestr(
                            f"assets/millenaire/models/item/{pull_id}.json",
                            json.dumps(
                                {
                                    "parent": model_parent,
                                    "textures": {"layer0": f"millenaire:item/{pull_id}"},
                                },
                                indent=2,
                            ),
                        )
                    item_def = {
                        "model": {
                            "type": "minecraft:condition",
                            "property": "minecraft:using_item",
                            "on_false": {"type": "minecraft:model", "model": f"millenaire:item/{gid}"},
                            "on_true": {
                                "type": "minecraft:range_dispatch",
                                "property": "minecraft:use_duration",
                                "scale": 0.05,
                                "fallback": {"type": "minecraft:model", "model": f"millenaire:item/{gid}_pulling_0"},
                                "entries": [
                                    {"threshold": 0.65, "model": {"type": "minecraft:model", "model": f"millenaire:item/{gid}_pulling_1"}},
                                    {"threshold": 0.9, "model": {"type": "minecraft:model", "model": f"millenaire:item/{gid}_pulling_2"}},
                                ],
                            },
                        }
                    }
                    out_zip.writestr(f"assets/millenaire/items/{gid}.json", json.dumps(item_def, indent=2))
                else:
                    out_zip.writestr(
                        f"assets/millenaire/items/{gid}.json",
                        json.dumps(
                            {"model": {"type": "minecraft:model", "model": f"millenaire:item/{gid}"}},
                            indent=2,
                        ),
                    )

            # 1.21.11 3D worn armor equipment definitions & humanoid layer textures
            for eq_set in equipment_sets:
                sid = eq_set["id"]
                out_zip.writestr(
                    f"assets/millenaire/textures/entity/equipment/humanoid/{sid}.png",
                    jar_zip.read(eq_set["layer1"]),
                )
                out_zip.writestr(
                    f"assets/millenaire/textures/entity/equipment/humanoid_leggings/{sid}.png",
                    jar_zip.read(eq_set["layer2"]),
                )
                out_zip.writestr(
                    f"assets/millenaire/equipment/{sid}.json",
                    json.dumps(
                        {
                            "layers": {
                                "humanoid": [{"texture": f"millenaire:{sid}"}],
                                "humanoid_leggings": [{"texture": f"millenaire:{sid}"}],
                            }
                        },
                        indent=2,
                    ),
                )

    # Self-verify generated zip
    with zipfile.ZipFile(out_path, "r") as vz:
        assert vz.testzip() is None, "Generated resource pack failed testzip()"
        vnames = set(vz.namelist())
        nb_bs = json.loads(vz.read("assets/minecraft/blockstates/note_block.json").decode("utf-8"))
        assert len(nb_bs["variants"]) == len(instruments) * len(notes) * 2
        for state_key, val in nb_bs["variants"].items():
            m = val["model"]
            if m.startswith("millenaire:block/"):
                m_short = m.split("/", 1)[1]
                m_path = f"assets/millenaire/models/block/{m_short}.json"
                assert m_path in vnames, f"Missing block model {m_path}"

        for name in sorted(vnames):
            if name.startswith("assets/millenaire/models/") and name.endswith(".json"):
                m_json = json.loads(vz.read(name).decode("utf-8"))
                for tex_ref in m_json.get("textures", {}).values():
                    if tex_ref.startswith("millenaire:"):
                        rel = tex_ref.split(":", 1)[1]
                        t_path = f"assets/millenaire/textures/{rel}.png"
                        assert t_path in vnames, f"Missing texture {t_path} referenced by {name}"
            elif name.startswith("assets/millenaire/items/") and name.endswith(".json"):
                i_json = json.loads(vz.read(name).decode("utf-8"))
                def _collect_models(node):
                    if isinstance(node, dict):
                        if isinstance(node.get("model"), str):
                            yield node["model"]
                        for v in node.values():
                            yield from _collect_models(v)
                    elif isinstance(node, list):
                        for elem in node:
                            yield from _collect_models(elem)
                for m_ref in _collect_models(i_json):
                    if m_ref.startswith("millenaire:"):
                        rel = m_ref.split(":", 1)[1]
                        m_path = f"assets/millenaire/models/{rel}.json"
                        assert m_path in vnames, f"Missing item target model {m_path} referenced by {name}"

        for name in sorted(vnames):
            if name.startswith("assets/millenaire/equipment/") and name.endswith(".json"):
                eq_json = json.loads(vz.read(name).decode("utf-8"))
                for layer_key, layer_list in eq_json.get("layers", {}).items():
                    for entry in layer_list:
                        tex_id = entry["texture"].split(":", 1)[1]
                        eq_tex_path = f"assets/millenaire/textures/entity/equipment/{layer_key}/{tex_id}.png"
                        assert eq_tex_path in vnames, f"Missing equipment texture {eq_tex_path} referenced by {name}"

    print(
        f"RESOURCEPACK_BUILT={out_path} "
        f"BLOCKS={len(blocks_registry)} FOODS={len(foods)} GEAR={len(gear_items)} ARMOR_SETS={len(equipment_sets)} "
        f"NOTE_BLOCK_VARIANTS={len(nb_bs['variants'])}"
    )


if __name__ == "__main__":
    main()
