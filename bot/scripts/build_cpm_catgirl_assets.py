#!/usr/bin/env python3
"""
生成 GeminiCat 精雕萌系二次元 3D 猫娘 CPM 模型资产（官方 CPM v1 完整兼容规范）：
- 体型头身比、蓬松层次发量、尖翘兽耳与生动表情灵感参考开源资源包《狐梦伴岁》（车万女仆）：
  https://www.bilibili.com/video/BV1ax1XzNEHV
- 产出文件：
  1. assets/cpm/gemini_cat_cpm_texture.png (256x256：32x32 高清萌系异色瞳面部 + 8 套 32x32 高清表情)
  2. assets/cpm/gemini_cat_model.cpmproject (官方 CPM v1 规范 ZIP：3.3头身萌系二次元比例、
     32x32 高清大眼异色瞳、蓬松无断层蓝紫->粉紫波浪长发、丰盈 M 型空气刘海、尖翘深紫耳尖大猫耳、
     双丸子头+夜光四芒星发饰、自然 A-Pose 微喇魔法袖、流线 A 字星空百褶裙、贴合白色堆堆袜与幻彩短靴、
     纤细优雅 5 节 S 型渐变猫尾，含待机呼吸摆尾动画与 12 套情绪动作)
  3. assets/cpm/gemini_cat_cpm_preview.png (影棚柔和光影 3D 四视图渲染 + 8 套 32x32 高清表情特写)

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
# 1. 柔和梦幻二次元调色板（紫发异色瞳猫娘原案）
# =============================================================================
PAL = {
    "hair_crown": "7B94F8",   # 发顶柔蓝紫
    "hair_hi":    "B4C6FF",   # 发冠天使光环高光
    "hair_top":   "8398FA",   # 上段蓝紫
    "hair_mid":   "A08DF9",   # 中段薰衣草紫
    "hair_low":   "CA90FA",   # 下段丁香粉紫
    "hair_tip":   "F3B2FF",   # 发梢梦幻樱花粉
    "hair_sh":    "5B6CC4",   # 发底柔和暗影
    "ear_out":    "7E95F6",   # 猫耳外侧蓝紫
    "ear_mid":    "6C7CE0",   # 猫耳中段紫蓝
    "ear_tip":    "463F86",   # 猫耳尖深紫（清晰俏皮）
    "ear_in":     "FCCCE4",   # 猫耳暖粉内耳
    "ear_in_hi":  "FFE6F2",   # 内耳亮粉
    "ear_fluff":  "FFF7FB",   # 耳内柔白绒毛
    "star_gold":  "F9DE86",   # 四芒星淡金边
    "star_core":  "CBB8FF",   # 四芒星紫晶核
    "star_cyan":  "9EEAFF",   # 四芒星冰蓝高光
    "navy":       "292858",   # 星空深靛蓝服饰
    "navy_hi":    "3C3B7B",   # 靛蓝亮部
    "navy_sh":    "1E1D44",   # 靛蓝暗部
    "purple":     "986BF4",   # 紫色束腰丝带
    "purple_hi":  "BE9CFF",   # 丝带亮部
    "white":      "FBF9FF",   # 奶白裙摆/堆堆袜/荷叶袖口
    "white_sh":   "E6E2F6",   # 白色百褶柔和暗影
    "skin":       "FFE9DE",   # 清透白皙蜜桃肤色
    "skin_sh":    "F5CEBE",   # 颈部与下巴柔影
    "sole":       "A2E4FF",   # 幻彩厚底鞋底
    "sole_hi":    "EBB8FF",   # 幻彩紫粉鞋边
    "tail_1":     "7D95F4",   # 猫尾第1节 蓝紫
    "tail_2":     "988DF7",   # 猫尾第2节 紫蓝
    "tail_3":     "BA8DF9",   # 猫尾第3节 薰衣草粉
    "tail_4":     "DC97FC",   # 猫尾第4节 梦幻浅粉
    "tail_5":     "F6BAFF",   # 猫尾尖 樱花粉紫
}


def hex_rgba(h: str, a: int = 255):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def lerp_rgba(c1, c2, t: float):
    t = max(0.0, min(1.0, t))
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(4))


def vec3(x=0.0, y=0.0, z=0.0):
    return {"x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(z), 4)}


# =============================================================================
# 2. 生成 256x256 高清萌系贴图（32x32 超精致异色瞳动漫脸 + 8 套 32x32 高清表情）
# =============================================================================
def build_cpm_texture() -> Image.Image:
    """
    256x256 高清 CPM 贴图（Head_base 使用 textureSize=4 -> 32x32 像素密度！）：
    - (0, 0) ~ (127, 63): 32x32 头部 6 面 UV（其中正面脸在 (32, 32) ~ (63, 63)）
    - (0, 128) ~ (255, 191): 8 套 32x32 透明高清面部表情叠加层（每套 32x32，分 2 行 x 4 列）
    """
    canvas = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    px = canvas.load()

    def fill(x0, y0, w, h, col):
        for y in range(y0, y0 + h):
            for x in range(x0, x0 + w):
                if 0 <= x < 256 and 0 <= y < 256:
                    px[x, y] = col

    skin      = hex_rgba("#FFE9DE")
    skin_warm = hex_rgba("#FFE0D4")
    skin_sh   = hex_rgba("#F2C4B6")
    hair_top  = hex_rgba("#8398FA")
    hair_mid  = hex_rgba("#A08DF9")
    hair_hi   = hex_rgba("#B8C9FF")
    brow_col  = hex_rgba("#605096")
    lash_dark = hex_rgba("#322254")
    lash_soft = hex_rgba("#523C7E")
    white     = hex_rgba("#FFFFFF")

    # 异色瞳精致渐变（右眼玫瑰粉，左眼琥珀金）
    p_top  = hex_rgba("#8E1452")
    p_mid  = hex_rgba("#E83F93")
    p_low  = hex_rgba("#FF8EC9")
    p_glow = hex_rgba("#FFD6EC")

    g_top  = hex_rgba("#9E5306")
    g_mid  = hex_rgba("#F2A81D")
    g_low  = hex_rgba("#FFE066")
    g_glow = hex_rgba("#FFF7BD")

    blush_soft = hex_rgba("#FF9BB8", 120)
    blush_mid  = hex_rgba("#FF7EA6", 175)
    blush_deep = hex_rgba("#FF5C90", 220)
    mouth_col  = hex_rgba("#CC5A7B")
    mouth_in   = hex_rgba("#FF9CB6")
    tear_1     = hex_rgba("#8BE8FF")
    tear_2     = hex_rgba("#E0FAFF")

    # 头部六面默认柔和头发渐变（保证头顶/侧面/后脑绝不露肉色）
    for y in range(64):
        col = lerp_rgba(hair_top, hair_mid, y / 63.0)
        for x in range(128):
            px[x, y] = col
    # 下巴底面肤色
    fill(64, 0, 32, 32, skin_sh)

    # 正面 32x32 脸部区域 (32, 32) ~ (63, 63)
    def set_f(x, y, col):
        if 0 <= x < 32 and 0 <= y < 32:
            px[32 + x, 32 + y] = col

    # 柔和蜜桃肤色底 + 脸颊/下巴微暖阴影
    for y in range(32):
        for x in range(32):
            c = skin
            if y >= 29 or x in (0, 31):
                c = skin_warm
            set_f(x, y, c)

    # 丰盈额头刘海与柔和发际阴影 (y = 0..12，自然 M 形发梢落到眉上)
    bang_profile = [
        11, 11, 10, 9, 8, 8, 9, 10,
        9,  8,  7,  8, 9, 10, 11, 12,
        12, 11, 10, 9, 8, 7, 8, 9,
        10, 9,  8,  8, 9, 10, 11, 11,
    ]
    for x in range(32):
        h_end = bang_profile[x]
        for y in range(h_end):
            col = lerp_rgba(hair_top, hair_mid, y / max(1, h_end))
            if y in (4, 5) and (x % 4 in (1, 2)):
                col = hair_hi
            set_f(x, y, col)
        # 刘海下方 2px 温柔粉影
        set_f(x, h_end, skin_sh)
        if h_end + 1 < 14:
            set_f(x, h_end + 1, lerp_rgba(skin_sh, skin, 0.55))

    # 精致柔和眉毛 (y = 12..13)
    for x in range(5, 11):
        set_f(x, 12 if x in (6, 7, 8, 9) else 13, brow_col)
    for x in range(21, 27):
        set_f(x, 12 if x in (22, 23, 24, 25) else 13, brow_col)

    # ---------- 32x32 萌系大眼异色瞳绘制函数 (低眼位 y = 15..23，超可爱！) ----------
    def draw_moe_eye(x0: int, top_c, mid_c, low_c, glow_c, is_left_side: bool, target_fn=set_f):
        # 上睫毛优美弧线 (y = 14..16)
        for dx in range(1, 7):
            target_fn(x0 + dx, 15, lash_dark)
        target_fn(x0, 16, lash_dark)
        target_fn(x0 + 7, 16, lash_dark)
        # 外眼角俏皮小睫毛
        if not is_left_side:
            target_fn(x0 - 1, 15, lash_soft)
        else:
            target_fn(x0 + 8, 15, lash_soft)
        # 眼白底 (dx = 0..7, y = 16..23)
        for yy in range(16, 24):
            for dx in range(0, 8):
                target_fn(x0 + dx, yy, white)
        # 虹膜渐变主体 (dx = 1..6, y = 16..23)
        for dx in range(1, 7):
            target_fn(x0 + dx, 16, top_c)
            target_fn(x0 + dx, 17, top_c)
            target_fn(x0 + dx, 18, mid_c)
            target_fn(x0 + dx, 19, mid_c)
            target_fn(x0 + dx, 20, low_c)
            target_fn(x0 + dx, 21, low_c)
            target_fn(x0 + dx, 22, glow_c if 2 <= dx <= 5 else low_c)
            target_fn(x0 + dx, 23, mid_c if 2 <= dx <= 5 else skin_warm)
        # 深色瞳孔中心
        for yy in (18, 19, 20):
            for dx in (3, 4):
                target_fn(x0 + dx, yy, top_c)
        # 上睫毛加深投影
        for dx in range(1, 7):
            target_fn(x0 + dx, 16, lash_dark if dx in (2, 3, 4, 5) else top_c)
        # 双星光高光（大高光 + 灵动小高光）
        target_fn(x0 + 1, 17, white); target_fn(x0 + 2, 17, white)
        target_fn(x0 + 1, 18, white)
        target_fn(x0 + 5, 21, white)

    # 右眼 (x = 4..11) 玫瑰粉，左眼 (x = 20..27) 琥珀金
    draw_moe_eye(4,  p_top, p_mid, p_low, p_glow, is_left_side=False)
    draw_moe_eye(20, g_top, g_mid, g_low, g_glow, is_left_side=True)

    # 眼下柔和粉腮红 (y = 24..25)
    for x in (3, 4, 5, 6, 25, 26, 27, 28):
        set_f(x, 24, hex_rgba("#FFD0DE"))
    for x in (4, 5, 26, 27):
        set_f(x, 25, hex_rgba("#FFDAE6"))

    # 精致小巧猫猫微笑嘴 (y = 27..28，仅 4px 宽，甜美自然！)
    set_f(14, 27, mouth_col); set_f(15, 28, mouth_col); set_f(16, 28, mouth_col); set_f(17, 27, mouth_col)

    # ---------- 8 套 32x32 高清透明表情叠加层（放在 y=128..191，2行x4列） ----------
    def draw_expr(slot_idx: int, fn):
        ox = (slot_idx % 4) * 32
        oy = 128 + (slot_idx // 4) * 32

        def p(x, y, col):
            if 0 <= x < 32 and 0 <= y < 32:
                px[ox + x, oy + y] = col

        def clear_eyes():
            for yy in range(14, 25):
                for xx in range(2, 13):
                    p(xx, yy, skin)
                for xx in range(19, 30):
                    p(xx, yy, skin)

        def clear_mouth():
            for yy in range(25, 31):
                for xx in range(11, 21):
                    p(xx, yy, skin)

        fn(p, clear_eyes, clear_mouth)

    # 0: happy (弯弯月牙笑眼 ^ ^ + 开心微笑 + 暖粉腮红)
    def e_happy(p, ce, cm):
        ce(); cm()
        for x0 in (4, 20):
            for dx, dy in [(0, 20), (1, 19), (2, 18), (3, 18), (4, 18), (5, 18), (6, 19), (7, 20)]:
                p(x0 + dx, dy, lash_dark)
                p(x0 + dx, dy - 1, lash_soft)
        for x in (3, 4, 5, 6, 7, 24, 25, 26, 27, 28):
            p(x, 24, blush_mid); p(x, 25, blush_soft)
        for x in (13, 14, 15, 16, 17, 18):
            p(x, 27, mouth_col)
        for x in (14, 15, 16, 17):
            p(x, 28, mouth_in)
        p(15, 29, mouth_in); p(16, 29, mouth_in)

    # 1: shy (大片羞涩腮红 + 害羞微抿猫嘴)
    def e_shy(p, ce, cm):
        cm()
        for x in range(2, 11):
            p(x, 24, blush_deep); p(x, 25, blush_mid); p(x, 26, blush_soft)
        for x in range(21, 30):
            p(x, 24, blush_deep); p(x, 25, blush_mid); p(x, 26, blush_soft)
        p(14, 28, mouth_col); p(15, 27, mouth_col); p(16, 27, mouth_col); p(17, 28, mouth_col)

    # 2: starry (闪亮金白四芒星星眼 + 惊喜大笑)
    def e_starry(p, ce, cm):
        cm()
        sy = hex_rgba("#FFF58C")
        for cx in (7, 23):
            for dx, dy in [(0, -2), (0, -1), (0, 0), (0, 1), (0, 2), (-2, 0), (-1, 0), (1, 0), (2, 0)]:
                p(cx + dx, 19 + dy, sy)
            p(cx, 19, white)
        for x in (3, 4, 5, 6, 25, 26, 27, 28):
            p(x, 24, blush_mid)
        for x in (13, 14, 15, 16, 17, 18):
            p(x, 26, mouth_col); p(x, 27, mouth_in)
        for x in (14, 15, 16, 17):
            p(x, 28, mouth_in)
        p(15, 29, mouth_in); p(16, 29, mouth_in)

    # 3: question (呆萌微惊 + 小 O 嘴)
    def e_question(p, ce, cm):
        cm()
        p(7, 17, white); p(23, 17, white)
        for x in (15, 16):
            p(x, 26, mouth_col); p(x, 29, mouth_col)
        for y in (27, 28):
            p(14, y, mouth_col); p(17, y, mouth_col)
            p(15, y, mouth_in);  p(16, y, mouth_in)

    # 4: sing (元气闭眼 > < 哼歌)
    def e_sing(p, ce, cm):
        ce(); cm()
        # 右眼 >
        for dx, dy in [(1, 17), (2, 18), (3, 18), (4, 19), (5, 19), (4, 20), (3, 20), (2, 21), (1, 22)]:
            p(4 + dx, dy, lash_dark)
        # 左眼 <
        for dx, dy in [(6, 17), (5, 18), (4, 18), (3, 19), (2, 19), (3, 20), (4, 20), (5, 21), (6, 22)]:
            p(20 + dx, dy, lash_dark)
        for x in (3, 4, 5, 26, 27, 28):
            p(x, 24, blush_mid)
        for x in (13, 14, 15, 16, 17, 18):
            p(x, 26, mouth_col); p(x, 27, mouth_in); p(x, 28, mouth_in)
        p(14, 29, mouth_in); p(15, 29, mouth_in); p(16, 29, mouth_in); p(17, 29, mouth_in)

    # 5: cry (委屈八字眉 + 亮晶晶泪眼汪汪)
    def e_cry(p, ce, cm):
        cm()
        for x in (4, 5, 6, 7, 8):
            p(x, 14 - (x - 4) // 2, brow_col)
        for x in (23, 24, 25, 26, 27):
            p(x, 12 + (x - 23) // 2, brow_col)
        for x0 in (4, 26):
            for yy in range(22, 27):
                p(x0, yy, tear_1)
                p(x0 + 1, yy, tear_2 if yy in (22, 23) else tear_1)
        p(13, 28, lash_soft); p(14, 27, lash_soft); p(15, 27, lash_soft); p(16, 27, lash_soft); p(17, 27, lash_soft); p(18, 28, lash_soft)

    # 6: angry (气鼓鼓倒八字眉 + 嘟嘴)
    def e_angry(p, ce, cm):
        cm()
        for i in range(6):
            p(5 + i, 12 + i // 2, lash_dark)
            p(26 - i, 12 + i // 2, lash_dark)
        for x in (3, 4, 5, 26, 27, 28):
            p(x, 24, blush_deep)
        p(14, 28, mouth_col); p(15, 27, mouth_col); p(16, 27, mouth_col); p(17, 28, mouth_col)

    # 7: sleepy (温柔困倦闭眼 + 小巧打盹嘴)
    def e_sleepy(p, ce, cm):
        ce(); cm()
        for x0 in (4, 20):
            for dx in range(0, 8):
                p(x0 + dx, 20, lash_dark)
                p(x0 + dx, 21, lash_soft if dx in (1, 2, 5, 6) else skin)
        p(15, 27, mouth_col); p(16, 27, mouth_col)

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


def build_kawaii_catgirl_config():
    """
    萌系 3.3 头身二次元猫娘 CPM v1 模型（彻底解决头发少、脸怪、比例不协调）：
    - 头部：8.0x7.5x7.6 圆润萌系头（32x32 高清大眼异色瞳）+ 蓬松无断层发冠/侧发/后发幕布 +
      7 缕交叠 M 型丰盈刘海 + 蓬松脸颊鬓发 + 丰盈双层 4 段渐变波浪后发 + 俏皮尖梢大猫耳 + 双丸子头发光四芒星
    - 身体：短巧纤细脖颈 + 紧凑可爱星空上衣与小蛮腰 + 温柔外扩 A 字两层白裙与靛蓝金边星纹外裙 +
      优雅双燕尾星辰飘带 + 纤细 5 节 S 型渐变猫尾
    - 双臂：自然 A-Pose 外展 15° 无缝贴肩 + 优雅微喇魔法袖 + 娇小双手
    - 双腿：协调可爱腿长（10.0px，不再像高跷竹竿！）+ 贴合白色堆堆袜 + 精致幻彩厚底短靴
    """
    b = CpmBuilder()

    def make_star(name: str, pos, scale=1.0, rot=(0, 0, 0)):
        return b.cube(
            name,
            size=(1.7 * scale, 0.36 * scale, 0.26 * scale),
            offset=(-0.85 * scale, -0.18 * scale, -0.13 * scale),
            pos=pos,
            rot=rot,
            color=PAL["star_gold"],
            glow=True,
            children=[
                b.cube(f"{name}_v", size=(0.36 * scale, 1.7 * scale, 0.26 * scale),
                       offset=(-0.18 * scale, -0.85 * scale, -0.13 * scale), color=PAL["star_gold"], glow=True),
                b.cube(f"{name}_c", size=(0.82 * scale, 0.82 * scale, 0.32 * scale),
                       offset=(-0.41 * scale, -0.41 * scale, -0.16 * scale), rot=(0, 0, 45), color=PAL["star_core"], glow=True),
                b.cube(f"{name}_h", size=(0.42 * scale, 0.42 * scale, 0.36 * scale),
                       offset=(-0.21 * scale, -0.21 * scale, -0.18 * scale), color=PAL["star_cyan"], glow=True),
            ],
        )

    # ---------- 俏皮尖翘多层大猫耳（更舒展可爱，深紫耳尖 + 暖粉内耳 + 白绒毛） ----------
    def make_ear(side: str):
        s = 1 if side == "Left" else -1
        return b.cube(
            f"{side}_ear",
            size=(2.7, 1.5, 0.82),
            offset=(-1.35, -1.4, -0.41),
            pos=(s * 2.75, -7.55, -0.2),
            rot=(7.0, -s * 14.0, s * 25.0),
            color=PAL["ear_out"],
            children=[
                b.cube(
                    f"{side}_ear_mid",
                    size=(2.05, 1.35, 0.72),
                    offset=(-1.025, -1.3, -0.36),
                    pos=(0.0, -1.35, 0.02),
                    rot=(4.0, 0.0, -s * 3.0),
                    color=PAL["ear_mid"],
                    children=[
                        b.cube(
                            f"{side}_ear_upper",
                            size=(1.35, 1.1, 0.58),
                            offset=(-0.675, -1.05, -0.29),
                            pos=(0.0, -1.25, 0.02),
                            rot=(4.0, 0.0, -s * 3.0),
                            color=PAL["ear_tip"],
                            children=[
                                b.cube(
                                    f"{side}_ear_tip",
                                    size=(0.7, 0.85, 0.45),
                                    offset=(-0.35, -0.8, -0.225),
                                    pos=(0.0, -0.95, 0.02),
                                    color=PAL["ear_tip"],
                                ),
                            ],
                        ),
                    ],
                ),
                b.cube(f"{side}_ear_in1", size=(1.75, 1.65, 0.25), offset=(-0.875, -1.7, -0.50), color=PAL["ear_in"]),
                b.cube(f"{side}_ear_in2", size=(1.1,  1.15, 0.22), offset=(-0.55,  -2.6, -0.44), color=PAL["ear_in_hi"]),
                b.cube(f"{side}_ear_fluff", size=(1.25, 0.5, 0.36), offset=(-0.625, -0.5, -0.56), color=PAL["ear_fluff"]),
            ],
        )

    # ---------- 丰盈无断层波浪长后发（连续幕布底层 + 交叠渐变波浪外层） ----------
    def make_lush_back_hair():
        parts = []
        # 1) 连续宽幅内层发幕（彻底消除"头发少/一条条漏风"的问题！）
        parts.append(
            b.cube(
                "BackHair_curtain_1", size=(8.4, 4.6, 1.15), offset=(-4.2, 0.0, -0.45),
                pos=(0.0, -6.6, 3.6), rot=(7.0, 0.0, 0.0), color=PAL["hair_top"],
                children=[
                    b.cube(
                        "BackHair_curtain_2", size=(9.2, 4.8, 1.05), offset=(-4.6, 0.0, -0.42),
                        pos=(0.0, 4.4, 0.05), rot=(5.0, 0.0, 0.0), color=PAL["hair_mid"],
                        children=[
                            b.cube(
                                "BackHair_curtain_3", size=(9.8, 4.4, 0.95), offset=(-4.9, 0.0, -0.38),
                                pos=(0.0, 4.6, 0.05), rot=(3.0, 0.0, 0.0), color=PAL["hair_low"],
                                children=[
                                    b.cube(
                                        "BackHair_curtain_4", size=(9.2, 2.8, 0.85), offset=(-4.6, 0.0, -0.34),
                                        pos=(0.0, 4.2, 0.05), rot=(-10.0, 0.0, 0.0), color=PAL["hair_tip"],
                                    ),
                                ],
                            ),
                        ],
                    ),
                ],
            )
        )
        # 2) 外层交叠蓬松波浪卷发簇（塑造原案大波浪轮廓与层次感！）
        wave_specs = [
            ("Wave_L1",  3.3, 2.4, -7.0, 1.02),
            ("Wave_R1", -3.3, 2.4,  7.0, 1.02),
            ("Wave_L2",  4.3, 2.1,-12.0, 0.92),
            ("Wave_R2", -4.3, 2.1, 12.0, 0.92),
            ("Wave_C",   0.0, 2.8,  0.0, 1.05),
        ]
        for wname, wx, ww, wz, ws in wave_specs:
            parts.append(
                b.cube(
                    f"{wname}_1", size=(ww, 4.6 * ws, 0.9), offset=(-ww / 2, 0.0, -0.2),
                    pos=(wx, -6.3, 3.85), rot=(9.0, 0.0, wz), color=PAL["hair_top"],
                    children=[
                        b.cube(
                            f"{wname}_2", size=(ww * 1.08, 4.7 * ws, 0.85), offset=(-ww * 1.08 / 2, 0.0, -0.2),
                            pos=(0.0, 4.4 * ws, 0.05), rot=(6.0, 0.0, wz * 0.55), color=PAL["hair_mid"],
                            children=[
                                b.cube(
                                    f"{wname}_3", size=(ww * 1.15, 4.3 * ws, 0.78), offset=(-ww * 1.15 / 2, 0.0, -0.2),
                                    pos=(0.0, 4.5 * ws, 0.05), rot=(4.0, 0.0, wz * 0.45), color=PAL["hair_low"],
                                    children=[
                                        b.cube(
                                            f"{wname}_4", size=(ww * 0.92, 2.9 * ws, 0.68), offset=(-ww * 0.92 / 2, 0.0, -0.18),
                                            pos=(0.0, 4.1 * ws, 0.05), rot=(-14.0, 0.0, wz * 0.5), color=PAL["hair_tip"],
                                        ),
                                    ],
                                ),
                            ],
                        ),
                    ],
                )
            )
        return parts

    # ---------- 头部（8.0 x 7.5 x 7.6 萌系圆润头 + 32x32 高清动漫脸 + 蓬松丰盈发量） ----------
    head_children = [
        # 32x32 高清像素脸（textureSize=4！）
        b.cube(
            "Head_base",
            size=(8.0, 7.5, 7.6),
            offset=(-4.0, -7.6, -3.8),
            texture=True,
            u=0,
            v=0,
            texture_size=4,
            color="ffffff",
        ),
        # 蓬松饱满发冠 + 全包侧面与后脑发壳（让头型蓬松圆润、发量充足！）
        b.cube("Hair_crown",    size=(8.7, 1.35, 8.4), offset=(-4.35, -8.3, -4.15), color=PAL["hair_crown"]),
        b.cube("Hair_crown_hi", size=(6.8, 0.42, 1.9), offset=(-3.4,  -8.48,-2.2),  color=PAL["hair_hi"]),
        b.cube("Hair_side_L",   size=(0.85, 7.4, 7.6), offset=(3.75,  -7.7, -3.55), color=PAL["hair_top"]),
        b.cube("Hair_side_R",   size=(0.85, 7.4, 7.6), offset=(-4.6,  -7.7, -3.55), color=PAL["hair_top"]),
        b.cube("Hair_back_cap", size=(8.6,  7.5, 0.9), offset=(-4.3,  -7.7,  3.35), color=PAL["hair_top"]),

        # 俏皮呆毛 Ahoge
        b.cube(
            "Ahoge_base", size=(0.55, 1.75, 0.5), offset=(-0.275, -1.7, -0.25),
            pos=(0.15, -8.2, -0.6), rot=(-14.0, 0.0, 15.0), color=PAL["hair_hi"],
            children=[
                b.cube("Ahoge_tip", size=(0.38, 1.3, 0.36), offset=(-0.19, -1.25, -0.18),
                       pos=(0.0, -1.55, 0.0), rot=(-22.0, 0.0, 24.0), color=PAL["hair_mid"]),
            ],
        ),

        # 俏皮尖翘大猫耳
        make_ear("Left"),
        make_ear("Right"),

        # 蓬松双侧丸子头 + 发光四芒星发饰
        b.cube(
            "Left_bun", size=(1.9, 1.9, 1.55), offset=(-0.95, -0.95, -0.775),
            pos=(4.6, -5.8, 0.7), rot=(0, 0, -10), color=PAL["hair_top"],
            children=[
                b.cube("Left_bun_hi", size=(1.35, 1.35, 1.72), offset=(-0.675, -0.675, -0.86), color=PAL["hair_hi"]),
                make_star("Star_hairpin_L", pos=(0.25, -0.1, -0.98), scale=1.05, rot=(0, -20, 14)),
            ],
        ),
        b.cube(
            "Right_bun", size=(1.9, 1.9, 1.55), offset=(-0.95, -0.95, -0.775),
            pos=(-4.6, -5.8, 0.7), rot=(0, 0, 10), color=PAL["hair_top"],
            children=[
                b.cube("Right_bun_hi", size=(1.35, 1.35, 1.72), offset=(-0.675, -0.675, -0.86), color=PAL["hair_hi"]),
                make_star("Star_hairpin_R", pos=(-0.25, -0.05, -0.94), scale=0.62, rot=(0, 20, -14)),
            ],
        ),

        # 7 缕丰盈交叠 M 型空气刘海（无缝覆额，中央尖梢微垂至眉间，超显脸小！）
        b.cube("Bang_top_bar", size=(8.4, 1.65, 0.65), offset=(-4.2, 0.0, -0.35), pos=(0.0, -8.1, -3.95), rot=(-4, 0, 0), color=PAL["hair_crown"]),
        b.cube("Bang_C",  size=(1.45, 2.95, 0.52), offset=(-0.725, 0.0, -0.26), pos=(0.0,  -7.95, -4.05), rot=(-8,  0,   2), color=PAL["hair_hi"]),
        b.cube("Bang_L1", size=(1.75, 2.55, 0.52), offset=(-0.875, 0.0, -0.26), pos=(1.35, -7.95, -4.02), rot=(-7,  6,  -6), color=PAL["hair_top"]),
        b.cube("Bang_R1", size=(1.75, 2.55, 0.52), offset=(-0.875, 0.0, -0.26), pos=(-1.35,-7.95, -4.02), rot=(-7, -6,   6), color=PAL["hair_top"]),
        b.cube("Bang_L2", size=(1.75, 3.05, 0.55), offset=(-0.875, 0.0, -0.28), pos=(2.75, -7.9,  -3.95), rot=(-6, 14,  -8), color=PAL["hair_mid"]),
        b.cube("Bang_R2", size=(1.75, 3.05, 0.55), offset=(-0.875, 0.0, -0.28), pos=(-2.75,-7.9,  -3.95), rot=(-6,-14,   8), color=PAL["hair_mid"]),
        b.cube("Bang_L3", size=(1.35, 3.65, 0.6),  offset=(-0.675, 0.0, -0.3),  pos=(3.75, -7.8,  -3.65), rot=(-4, 24,  -5), color=PAL["hair_top"]),
        b.cube("Bang_R3", size=(1.35, 3.65, 0.6),  offset=(-0.675, 0.0, -0.3),  pos=(-3.75,-7.8,  -3.65), rot=(-4,-24,   5), color=PAL["hair_top"]),

        # 蓬松修脸鬓发（紧贴脸颊柔和收尖至锁骨下，粉紫渐变！）
        b.cube(
            "Sidelock_L1", size=(1.15, 4.6, 1.05), offset=(-0.575, 0.0, -0.525), pos=(4.15, -6.9, -2.55), rot=(-4, 0, -4), color=PAL["hair_top"],
            children=[
                b.cube("Sidelock_L2", size=(0.95, 3.5, 0.88), offset=(-0.475, 0.0, -0.44), pos=(0.0, 4.4, 0.0), rot=(-6, 0, 5), color=PAL["hair_mid"],
                       children=[
                           b.cube("Sidelock_L3", size=(0.72, 2.4, 0.68), offset=(-0.36, 0.0, -0.34), pos=(0.0, 3.3, 0.0), rot=(-8, 0, 7), color=PAL["hair_tip"]),
                       ]),
            ],
        ),
        b.cube(
            "Sidelock_R1", size=(1.15, 4.6, 1.05), offset=(-0.575, 0.0, -0.525), pos=(-4.15, -6.9, -2.55), rot=(-4, 0, 4), color=PAL["hair_top"],
            children=[
                b.cube("Sidelock_R2", size=(0.95, 3.5, 0.88), offset=(-0.475, 0.0, -0.44), pos=(0.0, 4.4, 0.0), rot=(-6, 0, -5), color=PAL["hair_mid"],
                       children=[
                           b.cube("Sidelock_R3", size=(0.72, 2.4, 0.68), offset=(-0.36, 0.0, -0.34), pos=(0.0, 3.3, 0.0), rot=(-8, 0, -7), color=PAL["hair_tip"]),
                       ]),
            ],
        ),

        # 丰盈无断层长后发（连续幕布 + 5 束大波浪卷发）
        *make_lush_back_hair(),

        # 8 套 32x32 高清透明表情叠加层（贴合在 Head_base 正面）
        *[
            b.cube(
                f"Expr_{ename}",
                size=(8.0, 7.5, 0.04),
                offset=(-4.0, -7.6, -3.86),
                texture=True,
                u=(idx % 4) * 32,
                v=128 + (idx // 4) * 32,
                texture_size=4,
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

    # ---------- 身体（紧凑可爱 3.3 头身比例：短巧脖颈 + 星空上衣 + 饱满 A 字百褶裙 + 纤细 5 节猫尾） ----------
    body_children = [
        # 短巧精致脖颈（告别长颈鹿感！）
        b.cube("Neck", size=(2.0, 1.0, 2.0), offset=(-1.0, -0.25, -1.0), color=PAL["skin_sh"]),

        # 紧凑可爱的星空深靛蓝上衣（y = 0.6..4.8）
        b.cube("Upper_torso",  size=(5.4, 4.2, 3.0), offset=(-2.7, 0.6, -1.5), color=PAL["navy"]),
        b.cube("Collar_white", size=(3.8, 1.05, 3.16), offset=(-1.9, 0.55, -1.58), color=PAL["white"]),
        b.cube("Collar_gold",  size=(4.0, 0.3,  3.22), offset=(-2.0, 1.5,  -1.61), color=PAL["star_gold"]),
        make_star("Chest_star", pos=(0.0, 2.75, -1.66), scale=0.68),

        # 精致小蛮腰 + 紫色星光束腰蝴蝶结（y = 4.7..7.3）
        b.cube("Waist_midriff", size=(4.5, 1.55, 2.5), offset=(-2.25, 4.75, -1.25), color=PAL["skin"]),
        b.cube("Waist_sash",    size=(4.9, 1.3,  2.85), offset=(-2.45, 6.1, -1.425), color=PAL["purple"]),
        b.cube("Waist_gold",    size=(5.0, 0.28, 2.92), offset=(-2.5,  6.02, -1.46), color=PAL["star_gold"]),
        b.cube("Waist_bow_L",   size=(1.5, 0.9,  0.38), offset=(-0.75, -0.45, -0.19), pos=(0.95, 6.75, -1.58), rot=(0, -10, -14), color=PAL["purple_hi"]),
        b.cube("Waist_bow_R",   size=(1.5, 0.9,  0.38), offset=(-0.75, -0.45, -0.19), pos=(-0.95, 6.75, -1.58), rot=(0, 10, 14), color=PAL["purple_hi"]),
        b.cube("Waist_knot",    size=(0.68, 0.68, 0.44), offset=(-0.34, -0.34, -0.22), pos=(0.0, 6.75, -1.62), color=PAL["star_gold"]),

        # 温柔蓬松 A 字三层白色百褶短裙（y = 7.2..12.6，上收下放，比例超萌！）
        b.cube("Skirt_tier1", size=(5.5, 2.0, 3.4), offset=(-2.75, 7.25, -1.7),  color=PAL["white"]),
        b.cube("Skirt_tier2", size=(6.6, 2.3, 4.2), offset=(-3.3,  9.1,  -2.1),  color=PAL["white"]),
        b.cube("Skirt_tier3", size=(7.4, 1.1, 4.8), offset=(-3.7,  11.2, -2.4),  color=PAL["white_sh"]),
        # 立体百褶暗影纹
        b.cube("Skirt_pl_L",  size=(0.55, 2.3, 4.28), offset=(1.6,   9.1, -2.14), color=PAL["white_sh"]),
        b.cube("Skirt_pl_R",  size=(0.55, 2.3, 4.28), offset=(-2.15, 9.1, -2.14), color=PAL["white_sh"]),
        b.cube("Skirt_pl_C",  size=(0.55, 2.3, 4.28), offset=(-0.275,9.1, -2.14), color=PAL["white_sh"]),

        # 贴合轻薄靛蓝金边星纹外裙片（微倾 12° 贴合 A 字裙弧度）
        b.cube(
            "Skirt_flap_FL", size=(2.75, 4.3, 0.34), offset=(-1.375, 0.0, -0.17), pos=(1.65, 7.35, -1.95), rot=(-13, 9, -8), color=PAL["navy"],
            children=[
                b.cube("Skirt_flap_FL_g", size=(2.8, 0.32, 0.38), offset=(-1.4, 3.98, -0.19), color=PAL["star_gold"]),
                make_star("Skirt_star_L", pos=(0.75, 2.6, -0.24), scale=0.42),
            ],
        ),
        b.cube(
            "Skirt_flap_FR", size=(2.75, 4.3, 0.34), offset=(-1.375, 0.0, -0.17), pos=(-1.65, 7.35, -1.95), rot=(-13, -9, 8), color=PAL["navy"],
            children=[
                b.cube("Skirt_flap_FR_g", size=(2.8, 0.32, 0.38), offset=(-1.4, 3.98, -0.19), color=PAL["star_gold"]),
                make_star("Skirt_star_R", pos=(-0.75, 2.6, -0.24), scale=0.42),
            ],
        ),
        b.cube("Skirt_flap_B", size=(5.8, 4.0, 0.34), offset=(-2.9, 0.0, -0.17), pos=(0.0, 7.35, 1.95), rot=(14, 0, 0), color=PAL["navy"],
               children=[b.cube("Skirt_flap_B_g", size=(5.85, 0.32, 0.38), offset=(-2.925, 3.68, -0.19), color=PAL["star_gold"])]),

        # 飘逸双条燕尾星辰飘带
        b.cube(
            "Ribbon_L1", size=(1.15, 4.8, 0.3), offset=(-0.575, 0.0, -0.15), pos=(2.75, 7.6, 1.95), rot=(16, -12, -13), color=PAL["navy_hi"],
            children=[
                b.cube("Ribbon_L2", size=(0.85, 3.6, 0.25), offset=(-0.425, 0.0, -0.125), pos=(0.0, 4.6, 0.0), rot=(10, 0, -8), color=PAL["purple"],
                       children=[make_star("Ribbon_star_L", pos=(0.0, 3.6, 0.0), scale=0.42)]),
            ],
        ),
        b.cube(
            "Ribbon_R1", size=(1.15, 4.8, 0.3), offset=(-0.575, 0.0, -0.15), pos=(-2.75, 7.6, 1.95), rot=(16, 12, 13), color=PAL["navy_hi"],
            children=[
                b.cube("Ribbon_R2", size=(0.85, 3.6, 0.25), offset=(-0.425, 0.0, -0.125), pos=(0.0, 4.6, 0.0), rot=(10, 0, 8), color=PAL["purple"],
                       children=[make_star("Ribbon_star_R", pos=(0.0, 3.6, 0.0), scale=0.42)]),
            ],
        ),

        # 纤细优雅 5 节渐变猫尾（温柔 S 曲线，不厚重）
        b.cube(
            "Tail1", size=(1.2, 1.2, 2.7), offset=(-0.6, -0.6, 0.0), pos=(0.0, 8.6, 1.95), rot=(-42.0, 0.0, 0.0), color=PAL["tail_1"],
            children=[
                b.cube("Tail2", size=(1.05, 1.05, 2.55), offset=(-0.525, -0.525, 0.0), pos=(0.0, 0.0, 2.5), rot=(-14.0, 10.0, 0.0), color=PAL["tail_2"],
                       children=[
                           b.cube("Tail3", size=(0.92, 0.92, 2.35), offset=(-0.46, -0.46, 0.0), pos=(0.0, 0.0, 2.35), rot=(22.0, 14.0, 0.0), color=PAL["tail_3"],
                                  children=[
                                      b.cube("Tail4", size=(0.76, 0.76, 2.1), offset=(-0.38, -0.38, 0.0), pos=(0.0, 0.0, 2.15), rot=(32.0, 10.0, 0.0), color=PAL["tail_4"],
                                             children=[
                                                 b.cube("Tail5", size=(0.6, 0.6, 1.75), offset=(-0.3, -0.3, 0.0), pos=(0.0, 0.0, 1.9), rot=(26.0, 6.0, 0.0), color=PAL["tail_5"]),
                                             ]),
                                  ]),
                       ]),
            ],
        ),
    ]

    # ---------- 自然 A-Pose 纤细双臂 + 优雅微喇魔法袖（外展 15°，无缝贴肩！） ----------
    def make_arm(side: str):
        s = 1 if side == "Left" else -1
        # 原版 arm 枢轴在 (±5.0, 2.0, 0)；平移到贴合肩膀 (±3.3, 1.2, 0) 并自然外展 15°！
        shift_x = -s * 1.65
        return [
            b.cube(
                f"{side}_arm_root",
                size=(1.8, 2.4, 1.8),
                offset=(-0.9, -0.4, -0.9),
                pos=(shift_x, -0.8, 0.0),
                rot=(0.0, 0.0, -s * 15.0),
                color=PAL["skin"],
                children=[
                    b.cube(f"{side}_shoulder_puff", size=(2.15, 0.95, 2.15), offset=(-1.075, -0.45, -1.075), color=PAL["white"]),
                    b.cube(f"{side}_sleeve_mid",    size=(2.1,  2.95, 2.2),  offset=(-1.05,  1.5,   -1.1),   color=PAL["navy"]),
                    b.cube(f"{side}_sleeve_gold",   size=(2.2,  0.34, 2.3),  offset=(-1.1,   4.2,   -1.15),  color=PAL["star_gold"]),
                    b.cube(f"{side}_sleeve_cuff",   size=(2.65, 1.9,  2.75), offset=(-1.325, 4.48,  -1.375), color=PAL["white"]),
                    b.cube(f"{side}_sleeve_trim",   size=(2.72, 0.28, 2.82), offset=(-1.36,  6.15,  -1.41),  color=PAL["purple_hi"]),
                    b.cube(f"{side}_hand",          size=(1.6,  1.85, 1.6),  offset=(-0.8,   6.0,   -0.8),   color=PAL["skin"]),
                ],
            ),
        ]

    # ---------- 协调可爱双腿（紧凑 10.2px 腿长，绝不竹竿！）+ 贴合白色堆堆袜 + 幻彩短靴 ----------
    def make_leg(side: str):
        s = 1 if side == "Left" else -1
        shift_x = -s * 0.42
        leg_children = [
            b.cube(f"{side}_sock_band", size=(2.58, 0.36, 2.58), offset=(-1.29, 3.85, -1.29), color=PAL["purple"]),
            b.cube(f"{side}_sock_top",  size=(2.52, 2.1,  2.52), offset=(-1.26, 4.18, -1.26), color=PAL["white"]),
            b.cube(f"{side}_sock_bot",  size=(2.74, 1.65, 2.74), offset=(-1.37, 6.05, -1.37), color=PAL["white_sh"]),
            make_star(f"{side}_leg_star", pos=(s * 1.42, 4.75, 0.0), scale=0.34, rot=(0, 90, 0)),
            b.cube(f"{side}_boot_up",   size=(2.68, 1.7,  3.05), offset=(-1.34, 7.65, -1.7),  color=PAL["navy"]),
            b.cube(f"{side}_boot_bow",  size=(1.15, 0.52, 0.35), offset=(-0.575,7.9,  -1.85), color=PAL["purple_hi"]),
            b.cube(f"{side}_boot_rim",  size=(2.78, 0.28, 3.18), offset=(-1.39, 9.28, -1.76), color=PAL["sole_hi"]),
            b.cube(f"{side}_boot_sole", size=(2.75, 0.82, 3.15), offset=(-1.375,9.48, -1.74), color=PAL["sole"], glow=True),
        ]
        if side == "Right":
            leg_children.append(b.cube("Right_thigh_strap", size=(2.42, 0.4, 2.42), offset=(-1.21, 1.6, -1.21), color=PAL["navy"]))
            leg_children.append(b.cube("Right_thigh_gold",  size=(0.42, 0.4, 0.32), offset=(-0.21, 1.6, -1.32), color=PAL["star_gold"]))

        return [
            b.cube(
                f"{side}_thigh",
                size=(2.28, 4.2, 2.28),
                offset=(-1.14, 0.0, -1.14),
                pos=(shift_x, -1.2, 0.0),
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
        "modelId": "geminicat_kawaii_catgirl_3d",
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
# 5. 柔光无硬线影棚 3D 渲染预览图（直接读取 config.json 真实骨骼树）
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
    light_dir = np.array([-0.34, -0.60, -0.72])
    light_dir /= np.linalg.norm(light_dir)

    face_defs = [
        ((0, 3, 2, 1), "front"),
        ((4, 5, 6, 7), "back"),
        ((0, 1, 5, 4), "top"),
        ((3, 7, 6, 2), "bottom"),
        ((0, 4, 7, 3), "right"),
        ((1, 2, 6, 5), "left"),
    ]
    model_center = np.array([0.0, 5.8, 0.0])

    quads = []
    face_tex = tex.crop((32, 32, 64, 64))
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
                shade = 1.14
            else:
                ndotl = max(0.0, float(np.dot(normal, light_dir)))
                # 二次元柔光（无生硬黑边，靠自然面光差体现立体感！）
                shade = 0.74 + 0.30 * ndotl

            c2d = [(center_xy[0] + pt[0] * scale, center_xy[1] + pt[1] * scale) for pt in p]

            if is_head_base and fname == "front":
                quads.append((depth, "face_grid", p, c2d, shade))
            else:
                shaded = tuple(min(255, int(c * shade)) for c in rgb)
                quads.append((depth, "solid", c2d, shaded))

    quads.sort(key=lambda q: q[0], reverse=True)

    for q in quads:
        if q[1] == "solid":
            _, _, c2d, shaded = q
            # 无生硬黑线描边，像 Minecraft / Blockbench 真实着色一样丝滑柔和！
            draw.polygon(c2d, fill=shaded + (255,))
        else:
            _, _, p3d, _, shade = q
            p00, p01, p11, p10 = p3d[0], p3d[1], p3d[2], p3d[3]
            for py in range(32):
                for px_i in range(32):
                    col = face_px[px_i, py]
                    if col[3] == 0:
                        continue
                    u0, u1 = px_i / 32.0, (px_i + 1) / 32.0
                    v0, v1 = py / 32.0, (py + 1) / 32.0
                    sub = []
                    for (uu, vv) in [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]:
                        pt = (1 - uu) * (1 - vv) * p00 + uu * (1 - vv) * p10 + uu * vv * p11 + (1 - uu) * vv * p01
                        sub.append((center_xy[0] + pt[0] * scale, center_xy[1] + pt[1] * scale))
                    sc = tuple(min(255, int(c * shade)) for c in col[:3]) + (255,)
                    draw.polygon(sub, fill=sc)

    return img


def render_preview_sheet(config: dict, tex: Image.Image):
    """深色 Blockbench 柔光影棚四视图 + 8 套 32x32 超高清萌系表情特写"""
    W, H = 1360, 700
    img = Image.new("RGBA", (W, H), hex_rgba("#141524"))
    draw = ImageDraw.Draw(img)

    draw.rectangle([0, 0, W, 56], fill=hex_rgba("#1D1E36"))
    draw.text((24, 18), "GeminiCat Kawaii 3D CPM Model  |  3.3-Head Moe Proportions + Lush Wavy Hair + 32x32 HD Eyes + Slim Cat Tail", fill=hex_rgba("#F2F4FF"))

    draw.rounded_rectangle([20, 74, 920, 668], radius=16, fill=hex_rgba("#1A1C2E"), outline=hex_rgba("#323659"), width=2)
    for gx in range(40, 910, 36):
        draw.line([(gx, 110), (gx, 620)], fill=hex_rgba("#22253C"), width=1)
    for gy in range(110, 620, 36):
        draw.line([(40, gy), (900, gy)], fill=hex_rgba("#22253C"), width=1)
    draw.text((40, 88), "Soft-Shaded 3D Studio Render (from gemini_cat_model.cpmproject)  |  Ref: bilibili BV1ax1XzNEHV", fill=hex_rgba("#B9C0EA"))

    boxes = collect_world_boxes(config)
    views = [
        ("Front",         0,  4,  13.5, (152, 376)),
        ("3/4 Front",   -24,  7,  13.5, (374, 376)),
        ("Side (Tail)", -86,  5,  13.4, (592, 376)),
        ("3/4 Back",   -152,  7,  13.5, (804, 376)),
    ]
    for label, yaw, pitch, sc, center in views:
        draw.ellipse([center[0] - 48, 592, center[0] + 48, 610], fill=hex_rgba("#0E101D"))
        v_img = render_3d_view(boxes, tex, (W, H), yaw, pitch, sc, center)
        img.alpha_composite(v_img)
        draw.text((center[0] - 28, 624), label, fill=hex_rgba("#C8CEF5"))

    draw.rounded_rectangle([940, 74, 1340, 668], radius=16, fill=hex_rgba("#1A1C2E"), outline=hex_rgba("#323659"), width=2)
    draw.text((960, 88), "8 HD 32x32 Moe Expressions", fill=hex_rgba("#B9C0EA"))

    expr_names = [
        ("happy",    "Happy ^w^"),
        ("shy",      "Shy Blush"),
        ("starry",   "Starry (Glow)"),
        ("question", "Question ?"),
        ("sing",     "Singing >w<"),
        ("cry",      "Cry T_T"),
        ("angry",    "Angry"),
        ("sleepy",   "Sleepy Zzz"),
    ]
    fscale = 3  # 32 * 3 = 96px
    for idx, (key, label) in enumerate(expr_names):
        col = idx % 2
        row = idx // 2
        fx = 974 + col * 176
        fy = 122 + row * 134
        face_tile = tex.crop((32, 32, 64, 64)).copy()
        ex_x = (idx % 4) * 32
        ex_y = 128 + (idx // 4) * 32
        expr_tile = tex.crop((ex_x, ex_y, ex_x + 32, ex_y + 32)).copy()
        face_tile.alpha_composite(expr_tile)
        face_big = face_tile.resize((32 * fscale, 32 * fscale), Image.NEAREST)
        draw.rounded_rectangle([fx - 8, fy - 6, fx + 104, fy + 118], radius=10, fill=hex_rgba("#242742"), outline=hex_rgba("#3B4068"))
        img.alpha_composite(face_big, (fx, fy))
        draw.text((fx + 6, fy + 99), label, fill=hex_rgba("#E4E8FF"))

    img.save(PREVIEW_OUT)


def main():
    CPM_DIR.mkdir(parents=True, exist_ok=True)
    tex = build_cpm_texture()
    tex.save(TEXTURE_OUT)
    config, ids = build_kawaii_catgirl_config()
    anims = build_cpm_animations(ids)
    build_cpm_project_zip(config, anims)
    render_preview_sheet(config, tex)
    print(f"Generated kawaii 3D CPM assets ({len(ids)} 3D cubes, {len(anims)} animations):")
    print(f"  - {TEXTURE_OUT}")
    print(f"  - {PROJECT_OUT}")
    print(f"  - {PREVIEW_OUT}")


if __name__ == "__main__":
    main()
