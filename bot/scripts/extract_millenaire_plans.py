#!/usr/bin/env python3
"""Read-only extractor for Millénaire 9.0.3 multi-level blueprints -> vanilla 1.21.11 JSON catalog."""

from __future__ import annotations

import argparse
import gzip
import io
import json
import os
import pathlib
import re
import struct
import urllib.request
import zipfile
from typing import Any

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
BOT_DIR = SCRIPT_DIR.parent
MC_COMPANION_DIR = BOT_DIR.parent
WORKSPACE_DIR = MC_COMPANION_DIR.parent.parent

DEFAULT_PACK_ZIP = WORKSPACE_DIR / ".temp" / "[1.21.1]龙与地上村舰长服.zip"
MILLENAIRE_JAR_IN_ZIP = ".minecraft/versions/1.21.1-NeoForge_21.1.264/mods/millenaire-9.0.3-zh-cn.jar"
MILLENAIRE_SITE_URL = "https://www.millenaire.org/"
MILLENAIRE_FALLBACK_JAR_URL = "https://www.millenaire.org/api/downloads/9.1.1~millenaire-9.1.1.jar"
BLOCKS_JSON_PATH = (
    BOT_DIR / "node_modules" / "minecraft-data" / "minecraft-data" / "data" / "pc" / "1.21.11" / "blocks.json"
)
OUTPUT_CATALOG_PATH = BOT_DIR / "blueprints" / "millenaire_catalog.json"
OUTPUT_NOTRE_DAME_PATH = BOT_DIR / "blueprints" / "norman_notre_dame.json"
OUTPUT_PANTHEON_GZ_PATH = (
    MC_COMPANION_DIR / "paper_plugin_wand" / "src" / "main" / "resources" / "norman_pantheon.json.gz"
)
UPSTREAM_HOF_TXT_PATH = (
    WORKSPACE_DIR / ".temp" / "Millenaire" / "src" / "main" / "resources" / "millenaire" / "hof.txt"
)
BLOCKS_REGISTRY_PATH = BOT_DIR / "blueprints" / "millenaire_blocks_registry.json"
DATA_BLUEPRINTS_DIR = MC_COMPANION_DIR / "data" / "blueprints"

ALLOWED_PROPS = {
    "facing",
    "half",
    "type",
    "shape",
    "axis",
    "part",
    "hinge",
    "open",
    "waterlogged",
    "east",
    "west",
    "north",
    "south",
    "hanging",
}

SKIP_MOD_BLOCKS = {
    "mock_marker",
    "mock_facing_marker",
    "mock_decor",
    "mock_animal_spawn",
    "mock_tree_spawn",
    "mock_crop",
    "animalspawn",
    "soil",
    "mock_soil",
    "source",
    "treespawn",
    "freeblock",
    "mock_free",
}

EXACT_BLOCK_MAP: dict[str, str] = {
    "mock_chest": "minecraft:chest",
    "locked_chest": "minecraft:chest",
    "mock_banner_wall": "minecraft:white_wall_banner",
    "dirt_wall_slab": "minecraft:mud_brick_slab",
    "dirt_wall_stairs": "minecraft:mud_brick_stairs",
    "path_dirt": "minecraft:dirt_path",
    "path_dirt_slab": "minecraft:oak_slab",
    "path_gravel": "minecraft:gravel",
    "path_gravel_slab": "minecraft:stone_brick_slab",
    "path_sandstone": "minecraft:smooth_sandstone",
    "path_sandstone_slab": "minecraft:smooth_sandstone_slab",
    "path_slabs": "minecraft:stone_brick_slab",
    "straw_bed": "minecraft:yellow_bed",
    "charpoy": "minecraft:white_bed",
    "futon": "minecraft:white_bed",
    "thatch_slab": "minecraft:spruce_slab",
    "thatch_stairs": "minecraft:spruce_stairs",
    "timber_frame": "minecraft:stripped_oak_wood",
    "timber_frame_stairs": "minecraft:oak_stairs",
    "timber_frame_slab": "minecraft:oak_slab",
    "stained_glass_yellow_red": "minecraft:orange_stained_glass",
    "stained_glass_green_blue": "minecraft:cyan_stained_glass",
    "rosette": "minecraft:magenta_stained_glass",
    "inuit_carving": "minecraft:bone_block",
    "cooked_brick": "minecraft:bricks",
    "cooked_brick_slab": "minecraft:brick_slab",
    "cooked_brick_stairs": "minecraft:brick_stairs",
    "cooked_brick_wall": "minecraft:brick_wall",
    "mud_bricks": "minecraft:mud_bricks",
    "mud_brick_slab": "minecraft:mud_brick_slab",
    "mud_brick_stairs": "minecraft:mud_brick_stairs",
    "mud_brick_wall": "minecraft:mud_brick_wall",
    "banco": "minecraft:mud_bricks",
    "painted_brick_white_slab": "minecraft:smooth_sandstone_slab",
    "painted_brick_white_stairs": "minecraft:smooth_sandstone_stairs",
    "painted_brick_white_wall": "minecraft:sandstone_wall",
    "wooden_bars": "minecraft:oak_fence",
    "byzantine_tiles_slab": "minecraft:brick_slab",
    "byzantine_tiles_stairs": "minecraft:brick_stairs",
    "gray_tiles_slab": "minecraft:deepslate_tile_slab",
    "gray_tiles_stairs": "minecraft:deepslate_tile_stairs",
    "green_tiles_slab": "minecraft:prismarine_brick_slab",
    "green_tiles_stairs": "minecraft:prismarine_brick_stairs",
    "red_tiles_slab": "minecraft:brick_slab",
    "red_tiles_stairs": "minecraft:brick_stairs",
}

STAINED_GLASS_COLORS = {
    "white",
    "orange",
    "magenta",
    "light_blue",
    "yellow",
    "lime",
    "pink",
    "gray",
    "light_gray",
    "cyan",
    "purple",
    "blue",
    "brown",
    "green",
    "red",
    "black",
}

MILLENAIRE_TARGETS = [
    {
        "id": "norman_lumberman",
        "name": "诺曼樵夫小屋",
        "culture": "norman",
        "icon": "IRON_AXE",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/lumbermanhut",
        "max_level": 4,
        "orientation_override": 1,
        "shop": "lumberman",
        "shopSummary": "装饰方块类 64个/小时 (橡木/白桦/云杉原木)",
    },
    {
        "id": "norman_carpenter",
        "name": "诺曼木匠木筋房",
        "culture": "norman",
        "icon": "CRAFTING_TABLE",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/carpenterhouse",
        "max_level": 4,
        "shop": "carpenter",
        "shopSummary": "装饰方块类 64个/小时 (诺曼木筋墙/橡木板)",
    },
    {
        "id": "norman_forge",
        "name": "诺曼铁匠工坊",
        "culture": "norman",
        "icon": "ANVIL",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/forge",
        "max_level": 4,
        "shop": "forge",
        "shopSummary": "工具类 1-2个/小时 (诺曼铁斧/镐/铲/锄)",
    },
    {
        "id": "norman_guardhouse",
        "name": "诺曼卫兵塔楼",
        "culture": "norman",
        "icon": "SHIELD",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/guardhouse",
        "max_level": 2,
        "shop": "guardhouse",
        "shopSummary": "装饰方块类 64个/小时 (石砖/圆石)",
    },
    {
        "id": "norman_watchtower",
        "name": "诺曼瞭望哨塔",
        "culture": "norman",
        "icon": "TORCH",
        "path_prefix": "millenaire/cultures/norman/buildings/extra/watchtower",
        "max_level": 2,
    },
    {
        "id": "norman_fountain",
        "name": "诺曼广场喷泉",
        "culture": "norman",
        "icon": "WATER_BUCKET",
        "path_prefix": "millenaire/cultures/norman/buildings/extra/fountain",
        "max_level": 2,
    },
    {
        "id": "norman_farm",
        "name": "诺曼农庄小屋",
        "culture": "norman",
        "icon": "WHEAT",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/farm",
        "max_level": 2,
        "shop": "farm",
        "shopSummary": "食物类 6-10个/小时 (面包/烤马铃薯/胡萝卜)",
    },
    {
        "id": "japanese_peasant",
        "shop": "peasant",
        "shopSummary": "食物类 6-10个/小时 (和风乌冬面/烤鱿鱼/清酒)",
        "name": "和风农家町屋",
        "culture": "japanese",
        "icon": "BAMBOO",
        "path_prefix": "millenaire/cultures/japanese/buildings/houses/japanesepeasanth",
        "max_level": 4,
    },
    {
        "id": "japanese_lookout",
        "shop": "lookout",
        "shopSummary": "装备类 1-2个/小时 (和风太刀/和风大弓/卫队铠甲)",
        "name": "和风木造望楼",
        "culture": "japanese",
        "icon": "LANTERN",
        "path_prefix": "millenaire/cultures/japanese/buildings/houses/japaneselookout",
        "max_level": 2,
    },
    {
        "id": "byzantine_architect",
        "shop": "architect",
        "shopSummary": "装饰方块类 64个/小时 (拜占庭陶瓦/红金马赛克/彩绘壁画)",
        "name": "拜占庭建筑师邸宅",
        "culture": "byzantines",
        "icon": "BRICKS",
        "path_prefix": "millenaire/cultures/byzantines/buildings/houses/architect",
        "max_level": 4,
    },
    {
        "id": "mayan_house",
        "name": "玛雅石雕民居",
        "culture": "mayan",
        "icon": "MOSSY_STONE_BRICKS",
        "path_prefix": "millenaire/cultures/mayan/buildings/houses/mayanhouse",
        "max_level": 2,
    },
    {
        "id": "byzantine_taverna",
        "shop": "taverna",
        "shopSummary": "食物类 6-10个/小时 (拜占庭烤肉/菲达奶酪/皇室葡萄酒)",
        "name": "拜占庭马赛克酒馆",
        "culture": "byzantines",
        "icon": "CHEST",
        "path_prefix": "millenaire/cultures/byzantines/buildings/houses/taverna",
        "max_level": 4,
    },
    {
        "id": "indian_sculptor",
        "shop": "sculptor",
        "shopSummary": "装饰方块类 64个/小时 (拉杰普特雕花白砖/浅蓝彩砖/红赭砂岩)",
        "name": "拉杰普特雕花白砖工坊",
        "culture": "indian",
        "icon": "CHISELED_SANDSTONE",
        "path_prefix": "millenaire/cultures/indian/buildings/houses/scultorhouse",
        "max_level": 3,
    },
    # [Norman Residential & Large Houses - 8]
    {
        "id": "norman_small_house",
        "name": "诺曼温馨小宅",
        "culture": "norman",
        "icon": "OAK_DOOR",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/player/playersmallhouse",
        "max_level": 0,
    },
    {
        "id": "norman_large_house",
        "name": "诺曼市民大房子",
        "culture": "norman",
        "icon": "DARK_OAK_DOOR",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/player/playerlargehouse",
        "max_level": 0,
    },
    {
        "id": "norman_estate",
        "name": "诺曼贵族大庄园",
        "culture": "norman",
        "icon": "GOLD_BLOCK",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/player/playerestate",
        "max_level": 0,
    },
    {
        "id": "norman_gift_house",
        "name": "诺曼花园赠屋",
        "culture": "norman",
        "icon": "FLOWER_POT",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/player/gifthouse",
        "max_level": 0,
    },
    {
        "id": "norman_manor",
        "name": "诺曼领主庄园",
        "culture": "norman",
        "icon": "BELL",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/townhalls/manor",
        "max_level": 4,
        "shop": "townhall",
        "shopSummary": "装饰方块类 64个/小时 (木筋墙/茅草/夯土墙)",
    },
    {
        "id": "norman_presbytery",
        "name": "诺曼教区住宅",
        "culture": "norman",
        "icon": "BOOKSHELF",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/presbytery",
        "max_level": 2,
    },
    {
        "id": "norman_inn",
        "name": "诺曼乡村旅馆",
        "culture": "norman",
        "icon": "RED_BED",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/special/inn",
        "max_level": 4,
        "shop": "inn",
        "shopSummary": "食物类 6-10个/小时 (慢炖牛肚/煎血肠/苹果酒)",
    },
    {
        "id": "norman_guesthouse",
        "name": "诺曼驿站客栈",
        "culture": "norman",
        "icon": "LANTERN",
        "category": "residential",
        "path_prefix": "millenaire/cultures/norman/buildings/special/guesthouse",
        "max_level": 3,
        "shop": "inn",
        "shopSummary": "食物类 6-10个/小时 (慢炖牛肚/煎血肠/苹果酒)",
    },
    # [Norman Shop & Production Buildings - 8]
    {
        "id": "norman_armoury",
        "name": "诺曼军械盔甲铺",
        "culture": "norman",
        "icon": "IRON_CHESTPLATE",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/armoury",
        "max_level": 3,
        "shop": "armoury",
        "shopSummary": "工具装备类 1-2个/小时 (诺曼骑士剑/长弓/盔甲)",
    },
    {
        "id": "norman_bakery",
        "name": "诺曼石炉面包房",
        "culture": "norman",
        "icon": "BREAD",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/special/bakery",
        "max_level": 3,
        "shop": "bakery",
        "shopSummary": "食物类 6-10个/小时 (诺曼烘烤面包)",
    },
    {
        "id": "norman_tavern",
        "name": "诺曼苹果酒馆",
        "culture": "norman",
        "icon": "HONEY_BOTTLE",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/special/tavern",
        "max_level": 4,
        "shop": "tavern",
        "shopSummary": "食物类 6-10个/小时 (鲜酿苹果酒/卡尔瓦多斯)",
    },
    {
        "id": "norman_cattlefarm",
        "name": "诺曼牧牛庄园",
        "culture": "norman",
        "icon": "COOKED_BEEF",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/cattlefarm",
        "max_level": 4,
        "shop": "cattlefarm",
        "shopSummary": "食物类 6-10个/小时 (诺曼慢炖牛肚/牛排)",
    },
    {
        "id": "norman_pigfarm",
        "name": "诺曼养猪农舍",
        "culture": "norman",
        "icon": "COOKED_PORKCHOP",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/pigfarm",
        "max_level": 4,
        "shop": "pigfarm",
        "shopSummary": "食物类 6-10个/小时 (诺曼传统煎血肠/猪排)",
    },
    {
        "id": "norman_orchard",
        "name": "诺曼苹果酒庄",
        "culture": "norman",
        "icon": "APPLE",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/largeorchard",
        "max_level": 4,
        "shop": "orchard",
        "shopSummary": "食物类 6-10个/小时 (鲜酿苹果酒/苹果)",
    },
    {
        "id": "norman_weaver",
        "name": "诺曼织布坊",
        "culture": "norman",
        "icon": "RED_CARPET",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/weaverhouse",
        "max_level": 4,
        "shop": "weaver",
        "shopSummary": "装饰方块类 64个/小时 (彩色地毯/羊毛)",
    },
    {
        "id": "norman_glassblower",
        "name": "诺曼琉璃工坊",
        "culture": "norman",
        "icon": "YELLOW_STAINED_GLASS",
        "category": "shop",
        "path_prefix": "millenaire/cultures/norman/buildings/houses/glassblower",
        "max_level": 4,
        "shop": "glassblower",
        "shopSummary": "装饰方块类 64个/小时 (彩绘玻璃/玻璃)",
    },
    # [Other Cultures' Residential Houses - 11]
    {
        "id": "japanese_small_house",
        "name": "和风雅居小屋",
        "culture": "japanese",
        "icon": "CHERRY_DOOR",
        "category": "residential",
        "path_prefix": "millenaire/cultures/japanese/buildings/player/japanesehouse",
        "max_level": 0,
    },
    {
        "id": "japanese_medium_house",
        "name": "和风中庭宅邸",
        "culture": "japanese",
        "icon": "BAMBOO_DOOR",
        "category": "residential",
        "path_prefix": "millenaire/cultures/japanese/buildings/player/japanesehousemedium",
        "max_level": 0,
    },
    {
        "id": "japanese_large_house",
        "name": "和风大名府邸",
        "culture": "japanese",
        "icon": "SOUL_LANTERN",
        "category": "residential",
        "path_prefix": "millenaire/cultures/japanese/buildings/player/japanesehouselarge",
        "max_level": 0,
    },
    {
        "id": "byzantine_house",
        "name": "拜占庭拱廊民宅",
        "culture": "byzantines",
        "icon": "TERRACOTTA",
        "category": "residential",
        "path_prefix": "millenaire/cultures/byzantines/buildings/player/playerhouse",
        "max_level": 0,
    },
    {
        "id": "byzantine_villa",
        "name": "拜占庭城邦别墅",
        "culture": "byzantines",
        "icon": "QUARTZ_PILLAR",
        "category": "residential",
        "path_prefix": "millenaire/cultures/byzantines/buildings/player/villaurbana",
        "max_level": 0,
    },
    {
        "id": "mayan_small_house",
        "name": "玛雅丛林小屋",
        "culture": "mayan",
        "icon": "JUNGLE_DOOR",
        "category": "residential",
        "path_prefix": "millenaire/cultures/mayan/buildings/player/mayanplayersmallhouse",
        "max_level": 0,
    },
    {
        "id": "mayan_large_house",
        "name": "玛雅贵族大宅",
        "culture": "mayan",
        "icon": "CHISELED_STONE_BRICKS",
        "category": "residential",
        "path_prefix": "millenaire/cultures/mayan/buildings/player/mayanplayerlargehouse",
        "max_level": 0,
    },
    {
        "id": "indian_small_house",
        "name": "拉杰普特庭院小屋",
        "culture": "indian",
        "icon": "SANDSTONE",
        "category": "residential",
        "path_prefix": "millenaire/cultures/indian/buildings/player/playersmallhouse",
        "max_level": 0,
    },
    {
        "id": "indian_estate",
        "name": "拉杰普特王公府邸",
        "culture": "indian",
        "icon": "SMOOTH_RED_SANDSTONE",
        "category": "residential",
        "path_prefix": "millenaire/cultures/indian/buildings/player/playerestate",
        "max_level": 0,
    },
    {
        "id": "inuit_large_house",
        "name": "因纽特极地大木屋",
        "culture": "inuit",
        "icon": "SPRUCE_DOOR",
        "category": "residential",
        "path_prefix": "millenaire/cultures/inuits/buildings/player/playerlargehouse",
        "max_level": 0,
    },
    {
        "id": "seljuk_medium_house",
        "name": "塞尔柱穹顶大宅",
        "culture": "seljuk",
        "icon": "CYAN_GLAZED_TERRACOTTA",
        "category": "residential",
        "path_prefix": "millenaire/cultures/seljuk/buildings/player/playerhousemed",
        "max_level": 0,
    },
]


def parse_nbt(raw: bytes) -> dict[str, Any]:
    """Parse a (possibly gzip-compressed) binary NBT structure file."""
    data = gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw
    pos = 0

    def read_bytes(n: int) -> bytes:
        nonlocal pos
        chunk = data[pos : pos + n]
        pos += n
        return chunk

    def read_fmt(fmt: str) -> Any:
        sz = struct.calcsize(fmt)
        return struct.unpack(fmt, read_bytes(sz))[0]

    def read_str() -> str:
        length = read_fmt(">H")
        return read_bytes(length).decode("utf-8", errors="replace")

    def read_payload(tag_id: int) -> Any:
        if tag_id == 1:
            return read_fmt(">b")
        if tag_id == 2:
            return read_fmt(">h")
        if tag_id == 3:
            return read_fmt(">i")
        if tag_id == 4:
            return read_fmt(">q")
        if tag_id == 5:
            return read_fmt(">f")
        if tag_id == 6:
            return read_fmt(">d")
        if tag_id == 7:
            ln = read_fmt(">i")
            return list(read_bytes(ln))
        if tag_id == 8:
            return read_str()
        if tag_id == 9:
            elem_id = read_fmt(">B")
            ln = read_fmt(">i")
            return [read_payload(elem_id) for _ in range(ln)]
        if tag_id == 10:
            compound: dict[str, Any] = {}
            while True:
                tid = read_fmt(">B")
                if tid == 0:
                    break
                name = read_str()
                compound[name] = read_payload(tid)
            return compound
        if tag_id == 11:
            ln = read_fmt(">i")
            return list(struct.unpack(f">{ln}i", read_bytes(4 * ln)))
        if tag_id == 12:
            ln = read_fmt(">i")
            return list(struct.unpack(f">{ln}q", read_bytes(8 * ln)))
        raise ValueError(f"Unsupported NBT tag id: {tag_id}")

    root_tag = read_fmt(">B")
    if root_tag != 10:
        raise ValueError(f"Expected root TAG_Compound (10), got {root_tag}")
    _ = read_str()
    return read_payload(10)


def load_mc_blocks() -> dict[str, set[str]]:
    """Return mapping of vanilla 1.21.11 block short name -> valid state property names."""
    blocks = json.loads(BLOCKS_JSON_PATH.read_text(encoding="utf-8"))
    result: dict[str, set[str]] = {}
    for entry in blocks:
        state_names = {s["name"] for s in entry.get("states", []) if isinstance(s, dict) and "name" in s}
        result[entry["name"]] = state_names
    return result


def load_millenaire_blocks_registry() -> dict[str, dict[str, str]]:
    """Return mapping of Millénaire block id -> custom note_block state definition."""
    entries = json.loads(BLOCKS_REGISTRY_PATH.read_text(encoding="utf-8"))
    return {entry["id"]: entry for entry in entries}


def map_block_entry(
    raw_name: str,
    raw_props: dict[str, Any] | None,
    mc_blocks: dict[str, set[str]],
    mill_registry: dict[str, dict[str, str]],
) -> tuple[str, dict[str, str], str | None] | None:
    """Map raw NBT palette entry to (vanilla_name, props, millBlockId) or None to skip."""
    if raw_name.startswith("minecraft:"):
        short = raw_name.split(":", 1)[1]
        target = raw_name if short in mc_blocks else smart_fallback(short, mc_blocks)
        return target, filter_props(raw_props, target, mc_blocks), None

    short = raw_name.split(":", 1)[1] if ":" in raw_name else raw_name
    if short in SKIP_MOD_BLOCKS or any(
        tok in short for tok in ("animalspawn", "animal_spawn", "treespawn", "tree_spawn", "freeblock")
    ):
        return None

    # Direct match in 36 custom Millénaire architectural blocks -> reserved note_block state
    if short in mill_registry:
        reg = mill_registry[short]
        return (
            "minecraft:note_block",
            {
                "instrument": reg["instrument"],
                "note": str(reg["note"]),
                "powered": str(reg.get("powered", "true")),
            },
            short,
        )

    target = map_vanilla_fallback(short, mc_blocks)
    if target is None:
        return None
    return target, filter_props(raw_props, target, mc_blocks), None


def map_vanilla_fallback(short: str, mc_blocks: dict[str, set[str]]) -> str | None:
    """Map non-registry Millénaire blocks (stairs/slabs/walls/stained glass/furniture) to 1.21.11 vanilla."""
    if short in EXACT_BLOCK_MAP:
        mapped = EXACT_BLOCK_MAP[short]
        mapped_short = mapped.split(":", 1)[1]
        if mapped_short in mc_blocks:
            return mapped

    if short.startswith("stained_glass_pane_"):
        color = short[len("stained_glass_pane_") :]
        if color in STAINED_GLASS_COLORS:
            return f"minecraft:{color}_stained_glass_pane"
    if short.startswith("stained_glass_"):
        color = short[len("stained_glass_") :]
        if color in STAINED_GLASS_COLORS:
            return f"minecraft:{color}_stained_glass"

    # Prefix family rules for non-full-cube architectural variants (slabs/stairs/walls)
    if short.startswith("dirt_wall"):
        return "minecraft:mud_brick_slab" if "slab" in short else ("minecraft:mud_brick_stairs" if "stair" in short else "minecraft:packed_mud")
    if short.startswith("path_dirt"):
        return "minecraft:oak_slab" if "slab" in short else "minecraft:dirt_path"
    if short.startswith("path_gravel") or short.startswith("path_slabs"):
        return "minecraft:stone_brick_slab" if "slab" in short else "minecraft:gravel"
    if short.startswith("path_sandstone"):
        return "minecraft:smooth_sandstone_slab" if "slab" in short else "minecraft:smooth_sandstone"
    if short.startswith("thatch"):
        if "slab" in short:
            return "minecraft:spruce_slab"
        if "stair" in short:
            return "minecraft:spruce_stairs"
        return "minecraft:hay_block"
    if short.startswith("timber_frame"):
        if "stair" in short:
            return "minecraft:oak_stairs"
        if "slab" in short:
            return "minecraft:oak_slab"
        return "minecraft:white_terracotta" if "plain" in short else "minecraft:stripped_oak_wood"
    if short.startswith("cooked_brick"):
        if "slab" in short:
            return "minecraft:brick_slab"
        if "stair" in short:
            return "minecraft:brick_stairs"
        if "wall" in short:
            return "minecraft:brick_wall"
        return "minecraft:bricks"
    if short.startswith("mud_brick") or short.startswith("banco"):
        if "slab" in short:
            return "minecraft:mud_brick_slab"
        if "stair" in short:
            return "minecraft:mud_brick_stairs"
        if "wall" in short:
            return "minecraft:mud_brick_wall"
        return "minecraft:mud_bricks"
    if short.startswith("painted_brick_white") or short.startswith("decorated_brick_white"):
        if "slab" in short:
            return "minecraft:smooth_sandstone_slab"
        if "stair" in short:
            return "minecraft:smooth_sandstone_stairs"
        if "wall" in short:
            return "minecraft:sandstone_wall"
        return "minecraft:smooth_sandstone"
    if short.startswith("byzantine_tiles"):
        return "minecraft:brick_slab" if "slab" in short else ("minecraft:brick_stairs" if "stair" in short else "minecraft:bricks")
    if short.startswith("gray_tiles"):
        return "minecraft:deepslate_tile_slab" if "slab" in short else ("minecraft:deepslate_tile_stairs" if "stair" in short else "minecraft:deepslate_tiles")
    if short.startswith("green_tiles"):
        return "minecraft:prismarine_brick_slab" if "slab" in short else ("minecraft:prismarine_brick_stairs" if "stair" in short else "minecraft:prismarine_bricks")
    if short.startswith("red_tiles"):
        return "minecraft:brick_slab" if "slab" in short else ("minecraft:brick_stairs" if "stair" in short else "minecraft:terracotta")
    if short.startswith("paper_wall"):
        return "minecraft:white_stained_glass_pane"
    if short.startswith("wooden_bars"):
        return "minecraft:oak_fence"
    if short.startswith("mock_chest") or short.startswith("locked_chest"):
        return "minecraft:chest"

    return smart_fallback(short, mc_blocks)


def smart_fallback(short: str, mc_blocks: dict[str, set[str]]) -> str:
    """Suffix-based fallback ensuring output always exists in vanilla 1.21.11 blocks.json."""
    if short in mc_blocks:
        return f"minecraft:{short}"
    suffix_defaults = [
        ("_stairs", "minecraft:oak_stairs"),
        ("_slab", "minecraft:oak_slab"),
        ("_wall", "minecraft:cobblestone_wall"),
        ("_fence", "minecraft:oak_fence"),
        ("_pane", "minecraft:glass_pane"),
        ("_door", "minecraft:oak_door"),
        ("_trapdoor", "minecraft:oak_trapdoor"),
        ("_bed", "minecraft:yellow_bed"),
        ("_banner", "minecraft:white_wall_banner"),
        ("_carpet", "minecraft:white_carpet"),
        ("_planks", "minecraft:oak_planks"),
        ("_log", "minecraft:oak_log"),
    ]
    for suffix, fallback in suffix_defaults:
        if short.endswith(suffix):
            return fallback
    return "minecraft:oak_planks"


def filter_props(raw_props: dict[str, Any] | None, target_name: str, mc_blocks: dict[str, set[str]]) -> dict[str, str]:
    """Preserve relevant vanilla blockstate properties supported by target_name."""
    if not raw_props:
        return {}
    short = target_name.split(":", 1)[1]
    valid_for_block = mc_blocks.get(short, set())
    cleaned: dict[str, str] = {}
    for k, v in raw_props.items():
        if k in ALLOWED_PROPS and k in valid_for_block:
            cleaned[k] = str(v)
    return cleaned


def extract_millenaire_building(
    jar_zip: zipfile.ZipFile,
    spec: dict[str, Any],
    mc_blocks: dict[str, set[str]],
    mill_registry: dict[str, dict[str, str]],
) -> dict[str, Any]:
    meta = json.loads(jar_zip.read(f"{spec['path_prefix']}.json").decode("utf-8"))
    variant = meta["variants"][0]
    jar_names = set(jar_zip.namelist())
    levels_out: list[dict[str, Any]] = []
    max_w, max_h, max_d = 0, 0, 0

    for lv in range(spec["max_level"] + 1):
        nbt_path = f"{spec['path_prefix']}_a_{lv}.nbt"
        if nbt_path not in jar_names:
            break
        nbt = parse_nbt(jar_zip.read(nbt_path))
        size = nbt["size"]
        w, h, d = int(size[0]), int(size[1]), int(size[2])
        max_w, max_h, max_d = max(max_w, w), max(max_h, h), max(max_d, d)

        palette = nbt.get("palette", [])
        mapped_palette: list[tuple[str, dict[str, str], str | None] | None] = []
        for entry in palette:
            mapped_palette.append(
                map_block_entry(entry["Name"], entry.get("Properties"), mc_blocks, mill_registry)
            )

        blocks_out: list[dict[str, Any]] = []
        for blk in nbt.get("blocks", []):
            mapped = mapped_palette[blk["state"]]
            if mapped is None:
                continue
            x, y, z = (int(c) for c in blk["pos"])
            name, props, mill_id = mapped
            item: dict[str, Any] = {"x": x, "y": y, "z": z, "name": name, "props": props}
            if mill_id is not None:
                item["millBlockId"] = mill_id
            blocks_out.append(item)

        # Millénaire 9.x NBT schematics store only the `head` half of beds (straw_bed/charpoy/futon/*_bed);
        # synthesize the paired `foot` block at `head - dir(facing)` so vanilla 1.21.11 renders complete 2-block beds.
        bed_foot_offsets = {"north": (0, 1), "south": (0, -1), "east": (-1, 0), "west": (1, 0)}
        occupied_pos = {(b["x"], b["y"], b["z"]): b["name"] for b in blocks_out}
        synthesized_feet: list[dict[str, Any]] = []
        for b in blocks_out:
            if b["name"].endswith("_bed") and b.get("props", {}).get("part") == "head":
                facing = str(b.get("props", {}).get("facing", "north")).lower()
                dx, dz = bed_foot_offsets.get(facing, (0, 1))
                fx, fy, fz = b["x"] + dx, b["y"], b["z"] + dz
                existing = occupied_pos.get((fx, fy, fz))
                if existing is None or existing == "minecraft:air":
                    foot_props = dict(b.get("props", {}))
                    foot_props["facing"] = facing
                    foot_props["part"] = "foot"
                    synthesized_feet.append(
                        {"x": fx, "y": fy, "z": fz, "name": b["name"], "props": foot_props}
                    )
                    occupied_pos[(fx, fy, fz)] = b["name"]
                    if fx >= w:
                        w = fx + 1
                        max_w = max(max_w, w)
                    if fz >= d:
                        d = fz + 1
                        max_d = max(max_d, d)
        if synthesized_feet:
            blocks_out.extend(synthesized_feet)

        blocks_out.sort(key=lambda b: (b["y"], b["z"], b["x"]))
        levels_out.append(
            {
                "level": lv,
                "footprint": {"width": w, "height": h, "depth": d},
                "blocks": blocks_out,
            }
        )

    orientation = (
        int(spec["orientation_override"])
        if "orientation_override" in spec
        else int(variant.get("building_orientation", 0))
    )
    out: dict[str, Any] = {
        "id": spec["id"],
        "name": spec["name"],
        "culture": spec["culture"],
        "icon": spec["icon"],
        "category": spec.get("category") or meta.get("category", "houses"),
        "building_orientation": orientation,
        "ground_level": int(variant.get("ground_level", -1)),
        "width": max_w,
        "height": max_h,
        "depth": max_d,
        "levels": levels_out,
    }
    if "shop" in spec:
        out["shop"] = spec["shop"]
    if "shopSummary" in spec:
        out["shopSummary"] = spec["shopSummary"]
    return out


def build_geminicat_warehouse(
    mc_blocks: dict[str, set[str]],
    mill_registry: dict[str, dict[str, str]],
) -> dict[str, Any]:
    """Construct custom Millénaire-style 11x7x9 timber, thatch & stone-ornament barn (Lv.0 + Lv.1 + Lv.2)."""
    width, height, depth = 11, 7, 9

    def put(
        grid: dict[tuple[int, int, int], dict[str, Any]],
        x: int,
        y: int,
        z: int,
        name: str,
        **props: str,
    ) -> None:
        full_name = name if name.startswith("minecraft:") else f"minecraft:{name}"
        short = full_name.split(":", 1)[1]
        assert short in mc_blocks, f"Invalid custom block {full_name}"
        valid = mc_blocks[short]
        for k in props:
            assert k in valid, f"Invalid property {k} for {full_name}"
        grid[(x, y, z)] = {
            "x": x,
            "y": y,
            "z": z,
            "name": full_name,
            "props": {k: str(v) for k, v in props.items()},
        }

    def put_air(
        grid: dict[tuple[int, int, int], dict[str, Any]],
        x: int,
        y: int,
        z: int,
    ) -> None:
        grid[(x, y, z)] = {
            "x": x,
            "y": y,
            "z": z,
            "name": "minecraft:air",
            "props": {},
        }

    def put_mill(
        grid: dict[tuple[int, int, int], dict[str, Any]],
        x: int,
        y: int,
        z: int,
        mill_id: str,
    ) -> None:
        reg = mill_registry[mill_id]
        grid[(x, y, z)] = {
            "x": x,
            "y": y,
            "z": z,
            "name": "minecraft:note_block",
            "props": {
                "instrument": reg["instrument"],
                "note": str(reg["note"]),
                "powered": str(reg.get("powered", "true")),
            },
            "millBlockId": mill_id,
        }

    lv0: dict[tuple[int, int, int], dict[str, Any]] = {}

    # y=0: byzantine_stone_ornament corners & stone_bricks foundation, oak_planks interior floor (x=1..9, z=1..7)
    for x in range(1, 10):
        for z in range(1, 8):
            is_corner = x in (1, 9) and z in (1, 7)
            is_edge = x in (1, 9) or z in (1, 7)
            if is_corner:
                put_mill(lv0, x, 0, z, "byzantine_stone_ornament")
            elif is_edge:
                put(lv0, x, 0, z, "stone_bricks")
            else:
                put(lv0, x, 0, z, "oak_planks")
    put(lv0, 5, 0, 0, "cobblestone")  # entrance threshold step

    # y=1..3: timber_frame_cross pillars, byzantine_stone_ornament plinth, timber_frame_plain upper walls
    for y in range(1, 4):
        for x in range(1, 10):
            for z in range(1, 8):
                on_x = x in (1, 9)
                on_z = z in (1, 7)
                if not (on_x or on_z):
                    continue
                is_pillar = (on_x and on_z) or (x == 5 and z == 7) or (on_x and z == 4)
                if is_pillar:
                    put_mill(lv0, x, y, z, "timber_frame_cross")
                elif x == 5 and z == 1 and y in (1, 2):
                    continue  # doorway opening
                elif y == 2 and ((on_z and x in (3, 7)) or (on_x and z in (2, 6))):
                    put(lv0, x, y, z, "glass_pane")
                elif y == 1:
                    put_mill(lv0, x, y, z, "byzantine_stone_ornament")
                else:
                    put_mill(lv0, x, y, z, "timber_frame_plain")

    # Door at x=5, z=1
    put(lv0, 5, 1, 1, "oak_door", facing="south", half="lower", hinge="left", open="false")
    put(lv0, 5, 2, 1, "oak_door", facing="south", half="upper", hinge="left", open="false")

    # Pitched spruce stairs roof + thatch central ridge & eave trim over z=0..8
    for z in range(0, 9):
        put(lv0, 0, 3, z, "spruce_stairs", facing="east", half="bottom")
        put(lv0, 10, 3, z, "spruce_stairs", facing="west", half="bottom")
        put(lv0, 1, 4, z, "spruce_stairs", facing="east", half="bottom")
        put(lv0, 9, 4, z, "spruce_stairs", facing="west", half="bottom")
        put(lv0, 2, 5, z, "spruce_stairs", facing="east", half="bottom")
        put(lv0, 8, 5, z, "spruce_stairs", facing="west", half="bottom")
        put(lv0, 3, 6, z, "spruce_stairs", facing="east", half="bottom")
        put(lv0, 7, 6, z, "spruce_stairs", facing="west", half="bottom")
        put(lv0, 4, 6, z, "spruce_slab", type="bottom")
        put_mill(lv0, 5, 6, z, "thatch")
        put(lv0, 6, 6, z, "spruce_slab", type="bottom")

    # Gable triangles at z=1,7 using timber_frame_plain & timber_frame_cross centerpiece
    for z in (1, 7):
        for x in range(2, 9):
            put_mill(lv0, x, 4, z, "timber_frame_cross" if x == 5 else "timber_frame_plain")
        for x in range(3, 8):
            put_mill(lv0, x, 5, z, "timber_frame_cross" if x == 5 else "timber_frame_plain")

    # Entrance fence posts & lanterns
    put(lv0, 4, 1, 0, "oak_fence")
    put(lv0, 4, 2, 0, "lantern", hanging="false")
    put(lv0, 6, 1, 0, "oak_fence")
    put(lv0, 6, 2, 0, "lantern", hanging="false")

    # Lv.0 interior: 4 double chests (8 chest blocks)
    put(lv0, 2, 1, 2, "chest", facing="east", type="left")
    put(lv0, 2, 1, 3, "chest", facing="east", type="right")
    put(lv0, 2, 1, 4, "chest", facing="east", type="left")
    put(lv0, 2, 1, 5, "chest", facing="east", type="right")
    put(lv0, 8, 1, 2, "chest", facing="west", type="right")
    put(lv0, 8, 1, 3, "chest", facing="west", type="left")
    put(lv0, 8, 1, 4, "chest", facing="west", type="right")
    put(lv0, 8, 1, 5, "chest", facing="west", type="left")

    # Crafting table + 2 furnaces
    put(lv0, 4, 1, 6, "crafting_table")
    put(lv0, 5, 1, 6, "furnace", facing="north")
    put(lv0, 6, 1, 6, "furnace", facing="north")

    # Interior lanterns
    put(lv0, 5, 3, 2, "lantern", hanging="true")
    put(lv0, 5, 3, 5, "lantern", hanging="true")

    # Lv.1 upgrade: 简洁单层双排叠箱（完全取消旧版难以攀爬的二楼/屋顶箱，保留 Lv.0 一楼 4 组大箱零损！）
    # 两侧墙壁 y=2 再叠 4 组大箱（箱上叠箱原版均可直接开启）+ 后墙角落 2 木桶 + 高炉 + 烟熏炉
    lv1: dict[tuple[int, int, int], dict[str, Any]] = {}

    put(lv1, 2, 2, 2, "chest", facing="east", type="left")
    put(lv1, 2, 2, 3, "chest", facing="east", type="right")
    put(lv1, 2, 2, 4, "chest", facing="east", type="left")
    put(lv1, 2, 2, 5, "chest", facing="east", type="right")
    put(lv1, 8, 2, 2, "chest", facing="west", type="right")
    put(lv1, 8, 2, 3, "chest", facing="west", type="left")
    put(lv1, 8, 2, 4, "chest", facing="west", type="right")
    put(lv1, 8, 2, 5, "chest", facing="west", type="left")

    put(lv1, 2, 1, 6, "barrel", facing="north")
    put(lv1, 3, 1, 6, "blast_furnace", facing="north")
    put(lv1, 7, 1, 6, "smoker", facing="north")
    put(lv1, 8, 1, 6, "barrel", facing="north")

    put(lv1, 5, 5, 2, "lantern", hanging="true")
    put(lv1, 5, 5, 5, "lantern", hanging="true")

    # Lv.2 upgrade（第三等级·终极单层挑高满墙叠箱仓库）：
    # 1) 显式清理旧版 Lv.1 遗留的不可达二楼木板/梯子柱/栅栏/床/屋顶箱，并还原受损的云杉阶梯屋顶，
    #    让已建过旧版 Lv.1 的存档可直接原地升级到 Lv.2 一键焕新，同时完整保留一楼 Lv.0 4 组大箱！
    # 2) 单层挑高大厅内形成 3 层满墙大箱（东西两侧共 12 组双箱 = 24 格箱）+ 12 个木桶 = 36 处容器（972 格），
    #    所有容器均可在地面 5x4 宽敞走道直接触达且全部盖子无遮挡！
    lv2: dict[tuple[int, int, int], dict[str, Any]] = {}

    # 1) 清理旧版 Lv.1 遗留二楼、梯子柱与旧位置高炉，还原屋顶云杉阶梯
    for x in range(2, 9):
        for z in range(4, 7):
            put_air(lv2, x, 4, z)
    for x in range(3, 8):
        for z in range(4, 7):
            put_air(lv2, x, 5, z)
    for y in range(1, 5):
        put_air(lv2, 3, y, 3)
        put_air(lv2, 3, y, 4)
    put_air(lv2, 4, 1, 5)
    # 还原被旧版 Lv.1 屋顶箱占用的云杉阶梯屋顶
    for z in (5, 6):
        put(lv2, 2, 5, z, "spruce_stairs", facing="east", half="bottom")
        put(lv2, 8, 5, z, "spruce_stairs", facing="west", half="bottom")

    # 2) 确保两侧 y=2 与 y=3 满墙 3 层叠箱（y=1 保持 Lv.0 原箱不动，y=4 在 x=2,8 为挑高空气，三层箱盖 100% 可开！）
    for y in (2, 3):
        put(lv2, 2, y, 2, "chest", facing="east", type="left")
        put(lv2, 2, y, 3, "chest", facing="east", type="right")
        put(lv2, 2, y, 4, "chest", facing="east", type="left")
        put(lv2, 2, y, 5, "chest", facing="east", type="right")
        put(lv2, 8, y, 2, "chest", facing="west", type="right")
        put(lv2, 8, y, 3, "chest", facing="west", type="left")
        put(lv2, 8, y, 4, "chest", facing="west", type="right")
        put(lv2, 8, y, 5, "chest", facing="west", type="left")

    # 3) 后墙工作台/高炉/熔炉/烟熏炉一字排开 + 后墙与两角 12 个木桶（避开 x=3,7 y=2 窗户采光）
    put(lv2, 3, 1, 6, "blast_furnace", facing="north")
    put(lv2, 7, 1, 6, "smoker", facing="north")
    for y in (1, 2, 3):
        put(lv2, 2, y, 6, "barrel", facing="north")
        put(lv2, 8, y, 6, "barrel", facing="north")
    for y in (2, 3):
        for x in (4, 5, 6):
            put(lv2, x, y, 6, "barrel", facing="north")

    # 4) 挑高大厅温暖灯笼照明（挂于 y=6 实心屋脊之下 + 两角木桶顶立灯，物理稳固且走道零障碍）
    put(lv2, 5, 5, 2, "lantern", hanging="true")
    put(lv2, 5, 5, 5, "lantern", hanging="true")
    put(lv2, 2, 4, 6, "lantern", hanging="false")
    put(lv2, 8, 4, 6, "lantern", hanging="false")

    def to_list(grid: dict[tuple[int, int, int], dict[str, Any]]) -> list[dict[str, Any]]:
        return [
            item
            for _, item in sorted(grid.items(), key=lambda kv: (kv[0][1], kv[0][2], kv[0][0]))
        ]

    return {
        "id": "geminicat_warehouse",
        "name": "猫猫共享大仓库",
        "culture": "geminicat",
        "icon": "CHEST",
        "category": "storage",
        "building_orientation": 0,
        "ground_level": -1,
        "width": width,
        "height": height,
        "depth": depth,
        "levels": [
            {"level": 0, "footprint": {"width": width, "height": height, "depth": depth}, "blocks": to_list(lv0)},
            {"level": 1, "footprint": {"width": width, "height": height, "depth": depth}, "blocks": to_list(lv1)},
            {"level": 2, "footprint": {"width": width, "height": height, "depth": depth}, "blocks": to_list(lv2)},
        ],
    }


NOTRE_DAME_TIER1_EXACT = {"portal", "dome"}
NOTRE_DAME_TIER1_PREFIXES = ("nave_", "transept_", "choir_", "apse_", "tower_")
NOTRE_DAME_TIER2_SET = {
    "altar",
    "organ",
    "pews",
    "pulpit",
    "library",
    "confessional",
    "council",
    "treasury",
}


def extract_notre_dame_marvel(
    jar_zip: zipfile.ZipFile,
    mc_blocks: dict[str, set[str]],
    mill_registry: dict[str, dict[str, str]],
) -> dict[str, Any]:
    """Composite Norman Marvel Wonder (Notre Dame / abbaye + all sub-buildings) into a single standalone blueprint."""
    marvel_prefix = "millenaire/cultures/norman/buildings/marvel/"
    abbaye_nbts = [
        name
        for name in jar_zip.namelist()
        if name.startswith(f"{marvel_prefix}abbaye") and name.endswith(".nbt")
    ]
    if not abbaye_nbts:
        raise FileNotFoundError("No abbaye*.nbt files found in Millenaire JAR")

    ordered_entries: list[tuple[int, int, str, str]] = []
    for nbt_path in abbaye_nbts:
        filename = nbt_path.rsplit("/", 1)[-1]
        m_base = re.match(r"^abbaye_a_(\d+)\.nbt$", filename)
        m_sub = re.match(r"^abbaye_a_(.+)_a_(\d+)\.nbt$", filename)
        if m_base:
            lv = int(m_base.group(1))
            ordered_entries.append((0, lv, "", nbt_path))
        elif m_sub:
            sub_prefix = m_sub.group(1)
            lv = int(m_sub.group(2))
            if sub_prefix in NOTRE_DAME_TIER2_SET:
                ordered_entries.append((2, lv, sub_prefix, nbt_path))
            elif sub_prefix in NOTRE_DAME_TIER1_EXACT or sub_prefix.startswith(NOTRE_DAME_TIER1_PREFIXES):
                ordered_entries.append((1, lv, sub_prefix, nbt_path))
            else:
                raise ValueError(f"Unclassified Notre Dame sub-building prefix '{sub_prefix}' in {nbt_path}")
        else:
            raise ValueError(f"Unrecognized Notre Dame NBT filename: {nbt_path}")

    ordered_entries.sort(key=lambda item: (item[0], item[1], item[2]))

    grid: dict[tuple[int, int, int], dict[str, Any]] = {}
    max_w, max_h, max_d = 48, 53, 112

    for _, _, _, nbt_path in ordered_entries:
        nbt = parse_nbt(jar_zip.read(nbt_path))
        size = nbt["size"]
        max_w = max(max_w, int(size[0]))
        max_h = max(max_h, int(size[1]))
        max_d = max(max_d, int(size[2]))

        palette = nbt.get("palette", [])
        for blk in nbt.get("blocks", []):
            entry = palette[blk["state"]]
            raw_name = entry["Name"]
            x, y, z = (int(c) for c in blk["pos"])
            coord = (x, y, z)
            if raw_name == "minecraft:air":
                grid.pop(coord, None)
                continue
            mapped = map_block_entry(raw_name, entry.get("Properties"), mc_blocks, mill_registry)
            if mapped is None:
                continue
            name, props, mill_id = mapped
            item: dict[str, Any] = {"x": x, "y": y, "z": z, "name": name, "props": props}
            if mill_id is not None:
                item["millBlockId"] = mill_id
            grid[coord] = item

    blocks_sorted = [
        item for _, item in sorted(grid.items(), key=lambda kv: (kv[0][1], kv[0][2], kv[0][0]))
    ]

    return {
        "id": "norman_notre_dame",
        "name": "诺曼奇观·巴黎圣母院",
        "culture": "norman",
        "icon": "END_ROD",
        "category": "marvel",
        "hidden": True,
        "marvel": True,
        "oneTimeExclusive": True,
        "building_orientation": 0,
        "ground_level": -1,
        "width": max_w,
        "height": max_h,
        "depth": max_d,
        "shop": None,
        "shopSummary": "",
        "levels": [
            {
                "level": 0,
                "footprint": {"width": max_w, "height": max_h, "depth": max_d},
                "blocks": blocks_sorted,
            }
        ],
    }


def _format_block_data_string(name: str, props: dict[str, str]) -> str:
    if not props:
        return name
    prop_str = ",".join(f"{k}={props[k]}" for k in sorted(props))
    return f"{name}[{prop_str}]"


def _is_attached_pantheon_block(name: str) -> bool:
    short = name.split(":", 1)[-1]
    return (
        short.endswith("_door")
        or short.endswith("_trapdoor")
        or short.endswith("_button")
        or short.endswith("_pressure_plate")
        or short.endswith("_torch")
        or short.endswith("_banner")
        or short.endswith("_sign")
        or short in ("ladder", "torch", "lantern", "soul_lantern", "end_rod", "chest", "trapped_chest")
    )


def _load_hof_lines(jar_zip: zipfile.ZipFile) -> list[list[str]]:
    raw_hof = ""
    if UPSTREAM_HOF_TXT_PATH.is_file():
        raw_hof = UPSTREAM_HOF_TXT_PATH.read_text(encoding="utf-8", errors="replace")
    elif "millenaire/hof.txt" in jar_zip.namelist():
        raw_hof = jar_zip.read("millenaire/hof.txt").decode("utf-8", errors="replace")

    zh_map: dict[str, str] = {}
    en_map: dict[str, str] = {}
    if "assets/millenaire/lang/zh_cn.json" in jar_zip.namelist():
        zh_map = json.loads(jar_zip.read("assets/millenaire/lang/zh_cn.json").decode("utf-8"))
    if "assets/millenaire/lang/en_us.json" in jar_zip.namelist():
        en_map = json.loads(jar_zip.read("assets/millenaire/lang/en_us.json").decode("utf-8"))

    entries: list[list[str]] = []
    for raw_line in raw_hof.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("//"):
            continue
        parts = line.split(";")[:4]
        resolved: list[str] = []
        for part in parts:
            key = part.strip()
            if not key:
                resolved.append("")
            elif key in zh_map:
                resolved.append(str(zh_map[key]))
            elif key in en_map:
                resolved.append(str(en_map[key]))
            else:
                resolved.append(key)
        while len(resolved) < 4:
            resolved.append("")
        entries.append(resolved)
    return entries


def extract_pantheon_lone_building(
    jar_zip: zipfile.ZipFile,
    mc_blocks: dict[str, set[str]],
    mill_registry: dict[str, dict[str, str]],
) -> dict[str, Any]:
    """Extract Millénaire Norman Lone Building 'Panthéon' (93x89x128) with 104 Hall of Fame signs."""
    nbt_path = "millenaire/cultures/norman/buildings/lone/pantheon_a_0.nbt"
    building_meta_path = "millenaire/cultures/norman/buildings/lone/pantheon.json"
    village_meta_path = "millenaire/cultures/norman/villages/pantheon.json"
    if nbt_path not in jar_zip.namelist():
        raise FileNotFoundError(f"{nbt_path} not found in Millenaire JAR")

    building_meta = (
        json.loads(jar_zip.read(building_meta_path).decode("utf-8"))
        if building_meta_path in jar_zip.namelist()
        else {}
    )
    village_meta = (
        json.loads(jar_zip.read(village_meta_path).decode("utf-8"))
        if village_meta_path in jar_zip.namelist()
        else {}
    )
    variant = (building_meta.get("variants") or [{}])[0]
    nbt = parse_nbt(jar_zip.read(nbt_path))
    size = nbt["size"]
    width, height, depth = int(size[0]), int(size[1]), int(size[2])

    palette_raw = nbt.get("palette", [])
    block_data_palette: list[str] = []
    block_data_to_idx: dict[str, int] = {}

    def intern_block_data(name: str, props: dict[str, str]) -> int:
        assert name.startswith("minecraft:"), f"Non-minecraft block in Pantheon: {name}"
        short = name.split(":", 1)[1]
        assert short in mc_blocks, f"Block {name} missing from 1.21.11 blocks.json"
        valid_props = mc_blocks[short]
        for pk in props:
            assert pk in valid_props, f"Property {pk} invalid for {name}"
        key = _format_block_data_string(name, props)
        idx = block_data_to_idx.get(key)
        if idx is None:
            idx = len(block_data_palette)
            block_data_to_idx[key] = idx
            block_data_palette.append(key)
        return idx

    solid_blocks: list[list[int]] = []
    attached_blocks: list[list[int]] = []
    raw_signs: list[dict[str, Any]] = []
    chest_pos: dict[str, Any] | None = None
    custom_note_count = 0

    for blk in nbt.get("blocks", []):
        entry = palette_raw[blk["state"]]
        raw_name = entry["Name"]
        raw_props = entry.get("Properties") or {}
        x, y, z = (int(c) for c in blk["pos"])
        if raw_name == "minecraft:air":
            continue
        if raw_name == "millenaire:mock_facing_marker" and raw_props.get("type") == "sign_pos":
            facing = str(raw_props.get("facing", "north")).lower()
            if facing not in ("north", "south", "east", "west"):
                facing = "north"
            raw_signs.append({"x": x, "y": y, "z": z, "facing": facing})
            continue

        mapped = map_block_entry(raw_name, raw_props, mc_blocks, mill_registry)
        if mapped is None:
            continue
        name, props, mill_id = mapped
        if mill_id is not None:
            custom_note_count += 1
        if raw_name == "millenaire:mock_chest" and chest_pos is None:
            chest_pos = {"x": x, "y": y, "z": z, "facing": props.get("facing", "north")}
        p_idx = intern_block_data(name, props)
        if _is_attached_pantheon_block(name):
            attached_blocks.append([x, y, z, p_idx])
        else:
            solid_blocks.append([x, y, z, p_idx])

    solid_blocks.sort(key=lambda b: (b[1], b[2], b[0]))
    attached_blocks.sort(key=lambda b: (b[1], b[2], b[0]))

    # Exact Millénaire PanelPlacer.fillHoFSigns sort order: z DESC, x ASC, y DESC
    raw_signs.sort(key=lambda s: (-s["z"], s["x"], -s["y"]))
    hof_entries = _load_hof_lines(jar_zip)
    signs_out: list[dict[str, Any]] = []
    for idx, sp in enumerate(raw_signs):
        lines = hof_entries[idx] if idx < len(hof_entries) else ["", "Millénaire", "先贤祠·万神殿", ""]
        signs_out.append(
            {
                "x": sp["x"],
                "y": sp["y"],
                "z": sp["z"],
                "facing": sp["facing"],
                "lines": lines,
            }
        )

    return {
        "id": "norman_pantheon",
        "name": "万神殿",
        "nativeName": building_meta.get("native_name", "Panthéon"),
        "culture": "norman",
        "loneBuilding": True,
        "protected": False,
        "width": width,
        "height": height,
        "depth": depth,
        "groundLevel": int(variant.get("ground_level", -1)),
        "areaToClear": int(building_meta.get("area_to_clear", 6)),
        "buildingOrientation": int(variant.get("building_orientation", 2)),
        "radius": int(village_meta.get("radius", 120)),
        "max": int(village_meta.get("max", 1)),
        "minDistanceFromSpawn": int(village_meta.get("min_distance_from_spawn", 2000)),
        "minimumBiomeValidity": float(village_meta.get("minimum_biome_validity", 0.6)),
        "biomes": [
            "plains",
            "sunflower_plains",
            "savanna",
            "savanna_plateau",
            "snowy_plains",
            "ice_spikes",
            "desert",
        ],
        "stats": {
            "solidBlocks": len(solid_blocks),
            "attachedBlocks": len(attached_blocks),
            "totalBlocks": len(solid_blocks) + len(attached_blocks),
            "customNoteBlocks": custom_note_count,
            "signs": len(signs_out),
            "paletteSize": len(block_data_palette),
        },
        "palette": block_data_palette,
        "blocks": solid_blocks,
        "attachedBlocks": attached_blocks,
        "signs": signs_out,
        "chest": chest_pos,
    }


def validate_blueprint_blocks(
    bp: dict[str, Any],
    mc_blocks: dict[str, set[str]],
    mill_registry: dict[str, dict[str, str]],
) -> tuple[int, int]:
    """Validate every block & state property in a blueprint against 1.21.11 blocks.json and registry."""
    total_blocks = 0
    custom_blocks = 0
    for lv in bp["levels"]:
        for blk in lv["blocks"]:
            name = blk["name"]
            assert name.startswith("minecraft:"), f"Non-minecraft block in output: {name}"
            short = name.split(":", 1)[1]
            assert short in mc_blocks, f"Block {name} not found in 1.21.11 blocks.json"
            valid_props = mc_blocks[short]
            for pk in blk.get("props", {}):
                assert pk in valid_props, f"Property {pk} invalid for {name}"
            if "millBlockId" in blk:
                assert blk["millBlockId"] in mill_registry
                assert name == "minecraft:note_block"
                custom_blocks += 1
            total_blocks += 1
    return total_blocks, custom_blocks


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
        print(f"[MillenairePlans] Warning: failed to query {MILLENAIRE_SITE_URL} ({exc}), using fallback URL.")

    print(f"[MillenairePlans] Downloading official Millénaire JAR from {jar_url} ...")
    req = urllib.request.Request(jar_url, headers=headers)
    with opener.open(req, timeout=120) as resp:
        return resp.read()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Extract Millénaire 9.x multi-level blueprints into vanilla 1.21.11 JSON catalog."
    )
    parser.add_argument("--jar", type=pathlib.Path, default=None, help="Path to a local millenaire-9.x.jar file.")
    parser.add_argument("--pack-zip", type=pathlib.Path, default=None, help="Legacy path to a modpack zip containing millenaire jar.")
    parser.add_argument("--download", action="store_true", help="Download official Millénaire 9.x JAR directly from millenaire.org.")
    parser.add_argument("--proxy", type=str, default="", help="Optional HTTP/HTTPS proxy URL.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    mc_blocks = load_mc_blocks()
    mill_registry = load_millenaire_blocks_registry()
    DATA_BLUEPRINTS_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_CATALOG_PATH.parent.mkdir(parents=True, exist_ok=True)

    catalog: list[dict[str, Any]] = []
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
    with zipfile.ZipFile(io.BytesIO(jar_bytes), "r") as jar_zip:
        for spec in MILLENAIRE_TARGETS:
            bp = extract_millenaire_building(jar_zip, spec, mc_blocks, mill_registry)
            catalog.append(bp)
        notre_dame_bp = extract_notre_dame_marvel(jar_zip, mc_blocks, mill_registry)
        pantheon_bp = extract_pantheon_lone_building(jar_zip, mc_blocks, mill_registry)

    catalog.append(build_geminicat_warehouse(mc_blocks, mill_registry))

    # Strict 100% validation against vanilla 1.21.11 blocks.json
    total_blocks = 0
    custom_blocks = 0
    for bp in catalog:
        tb, cb = validate_blueprint_blocks(bp, mc_blocks, mill_registry)
        total_blocks += tb
        custom_blocks += cb

    nd_total, nd_custom = validate_blueprint_blocks(notre_dame_bp, mc_blocks, mill_registry)

    catalog_text = json.dumps(catalog, ensure_ascii=False, indent=2)
    if not OUTPUT_CATALOG_PATH.exists() or OUTPUT_CATALOG_PATH.read_text(encoding="utf-8") != catalog_text:
        OUTPUT_CATALOG_PATH.write_text(catalog_text, encoding="utf-8")
    notre_dame_text = json.dumps(notre_dame_bp, ensure_ascii=False, indent=2)
    if not OUTPUT_NOTRE_DAME_PATH.exists() or OUTPUT_NOTRE_DAME_PATH.read_text(encoding="utf-8") != notre_dame_text:
        OUTPUT_NOTRE_DAME_PATH.write_text(notre_dame_text, encoding="utf-8")
    OUTPUT_PANTHEON_GZ_PATH.parent.mkdir(parents=True, exist_ok=True)
    pantheon_json_bytes = json.dumps(pantheon_bp, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with open(OUTPUT_PANTHEON_GZ_PATH, "wb") as raw_out:
        with gzip.GzipFile(filename="norman_pantheon.json", mode="wb", fileobj=raw_out, mtime=0) as gz_out:
            gz_out.write(pantheon_json_bytes)
    print(
        f"EXTRACTED_BLUEPRINTS={len(catalog)} TOTAL_BLOCKS={total_blocks} "
        f"CUSTOM_NOTE_BLOCKS={custom_blocks} -> {OUTPUT_CATALOG_PATH}"
    )
    print(
        f"EXTRACTED_MARVEL={notre_dame_bp['id']} ({notre_dame_bp['width']}x{notre_dame_bp['height']}x{notre_dame_bp['depth']}) "
        f"BLOCKS={nd_total} CUSTOM_NOTE_BLOCKS={nd_custom} -> {OUTPUT_NOTRE_DAME_PATH}"
    )
    p_stats = pantheon_bp["stats"]
    print(
        f"EXTRACTED_PANTHEON={pantheon_bp['id']} ({pantheon_bp['width']}x{pantheon_bp['height']}x{pantheon_bp['depth']}) "
        f"BLOCKS={p_stats['totalBlocks']} (SOLID={p_stats['solidBlocks']}, ATTACHED={p_stats['attachedBlocks']}) "
        f"CUSTOM_NOTE_BLOCKS={p_stats['customNoteBlocks']} SIGNS={p_stats['signs']} "
        f"GZ_BYTES={OUTPUT_PANTHEON_GZ_PATH.stat().st_size} -> {OUTPUT_PANTHEON_GZ_PATH}"
    )


if __name__ == "__main__":
    main()
