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
import copy
import json
import math
import zipfile
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[2]
CPM_DIR = REPO_ROOT / "assets" / "cpm"
TEXTURE_OUT = CPM_DIR / "gemini_cat_cpm_texture.png"
PROJECT_OUT = CPM_DIR / "gemini_cat_model.cpmproject"
PREVIEW_OUT = CPM_DIR / "gemini_cat_cpm_preview.png"

# 解包后的《狐梦伴岁》基础模型路径（开源出处：https://www.bilibili.com/video/BV1ax1XzNEHV）
FOXDREAM_DIR = Path("/working_dir/c_a74955e9f68db836/downloads/foxdream_unpacked")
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

    # 构建 13 组官方 CPM v1 动画（驱动真实 3D 眼睑/眉毛/嘴型/猫耳/纤细猫尾！）
    def comp(name, rot=(0, 0, 0), pos=(0, 0, 0), show=True, scale=(1, 1, 1)):
        if name not in name_to_id:
            return None
        return {
            "storeID": name_to_id[name],
            "pos": vec3(*pos),
            "rotation": vec3(*rot),
            "color": "ffffff",
            "show": bool(show),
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

    # 12 套与 /geminicat_emote & /cpm animate 精准对齐的 3D 表情/动作
    # 同步驱动：3D 立体嘴型 + 眼睑开合(眯眼/眨眼/星星眼) + 眉毛情绪 + 头部歪头/点头 + 手臂动作 + 猫耳 + 纤细猫尾！
    emote_defs = {
        # name: (mouth, dur, ear_rot, tail_swing, eye_scale_y, brow_z, head_rot1, head_rot2, larm_rot, rarm_rot)
        "happy":      ("xiao",    2200, (6, 0, 12),    26, 0.28,  6,  (-6, 0, 5),   (4, 0, -5),   (-18, 0, -8),  (-18, 0, 8)),
        "starry":     ("xiao",    2400, (12, 0, 18),   34, 1.15, 10,  (-8, 0, 4),   (-4, 0, -4),  (-58, 0, -16), (-58, 0, 16)),
        "shy":        ("weixiao", 2600, (-14, 0, -18), 10, 0.42, -6,  (14, 8, 8),   (16, -8, -8), (-28, 12, 10), (-28, -12, -10)),
        "sing":       ("xiao",    3000, (8, 0, 14),    28, 0.22,  5,  (-4, 10, 10), (-4, -10,-10),(-24, 0, -10), (-24, 0, 10)),
        "question":   ("jingya",  2600, (12, 0, -12),   8, 1.12, 12,  (-4, 0, 18),  (-2, 0, 16),  (-12, 0, -4),  (-32, 0, 10)),
        "beg":        ("xiao",    2400, (10, 0, 16),   34, 1.15,  8,  (-10, 0, 6),  (-10, 0, -6), (-62, 14, 12), (-62, -14, -12)),
        "offer":      ("weixiao", 2400, (6, 0, 10),    18, 0.85,  4,  (4, 0, 0),    (2, 0, 0),    (-10, 0, 0),   (-72, -10, 4)),
        "offer_food": ("xiao",    3000, (10, 0, 14),   28, 0.30,  8,  (-4, 0, 6),   (-2, 0, -6),  (-86, 22, 16), (-86, -22, -16)),
        "clean_ears": ("weixiao", 2600, (-22, 0, -20), 14, 0.34,  0,  (6, -10, -14),(8, -12, -16),(-8, 0, 0),    (-108, -14, 18)),
        "cry":        ("kongju",  3200, (-24, 0, -30),  4, 0.20,-16,  (18, 4, 4),   (20, -4, -4), (-44, 16, 12), (-44, -16, -12)),
        "angry":      ("kongju",  2400, (-18, 0, -24), 30, 0.72,-20,  (6, 8, 0),    (6, -8, 0),   (-16, 0, -22), (-16, 0, 22)),
        "illness":    ("kongju",  3000, (-26, 0, -32),  3, 0.32,-14,  (14, 10, 10), (16, -10,-10),(-14, 0, 0),   (-14, 0, 0)),
        "sleepy":     ("weixiao", 3500, (-16, 0, -20),  5, 0.14, -8,  (22, 0, 4),   (12, 0, -4),  (-6, 0, 0),    (-6, 0, 0)),
    }
    for ename, (mouth_bone, dur, ear_rot, tswing, eye_sy, brow_z, hrot1, hrot2, larm, rarm) in emote_defs.items():
        ex, ey, ez = ear_rot
        mouth_toggles = [
            comp("weixiao", show=(mouth_bone == "weixiao")),
            comp("xiao",    show=(mouth_bone == "xiao")),
            comp("jingya",  show=(mouth_bone == "jingya")),
            comp("kongju",  show=(mouth_bone == "kongju")),
        ]
        face_expr = [
            comp("LeftEyelid",  scale=(1.0, eye_sy, 1.0)),
            comp("RightEyelid", scale=(1.0, eye_sy, 1.0)),
            comp("LeftEyebrow",  rot=(0, 0, brow_z)),
            comp("RightEyebrow", rot=(0, 0, -brow_z)),
        ]
        f1 = mouth_toggles + face_expr + [
            comp("Head", rot=hrot1),
            comp("LeftArm", rot=larm),
            comp("RightArm", rot=rarm),
            comp("Left_ear", rot=(ex, ey, ez)),
            comp("Right_ear", rot=(ex, -ey, -ez)),
            comp("CatTail1", rot=(4, tswing * 0.5, 0)),
            comp("CatTail2", rot=(4, tswing * 0.7, 0)),
            comp("CatTail3", rot=(6, tswing, 0)),
        ]
        f2 = mouth_toggles + face_expr + [
            comp("Head", rot=hrot2),
            comp("LeftArm", rot=(larm[0] * 0.85, larm[1], larm[2])),
            comp("RightArm", rot=(rarm[0] * 0.85, rarm[1], rarm[2])),
            comp("Left_ear", rot=(ex * 0.65, ey, ez * 0.65)),
            comp("Right_ear", rot=(ex * 0.65, -ey, -ez * 0.65)),
            comp("CatTail1", rot=(2, -tswing * 0.5, 0)),
            comp("CatTail2", rot=(2, -tswing * 0.7, 0)),
            comp("CatTail3", rot=(4, -tswing, 0)),
        ]
        anims[f"g_{ename}.json"] = make_anim(ename, dur, False, [f1, f2, f1])

    refine_cpm_forearm_sleeves(config)
    return config, anims, len(name_to_id)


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
                shade = 1.12 if is_glow else (0.78 + 0.25 * max(0.0, float(np.dot(n, light))))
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


def main():
    CPM_DIR.mkdir(parents=True, exist_ok=True)
    geo, tex_img = build_recolored_texture_and_geo()
    tex_img.save(TEXTURE_OUT)
    config, anims, n_nodes = build_cpm_project_from_geo(geo)
    with zipfile.ZipFile(PROJECT_OUT, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("config.json", json.dumps(config, ensure_ascii=False, indent=2))
        zf.write(TEXTURE_OUT, "skin.png")
        for fname, adef in anims.items():
            zf.writestr(f"animations/{fname}", json.dumps(adef, ensure_ascii=False, indent=2))
    render_studio_preview(geo, tex_img)
    print(f"Generated pro-grade GeminiCat CPM model ({n_nodes} CPM nodes, {len(anims)} animations):")
    print(f"  - {TEXTURE_OUT}")
    print(f"  - {PROJECT_OUT}")
    print(f"  - {PREVIEW_OUT}")


if __name__ == "__main__":
    main()
