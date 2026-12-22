#!/usr/bin/env python3
"""
基于开源资源包《狐梦伴岁》（车万女仆，B站原视频：https://www.bilibili.com/video/BV1ax1XzNEHV ）
的成年版专业 Blockbench 骨骼拓扑与手绘像素质感，为 GeminiCat 定制改造紫发异色瞳星空猫娘 3D CPM 模型：
- 完整保留原专业模型的精致头身比、手绘多层刘海/波浪长发、立体猫耳、立体眼睑/眉毛/多种3D嘴型与服饰褶皱
- 剔除狐狸面具与巨型大狐尾，替换为贴合原案设计的【纤细 5 节 S 型蓝紫→粉紫渐变猫尾】与【发光四芒星发饰】
- 按原案设定进行逐部位无串色重绘：
  * 顶部蓝紫 -> 中段薰衣草紫 -> 发梢梦幻樱花粉紫渐变长发
  * 真正异色瞳：右眼玫瑰粉 (#EC4899) + 左眼琥珀金 (#F5B731)
  * 深邃星空靛蓝 + 纯白百褶 + 金边 + 紫色束腰蝴蝶结服饰
- 导出官方 CPM v1 兼容 .cpmproject（含 320+ 立体部件 + 13 组动画）与逐像素 UV 光栅化四视角影棚预览图。
"""
import base64
import copy
import json
import math
import os
import re
import struct
import zipfile
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[2]
CPM_DIR = REPO_ROOT / "assets" / "cpm"
TEXTURE_OUT = CPM_DIR / "gemini_cat_cpm_texture.png"
PROJECT_OUT = CPM_DIR / "gemini_cat_model.cpmproject"
B64_OUT = CPM_DIR / "gemini_cat_model.b64"
PREVIEW_OUT = CPM_DIR / "gemini_cat_cpm_preview.png"


def _resolve_foxdream_dir() -> Path:
    candidates = []
    env_dir = os.environ.get("FOXDREAM_DIR", "").strip()
    if env_dir:
        candidates.append(Path(env_dir))
    candidates.extend([
        Path("/working_dir/c_764156973d0492ce/downloads/foxdream_unpacked"),
        Path("/working_dir/c_a74955e9f68db836/downloads/foxdream_unpacked"),
        REPO_ROOT / "assets" / "foxdream_unpacked",
        Path.cwd() / "foxdream_unpacked",
    ])
    for cand in candidates:
        if (cand / "snow_fox_adult.json").is_file():
            return cand
    return candidates[0]


# 解包后的《狐梦伴岁》基础模型路径（开源出处：https://www.bilibili.com/video/BV1ax1XzNEHV）
FOXDREAM_DIR = _resolve_foxdream_dir()
BASE_GEO_PATH = FOXDREAM_DIR / "snow_fox_adult.json"
BASE_TEX_PATH = FOXDREAM_DIR / "snow_fox_adult.png"

CREDIT_SOURCE_URL = "https://www.bilibili.com/video/BV1ax1XzNEHV"
SCALE_TO_PLAYER = 0.72  # 将成年版 43.3 单位精确缩放到 MC 标准玩家身高 (~31.2)

EXCLUDED_BONES = {
    "FOX", "Mask", "MTail", "Tail", "molang", "molang2", "molang3", "Elytra",
}
ALT_MOUTH_BONES = {"kongju", "jingya", "xiao"}


def hex_rgb(h: str):
    h = h.lstrip("#")
    return np.array([int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)], dtype=np.float32)


def rgb_to_hsv_np(rgb):
    # rgb: (..., 3) in 0..255
    r, g, b = rgb[..., 0] / 255.0, rgb[..., 1] / 255.0, rgb[..., 2] / 255.0
    maxc = np.maximum(np.maximum(r, g), b)
    minc = np.minimum(np.minimum(r, g), b)
    v = maxc
    deltac = maxc - minc
    s = np.where(maxc > 1e-6, deltac / np.maximum(maxc, 1e-6), 0.0)
    h = np.zeros_like(maxc)
    mask = deltac > 1e-6
    rc = np.where(mask, (maxc - r) / np.maximum(deltac, 1e-6), 0.0)
    gc = np.where(mask, (maxc - g) / np.maximum(deltac, 1e-6), 0.0)
    bc = np.where(mask, (maxc - b) / np.maximum(deltac, 1e-6), 0.0)
    h = np.where(mask & (r == maxc), bc - gc, h)
    h = np.where(mask & (g == maxc), 2.0 + rc - bc, h)
    h = np.where(mask & (b == maxc), 4.0 + gc - rc, h)
    h = (h / 6.0) % 1.0
    return h, s, v


def ramp_color(lum: float, stops: list):
    """根据亮度 lum (0..1) 在多段艺术色阶中平滑插值，完美保留原画师所有手绘明暗与像素质感！"""
    lum = max(0.0, min(1.0, float(lum)))
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        if t0 <= lum <= t1:
            f = (lum - t0) / max(1e-6, t1 - t0)
            return c0 * (1.0 - f) + c1 * f
    return stops[-1][1]


def classify_bone(name: str, bones: dict) -> str:
    cur = name
    while cur:
        if cur in ("Left_ear", "Right_ear", "Ear"): return "ears"
        if cur in ("LongHair2", "LongLeftHair2", "LongRightHair2"): return "long_hair_tip"
        if cur in ("LongHair", "LongLeftHair", "LongRightHair"): return "long_hair_mid"
        if cur in ("LeftSideHair", "RightSideHair"): return "side_hair"
        if cur in ("Hair", "BaseHair", "bone5", "Bangs"): return "top_hair"
        if cur in ("RightEyelid", "RightEyelidBase", "RightEyePublic", "RightEyeDot"): return "right_eye"
        if cur in ("LeftEyelid", "LeftEyelidBase", "LeftEyePublic", "LeftEyeDot"): return "left_eye"
        if cur in ("EyeBrow", "RightEyebrow", "LeftEyebrow"): return "eyebrow"
        if cur in ("Mouth",): return "mouth"
        if cur in ("Head", "AllHead"): return "head_skin"
        if cur in ("bow",): return "bow"
        if cur in ("LeftHand", "RightHand"): return "hands"
        if cur in ("LeftArm", "RightArm"): return "arms"
        if cur in ("FFM", "FrontClothe"): return "front_skirt"
        if cur in ("LeftClothe", "RightClothe", "BackClothe"): return "outer_skirt"
        if cur in ("LeftFoot", "RightFoot"): return "feet"
        if cur in ("LeftLeg", "RightLeg"): return "legs"
        if cur in ("UpperBody", "UpBody"): return "torso"
        cur = bones[cur].get("parent") if cur in bones else None
    return "other"


def is_excluded(name: str, bones: dict) -> bool:
    cur = name
    while cur:
        if cur in EXCLUDED_BONES:
            return True
        cur = bones[cur].get("parent") if cur in bones else None
    return False


def cube_uv_pixels(c: dict):
    uv = c.get("uv")
    if not isinstance(uv, list):
        return []
    u, v = int(uv[0]), int(uv[1])
    uw = max(1, int(math.floor(c["size"][0])))
    uh = max(1, int(math.floor(c["size"][1])))
    ud = max(1, int(math.floor(c["size"][2])))
    rects = [
        (u + ud, v, uw, ud),                   # top
        (u + ud + uw, v, uw, ud),              # bottom
        (u, v + ud, ud, uh),                   # right
        (u + ud, v + ud, uw, uh),              # front
        (u + ud + uw, v + ud, ud, uh),         # left
        (u + ud + uw + ud, v + ud, uw, uh),    # back
    ]
    return rects


# =============================================================================
# 1. 逐部位艺术级重绘 256x256 贴图（保留原画师所有手绘像素光影，彻底化身为紫发异色瞳猫娘！）
# =============================================================================
def build_recolored_texture_and_geo():
    raw_geo = json.loads(BASE_GEO_PATH.read_text(encoding="utf-8"))
    geo = copy.deepcopy(raw_geo)
    g = geo["minecraft:geometry"][0]
    bones = {b["name"]: b for b in g["bones"]}

    src_img = Image.open(BASE_TEX_PATH).convert("RGBA")
    src = np.array(src_img, dtype=np.float32)
    out = src.copy()

    # 1) 拆分左右眼 UV（原模型左右眼共享 [126,71] 与 [112,18]，拆分后实现真正异色瞳！）
    def copy_uv_block(src_u, src_v, dst_u, dst_v, w, h):
        out[dst_v:dst_v+h, dst_u:dst_u+w] = src[src_v:src_v+h, src_u:src_u+w]

    copy_uv_block(126, 71, 160, 144, 8, 8)   # LeftEyelidBase 新槽位
    copy_uv_block(112, 18, 176, 144, 10, 10) # LeftEyePublic 新槽位
    for c in bones["LeftEyelidBase"]["cubes"]:
        c["uv"] = [160, 144]
    for c in bones["LeftEyePublic"]["cubes"]:
        c["uv"] = [176, 144]

    # 2) 为纤细 5 节渐变猫尾与发光四芒星在空闲区绘制专属柔和贴图块 (144..220, 168..210)
    tail_colors = [
        hex_rgb("#7C95F5"),  # 尾根 蓝紫
        hex_rgb("#998CF7"),  # 尾中1 紫蓝
        hex_rgb("#BC8CF9"),  # 尾中2 薰衣草粉
        hex_rgb("#DE96FC"),  # 尾后 梦幻浅粉
        hex_rgb("#F7BAFF"),  # 尾尖 樱花粉紫
    ]
    for idx, col in enumerate(tail_colors):
        x0 = 144 + idx * 16
        y0 = 168
        for dy in range(16):
            shade = 0.90 + 0.14 * (1.0 - dy / 15.0)
            c_row = np.clip(col * shade, 0, 255)
            out[y0 + dy, x0:x0 + 16, :3] = c_row
            out[y0 + dy, x0:x0 + 16, 3] = 255

    # 四芒星发饰专属贴图块 (144, 192) 金边 + 紫晶核 + 冰蓝高光
    out[192:208, 144:160, :3] = hex_rgb("#F9DE86"); out[192:208, 144:160, 3] = 255  # 金边
    out[192:208, 160:176, :3] = hex_rgb("#C9B4FF"); out[192:208, 160:176, 3] = 255  # 紫晶核
    out[192:208, 176:192, :3] = hex_rgb("#9EEAFF"); out[192:208, 176:192, 3] = 255  # 冰蓝高光

    # 3) 定义各部位艺术色阶（严格贴合用户紫发异色瞳猫娘原案）
    RAMP_TOP_HAIR = [
        (0.00, hex_rgb("#3A428A")),
        (0.45, hex_rgb("#657BE8")),
        (0.72, hex_rgb("#869DFC")),
        (0.88, hex_rgb("#B2C4FF")),
        (1.00, hex_rgb("#E2EAFF")),
    ]
    RAMP_MID_HAIR = [
        (0.00, hex_rgb("#5646A6")),
        (0.45, hex_rgb("#8E7BF4")),
        (0.75, hex_rgb("#B494FC")),
        (0.90, hex_rgb("#D8B4FF")),
        (1.00, hex_rgb("#F4DCFF")),
    ]
    RAMP_TIP_HAIR = [
        (0.00, hex_rgb("#7A4CB0")),
        (0.45, hex_rgb("#C27DF6")),
        (0.75, hex_rgb("#EA9EFF")),
        (0.92, hex_rgb("#FAC4FF")),
        (1.00, hex_rgb("#FFE8FF")),
    ]
    RAMP_EAR_OUT = [
        (0.00, hex_rgb("#352E6E")),  # 深紫耳尖保留！
        (0.35, hex_rgb("#5452A8")),
        (0.68, hex_rgb("#8298FA")),
        (0.88, hex_rgb("#B4C5FF")),
        (1.00, hex_rgb("#E6ECFF")),
    ]
    RAMP_NAVY_DRESS = [
        (0.00, hex_rgb("#161538")),
        (0.40, hex_rgb("#262558")),
        (0.70, hex_rgb("#3D3C82")),
        (0.90, hex_rgb("#6C6BB8")),
        (1.00, hex_rgb("#B8B8F0")),
    ]
    RAMP_PURPLE_BOW = [
        (0.00, hex_rgb("#482894")),
        (0.45, hex_rgb("#7F54E6")),
        (0.75, hex_rgb("#AA84FF")),
        (1.00, hex_rgb("#E4D4FF")),
    ]
    RAMP_ROSE_EYE = [
        (0.00, hex_rgb("#6B0F42")),
        (0.42, hex_rgb("#C81D77")),
        (0.70, hex_rgb("#F45CA8")),
        (0.92, hex_rgb("#FFB2DC")),
        (1.00, hex_rgb("#FFFFFF")),
    ]
    RAMP_GOLD_EYE = [
        (0.00, hex_rgb("#6E3604")),
        (0.42, hex_rgb("#D68410")),
        (0.70, hex_rgb("#FAC234")),
        (0.92, hex_rgb("#FFF094")),
        (1.00, hex_rgb("#FFFFFF")),
    ]

    # 收集每个像素所属语义组（防止重复着色）
    visited = set()

    def process_group(group_name: str, transform_fn):
        for bname, b in bones.items():
            if is_excluded(bname, bones):
                continue
            if classify_bone(bname, bones) != group_name:
                continue
            for c in b.get("cubes", []):
                # 计算立方体世界 Y 用于侧发/长发的自然垂直蓝紫→粉紫渐变！
                cy = c["origin"][1] + c["size"][1] * 0.5
                for (ux, uy, fw, fh) in cube_uv_pixels(c):
                    for py in range(max(0, uy), min(256, uy + fh)):
                        for px_i in range(max(0, ux), min(256, ux + fw)):
                            if (px_i, py) in visited:
                                continue
                            pix = out[py, px_i]
                            if pix[3] < 15:
                                continue
                            visited.add((px_i, py))
                            rgb = pix[:3]
                            h, s, v = rgb_to_hsv_np(rgb)
                            lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255.0
                            new_rgb = transform_fn(rgb, float(h), float(s), float(v), float(lum), cy)
                            if new_rgb is not None:
                                out[py, px_i, :3] = np.clip(new_rgb, 0, 255)

    # A. 异色瞳：右眼玫瑰粉，左眼琥珀金
    def tx_right_eye(rgb, h, s, v, lum, cy):
        if lum > 0.93 and s < 0.12:
            return rgb  # 保留纯白眼白与高光
        return ramp_color(lum, RAMP_ROSE_EYE)

    def tx_left_eye(rgb, h, s, v, lum, cy):
        if lum > 0.93 and s < 0.12:
            return rgb
        return ramp_color(lum, RAMP_GOLD_EYE)

    # B. 头发：顶部柔蓝紫 -> 侧发/中段薰衣草紫 -> 长发梢梦幻樱花粉紫
    def tx_top_hair(rgb, h, s, v, lum, cy):
        return ramp_color(lum, RAMP_TOP_HAIR)

    def tx_side_hair(rgb, h, s, v, lum, cy):
        # 根据高度自然从顶部蓝紫过渡到发梢粉紫！
        t = max(0.0, min(1.0, (37.0 - cy) / 14.0))
        c1 = ramp_color(lum, RAMP_TOP_HAIR)
        c2 = ramp_color(lum, RAMP_TIP_HAIR)
        return c1 * (1.0 - t) + c2 * t

    def tx_long_mid(rgb, h, s, v, lum, cy):
        return ramp_color(lum, RAMP_MID_HAIR)

    def tx_long_tip(rgb, h, s, v, lum, cy):
        return ramp_color(lum, RAMP_TIP_HAIR)

    # C. 猫耳：外耳蓝紫+深紫耳尖，内耳暖粉
    def tx_ears(rgb, h, s, v, lum, cy):
        # 原本耳内亮白偏暖或中亮区域带淡淡粉意，外耳蓝紫，暗尖深紫
        if lum < 0.42:
            return ramp_color(lum, RAMP_EAR_OUT)
        if s < 0.12 and lum > 0.84:
            # 内耳柔粉白过渡
            return hex_rgb("#FBCBE3") * 0.65 + hex_rgb("#FFF5FA") * 0.35
        return ramp_color(lum, RAMP_EAR_OUT)

    # D. 眉毛：柔和紫灰眉
    def tx_eyebrow(rgb, h, s, v, lum, cy):
        return ramp_color(lum * 0.7, RAMP_TOP_HAIR)

    # E. 上衣与宽袖：原雪狐冰蓝色衣袖 -> 星空深靛蓝；纯白衣领/袖口保留奶白；金饰保留金黄
    def tx_dress(rgb, h, s, v, lum, cy):
        # 保留原本暖黄色/金色点缀（如铃铛、金扣）
        if 0.06 <= h <= 0.16 and s > 0.35:
            return hex_rgb("#F9DE86") * (0.75 + 0.25 * lum)
        # 保留原本偏暖肤色（手腕/领口肌肤）
        if (h < 0.07 or h > 0.94) and s > 0.12 and lum > 0.55:
            return rgb
        # 纯白/浅白衣领与荷叶袖口 -> 奶白微紫
        if s < 0.16 and lum > 0.72:
            return hex_rgb("#FAF9FF") * (0.82 + 0.18 * lum)
        # 原本冰蓝/深蓝衣料 -> 星空深靛蓝！
        return ramp_color(lum * 0.88, RAMP_NAVY_DRESS)

    # F. 束腰蝴蝶结：蓝丝带 -> 梦幻薰衣草紫，中央铃铛/星扣 -> 金色
    def tx_bow(rgb, h, s, v, lum, cy):
        if 0.05 <= h <= 0.17 and s > 0.30:
            return hex_rgb("#F9DE86") * (0.78 + 0.22 * lum)
        if s < 0.14 and lum > 0.75:
            return hex_rgb("#FAF9FF") * (0.85 + 0.15 * lum)
        return ramp_color(lum, RAMP_PURPLE_BOW)

    # G. 前百褶白裙（FFM / FrontClothe）：主体纯白百褶，原本冰蓝菱格花纹 -> 紫罗兰星纹！
    def tx_front_skirt(rgb, h, s, v, lum, cy):
        if s < 0.18 and lum > 0.65:
            return hex_rgb("#FAF9FF") * (0.80 + 0.20 * lum)
        if lum < 0.35:
            return ramp_color(lum, RAMP_NAVY_DRESS)
        return ramp_color(lum, RAMP_PURPLE_BOW)

    # H. 外百褶裙（LeftClothe/RightClothe/BackClothe）：深邃星空靛蓝
    def tx_outer_skirt(rgb, h, s, v, lum, cy):
        if s < 0.15 and lum > 0.78:
            return hex_rgb("#FAF9FF") * (0.82 + 0.18 * lum)
        return ramp_color(lum * 0.82, RAMP_NAVY_DRESS)

    # I. 堆堆袜与短靴（Feet）：纯白袜子 + 深靛蓝鞋面 + 幻彩紫蓝鞋带
    def tx_feet(rgb, h, s, v, lum, cy):
        if (h < 0.07 or h > 0.94) and s > 0.12 and lum > 0.55:
            return rgb  # 保留脚踝肤色
        if s < 0.16 and lum > 0.70:
            return hex_rgb("#FAF9FF") * (0.84 + 0.16 * lum)
        if s > 0.22 and 0.48 <= h <= 0.72 and lum > 0.45:
            return ramp_color(lum, RAMP_PURPLE_BOW)
        return ramp_color(lum * 0.85, RAMP_NAVY_DRESS)

    # 按优先级逐组重绘（眼睛最先，防止与周边串色）
    process_group("right_eye", tx_right_eye)
    process_group("left_eye", tx_left_eye)
    process_group("eyebrow", tx_eyebrow)
    process_group("ears", tx_ears)
    process_group("top_hair", tx_top_hair)
    process_group("side_hair", tx_side_hair)
    process_group("long_hair_mid", tx_long_mid)
    process_group("long_hair_tip", tx_long_tip)
    process_group("bow", tx_bow)
    process_group("torso", tx_dress)
    process_group("arms", tx_dress)
    process_group("front_skirt", tx_front_skirt)
    process_group("outer_skirt", tx_outer_skirt)
    process_group("feet", tx_feet)

    # 4) 在模型骨架中注入：纤细 5 节渐变猫尾（替代巨型狐尾）+ 左侧发光四芒星发饰！
    tail_bones = [
        {
            "name": "CatTail1", "parent": "UpBody", "pivot": [0.0, 21.0, 2.2], "rotation": [-42.0, 0.0, 0.0],
            "cubes": [{"origin": [-0.85, 20.15, 2.2], "size": [1.7, 1.7, 3.8], "uv": [144, 168]}],
        },
        {
            "name": "CatTail2", "parent": "CatTail1", "pivot": [0.0, 21.0, 5.7], "rotation": [-12.0, 10.0, 0.0],
            "cubes": [{"origin": [-0.75, 20.25, 5.7], "size": [1.5, 1.5, 3.6], "uv": [160, 168]}],
        },
        {
            "name": "CatTail3", "parent": "CatTail2", "pivot": [0.0, 21.0, 9.0], "rotation": [24.0, 14.0, 0.0],
            "cubes": [{"origin": [-0.65, 20.35, 9.0], "size": [1.3, 1.3, 3.3], "uv": [176, 168]}],
        },
        {
            "name": "CatTail4", "parent": "CatTail3", "pivot": [0.0, 21.0, 12.0], "rotation": [32.0, 10.0, 0.0],
            "cubes": [{"origin": [-0.55, 20.45, 12.0], "size": [1.1, 1.1, 2.9], "uv": [192, 168]}],
        },
        {
            "name": "CatTail5", "parent": "CatTail4", "pivot": [0.0, 21.0, 14.6], "rotation": [26.0, 6.0, 0.0],
            "cubes": [{"origin": [-0.42, 20.58, 14.6], "size": [0.85, 0.85, 2.4], "uv": [208, 168]}],
        },
        # 左侧发光四芒星发饰（还原原案标志性星辰头饰！）
        {
            "name": "StarHairpin", "parent": "Head", "pivot": [5.1, 38.0, -2.8], "rotation": [0.0, -16.0, 12.0],
            "cubes": [
                {"origin": [3.7, 37.75, -3.0], "size": [2.8, 0.52, 0.45], "uv": [144, 192]},
                {"origin": [4.84, 36.6, -3.0], "size": [0.52, 2.8, 0.45], "uv": [144, 192]},
                {"origin": [4.4, 37.3, -3.08], "size": [1.4, 1.4, 0.55], "pivot": [5.1, 38.0, -2.8], "rotation": [0, 0, 45], "uv": [160, 192]},
                {"origin": [4.75, 37.65, -3.14], "size": [0.72, 0.72, 0.62], "uv": [176, 192]},
            ],
        },
    ]
    g["bones"].extend(tail_bones)

    tex_img = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA")
    return geo, tex_img


# =============================================================================
# 2. 精确转换为官方 CPM v1 .cpmproject 骨骼树 + 13 组动画
# =============================================================================
def refine_cpm_forearm_sleeves(config: dict) -> dict:
    """收窄左右前臂和服/分体宽袖向内大幅弯曲的月牙形袖袋（c3/c6/c9/c10/c11 裁剪，c8/c12/c1/c2/c4/c5 收紧贴合手腕）。"""
    def v3(x, y, z):
        return {"x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(z), 4)}

    def patch_forearm(node: dict, side: str):
        sgn = 1.0 if side == "left" else -1.0
        prefix = "LeftForeArm" if side == "left" else "RightForeArm"
        drop_names = {f"{prefix}_c3", f"{prefix}_c6", f"{prefix}_c9", f"{prefix}_c10", f"{prefix}_c11"}
        new_children = []
        for ch in node.get("children", []):
            nm = ch.get("name", "")
            if nm in drop_names:
                continue
            if nm == f"{prefix}_c8":
                # 温和的 9° 内侧小袖摆（替代原先 20°/41.5°/65° 月牙状大弯钩）
                ch["pos"] = v3(0.0, 2.45, 0.0)
                ch["rotation"] = v3(0.0, 0.0, 9.0 * sgn)
                ch["size"] = v3(0.95, 3.4, 2.592)
                ch["offset"] = v3(-1.32 if side == "left" else 0.37, -2.15, -1.242)
            elif nm == f"{prefix}_c12":
                # 精致微喇袖口（宽 2.72 替代原先 3.888，贴合手腕不向躯干穿插）
                ch["pos"] = v3(0.05 * sgn, 3.65, 0.05)
                ch["rotation"] = v3(0.0, 0.0, -2.5 * sgn)
                ch["size"] = v3(2.72, 1.26, 2.84)
                ch["offset"] = v3(-1.36, -0.63, -1.38)
            elif nm in (f"{prefix}_c1", f"{prefix}_c4"):
                is_front = nm.endswith("_c1")
                ch["pos"] = v3(0.56 * sgn, 2.65, -1.26 if is_front else 1.368)
                ch["rotation"] = v3(0.0, 0.0, -3.0 * sgn)
                ch["size"] = v3(1.18, 0.72, 1.12)
                ch["offset"] = v3(-0.59, -0.36, -0.216 if is_front else -0.904)
            elif nm in (f"{prefix}_c2", f"{prefix}_c5"):
                is_front = nm.endswith("_c2")
                ch["pos"] = v3(-0.56 * sgn, 2.70, -1.26 if is_front else 1.368)
                ch["rotation"] = v3(0.0, 0.0, 1.5 * sgn)
                ch["size"] = v3(1.18, 0.72, 1.12)
                ch["offset"] = v3(-0.59, -0.36, -0.216 if is_front else -0.904)
            new_children.append(ch)
        node["children"] = new_children

    def walk(node: dict):
        nm = node.get("name", "")
        if nm == "LeftForeArm":
            patch_forearm(node, "left")
        elif nm == "RightForeArm":
            patch_forearm(node, "right")
        for ch in node.get("children", []):
            walk(ch)

    for el in config.get("elements", []):
        walk(el)
    return config


def build_cpm_project_from_geo(geo: dict):
    g = geo["minecraft:geometry"][0]
    bones = {b["name"]: b for b in g["bones"]}
    S = SCALE_TO_PLAYER

    # 决定每个 Bedrock 骨骼归属于哪个 CPM 玩家根节点
    def target_cpm_root(name: str) -> str:
        cur = name
        while cur:
            if cur in ("AllHead", "Head", "MHead"): return "head"
            if cur in ("LeftArm",): return "left_arm"
            if cur in ("RightArm",): return "right_arm"
            if cur in ("LeftLeg",): return "left_leg"
            if cur in ("RightLeg",): return "right_leg"
            cur = bones[cur].get("parent") if cur in bones else None
        return "body"

    # CPM 各根节点在 Bedrock 坐标系的基准枢轴（Y 向上；转换到 CPM Y 向下时取反）
    root_bedrock_pivots = {
        "head":      np.array([0.0, 31.7, 0.0]),
        "body":      np.array([0.0, 31.7, 0.0]),
        "left_arm":  np.array([3.25, 29.1, 0.0]),
        "right_arm": np.array([-3.25, 29.1, 0.0]),
        "left_leg":  np.array([2.4, 18.95, 0.0]),
        "right_leg": np.array([-2.4, 18.95, 0.0]),
    }

    next_id = [1001]
    name_to_id = {}

    def alloc_id(nm: str) -> int:
        sid = next_id[0]
        next_id[0] += 1
        if nm not in name_to_id:
            name_to_id[nm] = sid
        return sid

    def vec3(x=0.0, y=0.0, z=0.0):
        return {"x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(z), 4)}

    def make_cpm_node(name, size, offset, pos, rot, u=0, v=0, mirror=False, mc_scale=0.0, glow=False, hidden=False, texture=True, children=None):
        sid = alloc_id(name)
        node = {
            "name": name,
            "show": True,
            "texture": texture,
            "textureSize": 1,
            "offset": vec3(*offset),
            "pos": vec3(*pos),
            "rotation": vec3(*rot),
            "size": vec3(*size),
            "rscale": vec3(1, 1, 1),
            "scale": vec3(1, 1, 1),
            "u": int(u),
            "v": int(v),
            "color": "ffffff",
            "mirror": bool(mirror),
            "mcScale": round(float(mc_scale), 4),
            "glow": bool(glow),
            "recolor": False,
            "hidden": bool(hidden),
            "singleTex": False,
            "extrude": False,
            "locked": False,
            "nameColor": 0,
            "storeID": sid,
        }
        if children:
            node["children"] = children
        return node

    # 按父子关系组织每个 CPM 根下的骨骼子树
    children_map = {}
    for b in g["bones"]:
        if is_excluded(b["name"], bones):
            continue
        p = b.get("parent")
        children_map.setdefault(p, []).append(b["name"])

    def convert_bone_subtree(bname: str, parent_bedrock_piv: np.ndarray):
        b = bones[bname]
        piv = np.array(b.get("pivot", [0.0, 0.0, 0.0]), dtype=float)
        brot = b.get("rotation") or [0.0, 0.0, 0.0]
        # Bedrock (+Y up) -> CPM (+Y down): pos = (piv - parent_piv) * S with Y negated
        rel_pos = (piv - parent_bedrock_piv) * S
        cpm_pos = (rel_pos[0], -rel_pos[1], rel_pos[2])
        cpm_rot = (brot[0], brot[1], brot[2])
        is_hidden = bname in ALT_MOUTH_BONES

        sub_nodes = []
        for idx, c in enumerate(b.get("cubes", [])):
            uv = c.get("uv")
            if not isinstance(uv, list):
                continue
            o = np.array(c["origin"], dtype=float)
            s = np.array(c["size"], dtype=float)
            inf = float(c.get("inflate", 0.0))
            cpiv = np.array(c.get("pivot", piv), dtype=float)
            crot = c.get("rotation") or [0.0, 0.0, 0.0]

            c_rel_pos = (cpiv - piv) * S
            # Bedrock box [o.x..o.x+s.x, o.y..o.y+s.y, o.z..o.z+s.z] (+Y up)
            # In CPM (+Y down): y runs from -(o.y + s.y - cpiv.y)*S to -(o.y - cpiv.y)*S
            off_x = (o[0] - cpiv[0]) * S
            off_y = -(o[1] + s[1] - cpiv[1]) * S
            off_z = (o[2] - cpiv[2]) * S

            sub_nodes.append(
                make_cpm_node(
                    name=f"{bname}_c{idx}",
                    size=(s[0] * S, s[1] * S, s[2] * S),
                    offset=(off_x, off_y, off_z),
                    pos=(c_rel_pos[0], -c_rel_pos[1], c_rel_pos[2]),
                    rot=(crot[0], crot[1], crot[2]),
                    u=uv[0],
                    v=uv[1],
                    mirror=bool(c.get("mirror", False)),
                    mc_scale=inf * S,
                    glow=(bname == "StarHairpin"),
                    hidden=is_hidden,
                )
            )

        # 递归转换子骨骼（仅归属同一 CPM 根的子骨骼）
        my_root = target_cpm_root(bname)
        for ch_name in children_map.get(bname, []):
            if target_cpm_root(ch_name) == my_root:
                sub_nodes.append(convert_bone_subtree(ch_name, piv))

        # 骨骼枢轴空组（size=0，用于动画精准驱动整个骨骼！）
        return make_cpm_node(
            name=bname,
            size=(0, 0, 0),
            offset=(0, 0, 0),
            pos=cpm_pos,
            rot=cpm_rot,
            texture=False,
            hidden=is_hidden,
            children=sub_nodes if sub_nodes else None,
        )

    # 为 6 个 CPM 玩家根节点挂载对应入口骨骼
    root_entries = {
        "head":      ["AllHead"],
        "body":      ["UpBody", "UpperBody", "LeftClothe", "RightClothe", "FrontClothe", "BackClothe", "FFM"],
        "left_arm":  ["LeftArm"],
        "right_arm": ["RightArm"],
        "left_leg":  ["LeftLeg"],
        "right_leg": ["RightLeg"],
    }

    elements = []
    for rid in ["head", "body", "left_arm", "right_arm", "left_leg", "right_leg"]:
        ch_list = []
        for entry in root_entries[rid]:
            if entry in bones:
                ch_list.append(convert_bone_subtree(entry, root_bedrock_pivots[rid]))
        elements.append({
            "id": rid,
            "show": False,
            "showInEditor": True,
            "locked": False,
            "pos": vec3(0, 0, 0),
            "rotation": vec3(0, 0, 0),
            "dup": False,
            "disableVanillaAnim": False,
            "name": "",
            "nameColor": 0,
            "children": ch_list,
        })

    config = {
        "version": 1,
        "skinType": "slim",
        "skinSize": {"x": 256, "y": 256},
        "textures": {"skin": {"customGridSize": False, "anim": []}},
        "modelId": "geminicat_foxdream_catgirl_3d",
        "hideHeadIfSkull": True,
        "removeArmorOffset": True,
        "enableInvisGlow": False,
        "elements": elements,
    }

    anims = build_cpm_animations_from_config(config)
    refine_cpm_forearm_sleeves(config)
    return config, anims, len(name_to_id)


VANILLA_ROOT_STORE_IDS = {
    "__vanilla_head__": -1,
    "__vanilla_body__": -2,
    "__vanilla_left_arm__": -3,
    "__vanilla_right_arm__": -4,
    "__vanilla_left_leg__": -5,
    "__vanilla_right_leg__": -6,
}

# 需要持续循环播放的手势（如 10 秒双手捧食等待领取），编码时写入 SerializedTrigger.LOOPING (0x02) 标志
LOOPING_GESTURES = {"offer_food"}


def build_cpm_animations_from_config(config: dict) -> dict:
    """基于 config.json 骨骼树生成全部 CPM v1 动画字典（可离线复用于多套模型动画更新）。"""
    name_to_id = {}

    def collect_name_ids(node):
        sid = node.get("storeID")
        nm = node.get("name")
        if sid is not None and nm and nm not in name_to_id:
            name_to_id[nm] = sid
        for ch in node.get("children", []):
            collect_name_ids(ch)

    for el in config.get("elements", []):
        collect_name_ids(el)

    def vec3(x=0.0, y=0.0, z=0.0):
        return {"x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(z), 4)}

    def comp(name, rot=(0, 0, 0), pos=(0, 0, 0), show=None, scale=(1, 1, 1)):
        if name in VANILLA_ROOT_STORE_IDS:
            # 原版根骨骼（tid 0..5）在 Block 22 中刻意保持隐藏以防原版方块手臂穿模覆盖 3D 袖子，
            # 因此默认 show=False，只输出旋转/缩放通道（联动子骨骼与手持物品渲染）。
            return {
                "storeID": VANILLA_ROOT_STORE_IDS[name],
                "pos": vec3(*pos),
                "rotation": vec3(*rot),
                "color": "ffffff",
                "show": False if show is None else bool(show),
                "scale": vec3(*scale),
            }
        if name not in name_to_id:
            return None
        return {
            "storeID": name_to_id[name],
            "pos": vec3(*pos),
            "rotation": vec3(*rot),
            "color": "ffffff",
            "show": True if show is None else bool(show),
            "scale": vec3(*scale),
        }

    def clean_frame(items):
        return [x for x in items if x is not None]

    def make_anim(display_name, duration, loop, frames_list):
        return {
            "additive": True,
            "name": display_name,
            "duration": duration,
            "priority": 1,
            "loop": loop,
            "interpolator": "poly_loop" if loop else "poly_single",
            "layerDefault": 0.0,
            "order": 0,
            "isProperty": False,
            "command": True,
            "layerControlled": False,
            "maxValue": 100,
            "interpolateVal": True,
            "mustFinish": False,
            "hidden": False,
            "frames": [{"components": clean_frame(f)} for f in frames_list],
        }

    anims = {
        "v_standing_idle.json": make_anim(
            "idle", 2800, True,
            [
                [
                    comp("CatTail1", rot=(0, 8, 0)),
                    comp("CatTail2", rot=(2, 10, 0)),
                    comp("CatTail3", rot=(4, 12, 0)),
                    comp("Left_ear", rot=(0, 0, 3)),
                    comp("Right_ear", rot=(0, 0, -3)),
                ],
                [
                    comp("CatTail1", rot=(0, -8, 0)),
                    comp("CatTail2", rot=(-2, -10, 0)),
                    comp("CatTail3", rot=(-3, -12, 0)),
                    comp("Left_ear", rot=(2, 0, -2)),
                    comp("Right_ear", rot=(2, 0, 2)),
                ],
            ],
        )
    }

    # 18 套移植自《狐梦伴岁》成年版 JAR & 酒狐素材的多关键帧 3D 骨骼表情/动作
    # 同步驱动：UpperBody/UpBody/AllHead/Head/LeftArm/LeftForeArm/RightArm/RightForeArm/
    # 3D 立体嘴型 + 眼睑开合 + 眉毛情绪 + 猫耳 + 5节纤细渐变猫尾！
    for ename, spec in AUTHENTIC_FOXDREAM_ANIMATIONS.items():
        mouth_bone = spec["mouth"]
        dur = int(spec["duration"])
        raw_frames = spec["frames"]
        # 收集该动画所有帧涉及的骨骼，确保每帧组件集合对齐（便于 CPM 样条插值与 .b64 二进制编码）
        # 对所有移植动画统一将上臂旋转（LeftArm/RightArm）映射到原版根骨骼 __vanilla_left_arm__/__vanilla_right_arm__
        # （除非该动画已显式拆分原版根骨骼与子骨骼），确保手持物品（食物/工具/武器）在全部 18 套表情中都与手臂同步运动！
        remapped_frames = []
        for fr in raw_frames:
            nfr = dict(fr)
            if "LeftArm" in nfr and "__vanilla_left_arm__" not in nfr:
                nfr["__vanilla_left_arm__"] = nfr.pop("LeftArm")
            if "RightArm" in nfr and "__vanilla_right_arm__" not in nfr:
                nfr["__vanilla_right_arm__"] = nfr.pop("RightArm")
            remapped_frames.append(nfr)

        active_bones = sorted({b for fr in remapped_frames for b in fr if b in name_to_id or b in VANILLA_ROOT_STORE_IDS})
        mouth_toggles = [
            comp("weixiao", show=(mouth_bone == "weixiao")),
            comp("xiao",    show=(mouth_bone == "xiao")),
            comp("jingya",  show=(mouth_bone == "jingya")),
            comp("kongju",  show=(mouth_bone == "kongju")),
        ]
        cpm_frames = []
        for fr in remapped_frames:
            comps = list(mouth_toggles)
            for bname in active_bones:
                bval = fr.get(bname, {})
                rot = tuple(bval.get("rot", (0.0, 0.0, 0.0)))
                scale = tuple(bval.get("scale", (1.0, 1.0, 1.0)))
                comps.append(comp(bname, rot=rot, scale=scale))
            cpm_frames.append(comps)
        anims[f"g_{ename}.json"] = make_anim(ename, dur, ename in LOOPING_GESTURES, cpm_frames)

    return anims


# =============================================================================
# 2b. 真实 Bedrock -> CPM 多关键帧转换器 + 内嵌采样表 + 原生 CPM .b64 动画编码器
# =============================================================================
BEDROCK_DIRECT_BONES = {
    "AllHead", "Head", "UpperBody", "UpBody",
    "LeftArm", "LeftForeArm", "LeftHand",
    "RightArm", "RightForeArm", "RightHand",
    "Left_ear", "Right_ear",
    "RightEyebrow", "LeftEyebrow",
    "RightEyelid", "LeftEyelid",
}
BEDROCK_TAIL_MAP = {
    "Tail": "CatTail1",
    "Tail2": "CatTail2",
    "Tail3": "CatTail3",
    "Tail4": "CatTail4",
    "Tail5": "CatTail5",
}


def sample_bedrock_animation(anim: dict, n_frames: int = 8, cycles: int = 1, mouth: str = "weixiao", duration: int = 2600, source: str = "") -> dict:
    """将 Bedrock 1.8.0 animation JSON 线性重采样为 CPM 多关键帧骨骼字典（支持标量/关键帧/Molang 回退与猫尾映射）。"""
    def parse_num(v):
        if isinstance(v, (int, float)):
            return float(v)
        if isinstance(v, str):
            if ";" in v:
                v = v.split(";")[-1].strip()
            try:
                return float(v)
            except ValueError:
                m = re.findall(r"-?\d+(?:\.\d+)?", v)
                return float(m[-1]) if m else 0.0
        return 0.0

    def parse_vec3(v, default=(0.0, 0.0, 0.0)):
        if v is None:
            return list(default)
        if isinstance(v, (int, float)):
            f = float(v)
            return [f, f, f]
        if isinstance(v, list):
            return [parse_num(x) for x in v[:3]]
        if isinstance(v, dict):
            if "post" in v:
                return parse_vec3(v["post"], default)
            if "vector" in v:
                return parse_vec3(v["vector"], default)
        return list(default)

    def sample_ch(ch_data, t, default=(0.0, 0.0, 0.0)):
        if ch_data is None:
            return None
        if isinstance(ch_data, (list, int, float)):
            return parse_vec3(ch_data, default)
        if isinstance(ch_data, dict):
            pts = []
            for k, v in ch_data.items():
                try:
                    pts.append((float(k), parse_vec3(v, default)))
                except ValueError:
                    continue
            if not pts:
                return None
            pts.sort(key=lambda x: x[0])
            if t <= pts[0][0]:
                return pts[0][1]
            if t >= pts[-1][0]:
                return pts[-1][1]
            for i in range(len(pts) - 1):
                t0, v0 = pts[i]
                t1, v1 = pts[i + 1]
                if t0 <= t <= t1:
                    f = (t - t0) / max(1e-6, t1 - t0)
                    return [v0[j] * (1.0 - f) + v1[j] * f for j in range(3)]
            return pts[-1][1]
        return None

    raw_len = anim.get("animation_length")
    raw_len = float(raw_len) if (raw_len is not None and float(raw_len) > 0) else 1.0
    bones_data = anim.get("bones", {})
    frames = []
    for fi in range(n_frames):
        u = fi / max(1, n_frames - 1)
        if cycles > 1 and fi < n_frames - 1:
            t = (u * cycles * raw_len) % raw_len
        elif fi == n_frames - 1:
            t = raw_len
        else:
            t = u * raw_len
        fb = {}
        for bname, binfo in bones_data.items():
            if bname in BEDROCK_DIRECT_BONES:
                rot = sample_ch(binfo.get("rotation"), t)
                if rot is not None:
                    r = [round(float(x), 1) for x in rot]
                    if bname in ("LeftEyebrow", "RightEyebrow") and abs(r[2]) > 90:
                        r[2] = -20.0 if bname == "LeftEyebrow" else 20.0
                    if any(abs(x) > 0.05 for x in r):
                        fb.setdefault(bname, {})["rot"] = r
                sc = sample_ch(binfo.get("scale"), t, (1.0, 1.0, 1.0))
                if sc is not None and bname in ("LeftEyelid", "RightEyelid"):
                    s = [round(max(0.08, min(1.5, float(x))), 2) for x in sc]
                    if any(abs(s[j] - 1.0) > 0.02 for j in range(3)):
                        fb.setdefault(bname, {})["scale"] = s
            elif bname == "Eyelid":
                sc = sample_ch(binfo.get("scale"), t, (1.0, 1.0, 1.0))
                if sc is not None:
                    s = [round(max(0.08, min(1.5, float(x))), 2) for x in sc]
                    if any(abs(s[j] - 1.0) > 0.02 for j in range(3)):
                        fb.setdefault("LeftEyelid", {})["scale"] = s
                        fb.setdefault("RightEyelid", {})["scale"] = s
            elif bname in BEDROCK_TAIL_MAP:
                rot = sample_ch(binfo.get("rotation"), t)
                if rot is not None:
                    r = [round(rot[0] * 0.35, 1), round(rot[1] * 0.85, 1), round(rot[2] * 0.35, 1)]
                    if any(abs(x) > 0.05 for x in r):
                        fb.setdefault(BEDROCK_TAIL_MAP[bname], {})["rot"] = r
        frames.append(fb)
    return {"source": source, "duration": duration, "mouth": mouth, "frames": frames}


# 预采样自 foxdream-0.9.0-r328 JAR (vault_gift_adult / laugh_adult / 喂食反馈-成年 / clean_ear_adult /
# beg_adult / sad_adult / request_pet / request_hug) 与 酒狐素材 (交易 / qusetion / daliy_action / illness)
# 直接内嵌以确保脚本在无外部素材目录时仍可 100% 独立复现！
AUTHENTIC_FOXDREAM_ANIMATIONS = json.loads(
    r'''{"offer_food":{"source":"foxdream:daily/vault_gift_adult:beg3","duration":3000,"mouth":"xiao","frames":[{"CatTail1":{"rot":[0.0,-25.5,0.0]},"CatTail2":{"rot":[0.3,-5.6,-1.5]},"CatTail4":{"rot":[-6.5,8.5,-2.6]},"CatTail5":{"rot":[0.0,4.4,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,70.0]},"Right_ear":{"rot":[0.0,0.0,-75.0]},"UpperBody":{"rot":[2.0,0.0,0.0]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}},{"CatTail1":{"rot":[0.0,5.7,0.0]},"CatTail2":{"rot":[0.3,-7.8,-2.1]},"CatTail3":{"rot":[0.0,0.7,3.3]},"CatTail4":{"rot":[-6.5,-15.1,4.6]},"CatTail5":{"rot":[0.0,-7.9,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,30.0]},"Right_ear":{"rot":[0.0,0.0,-32.1]},"UpperBody":{"rot":[2.0,0.0,1.2]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}},{"CatTail1":{"rot":[0.0,22.9,0.0]},"CatTail2":{"rot":[0.3,8.9,2.4]},"CatTail3":{"rot":[0.0,-0.3,-1.6]},"CatTail4":{"rot":[-6.5,-1.2,0.4]},"CatTail5":{"rot":[0.0,-0.6,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,10.0]},"Right_ear":{"rot":[0.0,0.0,-10.7]},"UpperBody":{"rot":[2.0,0.0,1.5]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}},{"CatTail1":{"rot":[0.0,-15.9,0.0]},"CatTail2":{"rot":[0.3,4.0,1.1]},"CatTail3":{"rot":[0.0,-0.6,-2.7]},"CatTail4":{"rot":[-6.5,15.6,-4.8]},"CatTail5":{"rot":[0.0,8.2,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,50.0]},"Right_ear":{"rot":[0.0,0.0,-53.6]},"UpperBody":{"rot":[2.0,0.0,0.7]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}},{"CatTail1":{"rot":[0.0,-15.9,0.0]},"CatTail2":{"rot":[0.3,-10.4,-2.8]},"CatTail3":{"rot":[0.0,0.6,2.7]},"CatTail4":{"rot":[-6.5,-6.1,1.9]},"CatTail5":{"rot":[0.0,-3.2,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,50.0]},"Right_ear":{"rot":[0.0,0.0,-53.6]},"UpperBody":{"rot":[2.0,0.0,-0.7]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}},{"CatTail1":{"rot":[0.0,22.9,0.0]},"CatTail2":{"rot":[0.3,0.8,0.2]},"CatTail3":{"rot":[0.0,0.3,1.6]},"CatTail4":{"rot":[-6.5,-13.4,4.1]},"CatTail5":{"rot":[0.0,-7.0,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,10.0]},"Right_ear":{"rot":[0.0,0.0,-10.7]},"UpperBody":{"rot":[2.0,0.0,-1.5]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}},{"CatTail1":{"rot":[0.0,5.7,0.0]},"CatTail2":{"rot":[0.3,10.0,2.7]},"CatTail3":{"rot":[0.0,-0.7,-3.3]},"CatTail4":{"rot":[-6.5,11.8,-3.6]},"CatTail5":{"rot":[0.0,6.2,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,30.0]},"Right_ear":{"rot":[0.0,0.0,-32.1]},"UpperBody":{"rot":[2.0,0.0,-1.2]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}},{"CatTail1":{"rot":[0.0,-25.5,0.0]},"CatTail2":{"rot":[0.3,-5.6,-1.5]},"CatTail4":{"rot":[-6.5,8.5,-2.6]},"CatTail5":{"rot":[0.0,4.4,0.0]},"Head":{"rot":[-27.5,0.0,-15.0]},"__vanilla_left_arm__":{"rot":[-70.0,18.0,-16.0]},"__vanilla_right_arm__":{"rot":[-70.0,-18.0,16.0]},"LeftArm":{"rot":[-14.0,6.0,-18.0]},"LeftForeArm":{"rot":[-18.0,20.0,-16.0]},"RightArm":{"rot":[-14.0,-6.0,18.0]},"RightForeArm":{"rot":[-18.0,-20.0,16.0]},"AllHead":{"rot":[20.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,70.0]},"Right_ear":{"rot":[0.0,0.0,-75.0]},"UpperBody":{"rot":[2.0,0.0,-0.0]},"LeftEyelid":{"scale":[1.0,0.35,1.0]},"RightEyelid":{"scale":[1.0,0.35,1.0]}}]},"offer":{"source":"jiuhu:交易:这个呢","duration":2200,"mouth":"weixiao","frames":[{"UpperBody":{"rot":[27.5,0.0,0.0]},"Head":{"rot":[-5.0,0.0,0.0]},"RightArm":{"rot":[-57.5,0.0,0.0]},"RightForeArm":{"rot":[-142.2,-14.2,17.6]}},{"UpperBody":{"rot":[29.2,0.0,0.0]},"Head":{"rot":[-5.0,0.0,0.0]},"RightArm":{"rot":[-59.2,0.0,0.0]},"RightForeArm":{"rot":[-94.8,-9.5,11.7]}},{"UpperBody":{"rot":[30.8,0.0,0.0]},"Head":{"rot":[-5.0,0.0,0.0]},"RightArm":{"rot":[-60.8,0.0,0.0]},"RightForeArm":{"rot":[-47.4,-4.7,5.9]}},{"UpperBody":{"rot":[32.5,0.0,0.0]},"Head":{"rot":[-5.0,0.0,0.0]},"RightArm":{"rot":[-62.5,0.0,0.0]}},{"UpperBody":{"rot":[21.7,0.0,0.0]},"Head":{"rot":[-5.0,0.0,0.0]},"RightArm":{"rot":[-65.8,0.0,0.0]}},{"UpperBody":{"rot":[10.8,0.0,0.0]},"Head":{"rot":[-5.0,0.0,0.0]},"RightArm":{"rot":[-69.2,0.0,0.0]}},{"Head":{"rot":[-5.0,0.0,0.0]},"RightArm":{"rot":[-72.5,0.0,0.0]}}]},"happy":{"source":"foxdream:daily/laugh_adult:animation.unknown.new2","duration":3200,"mouth":"xiao","frames":[{"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]}},{"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-79.5,-14.5,-4.0]},"RightForeArm":{"rot":[0.0,-97.5,0.0]},"LeftArm":{"rot":[-51.1,11.7,-21.0]},"LeftForeArm":{"rot":[-73.7,-20.6,-120.7]}},{"UpperBody":{"rot":[3.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-73.2,-14.5,-4.0]},"RightForeArm":{"rot":[0.0,-97.5,0.0]},"LeftArm":{"rot":[-51.1,11.7,-21.0]},"LeftForeArm":{"rot":[-73.7,-20.6,-120.7]}},{"UpperBody":{"rot":[35.0,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-100.7,-14.5,-4.0]},"RightForeArm":{"rot":[0.0,-97.5,0.0]},"LeftArm":{"rot":[-51.1,11.7,-21.0]},"LeftForeArm":{"rot":[-73.7,-20.6,-120.7]}},{"UpperBody":{"rot":[50.0,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-93.3,-12.2,-6.4]},"RightForeArm":{"rot":[0.0,-97.5,0.0]},"LeftArm":{"rot":[-51.1,11.7,-21.0]},"LeftForeArm":{"rot":[-73.7,-20.6,-120.7]}},{"UpperBody":{"rot":[50.0,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-63.2,-11.1,-7.9]},"RightForeArm":{"rot":[0.0,-97.5,0.0]},"LeftArm":{"rot":[-51.1,11.7,-21.0]},"LeftForeArm":{"rot":[-73.7,-20.6,-120.7]},"Left_ear":{"rot":[0.0,0.0,-17.5]},"Right_ear":{"rot":[0.0,0.0,17.5]}},{"UpperBody":{"rot":[50.0,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-63.2,-11.1,-7.9]},"RightForeArm":{"rot":[0.0,-97.5,0.0]},"LeftArm":{"rot":[-51.1,11.7,-21.0]},"LeftForeArm":{"rot":[-73.7,-20.6,-120.7]},"Left_ear":{"rot":[0.0,0.0,-17.5]},"Right_ear":{"rot":[0.0,0.0,17.5]}},{"UpperBody":{"rot":[50.0,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-63.2,-11.1,-7.9]},"RightForeArm":{"rot":[0.0,-97.5,0.0]},"LeftArm":{"rot":[-51.1,11.7,-21.0]},"LeftForeArm":{"rot":[-73.7,-20.6,-120.7]}}]},"fed_happy":{"source":"foxdream:feed/喂食反馈-成年:animation.unknown.new2","duration":2000,"mouth":"xiao","frames":[{"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}},{"RightEyebrow":{"rot":[0.0,0.0,8.9]},"LeftEyebrow":{"rot":[0.0,0.0,-8.9]},"LeftEyelid":{"scale":[1.0,0.31,1.0]},"RightEyelid":{"scale":[1.0,0.31,1.0]},"Left_ear":{"rot":[0.0,0.0,-14.3]},"Right_ear":{"rot":[0.0,0.0,14.3]},"CatTail1":{"rot":[0.0,-13.7,0.0]},"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}},{"RightEyebrow":{"rot":[0.0,0.0,12.5]},"LeftEyebrow":{"rot":[0.0,0.0,-12.5]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,8.6]},"Right_ear":{"rot":[0.0,0.0,-8.6]},"CatTail1":{"rot":[0.6,9.0,1.7]},"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}},{"RightEyebrow":{"rot":[0.0,0.0,12.5]},"LeftEyebrow":{"rot":[0.0,0.0,-12.5]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,2.9]},"Right_ear":{"rot":[0.0,0.0,-2.9]},"CatTail1":{"rot":[0.5,3.4,1.4]},"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}},{"RightEyebrow":{"rot":[0.0,0.0,12.5]},"LeftEyebrow":{"rot":[0.0,0.0,-12.5]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-2.9]},"Right_ear":{"rot":[0.0,0.0,2.9]},"CatTail1":{"rot":[0.4,-2.2,1.0]},"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}},{"RightEyebrow":{"rot":[0.0,0.0,12.5]},"LeftEyebrow":{"rot":[0.0,0.0,-12.5]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-8.6]},"Right_ear":{"rot":[0.0,0.0,8.6]},"CatTail1":{"rot":[0.3,-7.9,0.7]},"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}},{"RightEyebrow":{"rot":[0.0,0.0,8.9]},"LeftEyebrow":{"rot":[0.0,0.0,-8.9]},"LeftEyelid":{"scale":[1.0,0.31,1.0]},"RightEyelid":{"scale":[1.0,0.31,1.0]},"Left_ear":{"rot":[0.0,0.0,20.0]},"Right_ear":{"rot":[0.0,0.0,-20.0]},"CatTail1":{"rot":[0.9,20.3,2.4]},"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}},{"Left_ear":{"rot":[0.0,0.0,20.0]},"Right_ear":{"rot":[0.0,0.0,-20.0]},"CatTail1":{"rot":[0.9,20.3,2.4]},"RightArm":{"rot":[-44.0,9.1,12.0]},"RightForeArm":{"rot":[-118.3,-18.8,-2.5]}}]},"clean_ears":{"source":"foxdream:daily/clean_ear_adult:cleaning_right_ears","duration":2500,"mouth":"weixiao","frames":[{},{"Head":{"rot":[14.3,0.0,-10.7]},"Right_ear":{"rot":[-0.1,7.5,-6.0]},"RightArm":{"rot":[-132.8,73.1,-20.0]},"RightForeArm":{"rot":[-49.1,-11.4,-9.8]},"UpperBody":{"rot":[0.0,0.0,1.2]}},{"Head":{"rot":[22.1,0.7,-17.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.4]},"RightEyelid":{"scale":[1.0,0.57,1.0]},"LeftEyelid":{"scale":[1.0,0.66,1.0]},"Right_ear":{"rot":[-6.6,14.3,-31.4]},"RightArm":{"rot":[-99.7,79.1,5.9]},"RightForeArm":{"rot":[-43.2,-17.8,-17.9]},"UpperBody":{"rot":[0.9,0.0,-0.4]}},{"CatTail1":{"rot":[0.6,0.0,0.0]},"CatTail2":{"rot":[0.7,0.0,0.0]},"CatTail3":{"rot":[2.2,0.0,0.0]},"CatTail4":{"rot":[2.2,0.0,0.0]},"Head":{"rot":[22.7,1.0,-17.6]},"RightEyebrow":{"rot":[0.0,0.0,-2.7]},"RightEyelid":{"scale":[1.0,0.82,1.0]},"LeftEyelid":{"scale":[1.0,0.71,1.0]},"Right_ear":{"rot":[-8.1,32.2,-33.4]},"RightArm":{"rot":[-98.7,60.6,-8.2]},"RightForeArm":{"rot":[-47.8,-3.9,-3.1]},"UpperBody":{"rot":[1.7,0.0,-2.5]}},{"CatTail1":{"rot":[0.1,0.0,0.0]},"CatTail2":{"rot":[0.1,0.0,0.0]},"CatTail3":{"rot":[0.4,0.0,0.0]},"CatTail4":{"rot":[0.4,0.0,0.0]},"Head":{"rot":[23.0,1.1,-17.9]},"Right_ear":{"rot":[-0.3,17.4,-13.9]},"RightArm":{"rot":[-129.0,72.9,-25.8]},"RightForeArm":{"rot":[-52.1,-19.3,-15.5]},"UpperBody":{"rot":[0.3,0.0,1.0]}},{"Head":{"rot":[23.3,1.2,-18.1]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"Right_ear":{"rot":[-8.1,17.2,-35.3]},"RightArm":{"rot":[-94.2,76.4,8.0]},"RightForeArm":{"rot":[-44.8,-15.6,-15.0]},"UpperBody":{"rot":[1.1,0.0,-1.1]}},{"Head":{"rot":[16.8,0.9,-13.1]},"RightEyebrow":{"rot":[0.0,0.0,-3.2]},"RightEyelid":{"scale":[1.0,0.57,1.0]},"Right_ear":{"rot":[-3.2,10.9,-11.8]},"RightArm":{"rot":[-37.0,23.6,0.2]},"RightForeArm":{"rot":[-19.5,0.0,0.0]},"UpperBody":{"rot":[1.4,0.0,-2.3]}},{}]},"beg":{"source":"foxdream:daily/beg_adult:beg","duration":2200,"mouth":"xiao","frames":[{"CatTail1":{"rot":[0.0,-25.5,0.0]},"CatTail2":{"rot":[0.3,-5.6,-1.5]},"CatTail4":{"rot":[-6.5,8.5,-2.6]},"CatTail5":{"rot":[0.0,4.4,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}},{"CatTail1":{"rot":[0.0,5.7,0.0]},"CatTail2":{"rot":[0.3,-7.8,-2.1]},"CatTail3":{"rot":[0.0,0.7,3.3]},"CatTail4":{"rot":[-6.5,-15.1,4.6]},"CatTail5":{"rot":[0.0,-7.9,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}},{"CatTail1":{"rot":[0.0,22.9,0.0]},"CatTail2":{"rot":[0.3,8.9,2.4]},"CatTail3":{"rot":[0.0,-0.3,-1.6]},"CatTail4":{"rot":[-6.5,-1.2,0.4]},"CatTail5":{"rot":[0.0,-0.6,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}},{"CatTail1":{"rot":[0.0,-15.9,0.0]},"CatTail2":{"rot":[0.3,4.0,1.1]},"CatTail3":{"rot":[0.0,-0.6,-2.7]},"CatTail4":{"rot":[-6.5,15.6,-4.8]},"CatTail5":{"rot":[0.0,8.2,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}},{"CatTail1":{"rot":[0.0,-15.9,0.0]},"CatTail2":{"rot":[0.3,-10.4,-2.8]},"CatTail3":{"rot":[0.0,0.6,2.7]},"CatTail4":{"rot":[-6.5,-6.1,1.9]},"CatTail5":{"rot":[0.0,-3.2,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}},{"CatTail1":{"rot":[0.0,22.9,0.0]},"CatTail2":{"rot":[0.3,0.8,0.2]},"CatTail3":{"rot":[0.0,0.3,1.6]},"CatTail4":{"rot":[-6.5,-13.4,4.1]},"CatTail5":{"rot":[0.0,-7.0,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}},{"CatTail1":{"rot":[0.0,5.7,0.0]},"CatTail2":{"rot":[0.3,10.0,2.7]},"CatTail3":{"rot":[0.0,-0.7,-3.3]},"CatTail4":{"rot":[-6.5,11.8,-3.6]},"CatTail5":{"rot":[0.0,6.2,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}},{"CatTail1":{"rot":[0.0,-25.5,0.0]},"CatTail2":{"rot":[0.3,-5.6,-1.5]},"CatTail4":{"rot":[-6.5,8.5,-2.6]},"CatTail5":{"rot":[0.0,4.4,0.0]},"Head":{"rot":[0.0,0.0,-15.0]},"LeftArm":{"rot":[-27.8,18.2,-17.5]},"LeftForeArm":{"rot":[-135.1,-3.5,3.5]},"RightArm":{"rot":[-27.8,-18.2,17.5]},"RightForeArm":{"rot":[-135.1,3.5,-3.5]}}]},"question":{"source":"jiuhu:qusetion:啊_问号","duration":2600,"mouth":"jingya","frames":[{"Head":{"rot":[-0.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,-0.0]},"Right_ear":{"rot":[0.0,0.0,0.0]}},{"Head":{"rot":[-1.7,0.0,6.5]},"Left_ear":{"rot":[3.5,0.0,-4.3]},"Right_ear":{"rot":[3.5,0.0,4.3]}},{"RightArm":{"rot":[-55.8,-1.8,-8.4]},"RightForeArm":{"rot":[-78.6,-18.2,39.6]},"Head":{"rot":[-3.1,0.0,11.7]},"Left_ear":{"rot":[6.3,0.0,-7.8]},"Right_ear":{"rot":[6.3,0.0,7.8]}},{"RightArm":{"rot":[-132.4,15.3,-36.7]},"RightForeArm":{"rot":[-178.2,-41.7,75.1]},"Head":{"rot":[-3.9,0.0,14.6]},"Left_ear":{"rot":[7.8,0.0,-9.7]},"Right_ear":{"rot":[7.8,0.0,9.7]}},{"RightArm":{"rot":[-132.4,15.3,-36.7]},"RightForeArm":{"rot":[-178.2,-41.7,75.1]},"Head":{"rot":[-3.9,0.0,14.6]},"Left_ear":{"rot":[7.8,0.0,-9.7]},"Right_ear":{"rot":[7.8,0.0,9.7]}},{"RightArm":{"rot":[-55.8,-1.8,-8.4]},"RightForeArm":{"rot":[-78.6,-18.2,39.6]},"Head":{"rot":[-3.1,0.0,11.7]},"Left_ear":{"rot":[6.3,0.0,-7.8]},"Right_ear":{"rot":[6.3,0.0,7.8]}},{"Head":{"rot":[-1.7,0.0,6.5]},"Left_ear":{"rot":[3.5,0.0,-4.3]},"Right_ear":{"rot":[3.5,0.0,4.3]}},{"Head":{"rot":[-0.0,0.0,0.0]},"Left_ear":{"rot":[0.0,0.0,-0.0]},"Right_ear":{"rot":[0.0,0.0,0.0]}}]},"cry":{"source":"foxdream:daily/sad_adult:game_lost2","duration":3000,"mouth":"kongju","frames":[{"LeftEyelid":{"scale":[1.0,0.78,1.0]},"RightEyelid":{"scale":[1.0,0.78,1.0]},"Left_ear":{"rot":[14.7,-45.9,14.0]},"Right_ear":{"rot":[29.3,-19.4,-19.7]},"LeftArm":{"rot":[-154.3,-3.7,26.4]},"LeftForeArm":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-145.0,-15.5,-43.6]},"RightForeArm":{"rot":[0.0,0.0,-22.5]},"CatTail2":{"rot":[-13.1,0.0,0.0]},"CatTail3":{"rot":[-6.1,0.0,0.0]},"CatTail4":{"rot":[-6.1,0.0,0.0]},"CatTail5":{"rot":[-8.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"Head":{"rot":[14.0,0.0,0.0]},"UpperBody":{"rot":[6.0,0.0,0.0]}},{"LeftEyelid":{"scale":[1.0,0.78,1.0]},"RightEyelid":{"scale":[1.0,0.78,1.0]},"Left_ear":{"rot":[14.7,-45.9,14.0]},"Right_ear":{"rot":[29.3,-19.4,-19.7]},"LeftArm":{"rot":[-154.3,-3.7,26.4]},"LeftForeArm":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-145.0,-15.5,-43.6]},"RightForeArm":{"rot":[0.0,0.0,-22.5]},"CatTail2":{"rot":[-13.1,0.0,0.0]},"CatTail3":{"rot":[-6.1,0.0,0.0]},"CatTail4":{"rot":[-6.1,0.0,0.0]},"CatTail5":{"rot":[-8.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"Head":{"rot":[17.0,0.0,2.2]},"UpperBody":{"rot":[7.2,0.0,0.0]}},{"LeftEyelid":{"scale":[1.0,0.78,1.0]},"RightEyelid":{"scale":[1.0,0.78,1.0]},"Left_ear":{"rot":[14.7,-45.9,14.0]},"Right_ear":{"rot":[29.3,-19.4,-19.7]},"LeftArm":{"rot":[-154.3,-3.7,26.4]},"LeftForeArm":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-145.0,-15.5,-43.6]},"RightForeArm":{"rot":[0.0,0.0,-22.5]},"CatTail2":{"rot":[-13.1,0.0,0.0]},"CatTail3":{"rot":[-6.1,0.0,0.0]},"CatTail4":{"rot":[-6.1,0.0,0.0]},"CatTail5":{"rot":[-8.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"Head":{"rot":[17.0,0.0,2.2]},"UpperBody":{"rot":[7.2,0.0,0.0]}},{"LeftEyelid":{"scale":[1.0,0.78,1.0]},"RightEyelid":{"scale":[1.0,0.78,1.0]},"Left_ear":{"rot":[14.7,-45.9,14.0]},"Right_ear":{"rot":[29.3,-19.4,-19.7]},"LeftArm":{"rot":[-154.3,-3.7,26.4]},"LeftForeArm":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-145.0,-15.5,-43.6]},"RightForeArm":{"rot":[0.0,0.0,-22.5]},"CatTail2":{"rot":[-13.1,0.0,0.0]},"CatTail3":{"rot":[-6.1,0.0,0.0]},"CatTail4":{"rot":[-6.1,0.0,0.0]},"CatTail5":{"rot":[-8.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"Head":{"rot":[14.0,0.0,0.0]},"UpperBody":{"rot":[6.0,0.0,0.0]}},{"LeftEyelid":{"scale":[1.0,0.78,1.0]},"RightEyelid":{"scale":[1.0,0.78,1.0]},"Left_ear":{"rot":[14.7,-45.9,14.0]},"Right_ear":{"rot":[29.3,-19.4,-19.7]},"LeftArm":{"rot":[-154.3,-3.7,26.4]},"LeftForeArm":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-145.0,-15.5,-43.6]},"RightForeArm":{"rot":[0.0,0.0,-22.5]},"CatTail2":{"rot":[-13.1,0.0,0.0]},"CatTail3":{"rot":[-6.1,0.0,0.0]},"CatTail4":{"rot":[-6.1,0.0,0.0]},"CatTail5":{"rot":[-8.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"Head":{"rot":[11.0,0.0,-2.2]},"UpperBody":{"rot":[4.8,0.0,0.0]}},{"LeftEyelid":{"scale":[1.0,0.78,1.0]},"RightEyelid":{"scale":[1.0,0.78,1.0]},"Left_ear":{"rot":[14.7,-45.9,14.0]},"Right_ear":{"rot":[29.3,-19.4,-19.7]},"LeftArm":{"rot":[-154.3,-3.7,26.4]},"LeftForeArm":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-145.0,-15.5,-43.6]},"RightForeArm":{"rot":[0.0,0.0,-22.5]},"CatTail2":{"rot":[-13.1,0.0,0.0]},"CatTail3":{"rot":[-6.1,0.0,0.0]},"CatTail4":{"rot":[-6.1,0.0,0.0]},"CatTail5":{"rot":[-8.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"Head":{"rot":[11.0,0.0,-2.2]},"UpperBody":{"rot":[4.8,0.0,0.0]}},{"LeftEyelid":{"scale":[1.0,0.78,1.0]},"RightEyelid":{"scale":[1.0,0.78,1.0]},"Left_ear":{"rot":[14.7,-45.9,14.0]},"Right_ear":{"rot":[29.3,-19.4,-19.7]},"LeftArm":{"rot":[-154.3,-3.7,26.4]},"LeftForeArm":{"rot":[0.0,0.0,7.5]},"RightArm":{"rot":[-145.0,-15.5,-43.6]},"RightForeArm":{"rot":[0.0,0.0,-22.5]},"CatTail2":{"rot":[-13.1,0.0,0.0]},"CatTail3":{"rot":[-6.1,0.0,0.0]},"CatTail4":{"rot":[-6.1,0.0,0.0]},"CatTail5":{"rot":[-8.8,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,-7.5]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"Head":{"rot":[14.0,0.0,-0.0]},"UpperBody":{"rot":[6.0,0.0,0.0]}}]},"angry":{"source":"jiuhu:daliy_action:angry","duration":2400,"mouth":"kongju","frames":[{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[-55.0,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-57.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"UpBody":{"rot":[-0.8,0.0,0.0]},"UpperBody":{"rot":[-1.0,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-66.7,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-71.7,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"UpBody":{"rot":[-1.6,0.0,0.0]},"UpperBody":{"rot":[-2.0,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-68.8,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-73.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"UpBody":{"rot":[-4.0,0.0,0.0]},"UpperBody":{"rot":[-2.5,0.0,0.0]},"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-68.8,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-73.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[0.0,0.0,-5.0]},"RightArm":{"rot":[0.0,0.0,5.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[0.0,0.0,-5.0]},"RightArm":{"rot":[0.0,0.0,5.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[0.0,0.0,-5.0]},"RightArm":{"rot":[0.0,0.0,5.0]}}]},"illness":{"source":"jiuhu:illness:illness","duration":2800,"mouth":"kongju","frames":[{"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"LeftArm":{"rot":[-16.0,-3.5,2.5]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[8.0,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}},{"Head":{"rot":[2.1,0.0,0.9]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"LeftArm":{"rot":[-16.0,-3.5,4.1]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[9.6,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}},{"Head":{"rot":[4.3,0.0,1.7]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"LeftArm":{"rot":[-16.0,-3.5,4.4]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[9.9,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}},{"Head":{"rot":[-33.6,0.0,2.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyelid":{"scale":[1.0,0.14,1.0]},"LeftEyelid":{"scale":[1.0,0.14,1.0]},"LeftArm":{"rot":[-16.0,-3.5,3.4]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[8.9,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}},{"Head":{"rot":[-4.3,0.0,1.7]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"LeftArm":{"rot":[-16.0,-3.5,1.6]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[7.1,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}},{"Head":{"rot":[-2.9,0.0,1.1]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"LeftArm":{"rot":[-16.0,-3.5,0.6]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[6.1,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}},{"Head":{"rot":[-1.4,0.0,0.6]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"LeftArm":{"rot":[-16.0,-3.5,0.9]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[6.4,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}},{"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"LeftArm":{"rot":[-16.0,-3.5,2.5]},"LeftForeArm":{"rot":[-8.0,18.0,22.0]},"RightArm":{"rot":[8.0,-4.5,14.0]},"Left_ear":{"rot":[-18.0,0.0,-24.0]},"Right_ear":{"rot":[-18.0,0.0,24.0]}}]},"shy":{"source":"jiuhu:daliy_action:see_nothing_beginning","duration":2400,"mouth":"weixiao","frames":[{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-13.0]},"Right_ear":{"rot":[0.0,0.0,13.0]},"LeftArm":{"rot":[-43.1,0.0,0.0]},"LeftForeArm":{"rot":[-71.9,0.0,0.0]},"RightArm":{"rot":[-43.1,0.0,0.0]},"RightForeArm":{"rot":[-71.9,0.0,0.0]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-13.0]},"Right_ear":{"rot":[0.0,0.0,13.0]},"LeftArm":{"rot":[-67.5,0.0,0.0]},"LeftForeArm":{"rot":[-111.1,0.0,0.0]},"RightArm":{"rot":[-67.5,0.0,0.0]},"RightForeArm":{"rot":[-109.7,0.0,0.0]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-13.0]},"Right_ear":{"rot":[0.0,0.0,13.0]},"LeftArm":{"rot":[-67.5,0.0,0.0]},"LeftForeArm":{"rot":[-112.1,0.0,0.0]},"RightArm":{"rot":[-67.5,0.0,0.0]},"RightForeArm":{"rot":[-111.7,0.0,0.0]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-13.0]},"Right_ear":{"rot":[0.0,0.0,13.0]},"LeftArm":{"rot":[-71.7,0.0,0.0]},"LeftForeArm":{"rot":[-50.0,0.0,0.0]},"RightArm":{"rot":[-71.7,0.0,0.0]},"RightForeArm":{"rot":[-50.0,0.0,0.0]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-13.0]},"Right_ear":{"rot":[0.0,0.0,13.0]},"LeftArm":{"rot":[-75.0,0.0,0.0]},"RightArm":{"rot":[-75.0,0.0,0.0]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"Left_ear":{"rot":[0.0,0.0,-13.0]},"Right_ear":{"rot":[0.0,0.0,13.0]},"LeftArm":{"rot":[-75.0,0.0,0.0]},"RightArm":{"rot":[-75.0,0.0,0.0]}}]},"request_pet":{"source":"foxdream:interaction/request_pet:extra8","duration":2400,"mouth":"xiao","frames":[{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,-25.5,0.0]},"CatTail2":{"rot":[0.3,-5.6,-1.5]},"CatTail4":{"rot":[-6.5,8.5,-2.6]},"CatTail5":{"rot":[0.0,4.4,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,-12.5]},"Right_ear":{"rot":[0.0,0.0,-47.5]}},{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,7.6,0.0]},"CatTail2":{"rot":[0.3,-7.3,-1.9]},"CatTail3":{"rot":[0.0,0.7,3.2]},"CatTail4":{"rot":[-6.5,-15.3,4.7]},"CatTail5":{"rot":[0.0,-8.1,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,6.1]},"Right_ear":{"rot":[0.0,0.0,-33.4]}},{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,21.1,0.0]},"CatTail2":{"rot":[0.3,9.6,2.6]},"CatTail3":{"rot":[0.0,-0.4,-2.0]},"CatTail4":{"rot":[-6.5,1.2,-0.4]},"CatTail5":{"rot":[0.0,0.6,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,24.7]},"Right_ear":{"rot":[0.0,0.0,-19.2]}},{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,-19.9,0.0]},"CatTail2":{"rot":[0.3,1.6,0.4]},"CatTail3":{"rot":[0.0,-0.5,-2.2]},"CatTail4":{"rot":[-6.5,14.8,-4.6]},"CatTail5":{"rot":[0.0,7.8,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,43.3]},"Right_ear":{"rot":[0.0,0.0,-5.1]}},{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,-19.8,0.0]},"CatTail2":{"rot":[0.3,-9.8,-2.6]},"CatTail3":{"rot":[0.0,0.5,2.2]},"CatTail4":{"rot":[-6.5,-2.4,0.7]},"CatTail5":{"rot":[0.0,-1.3,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,37.6]},"Right_ear":{"rot":[0.0,0.0,-9.0]}},{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,21.2,0.0]},"CatTail2":{"rot":[0.3,-0.8,-0.2]},"CatTail3":{"rot":[0.0,0.4,2.0]},"CatTail4":{"rot":[-6.5,-14.5,4.5]},"CatTail5":{"rot":[0.0,-7.6,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,18.3]},"Right_ear":{"rot":[0.0,0.0,-23.2]}},{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,7.6,0.0]},"CatTail2":{"rot":[0.3,10.2,2.7]},"CatTail3":{"rot":[0.0,-0.7,-3.2]},"CatTail4":{"rot":[-6.5,10.9,-3.4]},"CatTail5":{"rot":[0.0,5.7,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,-1.1]},"Right_ear":{"rot":[0.0,0.0,-37.3]}},{"Head":{"rot":[-25.0,0.5,-12.6]},"LeftArm":{"rot":[33.6,7.6,-0.0]},"LeftForeArm":{"rot":[-2.2,-3.7,68.7]},"RightArm":{"rot":[26.3,-15.0,2.0]},"RightForeArm":{"rot":[-1.4,4.0,-56.2]},"CatTail1":{"rot":[0.0,-25.5,0.0]},"CatTail2":{"rot":[0.3,-5.6,-1.5]},"CatTail4":{"rot":[-6.5,8.5,-2.6]},"CatTail5":{"rot":[0.0,4.4,0.0]},"UpperBody":{"rot":[24.9,1.7,-4.7]},"Left_ear":{"rot":[0.0,0.0,-15.0]},"Right_ear":{"rot":[0.0,0.0,-47.5]}}]},"request_hug":{"source":"foxdream:interaction/request_hug:animation.unknown.new","duration":2400,"mouth":"xiao","frames":[{"CatTail2":{"rot":[0.0,6.4,0.0]},"CatTail3":{"rot":[0.0,17.0,0.0]},"LeftArm":{"rot":[-20.0,0.0,-52.5]},"LeftForeArm":{"rot":[-25.0,0.0,0.0]},"RightArm":{"rot":[-15.0,0.0,55.0]},"RightForeArm":{"rot":[-27.5,0.0,0.0]}},{"CatTail2":{"rot":[0.0,6.4,0.0]},"CatTail3":{"rot":[0.0,-1.4,0.0]},"LeftArm":{"rot":[-20.0,0.0,-52.5]},"LeftForeArm":{"rot":[-25.0,0.0,0.0]},"RightArm":{"rot":[-15.0,0.0,55.0]},"RightForeArm":{"rot":[-27.5,0.0,0.0]}},{"CatTail2":{"rot":[0.0,6.4,0.0]},"CatTail3":{"rot":[0.0,-1.4,0.0]},"LeftArm":{"rot":[-20.0,0.0,-52.5]},"LeftForeArm":{"rot":[-25.0,0.0,0.0]},"RightArm":{"rot":[-15.0,0.0,55.0]},"RightForeArm":{"rot":[-27.5,0.0,0.0]}},{"CatTail2":{"rot":[0.0,6.4,0.0]},"CatTail3":{"rot":[0.0,17.0,0.0]},"LeftArm":{"rot":[-20.0,0.0,-52.5]},"LeftForeArm":{"rot":[-25.0,0.0,0.0]},"RightArm":{"rot":[-15.0,0.0,55.0]},"RightForeArm":{"rot":[-27.5,0.0,0.0]}},{"CatTail2":{"rot":[0.0,6.4,0.0]},"CatTail3":{"rot":[0.0,-1.4,0.0]},"LeftArm":{"rot":[-20.0,0.0,-52.5]},"LeftForeArm":{"rot":[-25.0,0.0,0.0]},"RightArm":{"rot":[-15.0,0.0,55.0]},"RightForeArm":{"rot":[-27.5,0.0,0.0]}},{"CatTail2":{"rot":[0.0,6.4,0.0]},"CatTail3":{"rot":[0.0,-1.4,0.0]},"LeftArm":{"rot":[-20.0,0.0,-52.5]},"LeftForeArm":{"rot":[-25.0,0.0,0.0]},"RightArm":{"rot":[-15.0,0.0,55.0]},"RightForeArm":{"rot":[-27.5,0.0,0.0]}},{"CatTail2":{"rot":[0.0,6.4,0.0]},"CatTail3":{"rot":[0.0,17.0,0.0]},"LeftArm":{"rot":[-20.0,0.0,-52.5]},"LeftForeArm":{"rot":[-25.0,0.0,0.0]},"RightArm":{"rot":[-15.0,0.0,55.0]},"RightForeArm":{"rot":[-27.5,0.0,0.0]}}]},"complain":{"source":"jiuhu:daliy_action:complaining_arms","duration":2400,"mouth":"kongju","frames":[{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-60.0,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,96.4]},"RightArm":{"rot":[-60.0,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-81.4]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-72.5,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-72.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[-55.0,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-57.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[-55.0,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-57.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[-55.0,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-57.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}},{"RightEyebrow":{"rot":[0.0,0.0,20.0]},"LeftEyebrow":{"rot":[0.0,0.0,-20.0]},"LeftArm":{"rot":[-55.0,0.0,0.0]},"LeftForeArm":{"rot":[0.0,0.0,112.5]},"RightArm":{"rot":[-57.5,0.0,0.0]},"RightForeArm":{"rot":[0.0,0.0,-95.0]}}]},"peek":{"source":"jiuhu:daliy_action:see_nothing","duration":2400,"mouth":"jingya","frames":[{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-80.0,0.0,0.0]},"RightArm":{"rot":[-80.0,0.0,0.0]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-101.4,-1.7,0.4]},"RightArm":{"rot":[-74.8,3.0,1.3]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-87.4,1.8,-0.2]},"RightArm":{"rot":[-93.6,-5.4,-0.1]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-72.5,-4.2,-0.9]},"RightArm":{"rot":[-102.9,2.1,-0.3]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-91.1,-1.4,-1.4]},"RightArm":{"rot":[-91.5,-0.7,-0.5]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-97.2,1.4,-0.3]},"RightArm":{"rot":[-80.8,-1.4,-0.1]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-62.2,1.8,1.2]},"RightArm":{"rot":[-89.9,-4.3,0.1]}},{"RightEyelid":{"scale":[1.0,0.08,1.0]},"LeftEyelid":{"scale":[1.0,0.08,1.0]},"LeftArm":{"rot":[-80.0,0.0,0.0]},"RightArm":{"rot":[-80.0,0.0,0.0]}}]},"starry":{"source":"original_concept:starry_enhanced","duration":2400,"mouth":"xiao","frames":[{"UpperBody":{"rot":[-0.0,0.0,0.0]},"Head":{"rot":[-0.0,0.0,0.0]},"LeftArm":{"rot":[-42.0,8.0,-18.0]},"LeftForeArm":{"rot":[-68.0,16.0,12.0]},"RightArm":{"rot":[-42.0,-8.0,18.0]},"RightForeArm":{"rot":[-68.0,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,16.0]},"Right_ear":{"rot":[12.0,0.0,-16.0]},"CatTail1":{"rot":[4.0,0.0,0.0]},"CatTail2":{"rot":[5.0,-11.5,0.0]},"CatTail3":{"rot":[6.0,-25.2,0.0]}},{"UpperBody":{"rot":[-1.7,0.0,2.3]},"Head":{"rot":[-3.5,0.0,3.9]},"LeftArm":{"rot":[-50.7,8.0,-18.0]},"LeftForeArm":{"rot":[-80.5,16.0,12.0]},"RightArm":{"rot":[-50.7,-8.0,18.0]},"RightForeArm":{"rot":[-55.5,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,21.8]},"Right_ear":{"rot":[12.0,0.0,-21.8]},"CatTail1":{"rot":[4.0,17.5,0.0]},"CatTail2":{"rot":[5.0,23.1,0.0]},"CatTail3":{"rot":[6.0,21.4,0.0]}},{"UpperBody":{"rot":[-3.1,0.0,2.9]},"Head":{"rot":[-6.3,0.0,4.9]},"LeftArm":{"rot":[-57.6,8.0,-18.0]},"LeftForeArm":{"rot":[-83.6,16.0,12.0]},"RightArm":{"rot":[-57.6,-8.0,18.0]},"RightForeArm":{"rot":[-52.4,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,13.4]},"Right_ear":{"rot":[12.0,0.0,-13.4]},"CatTail1":{"rot":[4.0,-7.8,0.0]},"CatTail2":{"rot":[5.0,1.2,0.0]},"CatTail3":{"rot":[6.0,15.7,0.0]}},{"UpperBody":{"rot":[-3.9,0.0,1.3]},"Head":{"rot":[-7.8,0.0,2.2]},"LeftArm":{"rot":[-61.5,8.0,-18.0]},"LeftForeArm":{"rot":[-74.9,16.0,12.0]},"RightArm":{"rot":[-61.5,-8.0,18.0]},"RightForeArm":{"rot":[-61.1,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,11.3]},"Right_ear":{"rot":[12.0,0.0,-11.3]},"CatTail1":{"rot":[4.0,-14.1,0.0]},"CatTail2":{"rot":[5.0,-23.6,0.0]},"CatTail3":{"rot":[6.0,-28.4,0.0]}},{"UpperBody":{"rot":[-3.9,0.0,-1.3]},"Head":{"rot":[-7.8,0.0,-2.2]},"LeftArm":{"rot":[-61.5,8.0,-18.0]},"LeftForeArm":{"rot":[-61.1,16.0,12.0]},"RightArm":{"rot":[-61.5,-8.0,18.0]},"RightForeArm":{"rot":[-74.9,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,20.7]},"Right_ear":{"rot":[12.0,0.0,-20.7]},"CatTail1":{"rot":[4.0,14.1,0.0]},"CatTail2":{"rot":[5.0,9.3,0.0]},"CatTail3":{"rot":[6.0,-3.1,0.0]}},{"UpperBody":{"rot":[-3.1,0.0,-2.9]},"Head":{"rot":[-6.3,0.0,-4.9]},"LeftArm":{"rot":[-57.6,8.0,-18.0]},"LeftForeArm":{"rot":[-52.4,16.0,12.0]},"RightArm":{"rot":[-57.6,-8.0,18.0]},"RightForeArm":{"rot":[-83.6,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,18.6]},"Right_ear":{"rot":[12.0,0.0,-18.6]},"CatTail1":{"rot":[4.0,7.8,0.0]},"CatTail2":{"rot":[5.0,19.5,0.0]},"CatTail3":{"rot":[6.0,29.8,0.0]}},{"UpperBody":{"rot":[-1.7,0.0,-2.3]},"Head":{"rot":[-3.5,0.0,-3.9]},"LeftArm":{"rot":[-50.7,8.0,-18.0]},"LeftForeArm":{"rot":[-55.5,16.0,12.0]},"RightArm":{"rot":[-50.7,-8.0,18.0]},"RightForeArm":{"rot":[-80.5,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,10.2]},"Right_ear":{"rot":[12.0,0.0,-10.2]},"CatTail1":{"rot":[4.0,-17.5,0.0]},"CatTail2":{"rot":[5.0,-18.0,0.0]},"CatTail3":{"rot":[6.0,-10.2,0.0]}},{"UpperBody":{"rot":[-0.0,0.0,-0.0]},"Head":{"rot":[-0.0,0.0,-0.0]},"LeftArm":{"rot":[-42.0,8.0,-18.0]},"LeftForeArm":{"rot":[-68.0,16.0,12.0]},"RightArm":{"rot":[-42.0,-8.0,18.0]},"RightForeArm":{"rot":[-68.0,-16.0,-12.0]},"LeftEyelid":{"scale":[1.0,1.15,1.0]},"RightEyelid":{"scale":[1.0,1.15,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,10.0]},"RightEyebrow":{"rot":[0.0,0.0,-10.0]},"Left_ear":{"rot":[12.0,0.0,16.0]},"Right_ear":{"rot":[12.0,0.0,-16.0]},"CatTail1":{"rot":[4.0,-0.0,0.0]},"CatTail2":{"rot":[5.0,-11.5,0.0]},"CatTail3":{"rot":[6.0,-25.2,0.0]}}]},"sing":{"source":"original_concept:sing_enhanced","duration":3000,"mouth":"xiao","frames":[{"UpperBody":{"rot":[-2.0,0.0,0.0]},"Head":{"rot":[-4.0,0.0,0.0]},"LeftArm":{"rot":[-26.0,6.0,-12.0]},"LeftForeArm":{"rot":[-72.0,22.0,8.0]},"RightArm":{"rot":[-26.0,-6.0,12.0]},"RightForeArm":{"rot":[-72.0,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,4.7]},"Right_ear":{"rot":[8.0,0.0,-4.7]},"CatTail1":{"rot":[3.0,0.0,0.0]},"CatTail2":{"rot":[4.0,-9.6,0.0]},"CatTail3":{"rot":[5.0,-21.9,0.0]}},{"UpperBody":{"rot":[-2.0,3.9,3.5]},"Head":{"rot":[-4.0,7.8,7.0]},"LeftArm":{"rot":[-32.3,6.0,-12.0]},"LeftForeArm":{"rot":[-81.4,22.0,8.0]},"RightArm":{"rot":[-19.7,-6.0,12.0]},"RightForeArm":{"rot":[-62.6,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,11.6]},"Right_ear":{"rot":[8.0,0.0,-11.6]},"CatTail1":{"rot":[3.0,10.9,0.0]},"CatTail2":{"rot":[4.0,7.7,0.0]},"CatTail3":{"rot":[5.0,-2.7,0.0]}},{"UpperBody":{"rot":[-2.0,4.9,4.4]},"Head":{"rot":[-4.0,9.7,8.8]},"LeftArm":{"rot":[-33.8,6.0,-12.0]},"LeftForeArm":{"rot":[-83.7,22.0,8.0]},"RightArm":{"rot":[-18.2,-6.0,12.0]},"RightForeArm":{"rot":[-60.3,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,9.7]},"Right_ear":{"rot":[8.0,0.0,-9.7]},"CatTail1":{"rot":[3.0,13.6,0.0]},"CatTail2":{"rot":[4.0,19.2,0.0]},"CatTail3":{"rot":[5.0,18.6,0.0]}},{"UpperBody":{"rot":[-2.0,2.2,2.0]},"Head":{"rot":[-4.0,4.3,3.9]},"LeftArm":{"rot":[-29.5,6.0,-12.0]},"LeftForeArm":{"rot":[-77.2,22.0,8.0]},"RightArm":{"rot":[-22.5,-6.0,12.0]},"RightForeArm":{"rot":[-66.8,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,0.6]},"Right_ear":{"rot":[8.0,0.0,-0.6]},"CatTail1":{"rot":[3.0,6.1,0.0]},"CatTail2":{"rot":[4.0,16.3,0.0]},"CatTail3":{"rot":[5.0,25.8,0.0]}},{"UpperBody":{"rot":[-2.0,-2.2,-2.0]},"Head":{"rot":[-4.0,-4.3,-3.9]},"LeftArm":{"rot":[-22.5,6.0,-12.0]},"LeftForeArm":{"rot":[-66.8,22.0,8.0]},"RightArm":{"rot":[-29.5,-6.0,12.0]},"RightForeArm":{"rot":[-77.2,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,-9.0]},"Right_ear":{"rot":[8.0,0.0,9.0]},"CatTail1":{"rot":[3.0,-6.1,0.0]},"CatTail2":{"rot":[4.0,1.0,0.0]},"CatTail3":{"rot":[5.0,13.6,0.0]}},{"UpperBody":{"rot":[-2.0,-4.9,-4.4]},"Head":{"rot":[-4.0,-9.7,-8.8]},"LeftArm":{"rot":[-18.2,6.0,-12.0]},"LeftForeArm":{"rot":[-60.3,22.0,8.0]},"RightArm":{"rot":[-33.8,-6.0,12.0]},"RightForeArm":{"rot":[-83.7,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,-11.8]},"Right_ear":{"rot":[8.0,0.0,11.8]},"CatTail1":{"rot":[3.0,-13.6,0.0]},"CatTail2":{"rot":[4.0,-15.0,0.0]},"CatTail3":{"rot":[5.0,-8.8,0.0]}},{"UpperBody":{"rot":[-2.0,-3.9,-3.5]},"Head":{"rot":[-4.0,-7.8,-7.0]},"LeftArm":{"rot":[-19.7,6.0,-12.0]},"LeftForeArm":{"rot":[-62.6,22.0,8.0]},"RightArm":{"rot":[-32.3,-6.0,12.0]},"RightForeArm":{"rot":[-81.4,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,-5.7]},"Right_ear":{"rot":[8.0,0.0,5.7]},"CatTail1":{"rot":[3.0,-10.9,0.0]},"CatTail2":{"rot":[4.0,-19.7,0.0]},"CatTail3":{"rot":[5.0,-24.6,0.0]}},{"UpperBody":{"rot":[-2.0,-0.0,-0.0]},"Head":{"rot":[-4.0,-0.0,-0.0]},"LeftArm":{"rot":[-26.0,6.0,-12.0]},"LeftForeArm":{"rot":[-72.0,22.0,8.0]},"RightArm":{"rot":[-26.0,-6.0,12.0]},"RightForeArm":{"rot":[-72.0,-22.0,-8.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,6.0]},"RightEyebrow":{"rot":[0.0,0.0,-6.0]},"Left_ear":{"rot":[8.0,0.0,4.7]},"Right_ear":{"rot":[8.0,0.0,-4.7]},"CatTail1":{"rot":[3.0,-0.0,0.0]},"CatTail2":{"rot":[4.0,-9.6,0.0]},"CatTail3":{"rot":[5.0,-21.9,0.0]}}]},"sleepy":{"source":"foxdream:nap_adult_standing_nod","duration":3400,"mouth":"weixiao","frames":[{"UpperBody":{"rot":[4.0,0.0,0.0]},"Head":{"rot":[4.1,0.0,0.0]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.28,1.0]},"RightEyelid":{"scale":[1.0,0.28,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,0.0,0.0]},"CatTail2":{"rot":[-4.0,-2.9,0.0]}},{"UpperBody":{"rot":[5.7,0.0,1.6]},"Head":{"rot":[16.1,0.0,2.2]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,3.9,0.0]},"CatTail2":{"rot":[-4.0,2.3,0.0]}},{"UpperBody":{"rot":[7.1,0.0,1.9]},"Head":{"rot":[25.0,0.0,3.9]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.12,1.0]},"RightEyelid":{"scale":[1.0,0.12,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,4.9,0.0]},"CatTail2":{"rot":[-4.0,5.8,0.0]}},{"UpperBody":{"rot":[7.9,0.0,0.9]},"Head":{"rot":[24.1,0.0,4.9]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.12,1.0]},"RightEyelid":{"scale":[1.0,0.12,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,2.2,0.0]},"CatTail2":{"rot":[-4.0,4.9,0.0]}},{"UpperBody":{"rot":[7.9,0.0,-0.9]},"Head":{"rot":[14.1,0.0,4.9]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.12,1.0]},"RightEyelid":{"scale":[1.0,0.12,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,-2.2,0.0]},"CatTail2":{"rot":[-4.0,0.3,0.0]}},{"UpperBody":{"rot":[7.1,0.0,-1.9]},"Head":{"rot":[2.5,0.0,3.9]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.12,1.0]},"RightEyelid":{"scale":[1.0,0.12,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,-4.9,0.0]},"CatTail2":{"rot":[-4.0,-4.5,0.0]}},{"UpperBody":{"rot":[5.7,0.0,-1.6]},"Head":{"rot":[-2.0,0.0,2.2]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.22,1.0]},"RightEyelid":{"scale":[1.0,0.22,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,-3.9,0.0]},"CatTail2":{"rot":[-4.0,-5.9,0.0]}},{"UpperBody":{"rot":[4.0,0.0,-0.0]},"Head":{"rot":[4.1,0.0,0.0]},"LeftArm":{"rot":[-12.0,0.0,-4.0]},"LeftForeArm":{"rot":[-28.0,14.0,6.0]},"RightArm":{"rot":[-12.0,0.0,4.0]},"RightForeArm":{"rot":[-28.0,-14.0,-6.0]},"LeftEyelid":{"scale":[1.0,0.28,1.0]},"RightEyelid":{"scale":[1.0,0.28,1.0]},"LeftEyebrow":{"rot":[0.0,0.0,-8.0]},"RightEyebrow":{"rot":[0.0,0.0,8.0]},"Left_ear":{"rot":[-18.0,0.0,-22.0]},"Right_ear":{"rot":[-18.0,0.0,22.0]},"CatTail1":{"rot":[-4.0,-0.0,0.0]},"CatTail2":{"rot":[-4.0,-2.9,0.0]}}]}}'''
)


def _cpm_read_varint(buf: bytes, pos: int):
    val = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    return val, pos


def _cpm_write_varint(val: int) -> bytes:
    out = bytearray()
    val = int(val)
    while True:
        b = val & 0x7F
        val >>= 7
        if val:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _cpm_write_signed_varint(val: int) -> bytes:
    out = bytearray()
    val = int(val)
    neg = val < 0
    mag = -val if neg else val
    b0 = (mag & 0x3F) | (0x40 if neg else 0)
    mag >>= 6
    if mag:
        out.append(b0 | 0x80)
        while mag:
            b = mag & 0x7F
            mag >>= 7
            out.append(b | (0x80 if mag else 0))
    else:
        out.append(b0)
    return bytes(out)


def _cpm_block(btype: int, payload: bytes) -> bytes:
    return bytes([btype]) + _cpm_write_varint(len(payload)) + payload


def encode_cpm_animation_block(config: dict, anims: dict) -> bytes:
    """将 config + anims 编码为 CPM 原生二进制 Block 23 (ANIMATION_NEW)，与 CPM 客户端完全兼容。"""
    # CPM 导出顺序：自定义节点按 DFS 前序编号 10, 11, 12...
    sid_to_b21 = {
        -1: 0,  # vanilla head
        -2: 1,  # vanilla body
        -3: 2,  # vanilla left_arm
        -4: 3,  # vanilla right_arm (drives Minecraft's held food item renderer!)
        -5: 4,  # vanilla left_leg
        -6: 5,  # vanilla right_leg
    }
    sid_default_show = {k: False for k in sid_to_b21}
    counter = [10]

    def walk(node, is_root=False):
        if not is_root:
            sid = node.get("storeID")
            if sid is not None:
                sid_to_b21[sid] = counter[0]
                sid_default_show[sid] = not bool(node.get("hidden", False))
            counter[0] += 1
        for ch in node.get("children", []):
            walk(ch, False)

    for el in config.get("elements", []):
        walk(el, True)

    out = bytearray()
    # Sub-block 10 (0x0a): modelId
    mid = config.get("modelId", "geminicat_foxdream_catgirl_3d").encode("utf-8")
    out += _cpm_block(10, b"\x00\x00" + _cpm_write_varint(len(mid)) + mid)

    # 整理动画列表：先手势 (g_*.json)，再站立待机 (v_standing_idle.json)
    anim_entries = []
    gestures = []
    gid = 1
    for fname, adef in anims.items():
        if fname.startswith("g_"):
            anim_entries.append(("gesture", gid, fname, adef))
            gestures.append((adef["name"], gid))
            gid += 1
        else:
            anim_entries.append(("pose", 0, fname, adef))

    # 1) 声明每个动画槽位 (type 2 + type 4/3)
    for kind, g_id, _fn, adef in anim_entries:
        out += _cpm_block(2, b"")
        if kind == "gesture":
            # SerializedTrigger.initNamed: [AnimationType.GESTURE(0x02), flags(LOOPING=0x02), unsigned_byte(g_id)]
            flags = 0x02 if adef.get("loop", False) else 0x00
            out += _cpm_block(4, bytes([0x02, flags, g_id & 0xFF]))
        else:
            out += _cpm_block(3, b"\x01\x00")

    # 2) 写入每个动画的头、组件列表、显隐位掩码、浮点关键帧通道
    for anim_idx, (_kind, _g_id, _fn, adef) in enumerate(anim_entries):
        duration = int(adef.get("duration", 2400))
        priority = int(adef.get("priority", 1))
        out += _cpm_block(1, _cpm_write_varint(anim_idx) + bytes([priority & 0xFF]) + _cpm_write_varint(duration))

        frames = adef.get("frames", [])
        nframes = len(frames)
        # 收集本动画所有涉及且有实际变化（show/rot/scale）的 storeID
        ordered_sids = []
        seen_sids = set()
        for fr in frames:
            for c in fr.get("components", []):
                sid = c.get("storeID")
                if sid in sid_to_b21 and sid not in seen_sids:
                    seen_sids.add(sid)
                    ordered_sids.append(sid)

        # 按 storeID 建立每帧查找表
        frame_maps = []
        for fr in frames:
            frame_maps.append({c["storeID"]: c for c in fr.get("components", []) if "storeID" in c})

        # 过滤掉完全无变化的组件（如默认 hidden 且所有帧 show=False、rot=0、scale=1 的嘴型）
        # 原版根骨骼 (sid < 0, tid 0..5) 绝不输出显隐通道，避免动画播放时把隐藏的 Steve 方块手臂重新显示出来！
        active_sids = []
        for sid in ordered_sids:
            def_show = sid_default_show[sid]
            has_show_change = (sid >= 0) and any(
                bool(fm.get(sid, {}).get("show", def_show)) != def_show for fm in frame_maps
            )
            has_rot = any(
                abs(fm.get(sid, {}).get("rotation", {}).get(ax, 0.0)) > 1e-4
                for fm in frame_maps for ax in ("x", "y", "z")
            )
            has_scale = any(
                abs(fm.get(sid, {}).get("scale", {}).get(ax, 1.0) - 1.0) > 1e-4
                for fm in frame_maps for ax in ("x", "y", "z")
            )
            if has_show_change or has_rot or has_scale:
                active_sids.append((sid, has_show_change, has_rot, has_scale))

        # Sub-block 9: component exported IDs
        b9 = bytearray(_cpm_write_varint(len(active_sids)) + b"\x0c\x01")
        for sid, _, _, _ in active_sids:
            b9 += _cpm_write_varint(sid_to_b21[sid])
        out += _cpm_block(9, bytes(b9))

        # Sub-block 8: show bitmasks (仅对显隐发生变化的组件输出)
        bool_chans = []
        nbytes_mask = (nframes + 7) // 8
        for comp_idx, (sid, has_show_change, _, _) in enumerate(active_sids):
            if not has_show_change:
                continue
            def_show = sid_default_show[sid]
            mask = 0
            for fi, fm in enumerate(frame_maps):
                if bool(fm.get(sid, {}).get("show", def_show)):
                    mask |= (1 << fi)
            mask_bytes = bytes((mask >> (8 * bi)) & 0xFF for bi in range(nbytes_mask))
            bool_chans.append((comp_idx * 13 + 12, mask_bytes))
        if bool_chans:
            b8 = bytearray(_cpm_write_varint(nframes) + _cpm_write_varint(len(bool_chans)))
            for code, mbytes in bool_chans:
                b8 += _cpm_write_varint(code) + mbytes
            out += _cpm_block(8, bytes(b8))

        # Sub-block 7: float channels (rot: fields 3,4,5 in rad*682; scale: fields 9,10,11 in val*682)
        float_chans = []
        for comp_idx, (sid, _, has_rot, has_scale) in enumerate(active_sids):
            if has_rot:
                for ax_i, ax in enumerate(("x", "y", "z")):
                    vals = [int(math.radians(float(fm.get(sid, {}).get("rotation", {}).get(ax, 0.0))) * 682.0) for fm in frame_maps]
                    float_chans.append((comp_idx * 13 + 3 + ax_i, vals))
            if has_scale:
                for ax_i, ax in enumerate(("x", "y", "z")):
                    vals = [int(float(fm.get(sid, {}).get("scale", {}).get(ax, 1.0)) * 682.0) for fm in frame_maps]
                    float_chans.append((comp_idx * 13 + 9 + ax_i, vals))

        interp_byte = 0 if adef.get("interpolator") == "poly_loop" else 1
        b7 = bytearray([interp_byte]) + _cpm_write_varint(nframes) + _cpm_write_varint(len(float_chans))
        for code, vals in float_chans:
            b7 += _cpm_write_varint(code)
            for v in vals:
                b7 += _cpm_write_signed_varint(v)
        out += _cpm_block(7, bytes(b7))

    # 3) 注册手势名称与 ID (type 11)
    for gname, g_id in gestures:
        nb = gname.encode("utf-8")
        out += _cpm_block(11, b"\x01" + _cpm_write_varint(len(nb)) + nb + b"\x02" + _cpm_write_varint(g_id) + b"\x4b")

    # 4) 结束标记 (type 0, len 0)
    out += b"\x00\x00"
    return bytes(out)


def update_cpm_b64_animations(b64_path: Path, config: dict, anims: dict) -> bool:
    """保留现有 .b64 中的几何/贴图/发光块，原位替换为最新动画块 (Block 23) 并重算 4 字节 CPM ChecksumOutputStream 校验尾。"""
    if not b64_path.is_file():
        return False
    raw = base64.b64decode(b64_path.read_text(encoding="utf-8").strip())
    if not raw or raw[0] != 0x53:
        raise ValueError(f"{b64_path} does not start with CPM magic 0x53")

    pos = 1
    blocks = []
    while pos < len(raw) - 4:
        bt = raw[pos]
        pos += 1
        ln, pos = _cpm_read_varint(raw, pos)
        payload = raw[pos:pos + ln]
        pos += ln
        if bt == 0 and ln == 0:
            break
        blocks.append((bt, payload))

    new_b23 = encode_cpm_animation_block(config, anims)
    replaced = False
    out = bytearray([0x53])
    for bt, payload in blocks:
        if bt == 23:
            out += _cpm_block(23, new_b23)
            replaced = True
        else:
            out += _cpm_block(bt, payload)
    if not replaced:
        out += _cpm_block(23, new_b23)
    out += b"\x00\x00"

    csum = sum(out[1:]) & 0xFFFF
    out += struct.pack(">HH", csum, csum)
    b64_path.write_text(base64.b64encode(bytes(out)).decode("ascii") + "\n", encoding="utf-8")
    return True


# =============================================================================
# 3. 逐像素 UV 光栅化四视角高清影棚渲染器（与 Blockbench/游戏内 100% 一致！）
# =============================================================================
def rot_bedrock(rot_deg):
    if not rot_deg:
        return np.eye(3)
    rx, ry, rz = [math.radians(a) for a in rot_deg]
    cx, sx = math.cos(-rx), math.sin(-rx)
    cy, sy = math.cos(ry),  math.sin(ry)
    cz, sz = math.cos(-rz), math.sin(-rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rz @ Ry @ Rx


def render_uv_view(geo: dict, tex_arr: np.ndarray, W: int, H: int, yaw_deg: float, pitch_deg: float, scale: float, center_y=21.5):
    TH, TW = tex_arr.shape[:2]
    g = geo["minecraft:geometry"][0]
    bones = {b["name"]: b for b in g["bones"]}

    bone_xform = {}
    def get_xform(name):
        if name in bone_xform:
            return bone_xform[name]
        b = bones[name]
        piv = np.array(b.get("pivot", [0, 0, 0]), dtype=float)
        R_loc = rot_bedrock(b.get("rotation"))
        parent = b.get("parent")
        if parent and parent in bones:
            Rp, Op = get_xform(parent)
            Rw = Rp @ R_loc
            tw = Rp @ (piv - R_loc @ piv) + Op
        else:
            Rw = R_loc
            tw = piv - R_loc @ piv
        bone_xform[name] = (Rw, tw)
        return bone_xform[name]

    color_buf = np.zeros((H, W, 4), dtype=np.float32)
    z_buf = np.full((H, W), 1e9, dtype=np.float32)

    cy, sy = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
    cp, sp = math.cos(math.radians(pitch_deg)), math.sin(math.radians(pitch_deg))
    R_cam = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]]) @ np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    light = np.array([-0.26, 0.48, -0.84]); light /= np.linalg.norm(light)
    center = np.array([0.0, center_y, 0.0])

    def draw_tri(p0, p1, p2, uv0, uv1, uv2, shade):
        x0, y0, z0 = p0; x1, y1, z1 = p1; x2, y2, z2 = p2
        minx = max(0, int(math.floor(min(x0, x1, x2))))
        maxx = min(W - 1, int(math.ceil(max(x0, x1, x2))))
        miny = max(0, int(math.floor(min(y0, y1, y2))))
        maxy = min(H - 1, int(math.ceil(max(y0, y1, y2))))
        if minx > maxx or miny > maxy: return
        denom = (y1 - y2)*(x0 - x2) + (x2 - x1)*(y0 - y2)
        if abs(denom) < 1e-6: return

        xs = np.arange(minx, maxx + 1, dtype=np.float32) + 0.5
        ys = np.arange(miny, maxy + 1, dtype=np.float32) + 0.5
        gx, gy = np.meshgrid(xs, ys)
        w0 = ((y1 - y2)*(gx - x2) + (x2 - x1)*(gy - y2)) / denom
        w1 = ((y2 - y0)*(gx - x2) + (x0 - x2)*(gy - y2)) / denom
        w2 = 1.0 - w0 - w1
        mask = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not np.any(mask): return

        z = w0*z0 + w1*z1 + w2*z2
        sub_z = z_buf[miny:maxy+1, minx:maxx+1]
        zmask = mask & (z < sub_z)
        if not np.any(zmask): return

        u = np.clip((w0*uv0[0] + w1*uv1[0] + w2*uv2[0]).astype(np.int32), 0, TW - 1)
        v = np.clip((w0*uv0[1] + w1*uv1[1] + w2*uv2[1]).astype(np.int32), 0, TH - 1)
        sampled = tex_arr[v, u]
        amask = zmask & (sampled[:, :, 3] > 20.0)
        if not np.any(amask): return

        sub_z[amask] = z[amask]
        sub_c = color_buf[miny:maxy+1, minx:maxx+1]
        sub_c[amask, :3] = np.clip(sampled[:, :, :3][amask] * shade, 0, 255)
        sub_c[amask, 3] = 255.0

    for name, b in bones.items():
        if is_excluded(name, bones) or name in ALT_MOUTH_BONES:
            continue
        Rw, tw = get_xform(name)
        is_glow = (name == "StarHairpin")
        for c in b.get("cubes", []):
            uv = c.get("uv")
            if not isinstance(uv, list):
                continue
            o = np.array(c["origin"], dtype=float)
            s = np.array(c["size"], dtype=float)
            inf = float(c.get("inflate", 0.0))
            o2 = o - inf; s2 = s + 2 * inf
            c_piv = np.array(c.get("pivot", b.get("pivot", [0, 0, 0])), dtype=float)
            c_rot = rot_bedrock(c.get("rotation"))

            x0, y0, z0 = o2; dx, dy, dz = s2
            pts = np.array([
                [x0,    y0+dy, z0   ], [x0+dx, y0+dy, z0   ], [x0+dx, y0,    z0   ], [x0,    y0,    z0   ],
                [x0,    y0+dy, z0+dz], [x0+dx, y0+dy, z0+dz], [x0+dx, y0,    z0+dz], [x0,    y0,    z0+dz],
            ], dtype=float)
            pts = ((pts - c_piv) @ c_rot.T) + c_piv
            pts = (pts @ Rw.T) + tw
            pts_cam = (pts - center) @ R_cam.T
            scr = np.column_stack([W/2.0 + pts_cam[:, 0]*scale, H/2.0 - pts_cam[:, 1]*scale, pts_cam[:, 2]])

            u, v = float(uv[0]), float(uv[1])
            uw = max(1, int(math.floor(s[0])))
            uh = max(1, int(math.floor(s[1])))
            ud = max(1, int(math.floor(s[2])))
            uw, uh, ud = c.get("uv_size", (uw, uh, ud))
            mirror = bool(c.get("mirror", False))

            def uv_rect(ux, uy, fw, fh, flip_x=False):
                if flip_x:
                    return [(ux+fw, uy), (ux, uy), (ux, uy+fh), (ux+fw, uy+fh)]
                return [(ux, uy), (ux+fw, uy), (ux+fw, uy+fh), (ux, uy+fh)]

            faces = [
                ((0,1,2,3), uv_rect(u+ud, v+ud, uw, uh, mirror)),
                ((5,4,7,6), uv_rect(u+ud+uw+ud, v+ud, uw, uh, mirror)),
                ((4,5,1,0), uv_rect(u+ud, v, uw, ud, mirror)),
                ((3,2,6,7), uv_rect(u+ud+uw, v, uw, ud, mirror)),
                ((4,0,3,7), uv_rect(u+(ud+uw if mirror else 0), v+ud, ud, uh, mirror)),
                ((1,5,6,2), uv_rect(u+(0 if mirror else ud+uw), v+ud, ud, uh, mirror)),
            ]
            for idxs, uvs in faces:
                p = pts_cam[list(idxs)]
                n = np.cross(p[2]-p[0], p[1]-p[0])
                nl = np.linalg.norm(n)
                if nl < 1e-6: continue
                n /= nl
                # CPM studio views use outward normals and a softer fill.
                if c.get("glow", is_glow):
                    shade = 1.12
                elif "uv_size" in c:
                    shade = 0.765 + 0.105 * max(0.0, float(np.dot(-n, light)))
                else:
                    shade = 0.78 + 0.25 * max(0.0, float(np.dot(n, light)))
                sp0, sp1, sp2, sp3 = scr[idxs[0]], scr[idxs[1]], scr[idxs[2]], scr[idxs[3]]
                draw_tri(sp0, sp1, sp2, uvs[0], uvs[1], uvs[2], shade)
                draw_tri(sp0, sp2, sp3, uvs[0], uvs[2], uvs[3], shade)

    return Image.fromarray(color_buf.astype(np.uint8), "RGBA")



def refine_geo_forearm_sleeves(geo: dict) -> dict:
    """在 Bedrock geo 副本上同步收窄袖口，让逐像素 UV 渲染图真实反映收窄后的精致微喇袖口。"""
    g = copy.deepcopy(geo)
    bones = {b["name"]: b for b in g["minecraft:geometry"][0]["bones"]}
    for side in ("left", "right"):
        bname = "LeftForeArm" if side == "left" else "RightForeArm"
        if bname not in bones:
            continue
        sgn = 1.0 if side == "left" else -1.0
        cubes = bones[bname].get("cubes", [])
        if len(cubes) < 13:
            continue
        keep = []
        drop_idx = {3, 6, 9, 10, 11}
        for i, c in enumerate(cubes):
            if i in drop_idx:
                continue
            c = copy.deepcopy(c)
            if i == 8:
                c["rotation"] = [0.0, 0.0, 9.0 * sgn]
                c["size"] = [1.32, 4.72, 3.6]
                c["origin"] = [1.45 if side == "left" else -2.77, 17.85, -1.775]
            elif i == 12:
                c["rotation"] = [0.0, 0.0, -2.5 * sgn]
                c["size"] = [3.78, 1.75, 3.94]
                c["origin"] = [1.62 if side == "left" else -5.40, 17.32, -1.94]
            elif i in (1, 4):
                c["rotation"] = [0.0, 0.0, -3.0 * sgn]
            elif i in (2, 5):
                c["rotation"] = [0.0, 0.0, 1.5 * sgn]
            keep.append(c)
        bones[bname]["cubes"] = keep
    return g

def render_studio_preview(geo: dict, tex_img: Image.Image):
    geo = refine_geo_forearm_sleeves(geo)
    W, H = 1360, 680
    img = Image.new("RGBA", (W, H), (18, 20, 34, 255))
    draw = ImageDraw.Draw(img)

    draw.rectangle([0, 0, W, 56], fill=(28, 30, 54, 255))
    draw.text((24, 18), "GeminiCat 3D Catgirl CPM Model (Based on FoxDream Open-Source Topology | bilibili BV1ax1XzNEHV)", fill=(242, 244, 255, 255))

    draw.rounded_rectangle([20, 74, W - 20, H - 22], radius=16, fill=(24, 26, 44, 255), outline=(52, 56, 92, 255), width=2)
    for gx in range(44, W - 36, 38):
        draw.line([(gx, 108), (gx, H - 58)], fill=(32, 35, 58, 255), width=1)
    for gy in range(108, H - 58, 38):
        draw.line([(44, gy), (W - 36, gy)], fill=(32, 35, 58, 255), width=1)

    tex_arr = np.array(tex_img, dtype=np.float32)
    views = [
        ("Front (Heterochromia + Star Hairpin)", 0,    4, 10.6, 185),
        ("3/4 Front",                          -22,    6, 10.6, 510),
        ("Side (Slim 5-Seg Cat Tail)",         -84,    4, 10.4, 835),
        ("3/4 Back (Gradient Hair + Tail)",   -152,    6, 10.6, 1155),
    ]
    for label, yaw, pitch, sc, cx in views:
        draw.ellipse([cx - 58, 578, cx + 58, 598], fill=(13, 15, 26, 255))
        v_img = render_uv_view(geo, tex_arr, 340, 520, yaw, pitch, sc, center_y=21.5)
        img.alpha_composite(v_img, (cx - 170, 96))
        draw.text((cx - len(label) * 3, 616), label, fill=(204, 210, 246, 255))

    img.save(PREVIEW_OUT)


def refresh_packaged_cpm_animations(project_path: Path, b64_path: Path) -> bool:
    """离线读取已打包的 .cpmproject 内 config.json，重建全部动画并原位更新 .cpmproject 与 .b64（不依赖外部原模素材）。"""
    if not project_path.is_file() or not b64_path.is_file():
        return False
    with zipfile.ZipFile(project_path, "r") as zf:
        config = json.loads(zf.read("config.json").decode("utf-8"))
        skin_png = zf.read("skin.png")
    anims = build_cpm_animations_from_config(config)
    with zipfile.ZipFile(project_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("config.json", json.dumps(config, ensure_ascii=False, indent=2))
        zf.writestr("skin.png", skin_png)
        for fname, adef in anims.items():
            zf.writestr(f"animations/{fname}", json.dumps(adef, ensure_ascii=False, indent=2))
    return update_cpm_b64_animations(b64_path, config, anims)


def main():
    import sys
    if "--refresh-animations" in sys.argv[1:]:
        pairs = [
            (PROJECT_OUT, B64_OUT),
            (CPM_DIR / "gemini_cat_starry_dress.cpmproject", CPM_DIR / "gemini_cat_starry_dress.b64"),
            (CPM_DIR / "gemini_cat_winter_cloak.cpmproject", CPM_DIR / "gemini_cat_winter_cloak.b64"),
        ]
        for proj, b64 in pairs:
            ok = refresh_packaged_cpm_animations(proj, b64)
            print(f"Refreshed animations: {proj.name} + {b64.name} -> {ok}")
        return

    CPM_DIR.mkdir(parents=True, exist_ok=True)
    geo, tex_img = build_recolored_texture_and_geo()
    tex_img.save(TEXTURE_OUT)
    config, anims, n_nodes = build_cpm_project_from_geo(geo)
    with zipfile.ZipFile(PROJECT_OUT, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("config.json", json.dumps(config, ensure_ascii=False, indent=2))
        zf.write(TEXTURE_OUT, "skin.png")
        for fname, adef in anims.items():
            zf.writestr(f"animations/{fname}", json.dumps(adef, ensure_ascii=False, indent=2))
    b64_updated = update_cpm_b64_animations(B64_OUT, config, anims)
    render_studio_preview(geo, tex_img)
    print(f"Generated pro-grade GeminiCat CPM model ({n_nodes} CPM nodes, {len(anims)} animations, b64_updated={b64_updated}):")
    print(f"  - {TEXTURE_OUT}")
    print(f"  - {PROJECT_OUT}")
    if b64_updated:
        print(f"  - {B64_OUT}")
    print(f"  - {PREVIEW_OUT}")


if __name__ == "__main__":
    main()
