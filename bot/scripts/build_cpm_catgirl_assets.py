#!/usr/bin/env python3
"""
生成 GeminiCat 全立体精雕二次元猫娘 CPM 模型资产（官方 CPM v1 完整兼容规范）：
- assets/cpm/gemini_cat_cpm_texture.png (128x128 精绘异色瞳基底 + 8套透明面部表情层)
- assets/cpm/gemini_cat_model.cpmproject (官方 CPM v1 规范 ZIP：含立体多层猫耳、三层刘海与呆毛、
  5束渐变波浪长后发、双丸子头+发光四芒星发饰、立体喇叭魔法袖、6片外扩百褶裙+星纹外裙、
  双条星辰燕尾飘带、白色堆堆袜+幻彩厚底短靴、纤细5节S型渐变猫尾、待机呼吸摆尾动画+12套情绪动作)
- assets/cpm/gemini_cat_cpm_preview.png (基于真实 3D 模型骨骼树的多角度光影渲染预览图 + 8表情特写)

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
BASE_SKIN_PATH = REPO_ROOT / "assets" / "skins" / "gemini_mc_skin_slim.png"
CPM_DIR = REPO_ROOT / "assets" / "cpm"
TEXTURE_OUT = CPM_DIR / "gemini_cat_cpm_texture.png"
PROJECT_OUT = CPM_DIR / "gemini_cat_model.cpmproject"
PREVIEW_OUT = CPM_DIR / "gemini_cat_cpm_preview.png"

# =============================================================================
# 1. 调色板（取自紫发异色瞳猫娘原案，针对 3D 光影层次优化）
# =============================================================================
PAL = {
    "hair_top": "7C96F8",       # 顶部蓝紫
    "hair_mid": "9B8BF8",       # 中段薰衣草紫
    "hair_low": "C88CF9",       # 下段浅紫粉
    "hair_tip": "F0A8FF",       # 发梢梦幻粉紫
    "hair_hi":  "AABDFD",       # 发丝高光
    "hair_sh":  "5E70CC",       # 发丝阴影
    "ear_out":  "7D95F5",       # 猫耳外侧蓝紫
    "ear_tip":  "697EE0",       # 猫耳尖深蓝紫
    "ear_in":   "F9C4DF",       # 猫耳粉白内耳
    "ear_fluff":"FFF2F8",       # 耳内白绒毛
    "star_gold":"F7D87C",       # 四芒星金边
    "star_core":"C6B2FF",       # 四芒星紫晶核
    "star_cyan":"94E2FF",       # 四芒星冰蓝高光
    "navy":     "282757",       # 星空深靛蓝服饰
    "navy_hi":  "3B3A78",       # 靛蓝亮部
    "purple":   "9666F2",       # 紫色束腰/飘带渐变
    "white":    "F9F8FF",       # 纯白裙摆/堆堆袜/荷叶袖口
    "white_sh": "E2DFF4",       # 白色褶皱阴影
    "skin":     "FFE5D9",       # 柔和白皙肤色
    "sole":     "9ED6FF",       # 幻彩厚底鞋底
    "sole_hi":  "E3B0FF",       # 幻彩鞋底紫粉边
    "tail_1":   "7B95F2",       # 猫尾第1节 蓝紫
    "tail_2":   "968CF5",       # 猫尾第2节 紫蓝
    "tail_3":   "B68BF8",       # 猫尾第3节 薰衣草粉
    "tail_4":   "D894FB",       # 猫尾第4节 梦幻浅粉
    "tail_5":   "F4B2FF",       # 猫尾尖 樱花粉紫
}


def hex_rgba(h: str, a: int = 255):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def vec3(x=0.0, y=0.0, z=0.0):
    return {"x": round(float(x), 4), "y": round(float(y), 4), "z": round(float(z), 4)}


# =============================================================================
# 2. 生成 128x128 CPM 扩展贴图（优化基底 + 8 套面部表情覆层）
# =============================================================================
def build_cpm_texture() -> Image.Image:
    canvas = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    if BASE_SKIN_PATH.exists():
        base = Image.open(BASE_SKIN_PATH).convert("RGBA")
        canvas.paste(base, (0, 0))

    px = canvas.load()
    skin_tone = hex_rgba("#FFE5D9")
    blush_soft = hex_rgba("#FF8EB3", 175)
    blush_deep = hex_rgba("#FF6294", 225)
    eye_line = hex_rgba("#463266")
    eye_pink = hex_rgba("#EC4899")
    eye_gold = hex_rgba("#F5B731")
    star_hi = hex_rgba("#FFF59D")
    mouth_pink = hex_rgba("#E86A8C")
    mouth_open = hex_rgba("#FF9CB6")
    tear_blue = hex_rgba("#7CE2FF")
    angry_red = hex_rgba("#FF4D6D")

    # 精修正面脸颊微红与高光（保持原案异色瞳：右眼玫瑰粉、左眼琥珀金）
    # 脸部区域在 (8, 8) ~ (15, 15)
    def set_face(dx, dy, col):
        px[8 + dx, 8 + dy] = col

    # 确保清透肌肤底色与清澈异色瞳
    for y in range(2, 8):
        for x in range(0, 8):
            set_face(x, y, skin_tone)
    # 额头刘海过渡
    for x in range(8):
        set_face(x, 0, hex_rgba("#7C96F8"))
        set_face(x, 1, hex_rgba("#8A9DF9"))
    set_face(0, 2, hex_rgba("#8A9DF9"))
    set_face(3, 2, hex_rgba("#8A9DF9"))
    set_face(7, 2, hex_rgba("#8A9DF9"))
    # 右眼 (dx=1..2, dy=4..5) 玫瑰粉异色瞳 + 白色星光高光
    set_face(1, 3, eye_line)
    set_face(2, 3, eye_line)
    set_face(1, 4, hex_rgba("#FFFFFF"))
    set_face(2, 4, eye_pink)
    set_face(1, 5, eye_pink)
    set_face(2, 5, hex_rgba("#FF8EC6"))
    # 左眼 (dx=5..6, dy=4..5) 琥珀金异色瞳 + 白色星光高光
    set_face(5, 3, eye_line)
    set_face(6, 3, eye_line)
    set_face(5, 4, eye_gold)
    set_face(6, 4, hex_rgba("#FFFFFF"))
    set_face(5, 5, hex_rgba("#FFE07A"))
    set_face(6, 5, eye_gold)
    # 浅浅腮红与可爱小嘴
    set_face(0, 6, hex_rgba("#FFC6D6"))
    set_face(7, 6, hex_rgba("#FFC6D6"))
    set_face(3, 6, mouth_pink)
    set_face(4, 6, mouth_pink)

    # 8 套 8x8 透明面部表情叠加层（放在 y=64 行，每套占 10px 宽，uv 映射清晰）
    def draw_expr(slot_idx: int, pixels: dict):
        ox = slot_idx * 10
        oy = 64
        for (dx, dy), col in pixels.items():
            px[ox + dx, oy + dy] = col

    # 0: happy (温柔眯眼笑 ^ ^ + 浅红晕)
    draw_expr(0, {
        (1, 3): skin_tone, (2, 3): skin_tone, (5, 3): skin_tone, (6, 3): skin_tone,
        (1, 4): skin_tone, (2, 4): eye_line,  (5, 4): eye_line,  (6, 4): skin_tone,
        (1, 5): eye_line,  (2, 5): skin_tone, (5, 5): skin_tone, (6, 5): eye_line,
        (0, 6): blush_soft, (1, 6): blush_soft, (6, 6): blush_soft, (7, 6): blush_soft,
        (3, 6): mouth_pink, (4, 6): mouth_pink, (3, 7): mouth_open, (4, 7): mouth_open,
    })

    # 1: shy (大片红晕害羞 + 微微撇嘴)
    draw_expr(1, {
        (0, 6): blush_deep, (1, 6): blush_deep, (2, 6): blush_soft,
        (5, 6): blush_soft, (6, 6): blush_deep, (7, 6): blush_deep,
        (3, 6): skin_tone, (4, 6): skin_tone,
        (3, 7): mouth_pink, (4, 7): mouth_pink,
    })

    # 2: starry (发光星星眼 + 开心大笑)
    draw_expr(2, {
        (1, 4): eye_pink, (2, 4): star_hi, (1, 5): star_hi, (2, 5): eye_pink,
        (5, 4): star_hi, (6, 4): eye_gold, (5, 5): eye_gold, (6, 5): star_hi,
        (0, 6): blush_soft, (1, 6): blush_soft, (6, 6): blush_soft, (7, 6): blush_soft,
        (3, 6): mouth_pink, (4, 6): mouth_pink, (3, 7): mouth_open, (4, 7): mouth_open,
    })

    # 3: question (呆萌惊讶 + 小 O 嘴)
    draw_expr(3, {
        (1, 4): hex_rgba("#FFFFFF"), (2, 4): eye_pink, (1, 5): eye_pink, (2, 5): hex_rgba("#FFFFFF"),
        (5, 4): eye_gold, (6, 4): hex_rgba("#FFFFFF"), (5, 5): hex_rgba("#FFFFFF"), (6, 5): eye_gold,
        (3, 6): mouth_pink, (4, 6): mouth_pink, (3, 7): mouth_pink,
    })

    # 4: sing (开心眯眼唱歌)
    draw_expr(4, {
        (1, 3): skin_tone, (2, 3): skin_tone, (5, 3): skin_tone, (6, 3): skin_tone,
        (1, 4): skin_tone, (2, 4): eye_line,  (5, 4): eye_line,  (6, 4): skin_tone,
        (1, 5): eye_line,  (2, 5): skin_tone, (5, 5): skin_tone, (6, 5): eye_line,
        (0, 6): blush_soft, (7, 6): blush_soft,
        (3, 6): mouth_pink, (4, 6): mouth_pink, (3, 7): mouth_open, (4, 7): mouth_open,
    })

    # 5: cry (委屈眼泪汪汪)
    draw_expr(5, {
        (1, 3): eye_line, (2, 3): skin_tone, (5, 3): skin_tone, (6, 3): eye_line,
        (1, 5): tear_blue, (1, 6): tear_blue,
        (6, 5): tear_blue, (6, 6): tear_blue,
        (3, 6): skin_tone, (4, 6): skin_tone,
        (3, 7): eye_line, (4, 7): eye_line,
    })

    # 6: angry (气鼓鼓倒八字眉)
    draw_expr(6, {
        (1, 3): eye_line, (2, 4): eye_line,
        (5, 4): eye_line, (6, 3): eye_line,
        (0, 6): blush_soft, (7, 6): blush_soft,
        (3, 6): angry_red, (4, 6): angry_red,
    })

    # 7: sleepy (困倦闭眼打盹)
    draw_expr(7, {
        (1, 3): skin_tone, (2, 3): skin_tone, (5, 3): skin_tone, (6, 3): skin_tone,
        (1, 4): skin_tone, (2, 4): skin_tone, (5, 4): skin_tone, (6, 4): skin_tone,
        (1, 5): eye_line,  (2, 5): eye_line,  (5, 5): eye_line,  (6, 5): eye_line,
        (3, 6): skin_tone, (4, 6): skin_tone,
        (3, 7): mouth_pink,
    })

    return canvas


# =============================================================================
# 3. CPM 官方 v1 骨骼构建工具
# =============================================================================
class CpmBuilder:
    def __init__(self):
        self._next_id = 1001
        self.ids = {}  # name -> storeID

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

    def root(self, part_id: str, children, show=True):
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


def build_sculpted_catgirl_config():
    """
    构建全立体二次元猫娘 CPM v1 config.json：
    - 头部：多层尖猫耳 + 呆毛 + 3层刘海 + 2条弯曲鬓发 + 双丸子头 + 发光四芒星发饰 + 5束3段渐变波浪长后发 + 8套表情层
    - 身体：星空立领 + 发光胸口四芒星 + 紫色束腰丝带 + 6片外扩百褶白裙 + 靛蓝金边星纹外裙 + 双条燕尾星辰飘带 + 纤细5节渐变猫尾
    - 双臂：立体靛蓝金边宽喇叭魔法袖 + 白色荷叶袖口
    - 双腿：右腿腿环 + 立体蓬松白色堆堆袜 + 幻彩厚底星光短靴
    """
    b = CpmBuilder()

    # ---------- 立体尖猫耳（每只由外耳基座+中段+尖梢+粉白内耳+绒毛组成） ----------
    def make_ear(side: str):
        s = 1 if side == "Left" else -1
        return b.cube(
            f"{side}_ear",
            size=(2.6, 2.2, 1.3),
            offset=(-1.3, -2.1, -0.65),
            pos=(s * 2.9, -7.7, -0.4),
            rot=(8.0, -s * 14.0, s * 20.0),
            color=PAL["ear_out"],
            children=[
                b.cube(
                    f"{side}_ear_mid",
                    size=(1.9, 1.6, 1.05),
                    offset=(-0.95, -1.5, -0.52),
                    pos=(0.0, -2.0, 0.05),
                    rot=(4.0, 0.0, -s * 4.0),
                    color=PAL["ear_out"],
                    children=[
                        b.cube(
                            f"{side}_ear_tip",
                            size=(1.1, 1.1, 0.75),
                            offset=(-0.55, -1.0, -0.37),
                            pos=(0.0, -1.45, 0.05),
                            rot=(5.0, 0.0, -s * 4.0),
                            color=PAL["ear_tip"],
                        ),
                    ],
                ),
                b.cube(
                    f"{side}_ear_inner",
                    size=(1.65, 2.1, 0.28),
                    offset=(-0.82, -2.1, -0.76),
                    pos=(0.0, -0.2, 0.0),
                    color=PAL["ear_in"],
                ),
                b.cube(
                    f"{side}_ear_inner_tip",
                    size=(0.95, 1.1, 0.24),
                    offset=(-0.47, -1.05, -0.64),
                    pos=(0.0, -2.2, 0.05),
                    color=PAL["ear_in"],
                ),
                b.cube(
                    f"{side}_ear_fluff",
                    size=(1.2, 0.55, 0.45),
                    offset=(-0.6, -0.5, -0.82),
                    pos=(0.0, -0.1, 0.0),
                    color=PAL["ear_fluff"],
                ),
            ],
        )

    # ---------- 发光四芒星发饰 ----------
    def make_star_ornament(name: str, pos, scale=1.0, rot=(0, 0, 0)):
        return b.cube(
            name,
            size=(2.2 * scale, 0.55 * scale, 0.45 * scale),
            offset=(-1.1 * scale, -0.275 * scale, -0.225 * scale),
            pos=pos,
            rot=rot,
            color=PAL["star_gold"],
            glow=True,
            children=[
                b.cube(
                    f"{name}_v",
                    size=(0.55 * scale, 2.2 * scale, 0.45 * scale),
                    offset=(-0.275 * scale, -1.1 * scale, -0.225 * scale),
                    color=PAL["star_gold"],
                    glow=True,
                ),
                b.cube(
                    f"{name}_core",
                    size=(1.15 * scale, 1.15 * scale, 0.55 * scale),
                    offset=(-0.575 * scale, -0.575 * scale, -0.275 * scale),
                    rot=(0, 0, 45),
                    color=PAL["star_core"],
                    glow=True,
                ),
                b.cube(
                    f"{name}_hi",
                    size=(0.6 * scale, 0.6 * scale, 0.62 * scale),
                    offset=(-0.3 * scale, -0.3 * scale, -0.31 * scale),
                    color=PAL["star_cyan"],
                    glow=True,
                ),
            ],
        )

    # ---------- 5 束层次渐变波浪长后发（蓝紫 -> 薰衣草紫 -> 梦幻粉紫卷梢） ----------
    def make_back_hair_lock(name: str, x_pos: float, width: float, flare_z: float, length_scale: float = 1.0):
        return b.cube(
            f"{name}_top",
            size=(width, 5.2 * length_scale, 1.45),
            offset=(-width / 2, 0.0, -0.35),
            pos=(x_pos, -7.4, 3.85),
            rot=(6.0, 0.0, flare_z),
            color=PAL["hair_top"],
            children=[
                b.cube(
                    f"{name}_mid",
                    size=(width * 1.06, 5.5 * length_scale, 1.3),
                    offset=(-width * 1.06 / 2, 0.0, -0.3),
                    pos=(0.0, 4.9 * length_scale, 0.0),
                    rot=(4.0, 0.0, flare_z * 0.55),
                    color=PAL["hair_mid"],
                    children=[
                        b.cube(
                            f"{name}_low",
                            size=(width * 1.12, 4.7 * length_scale, 1.15),
                            offset=(-width * 1.12 / 2, 0.0, -0.25),
                            pos=(0.0, 5.2 * length_scale, 0.0),
                            rot=(3.0, 0.0, flare_z * 0.45),
                            color=PAL["hair_low"],
                            children=[
                                b.cube(
                                    f"{name}_tip",
                                    size=(width * 0.92, 3.2 * length_scale, 1.0),
                                    offset=(-width * 0.92 / 2, 0.0, -0.2),
                                    pos=(0.0, 4.4 * length_scale, 0.0),
                                    rot=(-16.0, 0.0, flare_z * 0.6),
                                    color=PAL["hair_tip"],
                                ),
                            ],
                        ),
                    ],
                ),
            ],
        )

    # ---------- 头部所有立体部件 ----------
    head_children = [
        # 立体头顶发冠 + 两侧/后脑全包发层（彻底包裹头部侧面与后脑，发量丰盈立体）
        b.cube("Hair_crown",    size=(8.7, 1.8, 8.7), offset=(-4.35, -8.55, -4.35), color=PAL["hair_top"]),
        b.cube("Hair_crown_hi", size=(6.8, 0.55, 2.2), offset=(-3.4, -8.75, -2.5), color=PAL["hair_hi"]),
        b.cube("Hair_side_L",   size=(0.8, 7.6, 7.2), offset=(3.85, -7.8, -3.1), color=PAL["hair_top"]),
        b.cube("Hair_side_R",   size=(0.8, 7.6, 7.2), offset=(-4.65, -7.8, -3.1), color=PAL["hair_top"]),
        b.cube("Hair_back_cap", size=(8.6, 8.0, 1.0), offset=(-4.3, -7.9, 3.4), color=PAL["hair_top"]),

        # 立体呆毛 Ahoge
        b.cube(
            "Ahoge_base",
            size=(0.75, 2.1, 0.75),
            offset=(-0.375, -2.0, -0.375),
            pos=(0.2, -8.4, -0.8),
            rot=(-14.0, 0.0, 16.0),
            color=PAL["hair_hi"],
            children=[
                b.cube(
                    "Ahoge_tip",
                    size=(0.55, 1.6, 0.55),
                    offset=(-0.275, -1.5, -0.275),
                    pos=(0.0, -1.85, 0.0),
                    rot=(-22.0, 0.0, 26.0),
                    color=PAL["hair_mid"],
                ),
            ],
        ),

        # 立体猫耳（左右）
        make_ear("Left"),
        make_ear("Right"),

        # 立体双侧丸子头 + 发光四芒星发饰
        b.cube(
            "Left_bun",
            size=(2.3, 2.3, 2.1),
            offset=(-1.15, -1.15, -1.05),
            pos=(4.65, -5.8, 0.8),
            rot=(0, 0, -10),
            color=PAL["hair_top"],
            children=[
                b.cube("Left_bun_ring", size=(1.7, 1.7, 2.4), offset=(-0.85, -0.85, -1.2), color=PAL["hair_hi"]),
                make_star_ornament("Star_hairpin_L", pos=(0.4, -0.2, -1.25), scale=1.05, rot=(0, -18, 12)),
            ],
        ),
        b.cube(
            "Right_bun",
            size=(2.3, 2.3, 2.1),
            offset=(-1.15, -1.15, -1.05),
            pos=(-4.65, -5.8, 0.8),
            rot=(0, 0, 10),
            color=PAL["hair_top"],
            children=[
                b.cube("Right_bun_ring", size=(1.7, 1.7, 2.4), offset=(-0.85, -0.85, -1.2), color=PAL["hair_hi"]),
                make_star_ornament("Star_hairpin_R", pos=(-0.3, -0.1, -1.2), scale=0.62, rot=(0, 18, -12)),
            ],
        ),

        # 立体三层刘海（不挡异色瞳，层次分明）
        b.cube("Bang_center", size=(1.8, 2.7, 0.85), offset=(-0.9, 0.0, -0.45), pos=(0.0, -7.9, -4.15), rot=(-10, 0, 4), color=PAL["hair_hi"]),
        b.cube("Bang_left",   size=(2.5, 2.4, 0.85), offset=(-1.25, 0.0, -0.45), pos=(2.4, -8.0, -4.12), rot=(-8, 10, -14), color=PAL["hair_top"]),
        b.cube("Bang_right",  size=(2.5, 2.4, 0.85), offset=(-1.25, 0.0, -0.45), pos=(-2.4, -8.0, -4.12), rot=(-8, -10, 14), color=PAL["hair_top"]),

        # 立体修饰脸颊弯曲鬓发（左右2段渐变）
        b.cube(
            "Sidelock_L1",
            size=(1.35, 6.2, 1.35),
            offset=(-0.675, 0.0, -0.675),
            pos=(4.35, -7.2, -2.55),
            rot=(-6, 0, -5),
            color=PAL["hair_top"],
            children=[
                b.cube("Sidelock_L2", size=(1.15, 4.6, 1.1), offset=(-0.575, 0.0, -0.55), pos=(0.0, 5.9, 0.0), rot=(-10, 0, 8), color=PAL["hair_tip"]),
            ],
        ),
        b.cube(
            "Sidelock_R1",
            size=(1.35, 6.2, 1.35),
            offset=(-0.675, 0.0, -0.675),
            pos=(-4.35, -7.2, -2.55),
            rot=(-6, 0, 5),
            color=PAL["hair_top"],
            children=[
                b.cube("Sidelock_R2", size=(1.15, 4.6, 1.1), offset=(-0.575, 0.0, -0.55), pos=(0.0, 5.9, 0.0), rot=(-10, 0, -8), color=PAL["hair_tip"]),
            ],
        ),

        # 5 束层次渐变波浪长后发
        make_back_hair_lock("BackHair_C",  0.0,  3.2,  0.0, 1.05),
        make_back_hair_lock("BackHair_L1", 2.5,  2.5, -5.0, 1.00),
        make_back_hair_lock("BackHair_R1",-2.5,  2.5,  5.0, 1.00),
        make_back_hair_lock("BackHair_L2", 4.1,  2.0,-10.0, 0.90),
        make_back_hair_lock("BackHair_R2",-4.1,  2.0, 10.0, 0.90),

        # 8 套透明面部表情叠加层（与 12 套情绪动作精准联动；星星眼开启 glow 发光！）
        *[
            b.cube(
                f"Expr_{ename}",
                size=(8.0, 8.0, 0.05),
                offset=(-4.0, -8.0, -4.08),
                texture=True,
                u=idx * 10,
                v=64,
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

    # ---------- 身体立体星空服饰 + 6片百褶裙 + 燕尾飘带 + 纤细5节渐变猫尾 ----------
    body_children = [
        # 立体星空上衣与金边领口
        b.cube("Bodice_front", size=(8.4, 5.6, 4.5), offset=(-4.2, 0.2, -2.25), color=PAL["navy"]),
        b.cube("Collar_trim",  size=(6.2, 0.8, 4.7), offset=(-3.1, 0.1, -2.35), color=PAL["star_gold"]),
        b.cube("Collar_white", size=(4.4, 1.2, 0.4), offset=(-2.2, 0.8, -2.42), color=PAL["white"]),
        # 胸口发光四芒星徽章
        make_star_ornament("Chest_star", pos=(0.0, 2.9, -2.45), scale=0.72),

        # 紫色星光束腰丝带
        b.cube("Waist_sash",      size=(8.5, 2.0, 4.6), offset=(-4.25, 7.2, -2.3), color=PAL["purple"]),
        b.cube("Waist_gold_trim", size=(8.6, 0.45, 4.7), offset=(-4.3, 7.1, -2.35), color=PAL["star_gold"]),
        b.cube("Waist_bow_L",     size=(1.8, 1.2, 0.5), offset=(-0.9, -0.6, -0.25), pos=(1.1, 8.2, -2.45), rot=(0, -12, -16), color=PAL["purple"]),
        b.cube("Waist_bow_R",     size=(1.8, 1.2, 0.5), offset=(-0.9, -0.6, -0.25), pos=(-1.1, 8.2, -2.45), rot=(0, 12, 16), color=PAL["purple"]),

        # 6 片外扩立体白色百褶短裙（围绕髋部温柔撑开）
        b.cube("Skirt_white_F", size=(8.8, 5.2, 1.0), offset=(-4.4, 0.0, -0.5), pos=(0.0, 9.2, -2.2), rot=(-22, 0, 0), color=PAL["white"]),
        b.cube("Skirt_white_B", size=(8.8, 5.2, 1.0), offset=(-4.4, 0.0, -0.5), pos=(0.0, 9.2,  2.2), rot=(22, 0, 0),  color=PAL["white_sh"]),
        b.cube("Skirt_white_L", size=(1.0, 5.2, 5.6), offset=(-0.5, 0.0, -2.8), pos=(4.2, 9.2,  0.0), rot=(0, 0, -24), color=PAL["white"]),
        b.cube("Skirt_white_R", size=(1.0, 5.2, 5.6), offset=(-0.5, 0.0, -2.8), pos=(-4.2, 9.2, 0.0), rot=(0, 0, 24),  color=PAL["white"]),

        # 外层靛蓝金边星纹裙片（叠在白色百褶裙外，还原原案分层感）
        b.cube(
            "Skirt_over_FL",
            size=(3.8, 4.3, 0.55),
            offset=(-1.9, 0.0, -0.27),
            pos=(2.3, 9.0, -2.45),
            rot=(-26, 12, -10),
            color=PAL["navy"],
            children=[
                b.cube("Skirt_over_FL_gold", size=(3.9, 0.45, 0.62), offset=(-1.95, 3.9, -0.31), color=PAL["star_gold"]),
                make_star_ornament("Skirt_star_L", pos=(1.2, 2.8, -0.32), scale=0.45),
            ],
        ),
        b.cube(
            "Skirt_over_FR",
            size=(3.8, 4.3, 0.55),
            offset=(-1.9, 0.0, -0.27),
            pos=(-2.3, 9.0, -2.45),
            rot=(-26, -12, 10),
            color=PAL["navy"],
            children=[
                b.cube("Skirt_over_FR_gold", size=(3.9, 0.45, 0.62), offset=(-1.95, 3.9, -0.31), color=PAL["star_gold"]),
                make_star_ornament("Skirt_star_R", pos=(-1.2, 2.8, -0.32), scale=0.45),
            ],
        ),

        # 双条飘逸星尾燕尾飘带 + 尾端发光星辰挂坠
        b.cube(
            "Ribbon_L1",
            size=(1.7, 6.2, 0.45),
            offset=(-0.85, 0.0, -0.22),
            pos=(3.8, 9.4, 2.3),
            rot=(22, -16, -16),
            color=PAL["navy_hi"],
            children=[
                b.cube(
                    "Ribbon_L2",
                    size=(1.25, 4.8, 0.4),
                    offset=(-0.62, 0.0, -0.2),
                    pos=(0.0, 5.9, 0.0),
                    rot=(14, 0, -10),
                    color=PAL["purple"],
                    children=[
                        make_star_ornament("Ribbon_star_L", pos=(0.0, 4.8, 0.0), scale=0.48),
                    ],
                ),
            ],
        ),
        b.cube(
            "Ribbon_R1",
            size=(1.7, 6.2, 0.45),
            offset=(-0.85, 0.0, -0.22),
            pos=(-3.8, 9.4, 2.3),
            rot=(22, 16, 16),
            color=PAL["navy_hi"],
            children=[
                b.cube(
                    "Ribbon_R2",
                    size=(1.25, 4.8, 0.4),
                    offset=(-0.62, 0.0, -0.2),
                    pos=(0.0, 5.9, 0.0),
                    rot=(14, 0, 10),
                    color=PAL["purple"],
                    children=[
                        make_star_ornament("Ribbon_star_R", pos=(0.0, 4.8, 0.0), scale=0.48),
                    ],
                ),
            ],
        ),

        # 纤细优雅 5 节渐变猫尾（严格贴合原案细长 S 型曲线，不做大狐狸尾！）
        b.cube(
            "Tail1",
            size=(1.5, 1.5, 3.2),
            offset=(-0.75, -0.75, 0.0),
            pos=(0.0, 10.2, 2.2),
            rot=(-46.0, 0.0, 0.0),
            color=PAL["tail_1"],
            children=[
                b.cube(
                    "Tail2",
                    size=(1.35, 1.35, 3.0),
                    offset=(-0.675, -0.675, 0.0),
                    pos=(0.0, 0.0, 2.95),
                    rot=(-14.0, 10.0, 0.0),
                    color=PAL["tail_2"],
                    children=[
                        b.cube(
                            "Tail3",
                            size=(1.2, 1.2, 2.8),
                            offset=(-0.6, -0.6, 0.0),
                            pos=(0.0, 0.0, 2.75),
                            rot=(20.0, 14.0, 0.0),
                            color=PAL["tail_3"],
                            children=[
                                b.cube(
                                    "Tail4",
                                    size=(1.05, 1.05, 2.5),
                                    offset=(-0.525, -0.525, 0.0),
                                    pos=(0.0, 0.0, 2.55),
                                    rot=(32.0, 10.0, 0.0),
                                    color=PAL["tail_4"],
                                    children=[
                                        b.cube(
                                            "Tail5",
                                            size=(0.85, 0.85, 2.1),
                                            offset=(-0.425, -0.425, 0.0),
                                            pos=(0.0, 0.0, 2.25),
                                            rot=(26.0, 6.0, 0.0),
                                            color=PAL["tail_5"],
                                        ),
                                    ],
                                ),
                            ],
                        ),
                    ],
                ),
            ],
        ),
    ]

    # ---------- 双臂：宽大立体喇叭魔法袖（靛蓝金边 + 白色荷叶袖口） ----------
    def make_sleeve(side: str):
        s = 1 if side == "Left" else -1
        # Slim arm box: Left is x=[-1..2], Right is x=[-2..1], y=[-2..10], z=[-2..2]
        cx = 0.5 if side == "Left" else -0.5
        return [
            b.cube(
                f"{side}_sleeve_upper",
                size=(3.6, 4.4, 4.6),
                offset=(cx - 1.8, 1.2, -2.3),
                color=PAL["navy"],
            ),
            b.cube(
                f"{side}_sleeve_gold",
                size=(3.8, 0.5, 4.8),
                offset=(cx - 1.9, 5.2, -2.4),
                color=PAL["star_gold"],
            ),
            b.cube(
                f"{side}_sleeve_flare",
                size=(4.5, 3.4, 5.4),
                offset=(-2.25, 0.0, -2.7),
                pos=(cx + s * 0.25, 5.5, 0.0),
                rot=(0.0, 0.0, -s * 8.0),
                color=PAL["white"],
                children=[
                    b.cube(
                        f"{side}_sleeve_trim",
                        size=(4.65, 0.45, 5.55),
                        offset=(-2.325, 3.0, -2.775),
                        color=PAL["purple"],
                    ),
                ],
            ),
        ]

    # ---------- 双腿：右腿腿环 + 立体蓬松白色堆堆袜 + 幻彩厚底短靴 ----------
    def make_leg_parts(side: str):
        s = 1 if side == "Left" else -1
        parts = [
            # 立体蓬松堆堆袜（上褶+下褶外扩）
            b.cube(f"{side}_legwarmer_top", size=(4.6, 2.2, 4.6), offset=(-2.3, 5.0, -2.3), color=PAL["white"]),
            b.cube(f"{side}_legwarmer_bot", size=(4.9, 2.4, 4.9), offset=(-2.45, 6.9, -2.45), color=PAL["white_sh"]),
            b.cube(f"{side}_legwarmer_band", size=(4.75, 0.45, 4.75), offset=(-2.375, 4.9, -2.375), color=PAL["purple"]),
            make_star_ornament(f"{side}_leg_star", pos=(s * 2.45, 6.0, 0.0), scale=0.38, rot=(0, 90, 0)),
            # 立体深靛蓝短靴 + 幻彩发光厚底
            b.cube(f"{side}_boot_upper", size=(4.5, 1.9, 4.8), offset=(-2.25, 9.1, -2.55), color=PAL["navy"]),
            b.cube(f"{side}_boot_sole",  size=(4.7, 1.25, 5.1), offset=(-2.35, 10.85, -2.7), color=PAL["sole"], glow=True),
            b.cube(f"{side}_boot_sole_rim", size=(4.8, 0.35, 5.2), offset=(-2.4, 10.75, -2.75), color=PAL["sole_hi"]),
        ]
        if side == "Right":
            parts.append(b.cube("Right_thigh_strap", size=(4.35, 0.65, 4.35), offset=(-2.175, 1.6, -2.175), color=PAL["navy"]))
            parts.append(b.cube("Right_thigh_gold",  size=(0.6, 0.6, 0.45), offset=(-0.3, 1.6, -2.35), color=PAL["star_gold"]))
        return parts

    config = {
        "version": 1,
        "skinType": "slim",
        "skinSize": {"x": 128, "y": 128},
        "textures": {
            "skin": {
                "customGridSize": False,
                "anim": [],
            }
        },
        "modelId": "geminicat_purple_catgirl_3d",
        "hideHeadIfSkull": True,
        "removeArmorOffset": True,
        "enableInvisGlow": False,
        "elements": [
            b.root("head", head_children, show=True),
            b.root("body", body_children, show=True),
            b.root("left_arm", make_sleeve("Left"), show=True),
            b.root("right_arm", make_sleeve("Right"), show=True),
            b.root("left_leg", make_leg_parts("Left"), show=True),
            b.root("right_leg", make_leg_parts("Right"), show=True),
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

    # 1) 待机自然循环动画：细长猫尾轻柔 S 型摇摆 + 猫耳微抖 + 呆毛轻晃 + 飘带微动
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

    # 2) 12 套与 Paper /geminicat_emote & /cpm animate 100% 对齐的手势/表情动画
    emote_specs = {
        "happy":      ("Expr_happy",    2000, (4, 0, 12),   24, 10),
        "starry":     ("Expr_starry",   2200, (10, 0, 18),  32, 14),
        "shy":        ("Expr_shy",      2400, (-14, 0, -18),10, -8),
        "sing":       ("Expr_sing",     3000, (8, 0, 14),   26, 12),
        "question":   ("Expr_question", 2600, (12, 0, -12),  8, 16),
        "beg":        ("Expr_happy",    2000, (8, 0, 16),   34, 14),
        "offer":      ("Expr_happy",    2000, (6, 0, 10),   18,  8),
        "clean_ears": ("Expr_happy",    2500, (-26, 0, -22),14, -10),
        "cry":        ("Expr_cry",      3200, (-24, 0, -30), 4, -12),
        "angry":      ("Expr_angry",    2200, (-18, 0, -24),28,  6),
        "illness":    ("Expr_sleepy",   3000, (-28, 0, -34), 3, -10),
        "sleepy":     ("Expr_sleepy",   3500, (-16, 0, -20), 5, -8),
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
# 5. 真实 3D 光影投影渲染器（直接读取 config.json 骨骼树渲染正面/侧面/背面 + 8表情）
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
    """遍历 CPM config.json 骨骼树，计算每个 3D 立方体在世界坐标系中的 8 个顶点与材质。"""
    # Minecraft 玩家原版各根部枢轴与基础盒体（Y 向下为正）
    vanilla_roots = {
        "head":      ((0.0,  0.0, 0.0), (-4.0, -8.0, -4.0), (8.0,  8.0, 8.0), PAL["skin"], True),
        "body":      ((0.0,  0.0, 0.0), (-4.0,  0.0, -2.0), (8.0, 12.0, 4.0), PAL["skin"], False),
        "left_arm":  ((5.0,  2.0, 0.0), (-1.0, -2.0, -2.0), (3.0, 12.0, 4.0), PAL["skin"], False),
        "right_arm": ((-5.0, 2.0, 0.0), (-2.0, -2.0, -2.0), (3.0, 12.0, 4.0), PAL["skin"], False),
        "left_leg":  ((1.9, 12.0, 0.0), (-2.0,  0.0, -2.0), (4.0, 12.0, 4.0), PAL["skin"], False),
        "right_leg": ((-1.9,12.0, 0.0), (-2.0,  0.0, -2.0), (4.0, 12.0, 4.0), PAL["skin"], False),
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
            add_box(local_R, local_O, (o["x"], o["y"], o["z"]), (s["x"], s["y"], s["z"]), ch["color"], ch.get("glow", False))
            if "children" in ch:
                walk(ch["children"], local_R, local_O)

    for root in config["elements"]:
        rid = root["id"]
        if rid not in vanilla_roots:
            continue
        rpos, voff, vsize, vcol, is_head = vanilla_roots[rid]
        R0 = np.eye(3)
        O0 = np.array(rpos, dtype=float)
        if root.get("show", True):
            add_box(R0, O0, voff, vsize, vcol, glow=False, is_head_base=is_head)
        walk(root.get("children", []), R0, O0)

    return boxes


def render_3d_view(boxes, tex: Image.Image, size_wh, yaw_deg, pitch_deg, scale, center_xy):
    """使用画家算法 + 方向光 + 发光描边渲染真实 3D 模型视图。"""
    W, H = size_wh
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # 相机旋转矩阵（模型 Y 向下，-Z 朝前）
    R_cam = rot_matrix_xyz(pitch_deg, yaw_deg, 0.0)
    light_dir = np.array([-0.42, -0.65, -0.63])
    light_dir /= np.linalg.norm(light_dir)

    # 6 个面的顶点索引（确保法线朝外）
    face_defs = [
        ((0, 3, 2, 1), "front"),   # -Z (前面/脸)
        ((4, 5, 6, 7), "back"),    # +Z
        ((0, 1, 5, 4), "top"),     # -Y
        ((3, 7, 6, 2), "bottom"),  # +Y
        ((0, 4, 7, 3), "right"),   # -X
        ((1, 2, 6, 5), "left"),    # +X
    ]

    # 旋转后平移中心（让角色垂直居中在 y=7）
    model_center = np.array([0.0, 6.5, 0.0])

    quads = []
    face_tex = tex.crop((8, 8, 16, 16))
    face_px = face_tex.load()

    for corners, rgb, glow, is_head_base in boxes:
        pts_cam = ((corners - model_center) @ R_cam.T)
        for idxs, fname in face_defs:
            p = pts_cam[list(idxs)]
            v1 = p[1] - p[0]
            v2 = p[2] - p[0]
            normal = np.cross(v1, v2)
            nlen = np.linalg.norm(normal)
            if nlen < 1e-6:
                continue
            normal /= nlen
            # 相机沿 -Z 看向 +Z（所以法线 z < 0 才朝向镜头）
            if normal[2] >= 0.02:
                continue

            depth = float(np.mean(p[:, 2]))
            # 柔和二次元光影（高环境光 + 方向光 + 发光材质提亮）
            if glow:
                shade = 1.15
            else:
                ndotl = max(0.0, float(np.dot(normal, light_dir)))
                shade = 0.68 + 0.36 * ndotl

            c2d = [(center_xy[0] + pt[0] * scale, center_xy[1] + pt[1] * scale) for pt in p]

            if is_head_base and fname == "front":
                # 将 8x8 异色瞳脸部像素直接映射到 3D 脸部平面，清晰立体！
                quads.append((depth, "face_grid", p, c2d, shade))
            else:
                shaded = tuple(min(255, int(c * shade)) for c in rgb)
                outline = tuple(max(0, int(c * 0.72)) for c in shaded) if not glow else (255, 248, 210)
                quads.append((depth, "solid", c2d, shaded, outline, glow))

    # 画家算法：远到近绘制（相机在 -Z，所以 z 越大越远）
    quads.sort(key=lambda q: q[0], reverse=True)

    for q in quads:
        if q[1] == "solid":
            _, _, c2d, shaded, outline, glow = q
            draw.polygon(c2d, fill=shaded + (255,), outline=outline + (180,))
        else:
            # 8x8 脸部双线性映射到 3D 脸部四边形
            _, _, p3d, _, shade = q
            # face_defs front=(0,3,2,1): p3d[0]=(-X,-Y) TL, p3d[1]=(-X,+Y) BL, p3d[2]=(+X,+Y) BR, p3d[3]=(+X,-Y) TR
            p00, p01, p11, p10 = p3d[0], p3d[1], p3d[2], p3d[3]
            for py in range(8):
                for px_i in range(8):
                    col = face_px[px_i, py]
                    if col[3] == 0:
                        continue
                    u0, u1 = px_i / 8.0, (px_i + 1) / 8.0
                    v0, v1 = py / 8.0, (py + 1) / 8.0
                    sub = []
                    for (uu, vv) in [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]:
                        pt = (1 - uu) * (1 - vv) * p00 + uu * (1 - vv) * p10 + uu * vv * p11 + (1 - uu) * vv * p01
                        sub.append((center_xy[0] + pt[0] * scale, center_xy[1] + pt[1] * scale))
                    sc = tuple(min(255, int(c * shade)) for c in col[:3]) + (255,)
                    draw.polygon(sub, fill=sc)

    return img


def render_preview_sheet(config: dict, tex: Image.Image):
    """渲染高颜值 3D 多角度展示卡：正面 3/4 + 侧面纤细猫尾 + 背面 3/4 长发飘带 + 8 套表情特写"""
    W, H = 1280, 680
    img = Image.new("RGBA", (W, H), hex_rgba("#F3F4FB"))
    draw = ImageDraw.Draw(img)

    # 顶部星空紫标题栏
    draw.rectangle([0, 0, W, 56], fill=hex_rgba("#242152"))
    draw.text((24, 18), "GeminiCat Sculpted 3D CPM Model  |  3D Hair + Star Dress + Flared Sleeves + Slim 5-Seg Cat Tail + 8 Expressions", fill=hex_rgba("#FFFFFF"))

    boxes = collect_world_boxes(config)
    card_bg = hex_rgba("#FFFFFF")
    border = hex_rgba("#D8DCF0")

    # 左侧大卡：3D 三视图（正面 3/4、侧面、背面 3/4）
    draw.rounded_rectangle([20, 74, 830, 656], radius=16, fill=card_bg, outline=border, width=2)
    draw.text((40, 88), "True 3D Geometry Render (Directly from gemini_cat_model.cpmproject)", fill=hex_rgba("#35306B"))

    views = [
        ("3/4 Front (3D Ears, Bangs, Star Hairpin, Skirt)", -22, 7,  12.4, (175, 368)),
        ("Side (Layered Hair & Slim 5-Seg Cat Tail)",        -86, 5,  12.2, (430, 368)),
        ("3/4 Back (5-Lock Hair, Star Ribbons, Tail)",      -154, 7,  12.4, (682, 368)),
    ]
    for label, yaw, pitch, sc, center in views:
        # 脚下柔和投影椭圆
        draw.ellipse([center[0] - 58, 578, center[0] + 58, 600], fill=hex_rgba("#E4E6F6"))
        v_img = render_3d_view(boxes, tex, (W, H), yaw, pitch, sc, center)
        img.alpha_composite(v_img)
        draw.text((center[0] - 108, 616), label, fill=hex_rgba("#4E4A7E"))

    # 右侧卡：8 套面部表情特写（2 列 x 4 行）
    draw.rounded_rectangle([850, 74, 1260, 656], radius=16, fill=card_bg, outline=border, width=2)
    draw.text((870, 88), "8 Facial Expressions (Synced with Emotes)", fill=hex_rgba("#35306B"))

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
    fscale = 11
    for idx, (key, label) in enumerate(expr_names):
        col = idx % 2
        row = idx // 2
        fx = 886 + col * 184
        fy = 122 + row * 130
        face_tile = tex.crop((8, 8, 16, 16)).copy()
        expr_tile = tex.crop((idx * 10, 64, idx * 10 + 8, 72)).copy()
        face_tile.alpha_composite(expr_tile)
        face_big = face_tile.resize((8 * fscale, 8 * fscale), Image.NEAREST)
        draw.rounded_rectangle([fx - 8, fy - 6, fx + 96, fy + 114], radius=10, fill=hex_rgba("#F6F7FD"), outline=border)
        img.alpha_composite(face_big, (fx, fy))
        draw.text((fx + 4, fy + 94), label, fill=hex_rgba("#35306B"))

    img.save(PREVIEW_OUT)


def main():
    CPM_DIR.mkdir(parents=True, exist_ok=True)
    tex = build_cpm_texture()
    tex.save(TEXTURE_OUT)
    config, ids = build_sculpted_catgirl_config()
    anims = build_cpm_animations(ids)
    build_cpm_project_zip(config, anims)
    render_preview_sheet(config, tex)
    print(f"Generated sculpted 3D CPM assets ({len(ids)} 3D cubes, {len(anims)} animations):")
    print(f"  - {TEXTURE_OUT}")
    print(f"  - {PROJECT_OUT}")
    print(f"  - {PREVIEW_OUT}")


if __name__ == "__main__":
    main()
