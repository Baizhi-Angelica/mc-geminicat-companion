#!/usr/bin/env python3
"""
生成 GeminiCat 原案 128x128 CPM 扩展皮肤、.cpmproject 3D 模型工程（含立体猫耳、纤细4节渐变猫尾、
丸子发髻与四芒星发饰、8种面部表情叠加层、以及移植自酒狐素材的12组情绪/日常动画）与3D预览图。

用法:
  python3 bot/scripts/build_cpm_catgirl_assets.py
"""
import json
import math
import os
import zipfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parents[2]
BASE_SKIN_PATH = REPO_ROOT / "assets" / "skins" / "gemini_mc_skin_slim.png"
CPM_DIR = REPO_ROOT / "assets" / "cpm"
TEXTURE_OUT = CPM_DIR / "gemini_cat_cpm_texture.png"
PROJECT_OUT = CPM_DIR / "gemini_cat_model.cpmproject"
PREVIEW_OUT = CPM_DIR / "gemini_cat_cpm_preview.png"


def hex_rgba(h: str, a: int = 255):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def lerp_color(c1, c2, t: float):
    t = max(0.0, min(1.0, t))
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(4))


def fill_rect(img: Image.Image, x0: int, y0: int, w: int, h: int, color):
    px = img.load()
    for y in range(y0, y0 + h):
        for x in range(x0, x0 + w):
            if 0 <= x < img.width and 0 <= y < img.height:
                px[x, y] = color


def paint_gradient_rect(img: Image.Image, x0: int, y0: int, w: int, h: int, top_col, bot_col):
    px = img.load()
    for dy in range(h):
        t = dy / max(1, h - 1)
        col = lerp_color(top_col, bot_col, t)
        for dx in range(w):
            x, y = x0 + dx, y0 + dy
            if 0 <= x < img.width and 0 <= y < img.height:
                px[x, y] = col


def build_cpm_texture() -> Image.Image:
    """
    创建 128x128 CPM 扩展贴图：
    - (0, 0) ~ (63, 63): 完整保留原版 64x64 紫发猫娘 Slim 皮肤
    - (64, 0) ~ (95, 15): 立体猫耳外耳/内耳渐变纹理
    - (64, 16) ~ (95, 31): 纤细 4 节猫尾蓝紫->粉紫渐变纹理
    - (64, 32) ~ (95, 47): 丸子发髻 & 四芒星金边发饰纹理
    - (0, 64) ~ (79, 71): 8 套 8x8 透明面部表情叠加层（严格对应原案异色瞳+6种表情+委屈/生气/困倦）
    """
    canvas = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    base = Image.open(BASE_SKIN_PATH).convert("RGBA")
    canvas.paste(base, (0, 0))

    # 调色板（精确提取自原案设定图）
    ear_outer_top = hex_rgba("#8DA7FA")
    ear_outer_bot = hex_rgba("#6E83E8")
    ear_inner_top = hex_rgba("#FCE0EE")
    ear_inner_bot = hex_rgba("#F2B6D4")
    hair_bun = hex_rgba("#7F96F0")
    hair_bun_hi = hex_rgba("#A8B9FF")
    star_gold = hex_rgba("#F7D87C")
    star_core = hex_rgba("#B49BFF")
    star_cyan = hex_rgba("#89D4FF")

    tail_c1 = hex_rgba("#7A94F0")  # 尾根蓝紫
    tail_c2 = hex_rgba("#9B8AF5")  # 尾中紫蓝
    tail_c3 = hex_rgba("#C88AF7")  # 尾后粉紫
    tail_c4 = hex_rgba("#EEA6FF")  # 尾尖梦幻粉紫

    # 1. 猫耳贴图区 (64, 0) ~ (95, 15)
    paint_gradient_rect(canvas, 64, 0, 16, 16, ear_outer_top, ear_outer_bot)
    paint_gradient_rect(canvas, 80, 0, 16, 16, ear_inner_top, ear_inner_bot)
    # 耳廓暗边
    px = canvas.load()
    for y in range(16):
        px[80, y] = ear_outer_bot
        px[95, y] = ear_outer_bot
    for x in range(80, 96):
        px[x, 0] = ear_outer_top

    # 2. 纤细 4 节猫尾贴图区 (64, 16) ~ (95, 31)
    paint_gradient_rect(canvas, 64, 16, 8, 16, tail_c1, tail_c2)
    paint_gradient_rect(canvas, 72, 16, 8, 16, tail_c2, tail_c3)
    paint_gradient_rect(canvas, 80, 16, 8, 16, tail_c3, tail_c4)
    paint_gradient_rect(canvas, 88, 16, 8, 16, tail_c4, hex_rgba("#F6C2FF"))

    # 3. 丸子发髻 (64, 32) & 四芒星发饰 (76, 32)
    paint_gradient_rect(canvas, 64, 32, 12, 12, hair_bun_hi, hair_bun)
    fill_rect(canvas, 76, 32, 12, 12, star_core)
    for i in range(12):
        px[76 + i, 32] = star_gold
        px[76 + i, 43] = star_gold
        px[76, 32 + i] = star_gold
        px[87, 32 + i] = star_gold
    fill_rect(canvas, 80, 36, 4, 4, star_cyan)

    # 4. 8 套 8x8 透明面部表情叠加层（对应脸部 x=0..7, y=0..7；眼睛在第 4-5 行，嘴在第 6-7 行）
    skin_tone = hex_rgba("#FFE4D6")
    blush_soft = hex_rgba("#FF8EB3", 170)
    blush_deep = hex_rgba("#FF6496", 220)
    eye_line = hex_rgba("#4A3668")
    eye_pink = hex_rgba("#EC4899")
    eye_gold = hex_rgba("#F5B731")
    star_hi = hex_rgba("#FFF499")
    mouth_pink = hex_rgba("#E86A8C")
    tear_blue = hex_rgba("#7CE2FF")
    angry_red = hex_rgba("#FF4D6D")

    def draw_expr(slot_idx: int, pixels: dict):
        ox = slot_idx * 10
        oy = 64
        for (dx, dy), col in pixels.items():
            px[ox + dx, oy + dy] = col

    # 0: happy (温柔眯眼笑 ^ ^ + 浅红晕)
    draw_expr(0, {
        (1, 4): skin_tone, (2, 4): skin_tone, (5, 4): skin_tone, (6, 4): skin_tone,
        (1, 5): skin_tone, (2, 5): skin_tone, (5, 5): skin_tone, (6, 5): skin_tone,
        (1, 5): eye_line, (2, 4): eye_line,
        (5, 4): eye_line, (6, 5): eye_line,
        (0, 6): blush_soft, (1, 6): blush_soft, (6, 6): blush_soft, (7, 6): blush_soft,
        (3, 6): mouth_pink, (4, 6): mouth_pink,
    })

    # 1: shy (大片脸红害羞 + 异色瞳微微闪烁)
    draw_expr(1, {
        (0, 6): blush_deep, (1, 6): blush_deep, (2, 6): blush_soft,
        (5, 6): blush_soft, (6, 6): blush_deep, (7, 6): blush_deep,
        (3, 7): mouth_pink, (4, 7): mouth_pink,
    })

    # 2: starry (原案星星眼 + 开心张嘴)
    draw_expr(2, {
        (1, 4): eye_pink, (2, 4): star_hi, (1, 5): star_hi, (2, 5): eye_pink,
        (5, 4): star_hi, (6, 4): eye_gold, (5, 5): eye_gold, (6, 5): star_hi,
        (1, 6): blush_soft, (6, 6): blush_soft,
        (3, 6): mouth_pink, (4, 6): mouth_pink, (3, 7): hex_rgba("#FF9BB5"), (4, 7): hex_rgba("#FF9BB5"),
    })

    # 3: question (惊讶/疑问：睁大异色瞳 + 小 O 嘴)
    draw_expr(3, {
        (1, 4): hex_rgba("#FFFFFF"), (2, 4): eye_pink, (1, 5): eye_pink, (2, 5): hex_rgba("#FFFFFF"),
        (5, 4): eye_gold, (6, 4): hex_rgba("#FFFFFF"), (5, 5): hex_rgba("#FFFFFF"), (6, 5): eye_gold,
        (3, 6): mouth_pink, (4, 6): mouth_pink, (3, 7): mouth_pink,
    })

    # 4: sing (眯眼大笑哼歌)
    draw_expr(4, {
        (1, 4): skin_tone, (2, 4): skin_tone, (5, 4): skin_tone, (6, 4): skin_tone,
        (1, 5): eye_line, (2, 4): eye_line, (5, 4): eye_line, (6, 5): eye_line,
        (1, 6): blush_soft, (6, 6): blush_soft,
        (3, 6): mouth_pink, (4, 6): mouth_pink, (3, 7): hex_rgba("#FF9BB5"), (4, 7): hex_rgba("#FF9BB5"),
    })

    # 5: cry (委屈哭哭 + 泪滴)
    draw_expr(5, {
        (1, 3): eye_line, (6, 3): eye_line,
        (1, 5): tear_blue, (1, 6): tear_blue,
        (6, 5): tear_blue, (6, 6): tear_blue,
        (3, 7): eye_line, (4, 7): eye_line,
    })

    # 6: angry (气鼓鼓倒八字眉)
    draw_expr(6, {
        (1, 3): eye_line, (2, 4): eye_line,
        (5, 4): eye_line, (6, 3): eye_line,
        (0, 6): blush_soft, (7, 6): blush_soft,
        (3, 6): angry_red, (4, 6): angry_red,
    })

    # 7: sleepy (打盹闭眼)
    draw_expr(7, {
        (1, 4): skin_tone, (2, 4): skin_tone, (5, 4): skin_tone, (6, 4): skin_tone,
        (1, 5): eye_line, (2, 5): eye_line, (5, 5): eye_line, (6, 5): eye_line,
        (3, 7): mouth_pink,
    })

    return canvas


def build_cpm_project_zip():
    """
    构建标准 CPM .cpmproject（ZIP 格式），内含：
    - config.json: 完整 3D 骨骼模型定义（立体猫耳 + 纤细 4 节弯曲渐变猫尾 + 丸子发髻四芒星 + 8 套表情图层）
    - skin.png: 128x128 扩展皮肤贴图
    - animations/*.json: 映射自酒狐素材与原案的 12 组动作/表情动画定义
    """
    config = {
        "version": 1,
        "skinType": "slim",
        "skinSize": {"x": 128, "y": 128},
        "modelId": "geminicat_purple_catgirl",
        "author": "GeminiCat Companion",
        "description": "原案紫发异色瞳猫娘：立体蓝紫猫耳 + 纤细4节渐变猫尾 + 8种面部表情 + 酒狐移植动作",
        "elements": [
            {
                "id": "head",
                "show": True,
                "children": [
                    {
                        "name": "Left_ear",
                        "type": "cube",
                        "pos": [2.8, -8.2, -0.5],
                        "size": [2.4, 3.2, 1.4],
                        "rotation": [6.0, 0.0, 14.0],
                        "u": 64, "v": 0,
                        "children": [
                            {
                                "name": "Left_ear_inner",
                                "type": "cube",
                                "pos": [0.4, 0.5, -0.15],
                                "size": [1.5, 2.2, 0.4],
                                "u": 80, "v": 0
                            }
                        ]
                    },
                    {
                        "name": "Right_ear",
                        "type": "cube",
                        "pos": [-5.2, -8.2, -0.5],
                        "size": [2.4, 3.2, 1.4],
                        "rotation": [6.0, 0.0, -14.0],
                        "u": 64, "v": 0,
                        "children": [
                            {
                                "name": "Right_ear_inner",
                                "type": "cube",
                                "pos": [0.5, 0.5, -0.15],
                                "size": [1.5, 2.2, 0.4],
                                "u": 80, "v": 0
                            }
                        ]
                    },
                    {
                        "name": "Left_bun_star",
                        "type": "cube",
                        "pos": [4.2, -6.4, 0.2],
                        "size": [1.8, 1.8, 1.8],
                        "u": 64, "v": 32,
                        "children": [
                            {
                                "name": "Star_hairpin_L",
                                "type": "cube",
                                "pos": [0.5, -0.6, -1.0],
                                "size": [1.6, 1.6, 0.4],
                                "rotation": [0.0, 0.0, 45.0],
                                "u": 76, "v": 32
                            }
                        ]
                    },
                    {
                        "name": "Right_bun",
                        "type": "cube",
                        "pos": [-6.0, -6.4, 0.2],
                        "size": [1.8, 1.8, 1.8],
                        "u": 64, "v": 32
                    },
                    # 8 套面部表情平面图层（默认隐藏，播放对应动画时显示）
                    *[
                        {
                            "name": f"Expr_{name}",
                            "type": "cube",
                            "pos": [-4.0, -8.0, -4.08],
                            "size": [8.0, 8.0, 0.05],
                            "u": idx * 10, "v": 64,
                            "hidden": True,
                        }
                        for idx, name in enumerate([
                            "happy", "shy", "starry", "question",
                            "sing", "cry", "angry", "sleepy"
                        ])
                    ],
                ],
            },
            {
                "id": "body",
                "show": True,
                "children": [
                    # 按原案设计的纤细 4 节猫尾（横截面 1.6 -> 1.4 -> 1.2 -> 1.0，温柔 S 型下垂微翘）
                    {
                        "name": "Tail1",
                        "type": "cube",
                        "pos": [-0.8, 9.6, 2.0],
                        "size": [1.6, 1.6, 4.2],
                        "rotation": [-34.0, 0.0, 0.0],
                        "u": 64, "v": 16,
                        "children": [
                            {
                                "name": "Tail2",
                                "type": "cube",
                                "pos": [0.1, 0.1, 3.9],
                                "size": [1.4, 1.4, 4.0],
                                "rotation": [-18.0, 8.0, 0.0],
                                "u": 72, "v": 16,
                                "children": [
                                    {
                                        "name": "Tail3",
                                        "type": "cube",
                                        "pos": [0.1, 0.1, 3.7],
                                        "size": [1.2, 1.2, 3.6],
                                        "rotation": [22.0, 14.0, 0.0],
                                        "u": 80, "v": 16,
                                        "children": [
                                            {
                                                "name": "Tail4",
                                                "type": "cube",
                                                "pos": [0.1, 0.1, 3.3],
                                                "size": [1.0, 1.0, 3.0],
                                                "rotation": [32.0, 10.0, 0.0],
                                                "u": 88, "v": 16
                                            }
                                        ]
                                    }
                                ]
                            }
                        ]
                    }
                ],
            },
        ],
    }

    # 12 组 CPM 动作定义（名称与 Paper /geminicat_emote & /cpm animate 100% 对齐）
    animations = {
        "happy": {
            "duration": 2000, "loop": False, "expr": "Expr_happy",
            "earRot": [0, 0, 18], "tailSwing": 22, "source": "watchtheletter:got_complimented"
        },
        "question": {
            "duration": 2600, "loop": False, "expr": "Expr_question",
            "headRoll": 18, "earRot": [10, 0, -12], "tailSwing": 8, "source": "qusetion:啊_问号"
        },
        "shy": {
            "duration": 2400, "loop": False, "expr": "Expr_shy",
            "headPitch": 14, "earRot": [-18, 0, -24], "tailSwing": 12, "source": "original_concept:shy"
        },
        "starry": {
            "duration": 2200, "loop": False, "expr": "Expr_starry",
            "earRot": [12, 0, 22], "tailSwing": 30, "source": "original_concept:starry"
        },
        "sing": {
            "duration": 3000, "loop": False, "expr": "Expr_sing",
            "headRoll": 12, "earRot": [8, 0, 14], "tailSwing": 24, "source": "original_concept:sing"
        },
        "beg": {
            "duration": 2000, "loop": False, "expr": "Expr_happy",
            "earRot": [10, 0, 16], "tailSwing": 32, "source": "plsdtlmg:beg"
        },
        "cry": {
            "duration": 3200, "loop": False, "expr": "Expr_cry",
            "headPitch": 24, "earRot": [-28, 0, -35], "tailSwing": 4, "source": "diu_diao_le:cry"
        },
        "angry": {
            "duration": 2200, "loop": False, "expr": "Expr_angry",
            "earRot": [-20, 0, -28], "tailSwing": 28, "source": "daliy_action:angry"
        },
        "illness": {
            "duration": 3000, "loop": False, "expr": "Expr_sleepy",
            "headPitch": 20, "earRot": [-32, 0, -40], "tailSwing": 3, "source": "illness:illness"
        },
        "sleepy": {
            "duration": 3500, "loop": False, "expr": "Expr_sleepy",
            "headPitch": 22, "earRot": [-15, 0, -20], "tailSwing": 5, "source": "restScheduler:sleepy"
        },
        "offer": {
            "duration": 2000, "loop": False, "expr": "Expr_happy",
            "earRot": [8, 0, 14], "tailSwing": 18, "source": "交易:这个呢"
        },
        "clean_ears": {
            "duration": 2500, "loop": False, "expr": "Expr_happy",
            "headRoll": 16, "earRot": [-24, 0, -18], "tailSwing": 14, "source": "daliy_action:cleaning_right_ears"
        },
    }

    with zipfile.ZipFile(PROJECT_OUT, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("config.json", json.dumps(config, ensure_ascii=False, indent=2))
        zf.write(TEXTURE_OUT, "skin.png")
        for anim_name, anim_def in animations.items():
            zf.writestr(f"animations/{anim_name}.json", json.dumps(anim_def, ensure_ascii=False, indent=2))


def render_preview_sheet(tex: Image.Image):
    """
    渲染一张清爽直观的预览图：
    - 左侧：原版 64x64 皮肤 + 立体猫耳 + 纤细 4 节渐变猫尾 侧面/背面比例示意
    - 右侧：8 套面部表情叠加在原案异色瞳猫娘脸上的高清放大预览
    """
    W, H = 960, 560
    img = Image.new("RGBA", (W, H), hex_rgba("#F5F6FB"))
    draw = ImageDraw.Draw(img)

    # 标题栏
    draw.rectangle([0, 0, W, 54], fill=hex_rgba("#2B275C"))
    draw.text((22, 16), "GeminiCat CPM 3D Skin & Expressions (Slim Tail + 8 Expressions)", fill=hex_rgba("#FFFFFF"))

    # 1. 左侧：正面 & 侧面纤细猫尾示意图
    card_bg = hex_rgba("#FFFFFF")
    border = hex_rgba("#DCDFF0")
    draw.rounded_rectangle([20, 72, 460, 535], radius=14, fill=card_bg, outline=border, width=2)
    draw.text((38, 86), "Slim Cat Tail Proportion (Side / Back Silhouette)", fill=hex_rgba("#3A3470"))

    # 从 64x64 底图裁出正面脸 (8,8)-(16,16) + 身体 (20,20)-(28,32) + 腿 (4,20)-(8,32) 放大渲染
    scale = 10
    base_face = tex.crop((8, 8, 16, 16)).resize((8 * scale, 8 * scale), Image.NEAREST)
    base_hat = tex.crop((40, 8, 48, 16)).resize((8 * scale, 8 * scale), Image.NEAREST)
    base_body = tex.crop((20, 20, 28, 32)).resize((8 * scale, 12 * scale), Image.NEAREST)
    base_leg = tex.crop((4, 20, 8, 32)).resize((4 * scale, 12 * scale), Image.NEAREST)
    base_arm = tex.crop((44, 20, 47, 32)).resize((3 * scale, 12 * scale), Image.NEAREST)

    # 正面角色（带立体猫耳 + 四芒星）
    cx, cy = 125, 165
    # 立体猫耳（外耳蓝紫、内耳粉白）
    draw.polygon([(cx + 6, cy + 4), (cx + 16, cy - 28), (cx + 32, cy + 2)], fill=hex_rgba("#7E97F4"), outline=hex_rgba("#5B6ED0"))
    draw.polygon([(cx + 12, cy + 1), (cx + 17, cy - 18), (cx + 26, cy + 1)], fill=hex_rgba("#F8C8DF"))
    draw.polygon([(cx + 74, cy + 4), (cx + 64, cy - 28), (cx + 48, cy + 2)], fill=hex_rgba("#7E97F4"), outline=hex_rgba("#5B6ED0"))
    draw.polygon([(cx + 68, cy + 1), (cx + 63, cy - 18), (cx + 54, cy + 1)], fill=hex_rgba("#F8C8DF"))
    # 四芒星发饰
    sx, sy = cx + 82, cy + 16
    draw.polygon([(sx, sy - 14), (sx + 5, sy - 5), (sx + 14, sy), (sx + 5, sy + 5), (sx, sy + 14), (sx - 5, sy + 5), (sx - 14, sy), (sx - 5, sy - 5)], fill=hex_rgba("#B59CFF"), outline=hex_rgba("#F7D87C"))

    img.alpha_composite(base_face, (cx, cy))
    img.alpha_composite(base_hat, (cx, cy))
    img.alpha_composite(base_body, (cx, cy + 80))
    img.alpha_composite(base_arm, (cx - 30, cy + 80))
    img.alpha_composite(base_arm, (cx + 80, cy + 80))
    img.alpha_composite(base_leg, (cx, cy + 200))
    img.alpha_composite(base_leg, (cx + 40, cy + 200))
    draw.text((cx + 12, cy + 332), "Front + 3D Ears", fill=hex_rgba("#555577"))

    # 侧面角色 + 纤细 4 节猫尾（重点展示“尾巴细长优雅不粗大”）
    side_x, side_y = 295, 165
    side_head = tex.crop((0, 8, 8, 16)).resize((8 * scale, 8 * scale), Image.NEAREST)
    side_hat = tex.crop((32, 8, 40, 16)).resize((8 * scale, 8 * scale), Image.NEAREST)
    side_body = tex.crop((16, 20, 20, 32)).resize((4 * scale, 12 * scale), Image.NEAREST)
    side_leg = tex.crop((0, 20, 4, 32)).resize((4 * scale, 12 * scale), Image.NEAREST)

    draw.polygon([(side_x + 30, side_y + 4), (side_x + 42, side_y - 26), (side_x + 56, side_y + 4)], fill=hex_rgba("#7E97F4"), outline=hex_rgba("#5B6ED0"))
    img.alpha_composite(side_head, (side_x, side_y))
    img.alpha_composite(side_hat, (side_x, side_y))
    img.alpha_composite(side_body, (side_x + 20, side_y + 80))
    img.alpha_composite(side_leg, (side_x + 20, side_y + 200))

    # 绘制 4 节纤细弯曲猫尾（蓝紫 -> 粉紫渐变，细长优雅）
    tail_pts = [
        (side_x + 60, side_y + 186),
        (side_x + 86, side_y + 212),
        (side_x + 104, side_y + 244),
        (side_x + 116, side_y + 272),
        (side_x + 132, side_y + 258),
    ]
    tail_colors = [hex_rgba("#7A94F0"), hex_rgba("#9B8AF5"), hex_rgba("#C88AF7"), hex_rgba("#EEA6FF")]
    tail_widths = [14, 12, 10, 8]
    for i in range(4):
        draw.line([tail_pts[i], tail_pts[i + 1]], fill=tail_colors[i], width=tail_widths[i])
        r = tail_widths[i] // 2
        x1, y1 = tail_pts[i + 1]
        draw.ellipse([x1 - r, y1 - r, x1 + r, y1 + r], fill=tail_colors[i])
    draw.text((side_x + 8, side_y + 332), "Side + Slim 4-Seg Tail", fill=hex_rgba("#555577"))

    # 2. 右侧：8 套面部表情网格（2 列 x 4 行）
    draw.rounded_rectangle([480, 72, 940, 535], radius=14, fill=card_bg, outline=border, width=2)
    draw.text((498, 86), "8 Facial Expression Overlays (Synced with Emotes)", fill=hex_rgba("#3A3470"))

    expr_names = [
        ("happy", "Happy ^w^"),
        ("shy", "Shy Blush"),
        ("starry", "Starry Eyes"),
        ("question", "Question ?"),
        ("sing", "Singing ~"),
        ("cry", "Cry T_T"),
        ("angry", "Angry"),
        ("sleepy", "Sleepy Zzz"),
    ]
    fscale = 9
    for idx, (key, label) in enumerate(expr_names):
        col = idx % 4
        row = idx // 4
        fx = 505 + col * 108
        fy = 128 + row * 195
        face_tile = tex.crop((8, 8, 16, 16)).copy()
        hat_tile = tex.crop((40, 8, 48, 16)).copy()
        expr_tile = tex.crop((idx * 10, 64, idx * 10 + 8, 72)).copy()
        face_tile.alpha_composite(expr_tile)
        face_tile.alpha_composite(hat_tile)
        face_big = face_tile.resize((8 * fscale, 8 * fscale), Image.NEAREST)
        draw.rounded_rectangle([fx - 6, fy - 6, fx + 78, fy + 102], radius=8, fill=hex_rgba("#F7F8FC"), outline=border)
        img.alpha_composite(face_big, (fx, fy))
        draw.text((fx + 2, fy + 78), label, fill=hex_rgba("#3A3470"))

    img.save(PREVIEW_OUT)


def main():
    CPM_DIR.mkdir(parents=True, exist_ok=True)
    tex = build_cpm_texture()
    tex.save(TEXTURE_OUT)
    build_cpm_project_zip()
    render_preview_sheet(tex)
    print(f"Generated:\n  - {TEXTURE_OUT}\n  - {PROJECT_OUT}\n  - {PREVIEW_OUT}")


if __name__ == "__main__":
    main()
