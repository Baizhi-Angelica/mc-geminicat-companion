#!/usr/bin/env python3
"""
基于开源资源包《狐梦伴岁》（车万女仆，B站原视频：https://www.bilibili.com/video/BV1ax1XzNEHV ）
的成年版专业 Blockbench 骨骼拓扑与手绘像素质感，打造 GeminiCat【第二套 3D 皮肤：设定星空裙（Starry Idol Dress）】！

与第一套（星空和服）完全并存，供控制面板实现【双 3D 皮肤切换 + 原版 2D 皮肤回退】：
- 头部/发丝/耳朵/异色瞳/3D嘴型/发光四芒星发饰/纤细5节渐变猫尾：完整继承专业拓扑与蓝紫→粉紫渐变异瞳猫娘造型，新增原案标志性【双侧小团子发髻】
- 上身：剔除厚重和服腰封与领片，保留纤细二次元胸腰骨架，重绘为【露脐星空深靛蓝挂脖短上衣 + 紫色交叉束腰缎带 + 胸前/腰间发光四芒星饰】
- 手臂：改造成原案【露肩分体宽袖】（肩部露肤 + 白紫荷叶臂环 + 星空蓝宽袖 + 纯白金边大袖口）
- 裙装：裁短长裙底摆，打造【纯白百褶短裙 + 前侧不对称深靛蓝金边星饰罩裙 + 后侧双飘逸星空燕尾飘带（末端挂发光四芒星坠）】
- 腿足：光洁大腿 + 右腿深靛蓝星扣腿环 + 白色堆堆袜（带侧边星饰）+ 深靛蓝厚底玛丽珍鞋（幻彩蓝紫鞋底）
"""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

import build_cpm_catgirl_assets as base_builder
from cpm_outfit import Atlas, S, braid, export, face_and_hands, leg, load_project, pixels, tree, vec

REPO_ROOT = Path(__file__).resolve().parents[2]
CPM_DIR = REPO_ROOT / "assets" / "cpm"
TEXTURE_OUT = CPM_DIR / "gemini_cat_starry_dress_texture.png"
PROJECT_OUT = CPM_DIR / "gemini_cat_starry_dress.cpmproject"
B64_OUT = CPM_DIR / "gemini_cat_starry_dress.b64"
PREVIEW_OUT = CPM_DIR / "gemini_cat_starry_dress_preview.png"

hex_rgb = base_builder.hex_rgb
ramp_color = base_builder.ramp_color
rgb_to_hsv_np = base_builder.rgb_to_hsv_np
cube_uv_pixels = base_builder.cube_uv_pixels

# 在基础剔除列表上，额外剔除和服长裙底层、大蝴蝶结与围裙长摆，改为设定短裙+燕尾飘带
DRESS_EXCLUDED_BONES = set(base_builder.EXCLUDED_BONES) | {
    "bow", "bowR", "bowL", "bowL1", "bowL2", "bowR1", "bowR2",
    # 长裙最底层（及踝层）全部裁掉，露出大腿与白色堆堆袜
    "LF3", "LB3", "LM3", "RF3", "RB3", "RM3",
    "BR3", "BL3", "BM3", "FL2", "FR2", "FM2",
    # 长围裙下摆裁掉，仅保留不对称短罩裙 FFM1/FFM2
    "FFM1_1", "FFM2_1", "FFM3_1", "FFM3",
}

# 短裙中层骨骼（保留上半截，裁短至大腿中上部成为蓬松百褶迷你裙）
MINI_SKIRT_TRIM_BONES = {
    "LF2", "RF2", "LM2", "RM2", "FL1", "FR1", "FM1", "BM2",
}

# 后侧燕尾飘带骨骼（保留较长飘逸感，重绘为深靛蓝→幻紫星空燕尾）
SWALLOWTAIL_BONES = {
    "BL", "BL2", "BR", "BR2", "LB", "LB2", "RB", "RB2",
}

# 不对称前侧星空罩裙
OVERSKIRT_BONES = {"FFM1", "FFM2"}

# 自发光星辰装饰骨骼
GLOW_BONES = {
    "StarHairpin", "ChestStar", "WaistStar", "SkirtStarCharm",
    "SwallowStarL", "SwallowStarR",
}


def is_dress_excluded(name: str, bones: dict) -> bool:
    cur = name
    while cur:
        if cur in DRESS_EXCLUDED_BONES:
            return True
        cur = bones[cur].get("parent") if cur in bones else None
    return False


def paint_solid_rect(arr: np.ndarray, x: int, y: int, w: int, h: int, color_hex: str, grad_bottom_hex: str = None):
    c_top = hex_rgb(color_hex)
    c_bot = hex_rgb(grad_bottom_hex) if grad_bottom_hex else c_top
    for dy in range(h):
        t = dy / max(1, h - 1)
        col = c_top * (1.0 - t) + c_bot * t
        arr[y + dy, x:x + w, :3] = np.clip(col, 0, 255)
        arr[y + dy, x:x + w, 3] = 255


def build_starry_dress_geo_and_tex():
    # 先复用基础构造拿到已经完成【紫发渐变 + 异色瞳 + 猫耳 + 纤细猫尾 + 发光四芒星】的贴图与骨架！
    geo, base_tex = base_builder.build_recolored_texture_and_geo()
    g = geo["minecraft:geometry"][0]
    bones = {b["name"]: b for b in g["bones"]}
    out = np.array(base_tex, dtype=np.float32)

    # 采样原模型脸颊肤色（保证露脐/露肩/大腿肤色与脸部100%协调！）
    SKIN_BASE = hex_rgb("#FDE1D3")
    SKIN_SHADE = hex_rgb("#F1C4B2")
    SKIN_HIGH = hex_rgb("#FFF0E8")

    RAMP_WHITE_FRILL = [
        (0.00, hex_rgb("#BFC0E6")),
        (0.35, hex_rgb("#DBDDF6")),
        (0.72, hex_rgb("#F4F4FF")),
        (1.00, hex_rgb("#FFFFFF")),
    ]
    RAMP_SWALLOW = [
        (0.00, hex_rgb("#16143A")),
        (0.35, hex_rgb("#262262")),
        (0.68, hex_rgb("#4C389C")),
        (0.90, hex_rgb("#8B5CF6")),
        (1.00, hex_rgb("#D2B8FF")),
    ]
    RAMP_INDIGO_TRIM = [
        (0.00, hex_rgb("#141334")),
        (0.45, hex_rgb("#242258")),
        (0.78, hex_rgb("#3C3A82")),
        (1.00, hex_rgb("#7C7AC8")),
    ]
    RAMP_PURPLE_SASH = [
        (0.00, hex_rgb("#482894")),
        (0.45, hex_rgb("#8458EC")),
        (0.78, hex_rgb("#B28BFF")),
        (1.00, hex_rgb("#E8DBFF")),
    ]

    # =========================================================================
    # A. 躯干改造：剔除和服腰封/衣领/肩片 -> 星空深靛蓝露脐短上衣 + 露脐腰腹 + 紫色束腰交叉带
    # =========================================================================
    # UpperBody 仅保留核心纤细胸廓 [4, 5, 6]
    ub_cubes = bones["UpperBody"]["cubes"]
    bones["UpperBody"]["cubes"] = [ub_cubes[4], ub_cubes[5], ub_cubes[6]]

    # 在 256x256 贴图右侧空闲区 (144..255, 0..140) 绘制专属高清服饰贴图块！
    # 1) 星空短上衣主块 [144, 0] (用于 UpperBody[4] size=5x6x4 -> UV 需 w=18, h=10)
    paint_solid_rect(out, 144, 0, 20, 12, "#242258", "#1C1B46")
    # 正面 (u+ud=148, v+ud=4, w=5, h=6): 白色挂脖V领 + 金边 + 中央浅白星菱区 + 底部紫色饰边
    # 顶行领口：两侧深靛蓝挂脖带，中间露一点白领/肤色
    out[4, 150, :3] = SKIN_BASE; out[4, 150, 3] = 255
    out[4, 149, :3] = hex_rgb("#FAF9FF"); out[4, 151, :3] = hex_rgb("#FAF9FF")
    out[5, 149:152, :3] = hex_rgb("#FAF9FF")
    out[5, 150, :3] = hex_rgb("#F9DE86")  # 胸口金星点
    out[6, 150, :3] = hex_rgb("#C9B4FF")  # 紫晶星辉
    out[8, 148:153, :3] = hex_rgb("#8D62F2")  # 短上衣紫边
    out[9, 148:153, :3] = hex_rgb("#F9DE86")  # 细金边
    # 背面 (u+ud+uw+ud=157, v+ud=4, w=5, h=6)
    out[4, 159, :3] = SKIN_BASE
    out[8, 157:162, :3] = hex_rgb("#8D62F2")
    out[9, 157:162, :3] = hex_rgb("#F9DE86")
    bones["UpperBody"]["cubes"][0]["uv"] = [144, 0]

    # 上衣两侧斜片 [172, 0] (size=1x6x4 -> w=10, h=10)
    paint_solid_rect(out, 172, 0, 12, 12, "#282660", "#1E1C4C")
    out[8:10, 172:184, :3] = hex_rgb("#8D62F2")
    bones["UpperBody"]["cubes"][1]["uv"] = [172, 0]
    bones["UpperBody"]["cubes"][2]["uv"] = [172, 0]

    # 2) 露脐纤腰与短裙腰头 [192, 0] (用于 UpBody 全部立方体，size 最大 5x5x4 -> w=18, h=9)
    # 上半段露脐暖肤色，下半段深靛蓝短裙腰头 + 细金腰链！
    paint_solid_rect(out, 192, 0, 20, 10, "#FDE1D3", "#F6D0BE")
    # 在正面/背面/侧面（v+ud=4..8）画上露脐(4..5) + 金腰带(6) + 深靛蓝裙腰(7..8)
    out[6, 192:212, :3] = hex_rgb("#F9DE86")
    out[7:10, 192:212, :3] = hex_rgb("#242258")
    # 正面肚脐微阴影
    out[5, 198, :3] = SKIN_SHADE
    for c in bones["UpBody"]["cubes"]:
        c["uv"] = [192, 0]

    # 3) 露肩分体宽袖上臂贴图 [144, 16] (size=3x7x3 -> w=12, h=10)
    # 顶部3像素露肩裸肤(v+ud=3..5)，第6行白紫荷叶臂环，下方深靛蓝袖身！
    paint_solid_rect(out, 144, 16, 14, 12, "#FDE1D3", "#F5CFC0")
    out[19:22, 144:158, :3] = SKIN_BASE
    out[22, 144:158, :3] = hex_rgb("#FAF9FF")     # 纯白露肩荷叶边
    out[23, 144:158, :3] = hex_rgb("#C4A8FF")     # 浅紫缎带
    out[24:28, 144:158, :3] = hex_rgb("#242258")  # 深靛蓝长袖
    out[27, 144:158, :3] = hex_rgb("#F9DE86")     # 金边过渡

    # 裁剪 LeftArm / RightArm 去掉厚重和服肩甲 [0, 1]，仅留纤细手臂 [2] 并换用露肩贴图
    for arm_name in ("LeftArm", "RightArm"):
        arm_cubes = bones[arm_name]["cubes"]
        arm_core = arm_cubes[2]
        arm_core["uv"] = [144, 16]
        # 略微收细一点上臂使露肩更精致
        bones[arm_name]["cubes"] = [arm_core]

    # 4) 紫色交叉腰带专属贴图 [164, 16]、深靛蓝腿环 [180, 16]、双侧发髻 [196, 16]、幻彩鞋底 [212, 16]
    paint_solid_rect(out, 164, 16, 14, 12, "#9B74FA", "#7042D8")
    paint_solid_rect(out, 180, 16, 14, 12, "#201E4E", "#161438")
    out[19:22, 185:188, :3] = hex_rgb("#F9DE86")  # 腿环小金扣
    paint_solid_rect(out, 196, 16, 14, 12, "#869DFC", "#657BE8")  # 发髻蓝紫
    paint_solid_rect(out, 212, 16, 14, 12, "#8EE8FF", "#C49EFF")  # 幻彩厚底鞋底
    # 白色堆堆袜贴图 [144, 32] (size=3x8x4 -> w=14, h=12)
    paint_solid_rect(out, 144, 32, 16, 14, "#FAF9FF", "#E4E2F6")
    # 堆堆袜顶部淡紫饰边 + 褶皱横纹
    out[36, 144:160, :3] = hex_rgb("#C9B4FF")
    out[38, 144:160, :3] = hex_rgb("#DCDCF2")
    out[40, 144:160, :3] = hex_rgb("#D2D0EC")
    out[42, 144:160, :3] = hex_rgb("#DCDCF2")
    # 侧边小紫金星饰
    out[39, 146, :3] = hex_rgb("#A78BFA")
    out[39, 152, :3] = hex_rgb("#A78BFA")
    # 裸色大腿贴图 [164, 32] (size=3x9x4 -> w=14, h=13)
    paint_solid_rect(out, 164, 32, 16, 15, "#FDE1D3", "#F4CCB9")
    # 燕尾飘带深靛蓝→幻紫渐变贴图 [184, 32]
    paint_solid_rect(out, 184, 32, 16, 16, "#242258", "#8B5CF6")
    out[46:48, 184:200, :3] = hex_rgb("#F9DE86")  # 末端金边
    # 不对称星空罩裙专属纯净贴图 [204, 32]（深靛蓝 + 紫辉边 + 底部金线 + 小星点）
    paint_solid_rect(out, 204, 32, 16, 16, "#1F1D4E", "#2C296E")
    out[33, 204:220, :3] = hex_rgb("#F9DE86")      # 腰部细金边
    out[39:41, 204:220, :3] = hex_rgb("#F9DE86")   # 下摆金边
    out[36, 208, :3] = hex_rgb("#C9B4FF")          # 星点
    out[37, 212, :3] = hex_rgb("#9EEAFF")
    # 玛丽珍厚底鞋深靛蓝鞋面 [224, 32]
    paint_solid_rect(out, 224, 32, 16, 16, "#26245E", "#1A1844")
    out[35, 224:240, :3] = hex_rgb("#9B74FA")      # 鞋扣紫带

    # =========================================================================
    # B. 重绘短裙、燕尾、腿部与厚底鞋的贴图
    # =========================================================================
    visited_dress = set()

    def recolor_bones(bone_names, fn):
        for bname in bone_names:
            if bname not in bones:
                continue
            for c in bones[bname].get("cubes", []):
                cy = c["origin"][1] + c["size"][1] * 0.5
                for (ux, uy, fw, fh) in cube_uv_pixels(c):
                    for py in range(max(0, uy), min(256, uy + fh)):
                        for px_i in range(max(0, ux), min(256, ux + fw)):
                            if (px_i, py) in visited_dress:
                                continue
                            pix = out[py, px_i]
                            if pix[3] < 15:
                                continue
                            visited_dress.add((px_i, py))
                            rgb = pix[:3]
                            h, s, v = rgb_to_hsv_np(rgb)
                            lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255.0
                            new_rgb = fn(rgb, float(h), float(s), float(v), float(lum), cy, py, uy, fh)
                            if new_rgb is not None:
                                out[py, px_i, :3] = np.clip(new_rgb, 0, 255)

    # 1) 纯白百褶短裙（前/侧/后中层）
    white_skirt_bones = [
        "FL", "FR", "FM", "FL1", "FR1", "FM1",
        "LF", "LF2", "RF", "RF2", "LM", "LM2", "RM", "RM2",
        "BM", "BM2",
    ]
    def tx_white_pleat(rgb, h, s, v, lum, cy, py, uy, fh):
        # 保留原有褶皱明暗，映射到奶白+淡蓝紫阴影，底边加细金丝感
        return ramp_color(0.35 + lum * 0.65, RAMP_WHITE_FRILL)

    recolor_bones(white_skirt_bones, tx_white_pleat)

    # 2) 不对称星空深靛蓝短罩裙 (FFM1, FFM2) 使用纯净星空金边贴图
    for bname in OVERSKIRT_BONES:
        if bname in bones:
            for c in bones[bname]["cubes"]:
                c["uv"] = [204, 32]

    # 3) 后侧双星空燕尾飘带（深靛蓝 -> 梦幻紫渐变）
    def tx_swallowtail(rgb, h, s, v, lum, cy, py, uy, fh):
        if fh > 3 and (py - uy) >= fh - 1 and cy < 17.5:
            return hex_rgb("#F9DE86")
        t = max(0.0, min(1.0, (20.5 - cy) / 8.5))
        c1 = ramp_color(lum * 0.85, RAMP_INDIGO_TRIM)
        c2 = ramp_color(lum, RAMP_SWALLOW)
        return c1 * (1.0 - t) + c2 * t

    recolor_bones(list(SWALLOWTAIL_BONES), tx_swallowtail)

    # 4) 腿部重映射：大腿裸肤 + 小腿白色堆堆袜 + 厚底玛丽珍鞋（幻彩蓝紫底）
    for leg_name in ("LeftLeg", "RightLeg"):
        for c in bones[leg_name]["cubes"]:
            c["uv"] = [164, 32]
    for lleg_name in ("LeftLowerLeg", "RightLowerLeg"):
        for c in bones[lleg_name]["cubes"]:
            c["uv"] = [144, 32]

    # 鞋子：底部平台改用幻彩蓝紫厚底，鞋面改为深靛蓝玛丽珍鞋面（不再像白木屐）
    for foot_name in ("LeftFoot", "RightFoot"):
        for idx, c in enumerate(bones[foot_name]["cubes"]):
            if c["origin"][1] < 0.45 and c["size"][1] <= 1.4:
                c["uv"] = [212, 16]  # 幻彩蓝紫厚底！
            elif c["origin"][1] < 2.2:
                c["uv"] = [224, 32]  # 深靛蓝玛丽珍鞋面

    # =========================================================================
    # C. 几何精修：裁短百褶短裙 + 添加设定标志性立体部件
    # =========================================================================
    # 1) 裁短迷你裙中层，使其停在 Y ≈ 15.0（露出修长白皙大腿与右腿腿环！）
    for bname in MINI_SKIRT_TRIM_BONES:
        if bname not in bones:
            continue
        for c in bones[bname].get("cubes", []):
            old_h = float(c["size"][1])
            if old_h > 3.2:
                new_h = round(old_h * 0.48, 3)
                # 顶部不动，底部上提
                c["origin"][1] = round(float(c["origin"][1]) + (old_h - new_h), 3)
                c["size"][1] = new_h

    # 2) 前裙上缘微降至 Y ≈ 21.1，完美露出设定标志性的可爱露脐细腰！
    for top_front in ("FL", "FR", "FM"):
        if top_front in bones:
            for c in bones[top_front]["cubes"]:
                top_y = c["origin"][1] + c["size"][1]
                if top_y > 21.1:
                    cut = top_y - 21.1
                    c["size"][1] = max(1.5, round(c["size"][1] - cut, 3))
    # 不对称深靛蓝星空罩裙从腰头 Y=21.1 斜垂至 Y=15.8（左偏不对称层次感！）
    if "FFM1" in bones:
        for c in bones["FFM1"]["cubes"]:
            c["origin"] = [-1.6, 15.8, -2.95]
            c["size"] = [3.6, 5.3, 0.9]
    if "FFM2" in bones:
        for c in bones["FFM2"]["cubes"]:
            c["origin"] = [1.0, 16.5, -2.92]
            c["size"] = [2.2, 4.6, 0.9]

    # 3) 注入设定专属立体部件：
    #    - 双侧小团子发髻 (LeftHairBun, RightHairBun)
    #    - 露肩白紫荷叶臂环 (LeftArmRuffle, RightArmRuffle)
    #    - 紫色交叉束腰缎带 (WaistSash) + 胸前/腰间/罩裙发光四芒星
    #    - 后侧双燕尾飘带尖端 + 发光四芒星垂坠 (SwallowTailL/R, SwallowStarL/R)
    #    - 右腿深靛蓝腿环 (RightThighStrap)
    extra_bones = [
        # 双侧小团子发髻（紧贴猫耳外侧下方，正/侧/背均清晰可见）
        {
            "name": "LeftHairBun", "parent": "Head", "pivot": [5.2, 37.2, 1.2], "rotation": [0.0, 0.0, -14.0],
            "cubes": [
                {"origin": [4.0, 35.9, -0.1], "size": [2.4, 2.5, 2.5], "uv": [196, 16]},
                {"origin": [4.5, 36.4, 0.4], "size": [2.2, 1.5, 1.5], "uv": [196, 16]},
            ],
        },
        {
            "name": "RightHairBun", "parent": "Head", "pivot": [-5.2, 37.2, 1.2], "rotation": [0.0, 0.0, 14.0],
            "cubes": [
                {"origin": [-6.4, 35.9, -0.1], "size": [2.4, 2.5, 2.5], "uv": [196, 16]},
                {"origin": [-6.7, 36.4, 0.4], "size": [2.2, 1.5, 1.5], "uv": [196, 16]},
            ],
        },
        # 露肩立体白紫荷叶臂环
        {
            "name": "LeftArmRuffle", "parent": "LeftArm", "pivot": [3.5, 26.8, 0.0], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [1.8, 26.2, -1.95], "size": [3.35, 1.15, 3.9], "uv": [144, 32]},
            ],
        },
        {
            "name": "RightArmRuffle", "parent": "RightArm", "pivot": [-3.5, 26.8, 0.0], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [-5.15, 26.2, -1.95], "size": [3.35, 1.15, 3.9], "uv": [144, 32]},
            ],
        },
        # 紫色交叉束腰缎带（位于短上衣下方、露脐上方，完美复刻设定）
        {
            "name": "WaistSash", "parent": "UpperBody", "pivot": [0.0, 24.4, -2.35], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [-2.9, 23.85, -2.55], "size": [5.8, 1.05, 5.1], "uv": [164, 16]},
                {"origin": [-2.7, 23.4, -2.68], "size": [3.4, 0.85, 0.5], "pivot": [0.0, 24.0, -2.5], "rotation": [0, 0, -18], "uv": [164, 16]},
                {"origin": [-0.7, 23.4, -2.68], "size": [3.4, 0.85, 0.5], "pivot": [0.0, 24.0, -2.5], "rotation": [0, 0, 18], "uv": [164, 16]},
            ],
        },
        # 胸前发光四芒星饰
        {
            "name": "ChestStar", "parent": "UpperBody", "pivot": [0.0, 27.9, -2.42], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [-0.95, 27.72, -2.58], "size": [1.9, 0.36, 0.32], "uv": [144, 192]},
                {"origin": [-0.18, 26.95, -2.58], "size": [0.36, 1.9, 0.32], "uv": [144, 192]},
                {"origin": [-0.45, 27.45, -2.64], "size": [0.9, 0.9, 0.38], "pivot": [0.0, 27.9, -2.45], "rotation": [0, 0, 45], "uv": [176, 192]},
            ],
        },
        # 短裙腰头中央小四芒星扣
        {
            "name": "WaistStar", "parent": "UpBody", "pivot": [0.0, 20.6, -2.35], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [-0.75, 20.45, -2.48], "size": [1.5, 0.3, 0.3], "uv": [144, 192]},
                {"origin": [-0.15, 19.85, -2.48], "size": [0.3, 1.5, 0.3], "uv": [144, 192]},
            ],
        },
        # 罩裙前左侧发光四芒星大挂饰（原案亮点！前置清晰可见）
        {
            "name": "SkirtStarCharm", "parent": "FFM2", "pivot": [2.4, 17.2, -3.45], "rotation": [0.0, -14.0, 8.0],
            "cubes": [
                {"origin": [1.25, 16.98, -3.62], "size": [2.3, 0.44, 0.36], "uv": [144, 192]},
                {"origin": [2.18, 16.05, -3.62], "size": [0.44, 2.3, 0.36], "uv": [144, 192]},
                {"origin": [1.85, 16.65, -3.68], "size": [1.1, 1.1, 0.42], "pivot": [2.4, 17.2, -3.45], "rotation": [0, 0, 45], "uv": [176, 192]},
            ],
        },
        # 后侧双星空燕尾飘带尖端 + 发光四芒星垂坠
        {
            "name": "SwallowTailL", "parent": "BL2", "pivot": [3.5, 12.2, 3.8], "rotation": [12.0, -12.0, -14.0],
            "cubes": [
                {"origin": [2.3, 8.2, 3.2], "size": [2.1, 4.2, 0.7], "uv": [184, 32]},
            ],
        },
        {
            "name": "SwallowStarL", "parent": "SwallowTailL", "pivot": [3.35, 7.6, 3.55], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [2.5, 7.45, 3.4], "size": [1.7, 0.32, 0.32], "uv": [144, 192]},
                {"origin": [3.19, 6.75, 3.4], "size": [0.32, 1.7, 0.32], "uv": [144, 192]},
            ],
        },
        {
            "name": "SwallowTailR", "parent": "BR2", "pivot": [-3.5, 12.2, 3.8], "rotation": [12.0, 12.0, 14.0],
            "cubes": [
                {"origin": [-4.4, 8.2, 3.2], "size": [2.1, 4.2, 0.7], "uv": [184, 32]},
            ],
        },
        {
            "name": "SwallowStarR", "parent": "SwallowTailR", "pivot": [-3.35, 7.6, 3.55], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [-4.2, 7.45, 3.4], "size": [1.7, 0.32, 0.32], "uv": [144, 192]},
                {"origin": [-3.51, 6.75, 3.4], "size": [0.32, 1.7, 0.32], "uv": [144, 192]},
            ],
        },
        # 右大腿深靛蓝星扣腿环（原案细节！）
        {
            "name": "RightThighStrap", "parent": "RightLeg", "pivot": [-2.1, 14.4, 0.0], "rotation": [0.0, 0.0, 0.0],
            "cubes": [
                {"origin": [-3.92, 14.0, -2.14], "size": [3.68, 0.82, 4.28], "uv": [180, 16]},
            ],
        },
    ]
    g["bones"].extend(extra_bones)

    tex_img = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA")
    return geo, tex_img


def build_cpm_project_starry_dress(geo: dict):
    # 临时替换 base_builder 的 EXCLUDED_BONES 与自发光骨骼判定，复用完全一致的 CPM v1 导出器！
    old_excl = base_builder.EXCLUDED_BONES
    base_builder.EXCLUDED_BONES = DRESS_EXCLUDED_BONES
    try:
        config, anims, n_nodes = base_builder.build_cpm_project_from_geo(geo)
        config["modelId"] = "geminicat_starry_dress_3d"

        # 递归给所有星辰装饰部件开启 glow=True
        def mark_glow(node):
            if any(node.get("name", "").startswith(gname) for gname in GLOW_BONES):
                node["glow"] = True
            for ch in node.get("children", []):
                mark_glow(ch)

        for el in config["elements"]:
            mark_glow(el)
        return config, anims, n_nodes
    finally:
        base_builder.EXCLUDED_BONES = old_excl


def render_starry_dress_preview(geo: dict, tex_img: Image.Image):
    geo = base_builder.refine_geo_forearm_sleeves(geo)
    old_excl = base_builder.EXCLUDED_BONES
    base_builder.EXCLUDED_BONES = DRESS_EXCLUDED_BONES
    try:
        W, H = 1360, 680
        img = Image.new("RGBA", (W, H), (18, 20, 34, 255))
        draw = ImageDraw.Draw(img)

        draw.rectangle([0, 0, W, 56], fill=(28, 30, 54, 255))
        draw.text(
            (24, 18),
            "GeminiCat 3D Starry Dress CPM Model (Reference-Sheet Outfit on FoxDream Topology | bilibili BV1ax1XzNEHV)",
            fill=(242, 244, 255, 255),
        )

        draw.rounded_rectangle([20, 74, W - 20, H - 22], radius=16, fill=(24, 26, 44, 255), outline=(52, 56, 92, 255), width=2)
        for gx in range(44, W - 36, 38):
            draw.line([(gx, 108), (gx, H - 58)], fill=(32, 35, 58, 255), width=1)
        for gy in range(108, H - 58, 38):
            draw.line([(44, gy), (W - 36, gy)], fill=(32, 35, 58, 255), width=1)

        tex_arr = np.array(tex_img, dtype=np.float32)
        views = [
            ("Front (Starry Crop Top + Mini-Skirt)", 0,    4, 10.6, 185),
            ("3/4 Front (Off-Shoulder + Star Charm)", -22, 6, 10.6, 510),
            ("Side (Swallowtail + Slim Cat Tail)",   -84,  4, 10.4, 835),
            ("3/4 Back (Buns + Swallowtails + Tail)", -152, 6, 10.6, 1155),
        ]
        for label, yaw, pitch, sc, cx in views:
            draw.ellipse([cx - 58, 578, cx + 58, 598], fill=(13, 15, 26, 255))
            v_img = base_builder.render_uv_view(geo, tex_arr, 340, 520, yaw, pitch, sc, center_y=21.5)
            img.alpha_composite(v_img, (cx - 170, 96))
            draw.text((cx - len(label) * 3, 616), label, fill=(204, 210, 246, 255))

        img.save(PREVIEW_OUT)
    finally:
        base_builder.EXCLUDED_BONES = old_excl


GOLD = "#FFDB86"
IVORY = "#FFF5D9"
SKIN = "F2A4A0 FBC1B6 FCDCC8 FEEDDE"
NIGHT = "161437 22204C 35306C 514195 7857C1 9A7BE2"


def star(draw, x, y):
    draw.line((x, y - 1, x, y + 1), GOLD)
    draw.line((x - 1, y, x + 1, y), GOLD)
    draw.point((x, y), IVORY)


def dress_fabric(kind, w, h, face):
    front = face == "front"
    edge = face in ("left", "right")
    flat = face in ("top", "bottom")
    if kind == "braid":
        return braid(w, h)
    if kind in ("thigh", "knee"):
        return leg(kind, w, h, face)
    if kind in ("waist", "hip"):
        rows = ["11111111", "22222222", "23333332", "23333332",
                "22333322", "12233221", "11111111", "00000000"]
        im = pixels(rows, SKIN, w, h)
        if front and kind == "waist":
            ImageDraw.Draw(im).point((w // 2, 2), "#FBC1B6")
        return im
    if kind == "shoulder":
        if flat:
            return Image.new("RGBA", (w, h), "#FEEDDE" if face == "top" else "#242050")
        # Bare shoulder ends inside the ruffle. The sleeve continues to the elbow.
        return pixels(["12222", "23333", "23333", "22333", "11222", "00000",
                       "45554", "45554", "45654", "45654", "44544"],
                      SKIN + " 1B193F 292459 423780", w, h)

    if kind in ("sock", "ruffle", "pleat"):
        # Stagger the dips of the knit folds so the back and side do not read as stripes.
        rows = ["23333332", "33222223", "22111222", "12223332", "23333321",
                "33332112", "22211223", "11223333", "23333222", "33322211",
                "22211122", "11222332", "23333332", "33222221", "22211112"]
        if kind == "pleat":
            rows = ["12233221", "12333321", "12333321", "23333221", "23333221", "12222211"]
        im = pixels(rows, "A294CC C8C6E7 E9EAFF FFFBFF", w, h)
        if not flat:
            d = ImageDraw.Draw(im)
            if kind == "sock" and h >= 12 and face in ("right", "front"):
                x = w - 3 if front else w // 2
                y = 5 if front else 10
                d.polygon([(x, y - 2), (x + 2, y), (x, y + 2), (x - 2, y)], "#8963C6")
                star(d, x, y)
            elif kind == "ruffle":
                d.line((0, h - 1, w, h - 1), "#AA80DE")
        return im

    if kind == "glass":
        return pixels(["112333221", "234443322", "333221112", "211100011"],
                      "5145A4 7461D6 9C99FA 82D4F4 D3FFFF", w, h)
    if kind in ("shoe", "strap", "buckle"):
        rows = ["011223221", "122344321", "122221111", "011111100", "000000000"]
        im = pixels(rows, NIGHT if kind == "shoe" else "352369 5C3B98 845BCF AD87F5 DDC7FF", w, h)
        if kind == "strap" and h <= 3:
            return pixels(["2233322", "3344433", "1122211"], "352369 5C3B98 845BCF AD87F5 DDC7FF", w, h)
        if kind == "buckle":
            d = ImageDraw.Draw(im)
            d.rectangle((0, 0, w - 1, h - 1), outline=GOLD)
            d.point((w // 2, h // 2), IVORY)
        return im
    if kind == "sash":
        return pixels(["1233321", "2344432", "2233321", "1122221"], NIGHT, w, h)

    rows = ["011111110", "112222211", "122222221", "122223321",
            "223333322", "233334432", "334444433", "344555443"]
    im = pixels(rows, NIGHT, w, h)
    if flat:
        return im
    d = ImageDraw.Draw(im)
    if kind == "bodice" and front:
        # Cut the sweetheart neckline into the front face, leaving the gold piping below.
        for x in range(w):
            distance = abs(2 * x + 1 - w)
            depth = max(0, 6 - distance // 2)
            for y in range(depth):
                tone = 2 if y <= 1 or y == depth - 1 else 3
                if y == 2 and distance == 5:
                    tone = 1
                d.point((x, y), "#" + SKIN.split()[tone])
            d.point((x, depth), GOLD)
        for x in (2, w - 3):
            d.point((x, h - 4), IVORY)
    if kind in ("overskirt", "train", "ribbon", "sleeve") and w >= 5 and h >= 7:
        x, y = w // 2, h // 2
        if not edge or kind == "sleeve":
            star(d, x, y)
            d.point((x - 2, y - 3), IVORY)
            d.point((x + 2, y + 2), "#ABDFFF")
    if kind in ("overskirt", "ribbon", "garter", "bodice", "sleeve", "train"):
        d.line((0, h - 1, w - 1, h - 1), GOLD)
    if kind == "overskirt" and not edge:
        d.line((w - 1, 0, w - 1, h - 1), GOLD)
    return im


def refine_dress(config, image):
    face_and_hands(config, image)
    atlas = Atlas(image, dress_fabric)
    for n, _, _, pivot in tree(config):
        name = n["name"]
        # Bring the pendants forward of the angled panels. Absolute positions
        # keep this operation stable when reloading a previously refined project.
        if name in ("SkirtStarCharm", "WaistStar"):
            target = -4.76 if name == "SkirtStarCharm" else -3.76
            n["pos"]["z"] = round(n["pos"]["z"] + (target - pivot[2]) * S, 4)
        if not n["texture"] or n["glow"]:
            continue
        bone, index = name.rsplit("_c", 1)
        i = int(index)
        part = bone.removeprefix("Left").removeprefix("Right")
        if part == "HairBun":
            n["size"] = vec((1.94, 1.98, 1.98) if not i else (1.69, 1.86, 1.86))
            sign = 1 if bone.startswith("Left") else -1
            n["offset"] = vec((0.51 * sign - 0.97, -0.99, -1.04) if not i else
                              (0.86 * sign - 0.845, -0.93, -0.98))
            n["rotation"]["x"] = 45 if i else 0
            atlas.paint(n, "braid", 4)
        elif part == "Arm":
            atlas.paint(n, "shoulder")
        elif part == "ArmRuffle":
            atlas.paint(n, "ruffle", 4)
        elif part == "ForeArm" and i in (0, 8, 12):
            atlas.paint(n, "ruffle" if i == 12 else "sleeve", 3)
        elif part == "Leg":
            atlas.paint(n, "knee" if i else "thigh")
        elif part == "LowerLeg":
            atlas.paint(n, "sock", 3)
        elif part == "Foot":
            # Repurpose the small kimono sandal tabs as a raised instep band
            # and an enamel buckle. Keep the toe, heel and sole silhouettes.
            if i in (7, 12):
                sign = 1 if bone.startswith("Left") else -1
                buckle = i == 12
                size = np.array((0.96, 0.96, 0.28) if buckle else (3.65, 0.81, 0.53))
                center = np.array(((3.04 if buckle else 2.09) * sign, 2.84, -4.67 if buckle else -4.40))
                n["pos"] = vec((center - (2.09 * sign, 2.55, -0.86)) * (S, -S, S))
                n["rotation"] = vec((0, 0, 45 if buckle else 0))
                n["size"] = vec(size * S)
                n["offset"] = vec(-size * S / 2)
            kind = {2: "glass", 4: "glass", 5: "glass", 6: "strap", 7: "strap",
                    12: "buckle", 13: "strap"}.get(i, "shoe")
            atlas.paint(n, kind, 6 if kind == "buckle" else 4)
        elif part == "ThighStrap":
            atlas.paint(n, "garter", 4)
        elif bone == "UpBody":
            atlas.paint(n, "waist" if i == 5 else "hip")
        elif bone == "UpperBody":
            atlas.paint(n, "bodice" if i == 0 else "panel", 3)
        elif bone == "WaistSash":
            if i == 2:
                n["offset"]["z"] = -0.178
            atlas.paint(n, "sash", 3)
        elif bone in OVERSKIRT_BONES:
            atlas.paint(n, "overskirt", 4)
        elif bone in SWALLOWTAIL_BONES:
            atlas.paint(n, "train", 3)
        elif bone.startswith("SwallowTail"):
            atlas.paint(n, "ribbon", 4)
        elif bone in MINI_SKIRT_TRIM_BONES or bone in ("LF", "RF", "LM", "RM", "FL", "FR", "FM", "BM"):
            atlas.paint(n, "pleat", 3)
    atlas.pack(config)


def main():
    parser = argparse.ArgumentParser(description="Build the Starry Dress CPM assets offline.")
    parser.add_argument("--from-foxdream", action="store_true",
                        help="Recreate the rig from unpacked FoxDream sources instead of the packaged project.")
    if parser.parse_args().from_foxdream:
        geo, image = build_starry_dress_geo_and_tex()
        config, _, _ = build_cpm_project_starry_dress(geo)
    else:
        config, image = load_project(PROJECT_OUT)
    reference = base_builder.build_cpm_animations_from_config(config)
    refine_dress(config, image)
    export(config, image, reference, PROJECT_OUT.with_suffix(""),
           "STARRY DRESS     +     Midnight constellations", "02")


if __name__ == "__main__":
    main()
