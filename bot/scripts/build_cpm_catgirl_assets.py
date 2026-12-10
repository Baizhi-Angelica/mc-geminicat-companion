#!/usr/bin/env python3
"""
生成 GeminiCat 精致纤细版全立体二次元猫娘 CPM 模型资产（官方 CPM v1 完整兼容规范）：
- 体型比例与多层发丝/表情美学参考开源资源包《狐梦伴岁》（车万女仆）：
  https://www.bilibili.com/video/BV1ax1XzNEHV
- 产出文件：
  1. assets/cpm/gemini_cat_cpm_texture.png (256x256：16x16 高清像素异色瞳面部 + 8 套 16x16 高清表情层)
  2. assets/cpm/gemini_cat_model.cpmproject (官方 CPM v1 规范 ZIP：隐藏原版粗壮四肢躯干，
     以纤细二次元比例重塑立体猫耳、5缕轻薄刘海、呆毛、3段尖梢鬓发、7束柔顺渐变波浪长后发、
     双丸子头+发光四芒星发饰、收腰星空上衣、流线型A字百褶裙、微喇魔法袖、贴合白色堆堆袜、
     幻彩厚底短靴、纤细5节S型渐变猫尾，含待机呼吸摆尾动画与12组情绪表情动作)
  3. assets/cpm/gemini_cat_cpm_preview.png (基于真实 3D 骨骼树的深色影棚多角度光影渲染预览图 + 8套16x16高清表情)

用法:
  python3 bot/scripts/build_cpm_catgirl_assets.py
"""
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

# 开源灵感参考出处（车万女仆《狐梦伴岁》）
CREDIT_SOURCE_URL = "https://www.bilibili.com/video/BV1ax1XzNEHV"

# =============================================================================
# 1. 精致柔和二次元调色板（取自紫发异色瞳猫娘原案）
# =============================================================================
PAL = {
    "hair_top":  "7E96F7",   # 顶发柔蓝紫
    "hair_hi":   "AABCFD",   # 发丝高光蓝紫
    "hair_mid":  "9F8CF8",   # 中段薰衣草紫
    "hair_low":  "CB8EF9",   # 下段浅紫粉
    "hair_tip":  "F2AEFF",   # 发梢梦幻樱花粉紫
    "hair_dark": "5867BD",   # 发底暗影
    "ear_out":   "8096F5",   # 猫耳外侧蓝紫
    "ear_tip":   "4B468C",   # 猫耳尖深紫（精致显轮廓）
    "ear_in":    "FBCBE3",   # 猫耳暖粉内耳
    "ear_fluff": "FFF5FA",   # 耳内柔白绒毛
    "star_gold": "F8DC82",   # 四芒星淡金边
    "star_core": "C9B5FF",   # 四芒星紫晶核
    "star_cyan": "9BE6FF",   # 四芒星冰蓝高光
    "navy":      "272654",   # 星空深靛蓝服饰
    "navy_hi":   "3A3976",   # 靛蓝亮部
    "purple":    "9668F2",   # 紫色束腰丝带
    "purple_hi": "BA96FF",   # 丝带亮部
    "white":     "FAF9FF",   # 纯白裙摆/堆堆袜/荷叶袖口
    "white_sh":  "E5E2F5",   # 白色百褶阴影
    "skin":      "FFE6DA",   # 清透白皙肤色
    "skin_sh":   "F4CBB9",   # 颈部柔和阴影
    "sole":      "9EE0FF",   # 幻彩厚底鞋底
    "sole_hi":   "E8B6FF",   # 幻彩紫粉鞋边
    "tail_1":    "7D96F3",   # 猫尾第1节 蓝紫
    "tail_2":    "988DF6",   # 猫尾第2节 紫蓝
    "tail_3":    "B98CF8",   # 猫尾第3节 薰衣草粉
    "tail_4":    "DB96FB",   # 猫尾第4节 梦幻浅粉
    "tail_5":    "F6B8FF",   # 猫尾尖 樱花粉紫
}


def hex_rgba(h: str, a: int = 255):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def vec3(x=0.0, y=0.0, z=0.0):
    return {"x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(z), 4)}


# =============================================================================
# 2. 生成 256x256 高清像素贴图（16x16 精致二次元异色瞳面部 + 8 套 16x16 高清表情）
# =============================================================================
def build_cpm_texture() -> Image.Image:
    """
    256x256 高清 CPM 贴图：
    - (0, 0) ~ (63, 63): 16x16 头部标准盒 UV（CPM textureSize=2 对应 8x8 头部的 2 倍像素密度！）
      其中正面脸位于 (16, 16) ~ (31, 31)（完整 16x16 高清动漫脸！）
    - (0, 80) ~ (159, 95): 8 套 16x16 透明高清面部表情叠加层（每套占 20px 宽，y=80..95）
    """
    canvas = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    px = canvas.load()

    def fill(x0, y0, w, h, col):
        for y in range(y0, y0 + h):
            for x in range(x0, x0 + w):
                if 0 <= x < 256 and 0 <= y < 256:
                    px[x, y] = col

    skin = hex_rgba("#FFE6DA")
    skin_hi = hex_rgba("#FFF0E8")
    skin_sh = hex_rgba("#F4CCBA")
    hair_top = hex_rgba("#7E96F7")
    hair_mid = hex_rgba("#9F8CF8")
    brow_col = hex_rgba("#5A4A88")
    lash_col = hex_rgba("#38265C")
    white = hex_rgba("#FFFFFF")

    # 异色瞳调色（右眼玫瑰粉渐变，左眼琥珀金渐变）
    pink_dark = hex_rgba("#B51B67")
    pink_mid  = hex_rgba("#EC4899")
    pink_hi   = hex_rgba("#FFA4D4")
    gold_dark = hex_rgba("#C46D0E")
    gold_mid  = hex_rgba("#F5B731")
    gold_hi   = hex_rgba("#FFF29C")

    blush_1 = hex_rgba("#FF9BB8", 130)
    blush_2 = hex_rgba("#FF7BA4", 190)
    blush_deep = hex_rgba("#FF5E92", 225)
    mouth_line = hex_rgba("#D66284")
    mouth_in = hex_rgba("#FF9EB8")
    tear_1 = hex_rgba("#8BE8FF")
    tear_2 = hex_rgba("#D6F8FF")
    angry_red = hex_rgba("#FF4D6D")

    # 填充头部六面基础色（textureSize=2 时：顶/底/左/前/右/后为 16x16 块）
    fill(0, 0, 64, 32, hair_top)       # 默认头发色包裹头顶/侧面/后脑
    fill(16, 16, 16, 16, skin)         # 正面脸部底色 (16..31, 16..31)
    fill(32, 0, 16, 16, skin_sh)       # 下巴底面肤色

    def set_face(x, y, col):
        px[16 + x, 16 + y] = col

    # 额头轻盈刘海投影与发际线 (y=0..4)
    for x in range(16):
        set_face(x, 0, hair_top)
        set_face(x, 1, hair_top)
        set_face(x, 2, hair_mid if x in (1, 2, 6, 7, 8, 9, 13, 14) else skin_sh)
    for x in (0, 1, 7, 8, 14, 15):
        set_face(x, 3, hair_mid)
    for x in range(2, 14):
        if px[16 + x, 16 + 3] == skin:
            set_face(x, 3, skin_sh)

    # 精致眉毛 (y=5)
    for x in (2, 3, 4):
        set_face(x, 5, brow_col)
    for x in (11, 12, 13):
        set_face(x, 5, brow_col)

    # 右眼 (x=2..5, y=7..10)：大而清澈的玫瑰粉异色瞳 + 弧形睫毛 + 双白色高光
    for x in (1, 2, 3, 4, 5):
        set_face(x, 7, lash_col)
    set_face(2, 8, white);     set_face(3, 8, pink_dark); set_face(4, 8, pink_dark); set_face(5, 8, white)
    set_face(2, 9, pink_mid);  set_face(3, 9, pink_mid);  set_face(4, 9, pink_dark); set_face(5, 9, pink_mid)
    set_face(2, 10, pink_hi);  set_face(3, 10, pink_hi);  set_face(4, 10, pink_mid); set_face(5, 10, white)
    set_face(2, 8, white)  # 主高光

    # 左眼 (x=10..13, y=7..10)：暖琥珀金异色瞳 + 弧形睫毛 + 双白色高光
    for x in (10, 11, 12, 13, 14):
        set_face(x, 7, lash_col)
    set_face(10, 8, white);    set_face(11, 8, gold_dark); set_face(12, 8, gold_dark); set_face(13, 8, white)
    set_face(10, 9, gold_mid); set_face(11, 9, gold_dark); set_face(12, 9, gold_mid);  set_face(13, 9, gold_mid)
    set_face(10, 10, white);   set_face(11, 10, gold_mid); set_face(12, 10, gold_hi);  set_face(13, 10, gold_hi)

    # 眼下淡淡柔粉腮红 (y=11..12)
    for x in (1, 2, 3, 12, 13, 14):
        set_face(x, 11, hex_rgba("#FFD0DE"))
    set_face(2, 12, hex_rgba("#FFD9E4"))
    set_face(13, 12, hex_rgba("#FFD9E4"))

    # 鼻尖微高光 & 可爱小猫微笑嘴 (y=13..14)
    set_face(7, 11, skin_hi); set_face(8, 11, skin_hi)
    set_face(6, 13, mouth_line); set_face(7, 14, mouth_line); set_face(8, 14, mouth_line); set_face(9, 13, mouth_line)

    # ---------- 8 套 16x16 高清透明表情叠加层（y=80..95，每套步进 20px） ----------
    def draw_expr(slot_idx: int, fn):
        ox = slot_idx * 20
        oy = 80
        def p(x, y, col):
            px[ox + x, oy + y] = col
        def clear_eyes():
            for yy in range(6, 11):
                for xx in range(1, 6):
                    p(xx, yy, skin)
                for xx in range(10, 15):
                    p(xx, yy, skin)
        def clear_mouth():
            for yy in range(12, 16):
                for xx in range(5, 11):
                    p(xx, yy, skin)
        fn(p, clear_eyes, clear_mouth)

    # 0: happy (温柔弯弯笑眼 ^ ^ + 开心张嘴 + 腮红)
    def e_happy(p, ce, cm):
        ce(); cm()
        # 弯弯笑眼弧线
        for x, y in [(1, 9), (2, 8), (3, 8), (4, 8), (5, 9), (10, 9), (11, 8), (12, 8), (13, 8), (14, 9)]:
            p(x, y, lash_col)
        for x in (1, 2, 3, 12, 13, 14):
            p(x, 11, blush_2)
        for x in (6, 7, 8, 9):
            p(x, 13, mouth_line)
        p(7, 14, mouth_in); p(8, 14, mouth_in)

    # 1: shy (大片羞涩红晕 + 微微抿嘴)
    def e_shy(p, ce, cm):
        cm()
        for x in range(1, 6):
            p(x, 11, blush_deep); p(x, 12, blush_1)
        for x in range(10, 15):
            p(x, 11, blush_deep); p(x, 12, blush_1)
        p(7, 13, mouth_line); p(8, 13, mouth_line)

    # 2: starry (闪亮星星眼 + 惊喜大笑)
    def e_starry(p, ce, cm):
        cm()
        star_y = hex_rgba("#FFF799")
        # 右眼中央四芒星
        for x, y in [(3, 8), (2, 9), (3, 9), (4, 9), (3, 10)]:
            p(x, y, star_y)
        p(3, 9, white)
        # 左眼中央四芒星
        for x, y in [(12, 8), (11, 9), (12, 9), (13, 9), (12, 10)]:
            p(x, y, star_y)
        p(12, 9, white)
        for x in (1, 2, 3, 12, 13, 14):
            p(x, 11, blush_2)
        for x in (6, 7, 8, 9):
            p(x, 12, mouth_line)
        for x in (6, 7, 8, 9):
            p(x, 13, mouth_in)
        p(7, 14, mouth_in); p(8, 14, mouth_in)

    # 3: question (呆萌睁大异色瞳 + 小 O 嘴)
    def e_question(p, ce, cm):
        cm()
        p(3, 8, white); p(12, 8, white)
        p(7, 13, mouth_line); p(8, 13, mouth_line)
        p(7, 14, mouth_in);   p(8, 14, mouth_line)

    # 4: sing (开心眯眼哼歌，大圆笑口)
    def e_sing(p, ce, cm):
        ce(); cm()
        for x, y in [(1, 8), (2, 9), (3, 9), (4, 8), (11, 8), (12, 9), (13, 9), (14, 8)]:
            p(x, y, lash_col)
        for x in (1, 2, 13, 14):
            p(x, 11, blush_2)
        for x in (6, 7, 8, 9):
            p(x, 12, mouth_line); p(x, 13, mouth_in)
        p(7, 14, mouth_in); p(8, 14, mouth_in)

    # 5: cry (委屈八字眉 + 亮晶晶泪滴)
    def e_cry(p, ce, cm):
        cm()
        for x, y in [(1, 6), (2, 5), (3, 5), (12, 5), (13, 5), (14, 6)]:
            p(x, y, brow_col)
        for y in (10, 11, 12):
            p(2, y, tear_1); p(3, y, tear_2 if y == 10 else tear_1)
            p(13, y, tear_1); p(12, y, tear_2 if y == 10 else tear_1)
        p(6, 14, lash_col); p(7, 13, lash_col); p(8, 13, lash_col); p(9, 14, lash_col)

    # 6: angry (气鼓鼓倒八字眉 + 鼓腮小嘴)
    def e_angry(p, ce, cm):
        cm()
        for x, y in [(2, 5), (3, 6), (4, 6), (5, 7), (10, 7), (11, 6), (12, 6), (13, 5)]:
            p(x, y, lash_col)
        for x in (1, 2, 13, 14):
            p(x, 11, blush_deep)
        p(6, 13, angry_red); p(7, 13, angry_red); p(8, 13, angry_red); p(9, 13, angry_red)

    # 7: sleepy (安详闭眼 + 软萌小嘴)
    def e_sleepy(p, ce, cm):
        ce(); cm()
        for x in (1, 2, 3, 4, 5, 10, 11, 12, 13, 14):
            p(x, 9, lash_col)
        p(7, 13, mouth_line); p(8, 13, mouth_line)

    for idx, fn in enumerate([e_happy, e_shy, e_starry, e_question, e_sing, e_cry, e_angry, e_sleepy]):
        draw_expr(idx, fn)

    return canvas


# =============================================================================
# 3. CPM 官方 v1 骨骼构建器
# =============================================================================
class CpmBuilder:
    def __init__(self):
        self._next_id = 1001
        self.ids = {}

    def alloc_id(self, name: str) -> int:
        sid = self._next_id
        self._next_id += 1
        self.ids[name] = sid
        return sid

    def cube(
        self,
        name: str,
        size,
        offset=(0, 0, 0),
        pos=(0, 0, 0),
        rot=(0, 0, 0),
        color="ffffff",
        texture=False,
        u=0,
        v=0,
        texture_size=1,
        glow=False,
        hidden=False,
        single_tex=False,
        mc_scale=0.0,
        children=None,
    ):
        sid = self.alloc_id(name)
        node = {
            "name": name,
            "show": True,
            "texture": texture,
            "textureSize": texture_size,
            "offset": vec3(*offset),
            "pos": vec3(*pos),
            "rotation": vec3(*rot),
            "size": vec3(*size),
            "rscale": vec3(1, 1, 1),
            "scale": vec3(1, 1, 1),
            "u": u,
            "v": v,
            "color": color.lstrip("#").lower(),
            "mirror": False,
            "mcScale": float(mc_scale),
            "glow": bool(glow),
            "recolor": False,
            "hidden": bool(hidden),
            "singleTex": bool(single_tex),
            "extrude": False,
            "locked": False,
            "nameColor": 0,
            "storeID": sid,
        }
        if children:
            node["children"] = children
        return node

    def root(self, part_id: str, children, show=False):
        return {
            "id": part_id,
            "show": show,
            "showInEditor": True,
            "locked": False,
            "pos": vec3(0, 0, 0),
            "rotation": vec3(0, 0, 0),
            "dup": False,
            "disableVanillaAnim": False,
            "name": "",
            "nameColor": 0,
            "children": children,
        }


def build_delicate_catgirl_config():
    """
    参考《狐梦伴岁》精致二次元人体比例重塑的全立体猫娘 CPM v1 模型：
    - 隐藏全部粗壮原版方块身体/四肢/头（root show=False），改用纤细优雅二次元比例：
      * 精致头身比：7.2x7.0x7.0 头部（16x16 高清动漫脸）+ 1.8x1.4x1.8 纤细脖颈
      * 收腰上身：5.0x4.3x2.8 星空上衣 + 4.2x2.0x2.4 纤细小蛮腰 + 紫色束腰蝴蝶结
      * 流线 A 字裙：两层贴合式白色百褶短裙 + 轻薄 0.32px 靛蓝金边星纹外裙片 + 纤细燕尾飘带
      * 轻盈双臂：1.75px 纤细手臂 + 温柔微喇 2.45px 魔法荷叶袖口 + 精致小手
      * 修长双腿：2.15px 纤细大腿（右腿细腿环）+ 贴合白色堆堆袜 + 精致幻彩厚底短靴
      * 轻薄发丝与猫耳：0.38~0.6px 轻薄刘海、3段尖梢鬓发、7束柔顺渐变波浪长后发、尖翘深紫耳尖猫耳、纤细5节猫尾
    """
    b = CpmBuilder()

    # ---------- 精致发光四芒星饰品（轻薄 0.28px） ----------
    def make_star(name: str, pos, scale=1.0, rot=(0, 0, 0)):
        return b.cube(
            name,
            size=(1.7 * scale, 0.38 * scale, 0.28 * scale),
            offset=(-0.85 * scale, -0.19 * scale, -0.14 * scale),
            pos=pos,
            rot=rot,
            color=PAL["star_gold"],
            glow=True,
            children=[
                b.cube(f"{name}_v", size=(0.38 * scale, 1.7 * scale, 0.28 * scale),
                       offset=(-0.19 * scale, -0.85 * scale, -0.14 * scale), color=PAL["star_gold"], glow=True),
                b.cube(f"{name}_c", size=(0.82 * scale, 0.82 * scale, 0.34 * scale),
                       offset=(-0.41 * scale, -0.41 * scale, -0.17 * scale), rot=(0, 0, 45), color=PAL["star_core"], glow=True),
                b.cube(f"{name}_h", size=(0.42 * scale, 0.42 * scale, 0.38 * scale),
                       offset=(-0.21 * scale, -0.21 * scale, -0.19 * scale), color=PAL["star_cyan"], glow=True),
            ],
        )

    # ---------- 精致尖翘多层猫耳（轻薄 0.65px，深紫耳尖 + 暖粉内耳 + 白绒毛） ----------
    def make_ear(side: str):
        s = 1 if side == "Left" else -1
        return b.cube(
            f"{side}_ear",
            size=(2.1, 1.35, 0.68),
            offset=(-1.05, -1.25, -0.34),
            pos=(s * 2.45, -7.25, -0.2),
            rot=(6.0, -s * 14.0, s * 22.0),
            color=PAL["ear_out"],
            children=[
                b.cube(
                    f"{side}_ear_mid",
                    size=(1.55, 1.2, 0.58),
                    offset=(-0.775, -1.15, -0.29),
                    pos=(0.0, -1.2, 0.02),
                    rot=(4.0, 0.0, -s * 3.0),
                    color=PAL["ear_out"],
                    children=[
                        b.cube(
                            f"{side}_ear_upper",
                            size=(1.05, 0.95, 0.48),
                            offset=(-0.525, -0.9, -0.24),
                            pos=(0.0, -1.1, 0.02),
                            rot=(4.0, 0.0, -s * 3.0),
                            color=PAL["ear_tip"],
                            children=[
                                b.cube(
                                    f"{side}_ear_tip",
                                    size=(0.55, 0.72, 0.38),
                                    offset=(-0.275, -0.68, -0.19),
                                    pos=(0.0, -0.85, 0.02),
                                    color=PAL["ear_tip"],
                                ),
                            ],
                        ),
                    ],
                ),
                # 暖粉内耳与白绒毛（微微内凹感）
                b.cube(f"{side}_ear_in1", size=(1.35, 1.4, 0.22), offset=(-0.675, -1.45, -0.44), color=PAL["ear_in"]),
                b.cube(f"{side}_ear_in2", size=(0.82, 0.95, 0.2), offset=(-0.41, -2.25, -0.38), color=PAL["ear_in"]),
                b.cube(f"{side}_ear_fluff", size=(0.95, 0.42, 0.32), offset=(-0.475, -0.42, -0.48), color=PAL["ear_fluff"]),
            ],
        )

    # ---------- 7 束柔顺轻薄波浪长后发（0.58px 轻薄发片，蓝紫 -> 薰衣草 -> 粉紫尖梢） ----------
    def make_hair_strand(name: str, x_pos: float, width: float, flare_z: float, length_scale: float = 1.0):
        return b.cube(
            f"{name}_1",
            size=(width, 4.4 * length_scale, 0.62),
            offset=(-width / 2, 0.0, -0.2),
            pos=(x_pos, -6.9, 3.65),
            rot=(5.0, 0.0, flare_z),
            color=PAL["hair_top"],
            children=[
                b.cube(
                    f"{name}_2",
                    size=(width * 0.98, 4.5 * length_scale, 0.56),
                    offset=(-width * 0.98 / 2, 0.0, -0.2),
                    pos=(0.0, 4.25 * length_scale, 0.0),
                    rot=(4.0, 0.0, flare_z * 0.6),
                    color=PAL["hair_mid"],
                    children=[
                        b.cube(
                            f"{name}_3",
                            size=(width * 0.9, 4.2 * length_scale, 0.50),
                            offset=(-width * 0.9 / 2, 0.0, -0.18),
                            pos=(0.0, 4.35 * length_scale, 0.0),
                            rot=(3.0, 0.0, flare_z * 0.5),
                            color=PAL["hair_low"],
                            children=[
                                b.cube(
                                    f"{name}_4",
                                    size=(width * 0.65, 2.8 * length_scale, 0.44),
                                    offset=(-width * 0.65 / 2, 0.0, -0.16),
                                    pos=(0.0, 4.0 * length_scale, 0.0),
                                    rot=(-12.0, 0.0, flare_z * 0.5),
                                    color=PAL["hair_tip"],
                                ),
                            ],
                        ),
                    ],
                ),
            ],
        )

    # ---------- 头部（7.2 x 7.0 x 7.0 精致动漫头 + 16x16 高清脸 + 纤细发丝） ----------
    head_children = [
        # 精致头模（textureSize=2 -> 16x16 高清像素脸！）
        b.cube(
            "Head_base",
            size=(7.2, 7.0, 7.0),
            offset=(-3.6, -7.2, -3.5),
            texture=True,
            u=0,
            v=0,
            texture_size=2,
            color="ffffff",
        ),
        # 柔和发冠与侧面/后脑贴合发壳（仅比头部大 0.25px，绝不臃肿！）
        b.cube("Hair_crown",    size=(7.6, 0.95, 7.5), offset=(-3.8, -7.65, -3.75), color=PAL["hair_top"]),
        b.cube("Hair_crown_hi", size=(5.6, 0.35, 1.5), offset=(-2.8, -7.8,  -2.0),  color=PAL["hair_hi"]),
        b.cube("Hair_side_L",   size=(0.45, 6.6, 6.85), offset=(3.45, -7.1,  -3.15), color=PAL["hair_top"]),
        b.cube("Hair_side_R",   size=(0.45, 6.6, 6.85), offset=(-3.9, -7.1,  -3.15), color=PAL["hair_top"]),
        b.cube("Hair_back_cap", size=(7.5, 6.8, 0.55), offset=(-3.75, -7.1,  3.25), color=PAL["hair_top"]),

        # 灵动细呆毛 Ahoge
        b.cube(
            "Ahoge_base",
            size=(0.45, 1.55, 0.42),
            offset=(-0.225, -1.5, -0.21),
            pos=(0.15, -7.55, -0.5),
            rot=(-14.0, 0.0, 14.0),
            color=PAL["hair_hi"],
            children=[
                b.cube("Ahoge_tip", size=(0.32, 1.15, 0.32), offset=(-0.16, -1.1, -0.16),
                       pos=(0.0, -1.4, 0.0), rot=(-22.0, 0.0, 24.0), color=PAL["hair_mid"]),
            ],
        ),

        # 多层尖翘猫耳
        make_ear("Left"),
        make_ear("Right"),

        # 精致小巧双丸子头 + 发光四芒星发饰
        b.cube(
            "Left_bun",
            size=(1.55, 1.55, 1.25),
            offset=(-0.775, -0.775, -0.625),
            pos=(4.05, -5.4, 0.65),
            rot=(0, 0, -10),
            color=PAL["hair_top"],
            children=[
                b.cube("Left_bun_hi", size=(1.1, 1.1, 1.4), offset=(-0.55, -0.55, -0.7), color=PAL["hair_hi"]),
                make_star("Star_hairpin_L", pos=(0.2, -0.1, -0.82), scale=0.9, rot=(0, -20, 14)),
            ],
        ),
        b.cube(
            "Right_bun",
            size=(1.55, 1.55, 1.25),
            offset=(-0.775, -0.775, -0.625),
            pos=(-4.05, -5.4, 0.65),
            rot=(0, 0, 10),
            color=PAL["hair_top"],
            children=[
                b.cube("Right_bun_hi", size=(1.1, 1.1, 1.4), offset=(-0.55, -0.55, -0.7), color=PAL["hair_hi"]),
                make_star("Star_hairpin_R", pos=(-0.2, -0.05, -0.78), scale=0.55, rot=(0, 20, -14)),
            ],
        ),

        # 5 缕轻薄空气刘海（0.38px 极薄，微微内扣不挡大眼睛！）
        b.cube("Bang_C",  size=(1.15, 2.25, 0.38), offset=(-0.575, 0.0, -0.2), pos=(0.0,  -7.25, -3.65), rot=(-7,  0,   3), color=PAL["hair_hi"]),
        b.cube("Bang_L1", size=(1.25, 2.15, 0.38), offset=(-0.625, 0.0, -0.2), pos=(1.25, -7.25, -3.64), rot=(-6,  6,  -7), color=PAL["hair_top"]),
        b.cube("Bang_R1", size=(1.25, 2.15, 0.38), offset=(-0.625, 0.0, -0.2), pos=(-1.25,-7.25, -3.64), rot=(-6, -6,   7), color=PAL["hair_top"]),
        b.cube("Bang_L2", size=(1.15, 2.55, 0.38), offset=(-0.575, 0.0, -0.2), pos=(2.6,  -7.2,  -3.58), rot=(-4, 14, -10), color=PAL["hair_mid"]),
        b.cube("Bang_R2", size=(1.15, 2.55, 0.38), offset=(-0.575, 0.0, -0.2), pos=(-2.6, -7.2,  -3.58), rot=(-4,-14,  10), color=PAL["hair_mid"]),

        # 3 段修饰脸颊纤细鬓发（逐渐收尖到粉紫发梢）
        b.cube(
            "Sidelock_L1", size=(0.72, 4.4, 0.65), offset=(-0.36, 0.0, -0.325), pos=(3.65, -6.5, -2.55), rot=(-4, 0, -3), color=PAL["hair_top"],
            children=[
                b.cube("Sidelock_L2", size=(0.58, 3.2, 0.54), offset=(-0.29, 0.0, -0.27), pos=(0.0, 4.25, 0.0), rot=(-6, 0, 5), color=PAL["hair_mid"],
                       children=[
                           b.cube("Sidelock_L3", size=(0.42, 2.1, 0.42), offset=(-0.21, 0.0, -0.21), pos=(0.0, 3.05, 0.0), rot=(-8, 0, 6), color=PAL["hair_tip"]),
                       ]),
            ],
        ),
        b.cube(
            "Sidelock_R1", size=(0.72, 4.4, 0.65), offset=(-0.36, 0.0, -0.325), pos=(-3.65, -6.5, -2.55), rot=(-4, 0, 3), color=PAL["hair_top"],
            children=[
                b.cube("Sidelock_R2", size=(0.58, 3.2, 0.54), offset=(-0.29, 0.0, -0.27), pos=(0.0, 4.25, 0.0), rot=(-6, 0, -5), color=PAL["hair_mid"],
                       children=[
                           b.cube("Sidelock_R3", size=(0.42, 2.1, 0.42), offset=(-0.21, 0.0, -0.21), pos=(0.0, 3.05, 0.0), rot=(-8, 0, -6), color=PAL["hair_tip"]),
                       ]),
            ],
        ),

        # 7 束轻薄层次波浪长后发
        make_hair_strand("BackHair_C",   0.0,  1.95,  0.0, 1.04),
        make_hair_strand("BackHair_L1",  1.55, 1.65, -2.5, 1.01),
        make_hair_strand("BackHair_R1", -1.55, 1.65,  2.5, 1.01),
        make_hair_strand("BackHair_L2",  2.85, 1.45, -5.5, 0.94),
        make_hair_strand("BackHair_R2", -2.85, 1.45,  5.5, 0.94),
        make_hair_strand("BackHair_L3",  3.65, 1.15, -8.5, 0.84),
        make_hair_strand("BackHair_R3", -3.65, 1.15,  8.5, 0.84),

        # 8 套 16x16 高清透明面部表情叠加层（贴合在 Head_base 正面）
        *[
            b.cube(
                f"Expr_{ename}",
                size=(7.2, 7.0, 0.04),
                offset=(-3.6, -7.2, -3.56),
                texture=True,
                u=idx * 20,
                v=80,
                texture_size=2,
                single_tex=True,
                glow=(ename == "starry"),
                hidden=True,
            )
            for idx, ename in enumerate([
                "happy", "shy", "starry", "question",
                "sing", "cry", "angry", "sleepy",
            ])
        ],
    ]

    # ---------- 身体（纤细脖颈 + 收腰星空上衣 + 流线 A 字百褶裙 + 纤细 5 节猫尾） ----------
    body_children = [
        # 纤细脖颈（像狐梦伴岁一样立刻显出优雅二次元头身比！）
        b.cube("Neck", size=(1.8, 1.6, 1.8), offset=(-0.9, -0.4, -0.9), color=PAL["skin_sh"]),

        # 纤细收腰星空上衣（仅 5.0 宽、2.8 厚，告别 8.4x4.5 方块砖感！）
        b.cube("Upper_torso",  size=(5.0, 4.6, 2.75), offset=(-2.5, 1.0, -1.375), color=PAL["navy"]),
        b.cube("Shoulder_L",   size=(1.1, 1.1, 2.65), offset=(2.1,  1.1, -1.325), color=PAL["white"]),
        b.cube("Shoulder_R",   size=(1.1, 1.1, 2.65), offset=(-3.2, 1.1, -1.325), color=PAL["white"]),
        b.cube("Collar_white", size=(3.4, 1.1, 2.9),  offset=(-1.7, 0.95,-1.45),  color=PAL["white"]),
        b.cube("Collar_gold",  size=(3.6, 0.32,2.96), offset=(-1.8, 1.95,-1.48),  color=PAL["star_gold"]),
        # 精致胸口发光四芒星徽章
        make_star("Chest_star", pos=(0.0, 3.15, -1.52), scale=0.62),

        # 纤细小蛮腰（原案微微露腰设计 + 紫色星光束腰丝带）
        b.cube("Waist_midriff", size=(4.2, 2.2, 2.35), offset=(-2.1, 5.5, -1.175), color=PAL["skin"]),
        b.cube("Waist_sash",    size=(4.6, 1.35, 2.65), offset=(-2.3, 7.2, -1.325), color=PAL["purple"]),
        b.cube("Waist_gold",    size=(4.7, 0.3,  2.72), offset=(-2.35, 7.12, -1.36), color=PAL["star_gold"]),
        b.cube("Waist_bow_L",   size=(1.35, 0.85, 0.35), offset=(-0.675, -0.425, -0.175), pos=(0.85, 7.9, -1.48), rot=(0, -10, -14), color=PAL["purple_hi"]),
        b.cube("Waist_bow_R",   size=(1.35, 0.85, 0.35), offset=(-0.675, -0.425, -0.175), pos=(-0.85, 7.9, -1.48), rot=(0, 10, 14), color=PAL["purple_hi"]),
        b.cube("Waist_knot",    size=(0.65, 0.65, 0.42), offset=(-0.325, -0.325, -0.21), pos=(0.0, 7.9, -1.52), color=PAL["star_gold"]),

        # 贴合流线型 A 字两层白色百褶短裙（温柔自然垂坠，毫无臃肿外凸感！）
        b.cube("Skirt_tier1", size=(5.1, 2.3, 3.1), offset=(-2.55, 8.4, -1.55), color=PAL["white"]),
        b.cube("Skirt_tier2", size=(6.1, 2.5, 3.85), offset=(-3.05, 10.4, -1.925), color=PAL["white"]),
        b.cube("Skirt_hem",   size=(6.45, 0.55, 4.15), offset=(-3.225, 12.75, -2.075), color=PAL["white_sh"]),
        # 百褶竖向轻柔暗影装饰（增加精致层次感）
        b.cube("Skirt_pleat_L", size=(0.55, 2.75, 3.92), offset=(1.4,  10.42, -1.96), color=PAL["white_sh"]),
        b.cube("Skirt_pleat_R", size=(0.55, 2.75, 3.92), offset=(-1.95, 10.42, -1.96), color=PAL["white_sh"]),
        b.cube("Skirt_pleat_C", size=(0.55, 2.75, 3.92), offset=(-0.275,10.42, -1.96), color=PAL["white_sh"]),

        # 轻薄贴合靛蓝金边星纹外裙片（0.32px 轻薄垂坠，微倾 11° 绝不翘成纸板！）
        b.cube(
            "Skirt_flap_FL", size=(2.4, 4.1, 0.32), offset=(-1.2, 0.0, -0.16), pos=(1.45, 8.5, -1.78), rot=(-11, 8, -7), color=PAL["navy"],
            children=[
                b.cube("Skirt_flap_FL_g", size=(2.45, 0.32, 0.36), offset=(-1.225, 3.78, -0.18), color=PAL["star_gold"]),
                make_star("Skirt_star_L", pos=(0.65, 2.5, -0.22), scale=0.38),
            ],
        ),
        b.cube(
            "Skirt_flap_FR", size=(2.4, 4.1, 0.32), offset=(-1.2, 0.0, -0.16), pos=(-1.45, 8.5, -1.78), rot=(-11, -8, 7), color=PAL["navy"],
            children=[
                b.cube("Skirt_flap_FR_g", size=(2.45, 0.32, 0.36), offset=(-1.225, 3.78, -0.18), color=PAL["star_gold"]),
                make_star("Skirt_star_R", pos=(-0.65, 2.5, -0.22), scale=0.38),
            ],
        ),
        b.cube("Skirt_flap_B", size=(5.2, 3.8, 0.32), offset=(-2.6, 0.0, -0.16), pos=(0.0, 8.5, 1.78), rot=(12, 0, 0), color=PAL["navy"],
               children=[b.cube("Skirt_flap_B_g", size=(5.25, 0.32, 0.36), offset=(-2.625, 3.48, -0.18), color=PAL["star_gold"])]),

        # 轻盈双条燕尾星辰飘带（0.28px 轻薄飘逸 + 发光星辰挂坠）
        b.cube(
            "Ribbon_L1", size=(1.05, 5.2, 0.28), offset=(-0.525, 0.0, -0.14), pos=(2.45, 8.8, 1.75), rot=(16, -12, -11), color=PAL["navy_hi"],
            children=[
                b.cube("Ribbon_L2", size=(0.78, 4.0, 0.24), offset=(-0.39, 0.0, -0.12), pos=(0.0, 5.0, 0.0), rot=(10, 0, -7), color=PAL["purple"],
                       children=[make_star("Ribbon_star_L", pos=(0.0, 4.0, 0.0), scale=0.4)]),
            ],
        ),
        b.cube(
            "Ribbon_R1", size=(1.05, 5.2, 0.28), offset=(-0.525, 0.0, -0.14), pos=(-2.45, 8.8, 1.75), rot=(16, 12, 11), color=PAL["navy_hi"],
            children=[
                b.cube("Ribbon_R2", size=(0.78, 4.0, 0.24), offset=(-0.39, 0.0, -0.12), pos=(0.0, 5.0, 0.0), rot=(10, 0, 7), color=PAL["purple"],
                       children=[make_star("Ribbon_star_R", pos=(0.0, 4.0, 0.0), scale=0.4)]),
            ],
        ),

        # 纤细优雅 5 节渐变猫尾（1.15 -> 1.0 -> 0.86 -> 0.72 -> 0.56，柔顺猫尾 S 曲线）
        b.cube(
            "Tail1", size=(1.15, 1.15, 2.8), offset=(-0.575, -0.575, 0.0), pos=(0.0, 9.6, 1.75), rot=(-44.0, 0.0, 0.0), color=PAL["tail_1"],
            children=[
                b.cube("Tail2", size=(1.0, 1.0, 2.65), offset=(-0.5, -0.5, 0.0), pos=(0.0, 0.0, 2.6), rot=(-14.0, 10.0, 0.0), color=PAL["tail_2"],
                       children=[
                           b.cube("Tail3", size=(0.86, 0.86, 2.45), offset=(-0.43, -0.43, 0.0), pos=(0.0, 0.0, 2.45), rot=(22.0, 14.0, 0.0), color=PAL["tail_3"],
                                  children=[
                                      b.cube("Tail4", size=(0.72, 0.72, 2.2), offset=(-0.36, -0.36, 0.0), pos=(0.0, 0.0, 2.25), rot=(32.0, 10.0, 0.0), color=PAL["tail_4"],
                                             children=[
                                                 b.cube("Tail5", size=(0.56, 0.56, 1.85), offset=(-0.28, -0.28, 0.0), pos=(0.0, 0.0, 2.0), rot=(26.0, 6.0, 0.0), color=PAL["tail_5"]),
                                             ]),
                                  ]),
                       ]),
            ],
        ),
    ]

    # ---------- 纤细双臂 + 温柔微喇魔法袖（贴近窄肩，绝不粗壮！） ----------
    def make_arm(side: str):
        s = 1 if side == "Left" else -1
        # 原版 arm 枢轴在 x=±5.0；向内平移 ±1.45 贴合纤细肩膀（世界 x≈±3.55）
        shift_x = -s * 1.45
        return [
            b.cube(
                f"{side}_arm_root",
                size=(1.7, 2.6, 1.7),
                offset=(-0.85, -0.5, -0.85),
                pos=(shift_x, 0.0, 0.0),
                rot=(0.0, 0.0, -s * 7.0),
                color=PAL["skin"],
                children=[
                    # 上臂白色小袖圈
                    b.cube(f"{side}_arm_band", size=(1.9, 0.55, 1.9), offset=(-0.95, 0.6, -0.95), color=PAL["white"]),
                    # 纤细深靛蓝袖筒
                    b.cube(f"{side}_sleeve_mid", size=(1.95, 3.2, 2.05), offset=(-0.975, 1.9, -1.025), color=PAL["navy"]),
                    b.cube(f"{side}_sleeve_gold", size=(2.05, 0.35, 2.15), offset=(-1.025, 4.85, -1.075), color=PAL["star_gold"]),
                    # 温柔微喇白色荷叶袖口（仅 2.45 宽，轻盈精致！）
                    b.cube(f"{side}_sleeve_cuff", size=(2.45, 2.05, 2.55), offset=(-1.225, 5.15, -1.275), color=PAL["white"]),
                    b.cube(f"{side}_sleeve_trim", size=(2.52, 0.3, 2.62), offset=(-1.26, 6.95, -1.31), color=PAL["purple_hi"]),
                    # 精致纤细小手
                    b.cube(f"{side}_hand", size=(1.55, 2.1, 1.55), offset=(-0.775, 6.8, -0.775), color=PAL["skin"]),
                ],
            ),
        ]

    # ---------- 修长双腿 + 贴合白色堆堆袜 + 精致幻彩厚底短靴 ----------
    def make_leg(side: str):
        s = 1 if side == "Left" else -1
        # 原版 leg 枢轴在 x=±1.9；微调向内 0.45 贴合纤细骨盆（世界 x≈±1.45）
        shift_x = -s * 0.45
        leg_children = [
            # 贴合柔白堆堆袜（上微收、下微蓬，精致显腿细！）
            b.cube(f"{side}_sock_band", size=(2.48, 0.38, 2.48), offset=(-1.24, 5.1, -1.24), color=PAL["purple"]),
            b.cube(f"{side}_sock_top",  size=(2.42, 2.3,  2.42), offset=(-1.21, 5.45,-1.21), color=PAL["white"]),
            b.cube(f"{side}_sock_bot",  size=(2.62, 1.85, 2.62), offset=(-1.31, 7.5, -1.31), color=PAL["white_sh"]),
            make_star(f"{side}_leg_star", pos=(s * 1.35, 6.1, 0.0), scale=0.32, rot=(0, 90, 0)),
            # 精致深靛蓝短靴 + 轻薄幻彩厚底
            b.cube(f"{side}_boot_up",   size=(2.55, 1.85, 2.95), offset=(-1.275, 9.25, -1.65), color=PAL["navy"]),
            b.cube(f"{side}_boot_bow",  size=(1.1,  0.55, 0.35), offset=(-0.55,  9.55, -1.8),  color=PAL["purple_hi"]),
            b.cube(f"{side}_boot_rim",  size=(2.65, 0.28, 3.08), offset=(-1.325, 11.0, -1.72), color=PAL["sole_hi"]),
            b.cube(f"{side}_boot_sole", size=(2.62, 0.85, 3.05), offset=(-1.31,  11.2, -1.7),  color=PAL["sole"], glow=True),
        ]
        if side == "Right":
            leg_children.append(b.cube("Right_thigh_strap", size=(2.32, 0.42, 2.32), offset=(-1.16, 1.9, -1.16), color=PAL["navy"]))
            leg_children.append(b.cube("Right_thigh_gold",  size=(0.42, 0.42, 0.32), offset=(-0.21, 1.9, -1.28), color=PAL["star_gold"]))

        return [
            b.cube(
                f"{side}_thigh",
                size=(2.18, 5.5, 2.18),
                offset=(-1.09, 0.0, -1.09),
                pos=(shift_x, 0.0, 0.0),
                color=PAL["skin"],
                children=leg_children,
            )
        ]

    config = {
        "version": 1,
        "skinType": "slim",
        "skinSize": {"x": 256, "y": 256},
        "textures": {
            "skin": {
                "customGridSize": False,
                "anim": [],
            }
        },
        "modelId": "geminicat_delicate_catgirl_3d",
        "hideHeadIfSkull": True,
        "removeArmorOffset": True,
        "enableInvisGlow": False,
        "elements": [
            b.root("head", head_children, show=False),
            b.root("body", body_children, show=False),
            b.root("left_arm", make_arm("Left"), show=False),
            b.root("right_arm", make_arm("Right"), show=False),
            b.root("left_leg", make_leg("Left"), show=False),
            b.root("right_leg", make_leg("Right"), show=False),
        ],
    }
    return config, b.ids


# =============================================================================
# 4. 生成官方 CPM v1 动画（v_standing 待机呼吸摆尾 + 12 套 g_<emote> 表情动作）
# =============================================================================
def build_cpm_animations(ids: dict) -> dict:
    def comp(name, rot=(0, 0, 0), pos=(0, 0, 0), show=True, scale=(1, 1, 1)):
        return {
            "storeID": ids[name],
            "pos": vec3(*pos),
            "rotation": vec3(*rot),
            "color": "ffffff",
            "show": bool(show),
            "scale": vec3(*scale),
        }

    def make_anim(display_name: str, duration: int, loop: bool, frames_list: list, additive=True):
        return {
            "additive": additive,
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
            "frames": [{"components": f} for f in frames_list],
        }

    anims = {}

    anims["v_standing_idle.json"] = make_anim(
        "idle", 2800, True,
        [
            [
                comp("Tail1", rot=(0, 8, 0)),
                comp("Tail2", rot=(2, 10, 0)),
                comp("Tail3", rot=(4, 12, 0)),
                comp("Tail4", rot=(3, 8, 0)),
                comp("Left_ear", rot=(0, 0, 3)),
                comp("Right_ear", rot=(0, 0, -3)),
                comp("Ahoge_base", rot=(0, 0, 4)),
                comp("Ribbon_L1", rot=(3, 0, -2)),
                comp("Ribbon_R1", rot=(3, 0, 2)),
            ],
            [
                comp("Tail1", rot=(0, -8, 0)),
                comp("Tail2", rot=(-2, -10, 0)),
                comp("Tail3", rot=(-3, -12, 0)),
                comp("Tail4", rot=(-2, -8, 0)),
                comp("Left_ear", rot=(2, 0, -2)),
                comp("Right_ear", rot=(2, 0, 2)),
                comp("Ahoge_base", rot=(0, 0, -4)),
                comp("Ribbon_L1", rot=(-2, 0, 2)),
                comp("Ribbon_R1", rot=(-2, 0, -2)),
            ],
        ],
    )

    emote_specs = {
        "happy":      ("Expr_happy",    2000, (4, 0, 10),   24, 10),
        "starry":     ("Expr_starry",   2200, (10, 0, 16),  32, 14),
        "shy":        ("Expr_shy",      2400, (-12, 0, -16),10, -8),
        "sing":       ("Expr_sing",     3000, (8, 0, 12),   26, 12),
        "question":   ("Expr_question", 2600, (10, 0, -10),  8, 16),
        "beg":        ("Expr_happy",    2000, (8, 0, 14),   34, 14),
        "offer":      ("Expr_happy",    2000, (6, 0, 10),   18,  8),
        "clean_ears": ("Expr_happy",    2500, (-24, 0, -20),14, -10),
        "cry":        ("Expr_cry",      3200, (-22, 0, -28), 4, -12),
        "angry":      ("Expr_angry",    2200, (-16, 0, -22),28,  6),
        "illness":    ("Expr_sleepy",   3000, (-26, 0, -32), 3, -10),
        "sleepy":     ("Expr_sleepy",   3500, (-14, 0, -18), 5, -8),
    }

    for ename, (expr_name, dur, ear_rot, tail_swing, ahoge_rot) in emote_specs.items():
        ex, ey, ez = ear_rot
        f1 = [
            comp(expr_name, show=True),
            comp("Left_ear", rot=(ex, ey, ez)),
            comp("Right_ear", rot=(ex, -ey, -ez)),
            comp("Tail1", rot=(4, tail_swing * 0.5, 0)),
            comp("Tail2", rot=(4, tail_swing * 0.7, 0)),
            comp("Tail3", rot=(6, tail_swing, 0)),
            comp("Ahoge_base", rot=(0, 0, ahoge_rot)),
        ]
        f2 = [
            comp(expr_name, show=True),
            comp("Left_ear", rot=(ex * 0.6, ey, ez * 0.6)),
            comp("Right_ear", rot=(ex * 0.6, -ey, -ez * 0.6)),
            comp("Tail1", rot=(2, -tail_swing * 0.5, 0)),
            comp("Tail2", rot=(2, -tail_swing * 0.7, 0)),
            comp("Tail3", rot=(4, -tail_swing, 0)),
            comp("Ahoge_base", rot=(0, 0, -ahoge_rot * 0.6)),
        ]
        anims[f"g_{ename}.json"] = make_anim(ename, dur, False, [f1, f2, f1])

    return anims


def build_cpm_project_zip(config: dict, anims: dict):
    with zipfile.ZipFile(PROJECT_OUT, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("config.json", json.dumps(config, ensure_ascii=False, indent=2))
        zf.write(TEXTURE_OUT, "skin.png")
        for fname, anim_def in anims.items():
            zf.writestr(f"animations/{fname}", json.dumps(anim_def, ensure_ascii=False, indent=2))


# =============================================================================
# 5. 深色 Blockbench 影棚级 3D 渲染预览图（直接读取 config.json 真实骨骼树）
# =============================================================================
def rot_matrix_xyz(rx_deg, ry_deg, rz_deg):
    rx, ry, rz = map(math.radians, (rx_deg, ry_deg, rz_deg))
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rz @ Ry @ Rx


def collect_world_boxes(config: dict):
    root_origins = {
        "head":      (0.0,  0.0, 0.0),
        "body":      (0.0,  0.0, 0.0),
        "left_arm":  (5.0,  2.0, 0.0),
        "right_arm": (-5.0, 2.0, 0.0),
        "left_leg":  (1.9, 12.0, 0.0),
        "right_leg": (-1.9,12.0, 0.0),
    }

    boxes = []

    def add_box(M_rot, origin, offset, size, color_hex, glow=False, is_head_base=False):
        ox, oy, oz = offset
        sx, sy, sz = size
        local_corners = np.array([
            [ox,      oy,      oz],
            [ox + sx, oy,      oz],
            [ox + sx, oy + sy, oz],
            [ox,      oy + sy, oz],
            [ox,      oy,      oz + sz],
            [ox + sx, oy,      oz + sz],
            [ox + sx, oy + sy, oz + sz],
            [ox,      oy + sy, oz + sz],
        ], dtype=float)
        world_corners = (M_rot @ local_corners.T).T + origin
        boxes.append((world_corners, hex_rgba(color_hex)[:3], glow, is_head_base))

    def walk(children, parent_R, parent_O):
        for ch in children:
            if ch.get("hidden", False):
                continue
            p = ch["pos"]
            r = ch["rotation"]
            o = ch["offset"]
            s = ch["size"]
            local_O = parent_O + parent_R @ np.array([p["x"], p["y"], p["z"]], dtype=float)
            local_R = parent_R @ rot_matrix_xyz(r["x"], r["y"], r["z"])
            is_head = (ch["name"] == "Head_base")
            col = PAL["skin"] if is_head else ch["color"]
            add_box(local_R, local_O, (o["x"], o["y"], o["z"]), (s["x"], s["y"], s["z"]), col, ch.get("glow", False), is_head)
            if "children" in ch:
                walk(ch["children"], local_R, local_O)

    for root in config["elements"]:
        rid = root["id"]
        if rid not in root_origins:
            continue
        walk(root.get("children", []), np.eye(3), np.array(root_origins[rid], dtype=float))

    return boxes


def render_3d_view(boxes, tex: Image.Image, size_wh, yaw_deg, pitch_deg, scale, center_xy):
    W, H = size_wh
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    R_cam = rot_matrix_xyz(pitch_deg, yaw_deg, 0.0)
    light_dir = np.array([-0.38, -0.62, -0.68])
    light_dir /= np.linalg.norm(light_dir)

    face_defs = [
        ((0, 3, 2, 1), "front"),
        ((4, 5, 6, 7), "back"),
        ((0, 1, 5, 4), "top"),
        ((3, 7, 6, 2), "bottom"),
        ((0, 4, 7, 3), "right"),
        ((1, 2, 6, 5), "left"),
    ]
    model_center = np.array([0.0, 6.8, 0.0])

    quads = []
    face_tex = tex.crop((16, 16, 32, 32))
    face_px = face_tex.load()

    for corners, rgb, glow, is_head_base in boxes:
        pts_cam = ((corners - model_center) @ R_cam.T)
        for idxs, fname in face_defs:
            p = pts_cam[list(idxs)]
            normal = np.cross(p[1] - p[0], p[2] - p[0])
            nlen = np.linalg.norm(normal)
            if nlen < 1e-6:
                continue
            normal /= nlen
            if normal[2] >= 0.02:
                continue

            depth = float(np.mean(p[:, 2]))
            if glow:
                shade = 1.15
            else:
                ndotl = max(0.0, float(np.dot(normal, light_dir)))
                shade = 0.70 + 0.34 * ndotl

            c2d = [(center_xy[0] + pt[0] * scale, center_xy[1] + pt[1] * scale) for pt in p]

            if is_head_base and fname == "front":
                quads.append((depth, "face_grid", p, c2d, shade))
            else:
                shaded = tuple(min(255, int(c * shade)) for c in rgb)
                outline = tuple(max(0, int(c * 0.78)) for c in shaded) if not glow else (255, 248, 210)
                quads.append((depth, "solid", c2d, shaded, outline, glow))

    quads.sort(key=lambda q: q[0], reverse=True)

    for q in quads:
        if q[1] == "solid":
            _, _, c2d, shaded, outline, glow = q
            draw.polygon(c2d, fill=shaded + (255,), outline=outline + (140,))
        else:
            _, _, p3d, _, shade = q
            # face_defs front=(0,3,2,1): p3d[0]=(-X,-Y) TL, p3d[1]=(-X,+Y) BL, p3d[2]=(+X,+Y) BR, p3d[3]=(+X,-Y) TR
            p00, p01, p11, p10 = p3d[0], p3d[1], p3d[2], p3d[3]
            for py in range(16):
                for px_i in range(16):
                    col = face_px[px_i, py]
                    if col[3] == 0:
                        continue
                    u0, u1 = px_i / 16.0, (px_i + 1) / 16.0
                    v0, v1 = py / 16.0, (py + 1) / 16.0
                    sub = []
                    for (uu, vv) in [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]:
                        pt = (1 - uu) * (1 - vv) * p00 + uu * (1 - vv) * p10 + uu * vv * p11 + (1 - uu) * vv * p01
                        sub.append((center_xy[0] + pt[0] * scale, center_xy[1] + pt[1] * scale))
                    sc = tuple(min(255, int(c * shade)) for c in col[:3]) + (255,)
                    draw.polygon(sub, fill=sc)

    return img


def render_preview_sheet(config: dict, tex: Image.Image):
    """深色 Blockbench 影棚风格多角度展示图（正面 + 3/4 正面 + 侧面 + 3/4 背面 + 8 套 16x16 高清表情）"""
    W, H = 1360, 700
    img = Image.new("RGBA", (W, H), hex_rgba("#141524"))
    draw = ImageDraw.Draw(img)

    # 顶部标题栏
    draw.rectangle([0, 0, W, 56], fill=hex_rgba("#1D1E36"))
    draw.text((24, 18), "GeminiCat Delicate 3D CPM Model  |  Slender Anime Proportions + 16x16 HD Face + Slim 5-Seg Cat Tail", fill=hex_rgba("#F2F4FF"))

    # 左侧深色影棚卡片（参考 Blockbench 棋盘格暗夜展示风格）
    draw.rounded_rectangle([20, 74, 920, 668], radius=16, fill=hex_rgba("#1A1C2E"), outline=hex_rgba("#323659"), width=2)
    # 柔和背景网格线
    for gx in range(40, 910, 36):
        draw.line([(gx, 110), (gx, 620)], fill=hex_rgba("#22253C"), width=1)
    for gy in range(110, 620, 36):
        draw.line([(40, gy), (900, gy)], fill=hex_rgba("#22253C"), width=1)
    draw.text((40, 88), "True 3D Studio Render (Direct from gemini_cat_model.cpmproject)  |  Ref: bilibili BV1ax1XzNEHV", fill=hex_rgba("#B9C0EA"))

    boxes = collect_world_boxes(config)
    views = [
        ("Front",         0,  4,  13.2, (138, 378)),
        ("3/4 Front",   -24,  7,  13.2, (356, 378)),
        ("Side (Tail)", -86,  5,  13.0, (578, 378)),
        ("3/4 Back",   -152,  7,  13.0, (796, 378)),
    ]
    for label, yaw, pitch, sc, center in views:
        draw.ellipse([center[0] - 46, 592, center[0] + 46, 610], fill=hex_rgba("#0E101D"))
        v_img = render_3d_view(boxes, tex, (W, H), yaw, pitch, sc, center)
        img.alpha_composite(v_img)
        draw.text((center[0] - 28, 624), label, fill=hex_rgba("#C8CEF5"))

    # 右侧卡：8 套 16x16 高清表情特写
    draw.rounded_rectangle([940, 74, 1340, 668], radius=16, fill=hex_rgba("#1A1C2E"), outline=hex_rgba("#323659"), width=2)
    draw.text((960, 88), "8 HD 16x16 Expressions (Synced)", fill=hex_rgba("#B9C0EA"))

    expr_names = [
        ("happy",    "Happy ^w^"),
        ("shy",      "Shy Blush"),
        ("starry",   "Starry (Glow)"),
        ("question", "Question ?"),
        ("sing",     "Singing ~"),
        ("cry",      "Cry T_T"),
        ("angry",    "Angry"),
        ("sleepy",   "Sleepy Zzz"),
    ]
    fscale = 6  # 16 * 6 = 96px
    for idx, (key, label) in enumerate(expr_names):
        col = idx % 2
        row = idx // 2
        fx = 974 + col * 176
        fy = 122 + row * 134
        face_tile = tex.crop((16, 16, 32, 32)).copy()
        expr_tile = tex.crop((idx * 20, 80, idx * 20 + 16, 96)).copy()
        face_tile.alpha_composite(expr_tile)
        face_big = face_tile.resize((16 * fscale, 16 * fscale), Image.NEAREST)
        draw.rounded_rectangle([fx - 8, fy - 6, fx + 104, fy + 118], radius=10, fill=hex_rgba("#242742"), outline=hex_rgba("#3B4068"))
        img.alpha_composite(face_big, (fx, fy))
        draw.text((fx + 6, fy + 99), label, fill=hex_rgba("#E4E8FF"))

    img.save(PREVIEW_OUT)


def main():
    CPM_DIR.mkdir(parents=True, exist_ok=True)
    tex = build_cpm_texture()
    tex.save(TEXTURE_OUT)
    config, ids = build_delicate_catgirl_config()
    anims = build_cpm_animations(ids)
    build_cpm_project_zip(config, anims)
    render_preview_sheet(config, tex)
    print(f"Generated delicate 3D CPM assets ({len(ids)} 3D cubes, {len(anims)} animations):")
    print(f"  - {TEXTURE_OUT}")
    print(f"  - {PROJECT_OUT}")
    print(f"  - {PREVIEW_OUT}")


if __name__ == "__main__":
    main()
