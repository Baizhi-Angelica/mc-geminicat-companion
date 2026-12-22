"""Offline winter outfit builder. Dimensions in the design helpers use FoxDream units, Y up."""

import numpy as np
from PIL import ImageDraw

import build_cpm_catgirl_assets as base
from cpm_outfit import (
    AXES,
    ONE,
    S,
    ZERO,
    Atlas,
    pixels,
    braid,
    face_and_hands,
    leg,
    export,
    load_project,
    tree,
    vec,
    xyz,
)

OUT = base.CPM_DIR / "gemini_cat_winter_cloak"


PALETTES = {
    "silk": "5A0814 8C1020 BE1C2E DF3848",
    "fur": "D6C8DC E9DFEC FAF4F8 FFFFFF",
    "cream": "DCC7D4 EDDDE1 FFF4E9 FFFDFC",
    "sole": "975947 B97F63 DCA783 F1CAA7",
    "gold": "A45425 D9923C F7CB75 FFF1B9",
    "jade": "4D908D 83C3BE C2F4E8 F5FFFA",
    "pink": "BE4966 E67791 F7A9BD FFE4EA",
    "cord": "810F23 B41A33 DC354A FF8D97",
}
GOLD = "#FFD487"


def fabric(kind, w, h, face):
    if kind.startswith("winter_"):
        return leg(kind, w, h, face)
    if kind == "braid":
        return braid(w, h)
    material = {
        "hem": "silk",
        "cloak": "silk",
        "belt": "silk",
        "sash": "cream",
        "boot": "cream",
        "sleeve": "cream",
        "lace": "fur",
    }.get(kind, kind)
    if material == "fur":
        rows = ["233332", "333333", "233332", "122221", "011110"]
    elif material == "silk":
        rows = ["01122221", "11223321", "12233321", "12333322", "22333221", "22332221"]
    elif material == "cream":
        rows = [
            "11222221",
            "12233322",
            "22333322",
            "22333222",
            "12222332",
            "12333222",
            "22332211",
            "12223322",
            "11222221",
        ]
    elif material == "sole":
        rows = ["12222221", "23333332", "12222221", "01111110"]
    elif material == "jade":
        rows = ["1221", "2332", "1222", "0111"]
    else:
        rows = ["12221", "12321", "13321", "12321", "02210"]
    im = pixels(rows, PALETTES[material], w, h)
    if face in ("top", "bottom"):
        return im
    d = ImageDraw.Draw(im)

    def plum(x, y, color):
        for dx, dy in [(0, -1), (-1, 0), (1, 0), (-1, 1), (1, 1)]:
            d.point((x + dx, y + dy), color)
        d.point((x, y), GOLD)

    if kind in ("hem", "cloak") and h >= 6:
        # Leave a row of vermilion between blossoms and the crest of each wave.
        for x in range(w):
            phase = x % 8
            y = h - 2 - (0, 1, 2, 2, 2, 2, 1, 0)[phase]
            d.point((x, y), "#FFF2CE" if 2 <= phase <= 5 else GOLD)
            d.point((x, h - 1), "#E9A34E")
        if w >= 5 and h >= 11:
            cx, cy = w // 2, h - 9
            # One large emblem per main panel, with five separate petal tips.
            if w >= 9 and h >= 13:
                blossom = ("...#...", "..###..", "##.#.##", ".#####.", "..#.#..", ".##.##.")
                for row, mask in enumerate(blossom):
                    for col, petal in enumerate(mask):
                        if petal == "#":
                            d.point((cx + col - 3, cy + row - 3), "#FFFFFF")
                d.point((cx, cy), GOLD)
            else:
                plum(cx, cy, "#FFFFFF")
            if w >= 12 and h >= 16:
                d.line((cx + 2, cy - 4, cx + 3, cy - 5), GOLD)
                d.point((cx + 4, cy - 6), "#FFF5DA")
    if kind == "cord" and h > w:
        d.line((w // 2, 1, w // 2, h - 1), "#FF8180")
    if kind == "belt":
        for y in (0, h - 1):
            d.line((0, y, w - 1, y), GOLD)
    if kind in ("boot", "sleeve") and w >= 4:
        if kind == "sleeve":
            d.line((0, 3, w, 3), "#BE1C2E")
        x, y = (w // 2, 1) if kind == "sleeve" else (w // 3, h // 2)
        d.line((x + 1, y + 1, x + 3, y - 2), "#EBABB0")
        plum(x, y, "#CE3043" if kind == "sleeve" else "#ED9298")
    if kind == "sash":
        d.line((0, 0, 0, h), "#EDB569")
        d.line((0, h - 2, w, h - 2), "#E6BC87")
    if kind == "lace":
        for x in range(w):
            if x % 4 == 0:
                d.point((x, h - 1), (0, 0, 0, 0))
            else:
                d.point((x, h - 1), "#FFFFFF")
    if material == "jade":
        d.point((w // 3, h // 3), "#FFFFFF")
    return im


class Outfit:
    def __init__(self, config, image):
        self.atlas = Atlas(image, fabric)
        # The editor project also mounts a second copy of these subtrees at
        # body level. Keep their animated originals under UpBody.
        body = next(r for r in config["elements"] if r["id"] == "body")
        body["children"] = [n for n in body["children"] if n["name"] == "UpBody"]
        remove = set("LF3 LB3 LM3 RF3 RB3 RM3 BR3 BL3 BM3 FL2 FR2 FM2".split())
        for n, *_ in list(tree(config)):
            if "children" in n:
                n["children"] = [
                    c
                    for c in n["children"]
                    if not c["name"].startswith(("bow", "FFM")) and c["name"] not in remove
                ]
        self.bones = {}
        self.pivots = {}
        self.next_id = 2000
        for n, _, _, p in tree(config):
            self.bones[n["name"]] = n
            self.pivots[n["name"]] = p
        self.config = config

    def add(self, parent, name, center, size=ZERO, kind=None, density=3, rotation=ZERO):
        pos = (np.array(center) - self.pivots[parent]) * AXES
        n = dict(
            name=name,
            show=True,
            texture=bool(kind),
            textureSize=1,
            offset=vec(-np.array(size) * S / 2),
            pos=vec(pos),
            rotation=vec(rotation),
            size=vec(np.array(size) * S),
            rscale=vec(ONE),
            scale=vec(ONE),
            u=0,
            v=0,
            color="ffffff",
            mirror=bool(center[0] < 0 and kind),
            mcScale=0,
            glow=False,
            recolor=False,
            hidden=False,
            singleTex=False,
            extrude=False,
            locked=False,
            nameColor=0,
            storeID=self.next_id,
        )
        self.next_id += 1
        children = self.bones[parent].setdefault("children", [])
        if kind:
            n["name"] = f"{parent}_c{len(children)}"
            self.atlas.paint(n, kind, density)
        else:
            self.bones[name] = n
            self.pivots[name] = np.array(center)
        children.append(n)
        return n["name"]

    def box(self, parent, center, size, kind, density=3, rot=ZERO):
        self.add(parent, None, center, size, kind, density, rot)

    def pendant(self, parent, x, y, z, kind="pink", length=1.35):
        self.box(parent, (x, y, z), (0.79, 0.79, 0.72), "jade", 6, (0, 0, 45))
        self.box(parent, (x, y - 0.51, z), (0.42, 0.29, 0.44), "gold", 5)
        self.box(parent, (x, y - 0.6 - length / 2, z), (0.56, length, 0.5), kind, 6)
        if kind == "cord":
            self.box(parent, (x, y - 0.60, z), (0.62, 0.18, 0.56), "gold", 5)
        self.box(parent, (x, y - 0.35 - length, z), (0.68, 0.57, 0.58), kind, 5)

    def hair(self, side, s):
        bun = self.add("Head", side + "HairBun", (6 * s, 37.4, 0.55), rotation=(0, 0, -14 * s))
        # Crossed octagons make a rounded chignon without a ring of loose cubes.
        for angle in (0, 45):
            self.box(
                bun, (6.08 * s, 37.4, 0.55), (2.64 if angle else 2.71, 2.85, 2.85), "braid", 4, (angle, 0, 0)
            )
            self.box(
                bun, (7.28 * s, 37.4, 0.55), (0.65 if angle else 0.79, 2.29, 2.29), "braid", 4, (angle, 0, 0)
            )
        self.box(bun, (6 * s, 36, 0.52), (1.18, 0.44, 1.3), "cord", 4)
        for j, color in enumerate(("cream", "pink")):
            self.box(
                bun,
                ((6.56 + 0.56 * j) * s, 34.24, 0.5 + j * 0.55),
                (0.72, 3.79, 0.26),
                color,
                5,
                (7 + j * 5, 14 * s, (-6 - 13 * j) * s),
            )
        self.pendant(bun, 6.4 * s, 35.75, -0.66, "cord", 1.57)

    def limbs(self, side, s):
        arm, fore = side + "Arm", side + "ForeArm"
        leg, lower, foot = side + "Leg", side + "LowerLeg", side + "Foot"
        for name, keep in [(arm, [2]), (fore, [0, 7, 8, 12]), (foot, [0, 1, 2, 3, 4, 5])]:
            bone = self.bones[name]
            bone["children"] = [
                c for c in bone["children"] if not c["texture"] or int(c["name"].split("_c")[-1]) in keep
            ]
        for name in (arm, fore, side + "Hand", leg, lower, foot):
            for n in self.bones[name]["children"]:
                if not n["texture"]:
                    continue
                i = int(n["name"].split("_c")[-1])
                if name == side + "Hand" or (name == fore and i == 7):
                    continue  # FoxDream 3x3 palm and fingers, at the native scale
                if name == arm or name == fore:
                    material = "sleeve" if name == fore and i == 12 else "cream"
                elif name == foot:
                    material = "sole" if i in (2, 4, 5) else "cream"
                elif name == lower and i == 1:
                    material = "boot"
                    n["size"]["y"] = 3.1
                    n["offset"]["y"] = 2.91
                elif name == lower:
                    material = "winter_shin"
                else:
                    material = "winter_thigh" if i == 0 else "winter_knee"
                self.atlas.paint(n, material, {"boot": 4, "sleeve": 4}.get(material, 2))
        for parent, name, x, y in [
            (fore, side + "WinterFurCuff", 3.44, 17.99),
            (lower, side + "BootFur", 2.08, 7.13),
        ]:
            band = self.add(parent, name, (x * s, y, 0))
            cuff = parent == fore
            self.box(band, (x * s, y, 0), (3.87, 0.74 if cuff else 1.23, 4.13), "fur", 3)
            for i in range(4):
                for j in (-1, 1):
                    self.box(
                        band,
                        ((x + (i - 1.5) * 0.95) * s, y + 0.105 * (-1) ** i, j * (1.98 + 0.04 * (i % 2))),
                        (1.08, 0.74 if cuff else 1.14, 0.60),
                        "fur",
                        3,
                        (0, 0, (-1) ** i * 10),
                    )
        x = 3.15 * s
        bow = self.add(lower, side + "BootBow", (x, 5.99, -2.12))
        for j in (-1, 1):
            self.box(bow, (x + 0.57 * j, 6, -2.16), (0.86, 0.57, 0.39), "cord", 6, (0, 0, j * -27))
            self.box(bow, (x + 0.43 * j, 4.98, -2.15), (0.32, 1.58, 0.32), "cord", 6, (0, 0, j * -12))
            self.box(bow, (x + 0.56 * j, 6, -2.36), (0.37, 0.22, 0.12), "cream", 3, (0, 0, -27 * j))
            self.box(bow, (x + 0.56 * j, 4.37, -2.24), (0.43, 0.72, 0.38), "cord", 4, (0, 0, -12 * j))
        self.box(bow, (x, 5.88, -2.39), (0.51, 0.51, 0.32), "gold", 5, (0, 0, 45))

    def dress(self):
        upper = self.bones["UpperBody"]
        upper["children"] = [
            n for n in upper["children"] if not n["texture"] or int(n["name"].split("_c")[-1]) < 13
        ]
        for n, _, _, p in list(tree(self.config)):
            name = n["name"]
            if name.startswith("UpBody_c"):
                self.atlas.paint(n, "silk", 1)
            if name.startswith("UpperBody_c"):
                i = int(name.split("_c")[-1])
                self.atlas.paint(n, "cream" if i in (7, 8, 10, 12) else "silk", 1)
            if name.endswith("_c0") and name[:2] in "LF LB LM RF RB RM BR BL BM FL FR FM".split():
                hem = name[2].isdigit()
                self.atlas.paint(n, "hem" if hem else "silk", 4 if hem else 2)
                if hem:
                    # Inner scallop follows each original pleat's local rotation.
                    size = xyz(n, "size") / S
                    off = xyz(n, "offset") / AXES
                    rot = xyz(n, "rotation").tolist()
                    center = p + base.rot_bedrock(rot) @ (off + [size[0] / 2, -size[1] - 0.22, size[2] / 2])
                    self.box(name.split("_")[0], center, (size[0] * 1.02, 0.75, 0.88), "lace", 3, rot)
        self.box("UpperBody", (0, 23.84, -2.77), (8.3, 1.88, 0.37), "belt", 4)
        self.box("UpperBody", (0, 23.85, -3.07), (1.15, 1.15, 0.32), "gold", 4, (0, 0, 45))
        for s, suffix in [(1, "L"), (-1, "R")]:
            sash = self.add("UpperBody", "WinterFrontSash" + suffix, (1.42 * s, 23, -3.2))
            self.box(sash, (2.12 * s, 17.94, -3.96), (1.01, 10.18, 0.33), "sash", 4, (-11.5, 0, -8 * s))
            self.pendant(sash, 1.49 * s, 22.27, -4.32)

    def cape(self):
        collar = self.add("UpperBody", "WinterFurCollar", (0, 30, 0))
        clasps = self.add("UpperBody", "WinterCloakClasps", (0, 27, -3.9))
        for y in (28.18, 26.28):
            self.box(clasps, (0, y, -4.03), (3.72, 0.18, 0.22), "gold", 5)
            self.box(clasps, (0, y, -4.22), (0.42, 0.42, 0.32), "gold", 6, (0, 0, 45))
        for s, suffix in [(1, "L"), (-1, "R")]:
            for j in range(5):
                self.box(
                    collar,
                    (
                        (1.1 + j * 0.89) * s,
                        29.35 + 0.45 * min(j, 2) - 0.24 * max(j - 2, 0),
                        -3.29 + 0.067 * j**2,
                    ),
                    (1.53, 1.57 + 0.14 * (j % 2), 1.64),
                    "fur",
                    3,
                    (9, 0, (-21 + j * 11) * s),
                )
            self.box(collar, (4.52 * s, 29.82, 0.25), (1.48, 1.34, 4.8), "fur", 2, (0, 0, 17 * s))
            self.box(collar, (2.27 * s, 30.21, 2.71), (4.68, 1.4, 1.42), "fur", 2)
            for y in (28.18, 26.28):
                for j in (-1, 1):
                    self.box(
                        clasps,
                        ((1.61 + 0.39 * j) * s, y, -4.14),
                        (0.62, 0.48, 0.2),
                        "gold",
                        6,
                        (0, 0, j * 38),
                    )
                    self.box(clasps, (1.61 * s, y + 0.4 * j, -4.18), (0.4, 0.48, 0.21), "gold", 6, (0, 0, 45))
                self.box(clasps, (1.61 * s, y, -4.48), (0.43, 0.43, 0.3), "cord", 5)
            self.pendant(clasps, 1.90 * s, 25.26, -4.68, "cord", 2.06)

            # Short, open shoulder wings leave the elbow and wrist independent.
            front = self.add("UpperBody", "WinterCloakFront" + suffix, (1.25 * s, 29.7, -3))
            wing = self.add("UpperBody", "WinterCloakSide" + suffix, (4.3 * s, 29.6, 1))
            back = self.add("UpperBody", "WinterCloakBack" + suffix, (0, 30, 3))
            self.box(front, (4.46 * s, 25.09, -3.07), (4.46, 9.43, 0.64), "cloak", 4, (-6, 0, -15 * s))
            self.box(front, (2.23 * s, 25.59, -3.54), (0.77, 9.45, 0.96), "fur", 3, (-6, 0, -15 * s))
            self.box(front, (5.69 * s, 20.53, -3.61), (4.89, 0.98, 1.03), "fur", 3, (-6, 0, -15 * s))
            self.box(wing, (6.01 * s, 25.46, -0.29), (1, 9.18, 5.54), "cloak", 2, (0, 0, -23 * s))
            self.box(wing, (7.8 * s, 21.17, -0.29), (1.33, 1.01, 5.98), "fur", 2, (0, 0, -23 * s))
            self.box(wing, (6.95 * s, 23.19, 3.34), (1.16, 11.59, 1.76), "cloak", 2, (9, 0, -21 * s))
            self.box(wing, (9.06 * s, 17.68, 4.22), (1.4, 1.02, 2.15), "fur", 3, (9, 0, -21 * s))
            self.pendant(wing, 9.52 * s, 16.79, 4.46)
            # Individual locks break up the straight piping at the bias hem.
            for j in range(6):
                self.box(
                    front,
                    ((3.74 + j * 0.78) * s, 19.72 + 0.21 * j, -3.86),
                    (0.91, 0.81 + 0.14 * (j % 2), 0.82),
                    "fur",
                    2,
                    (4, 0, (j % 3 - 1) * 15),
                )
                self.box(
                    front,
                    ((1.14 + 0.405 * j) * s, 29.08 - 1.48 * j, -3.48 - 0.15 * j),
                    (0.96, 1.06, 0.84),
                    "fur",
                    2,
                    (0, 0, (-9 - j % 2 * 14) * s),
                )
            # Back yoke closes above the tail. The two bias-cut halves fan
            # apart below y=21 so the tail can swing in the resulting notch.
            self.box(back, (1.63 * s, 26.22, 3.23), (3.26, 8.13, 0.41), "silk", 2, (10, 0, 0))
            self.box(back, (4.15 * s, 23.8, 3.96), (6.35, 12.87, 0.81), "cloak", 3, (10, 0, -16 * s))
            self.box(back, (5.96 * s, 17.59, 5.05), (6.78, 1.18, 1.28), "fur", 2, (10, 0, -16 * s))
            self.box(back, (1.71 * s, 19.61, 4.67), (1.02, 5.88, 1.04), "fur", 2, (10, 0, -23 * s))
            for j in range(7):
                self.box(
                    back,
                    ((3.04 + j * 0.95) * s, 16.46 + 0.275 * j, 5.39),
                    (1.16, 0.91 + 0.14 * (j % 2), 0.93),
                    "fur",
                    2,
                    (10, 0, (-24 + j % 3 * 10) * s),
                )

    def build(self):
        face_and_hands(self.config, self.atlas.image)
        self.dress()
        self.cape()
        for side, s in (("Left", 1), ("Right", -1)):
            self.hair(side, s)
            self.limbs(side, s)
        self.atlas.pack(self.config)


def main():
    config, image = load_project(base.PROJECT_OUT)
    reference = base.build_cpm_animations_from_config(config)
    config["modelId"] = "geminicat_winter_cloak"
    Outfit(config, image).build()
    export(config, image, reference, OUT, "WINTER CLOAK     +     Plum blossoms in snow", "03", limit=850)


if __name__ == "__main__":
    main()
