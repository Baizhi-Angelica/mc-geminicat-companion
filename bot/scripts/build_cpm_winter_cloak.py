"""Offline winter outfit builder. Dimensions in the design helpers use FoxDream units, Y up."""
import base64
import io
import json
import math
import struct
import zipfile

import numpy as np
from PIL import Image, ImageDraw

import build_cpm_catgirl_assets as base

OUT = base.CPM_DIR / "gemini_cat_winter_cloak"
S = base.SCALE_TO_PLAYER
AXES = np.array([S, -S, S])
ROOTS = dict(
    head=(0, 31.7, 0),
    body=(0, 31.7, 0),
    left_arm=(3.25, 29.1, 0),
    right_arm=(-3.25, 29.1, 0),
    left_leg=(2.4, 18.95, 0),
    right_leg=(-2.4, 18.95, 0),
)
ZERO = (0, 0, 0)
ONE = (1, 1, 1)


def vec(values):
    return dict(zip("xyz", (round(float(x), 4) for x in values)))


def xyz(node, key):
    return np.array([node[key][a] for a in "xyz"])


def tree(config):
    """Identical pre-order to the animation encoder. IDs 6..9 are reserved."""

    def visit(parent, pid, pivot):
        for n in parent.get("children", []):
            tid = next(ids)
            p = pivot + xyz(n, "pos") / AXES
            yield n, tid, pid, p
            yield from visit(n, tid, p)

    ids = iter(range(10, 1034))
    for root in config["elements"]:
        yield from visit(root, list(ROOTS).index(root["id"]), ROOTS[root["id"]])


def encode(config, png, anims):
    """CPM Cube.saveDefinitionCubeV2, slim player, box UVs, embedded skin."""
    uint = base._cpm_write_varint
    block = base._cpm_block

    def fixed(v):
        return int(np.float32(v) * np.float32(682))

    def vector(n, key):
        return b"".join(base._cpm_write_signed_varint(fixed(v)) for v in xyz(n, key))

    cubes = bytearray()
    effects = bytearray()
    entries = list(tree(config))
    for n, tid, parent, _ in entries:
        mesh = any(n["size"].values())
        tex = n["textureSize"] * (-1 if n["mirror"] else 1)
        flags = (3 if mesh else 0) | (4 if n["hidden"] else 0)
        if mesh and tex != 1:
            flags |= 16
        if mesh and abs(n["mcScale"]) > 0.0001:
            flags |= 32
        if (mesh and not n["texture"]) or any(tuple(n[k].values()) != ONE for k in ("scale", "rscale")):
            raise ValueError(f"Unsupported cube format {n['name']}")
        cubes += bytes([flags]) + uint(parent) + vector(n, "pos")
        angles = (xyz(n, "rotation").astype(np.float32) % 360) / 360 * 65535
        cubes += struct.pack(">HHH", *map(int, angles))
        if mesh:
            cubes += vector(n, "size") + vector(n, "offset")
            if flags & 16:
                cubes += struct.pack("b", tex)
            cubes += uint(n["u"]) + uint(n["v"])
            if flags & 32:
                cubes += struct.pack(">h", fixed(n["mcScale"]))
        if n["glow"]:
            effects += block(8, b"\0" + uint(tid))
    data = bytearray(block(11, b"\0") + block(21, uint(len(entries)) + cubes))
    for i in range(6):
        data += block(22, bytes([1, i]))
    data += effects + block(23, base.encode_cpm_animation_block(config, anims))
    data += block(17, struct.pack(">BHH", 0, 256, 256) + uint(len(png)) + png)
    data += block(8, b"\x09\x01") + b"\0\0"
    checksum = sum(data) & 65535
    return b"S" + data + struct.pack(">HH", checksum, checksum)


def dimensions(n):
    return tuple(math.ceil(x * n["textureSize"]) for x in xyz(n, "size"))


def preview_geo(config, original_uv=False):
    """Invert build_cpm_project_from_geo for the shared Z-buffer renderer."""
    bones = {}
    for n, tid, parent, p in tree(config):
        if n["hidden"] or (parent >= 10 and parent not in bones):
            continue
        bone = dict(name=str(tid), pivot=p.tolist(), rotation=xyz(n, "rotation").tolist())
        if parent in bones:
            bone["parent"] = str(parent)
        if n["texture"]:
            size = np.round(xyz(n, "size") / S, 3)
            origin = p + xyz(n, "offset") / AXES - [0, size[1], 0]
            k = n["textureSize"]
            cube = dict(
                origin=origin.tolist(),
                size=size.tolist(),
                inflate=n["mcScale"] / S,
                uv=[n["u"] * k, n["v"] * k],
                mirror=n["mirror"],
                glow=n["glow"],
            )
            if not original_uv:
                cube["uv_size"] = dimensions(n)
            bone["cubes"] = [cube]
        bones[tid] = bone
    return {"minecraft:geometry": [{"bones": list(bones.values())}]}


# Keep the pale lining warm against the blue hair. Four steps per material,
# from the deepest seam to the highlights on the raised threads.
PALETTES = {
    "silk": "5E0B16 8E1222 BE1E30 DF3C4C",
    "fur": "D1BAC4 E5D3DA F7EEF0 FFFDFB",
    "cream": "DBC9BE EFE3D9 FBF5EE FFFDFB",
    "skin": "E8B9A5 F5CEBC FCE2D2 FFF2EA",
    "leg_skin": "E5B5A0 F3C9B6 FCE2D2 FFF2EA",
    "hand_skin": "E6B7A2 F4CBB8 FCE2D2 FFF2EA",
    "sole": "794539 8B5D48 B8846B DDA88A",
    "gold": "A8622A D9A640 F6D67A FFF8DA",
    "jade": "5D998E 85C4B8 BCE8DE F0FFF9",
    "braid": "555298 7E82CF A2AAF4 D5C9FF",
    "pink": "BE4966 E67791 F4A0B4 FFE0E4",
    "cord": "8E1222 BE1E30 D93848 F98687",
}
THREAD = "#FFF8F2"
GOLD = "#F6D67A"


def fabric(kind, w, h):
    material = {
        "hem": "silk",
        "cloak": "silk",
        "belt": "silk",
        "sash": "cream",
        "boot": "cream",
        "sleeve": "cream",
        "lace": "fur",
    }.get(kind, kind)
    colors = [tuple(bytes.fromhex(c)) for c in PALETTES[material].split()]
    im = Image.new("RGBA", (w, h))
    for y in range(h):
        for x in range(w):
            u, v = (x + 0.5) / w, (y + 0.5) / h
            ridge = math.sin(math.pi * u)
            noise = ((x * 97 + y * 59 + 7 * x * y) % 41) / 41
            value = 0.75 + 1.65 * ridge + 0.38 * math.sin(v * 6)
            if material == "fur":
                value = 2.65 - 1.28 * v + 1.6 * (noise - 0.45) + 0.28 * math.sin(x * 2 + y)
            elif material == "braid":
                value = 2.08 + 0.66 * math.sin((x + abs(y - h / 2)) * 1.7) + 0.72 * (1 - 2 * v)
            elif material == "silk":
                value = 1.87 + 0.54 * ridge - 0.55 * math.cos(4 * math.pi * u + 0.8 * v) + 0.43 * v
            elif material == "skin":
                value = 1.6 + 0.55 * ridge - 0.35 * (1 - v)
            elif material == "leg_skin":
                # Subtle skirt/boot cast shadows + soft cylindrical leg volume + gentle knee highlight
                top_shadow = max(0.0, 1.0 - v / 0.24) * 1.15
                bot_shadow = max(0.0, (v - 0.84) / 0.16) * 0.55
                edge_shadow = (1.0 - ridge) ** 1.6 * 0.88
                shin_hi = max(0.0, 1.0 - abs(u - 0.48) / 0.28) * 0.45 * (1.0 - top_shadow * 0.7)
                value = 1.95 + shin_hi - top_shadow - bot_shadow - edge_shadow
            elif material == "hand_skin":
                # Gentle fur-cuff shadow at wrist + soft contour + bright back-of-hand + rosy fingertips
                cuff_shadow = max(0.0, 1.0 - v / 0.30) * 1.1
                edge_shadow = (1.0 - ridge) ** 1.5 * 0.75
                knuckle_hi = max(0.0, 1.0 - abs(u - 0.5) / 0.30) * max(0.0, 1.0 - abs(v - 0.52) / 0.30) * 0.55
                value = 1.92 + knuckle_hi - cuff_shadow - edge_shadow
            elif material in ("cord", "pink"):
                value += 0.62 * math.sin(3 * x)
            i = max(0, min(2, int(value)))
            t = max(0, min(1, value - i))
            rgb = [round(a + (b - a) * t) for a, b in zip(colors[i], colors[i + 1])]
            if material == "leg_skin":
                # Delicate warm-rosy tint around knee region
                knee = max(0.0, 1.0 - ((u - 0.5) / 0.38) ** 2 - ((v - 0.64) / 0.22) ** 2)
                if knee > 0:
                    blush = (247, 194, 184)
                    w_b = 0.28 * knee
                    rgb = [round(rgb[k] * (1 - w_b) + blush[k] * w_b) for k in range(3)]
            elif material == "hand_skin":
                # Soft peach-pink fingertip warmth at the bottom edge of the hand
                tip = max(0.0, (v - 0.66) / 0.34) * (0.45 + 0.55 * ridge)
                if tip > 0:
                    blush = (246, 188, 178)
                    w_b = 0.34 * tip
                    rgb = [round(rgb[k] * (1 - w_b) + blush[k] * w_b) for k in range(3)]
            im.putpixel((x, y), tuple(rgb))
    d = ImageDraw.Draw(im)

    def plum(x, y, color):
        for dx, dy in [(0, -1), (-1, 0), (1, 0), (-1, 1), (1, 1)]:
            d.point((x + dx, y + dy), color)
        d.point((x, y), GOLD)

    if kind in ("hem", "cloak", "belt"):
        edge = h - 2 if kind == "hem" else h - 1
        for x in range(w):
            y = edge - [0, 1, 2, 2, 1, 0][x % 6]
            d.point((x, y), THREAD if x % 6 in (2, 3) else GOLD)
            d.point((x, edge), "#D9A640")
            if kind == "hem":
                d.point((x, h - 1), "#FFFFFF")
        if w >= 4 and h >= 7:
            for x in range(2, w - 1, 8):
                y = edge - 5 - (x // 8) % 2
                d.line((x + 3, edge - 1, x, y), "#D9A640")
                d.point((x + 3, y - 1), THREAD)
                if h >= 14:
                    d.line((x, y, x + 2, y - 4), GOLD)
                    d.point((x + 1, y - 4), THREAD)
                    d.point((x + 3, y - 2), THREAD)
                plum(x, y, THREAD)
        if kind == "belt":
            d.line((0, 0, w, 0), GOLD)
    if kind in ("boot", "sleeve") and w >= 4:
        d.line((0, h - 2, w, h - 2), "#BE1E30" if kind == "sleeve" else "#EACCB6")
        for x in range(2, w, 7):
            d.line((x - 2, h - 3, x + 2, h - 9), "#DC9291")
            plum(x, h - 5, "#D93848")
            d.point((x + 3, h - 8), "#BE1E30")
    if kind == "sash":
        d.line((0, 0, 0, h), "#D9A640")
        d.line((0, h - 2, w, h - 2), "#E6BC87")
    if kind == "lace":
        for x in range(w):
            if x % 3 == 0:
                d.point((x, h - 1), (0, 0, 0, 0))
            elif h > 1:
                d.point((x, h - 2), "#FFFDFB")
    if material == "jade":
        d.point((w // 3, h // 3), "#FFFFFF")
    return im


class Atlas:
    """Reserve both source UV conventions, including transparent texels.
    CPM stores the origin in multiples of textureSize; pack on that grid.
    """

    def __init__(self, image, config):
        self.image = image
        self.used = np.array(image)[:, :, 3] != 0
        self.tiles = []
        for n, *_ in tree(config):
            if n["texture"]:
                x, y = n["u"], n["v"]
                a, b, c = np.maximum(dimensions(n), np.maximum(1, np.floor(xyz(n, "size") / S + 0.001))).astype(
                    int
                )
                self.used[y : y + b + c, x : x + 2 * (a + c)] = True

    def paint(self, n, kind, density=2):
        n["textureSize"] = density
        w, h, d = dimensions(n)
        self.tiles.append((2 * (w + d), h + d, n, kind))

    def pack(self):
        cache = {}
        for width, height, n, kind in sorted(self.tiles, key=lambda t: -t[0] * t[1] * t[2]["textureSize"]):
            k = n["textureSize"]
            w, h, d = dimensions(n)
            key = (w, h, d, k, kind)
            if key in cache:
                u, v = cache[key]
                n.update(u=u, v=v)
                continue
            # Summed-area table gives the number of occupied pixels per candidate.
            s = np.pad(self.used, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
            free = s[height:, width:] + s[:-height, :-width] == s[:-height, width:] + s[height:, :-width]
            choices = np.argwhere(free[::k, ::k])
            if not len(choices):
                raise ValueError(f"Atlas full at {n['name']} ({self.used.sum()} pixels)")
            v, u = map(int, choices[0])
            cache[key] = (u, v)
            n.update(u=u, v=v)
            x, y = u * k, v * k
            self.used[y : y + height, x : x + width] = True
            for dx, dy, a, b in [
                (d, 0, w, d),
                (d + w, 0, w, d),
                (0, d, d, h),
                (d, d, w, h),
                (w + d, d, d, h),
                (w + 2 * d, d, w, h),
            ]:
                self.image.paste(fabric(kind, a, b), (x + dx, y + dy))


class Outfit:
    def __init__(self, config, image):
        self.atlas = Atlas(image, config)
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
        self.box(parent, (x, y, z), (0.71, 0.71, 0.68), "jade", 6, (0, 0, 45))
        self.box(parent, (x, y - 0.51, z), (0.42, 0.29, 0.44), "gold", 5)
        self.box(parent, (x, y - 0.6 - length / 2, z), (0.55, length, 0.5), kind, 6)

    def hair(self, side, s):
        bun = self.add("Head", side + "HairBun", (6 * s, 37.4, 0.55), rotation=(0, 0, -14 * s))
        self.box(bun, (6 * s, 37.4, 0.55), (2.65, 2.6, 2.85), "braid", 3)
        for j in range(8):
            a = j * math.pi / 4
            self.box(
                bun,
                (6.57 * s, 37.4 + 1.15 * math.sin(a), 0.55 + 1.25 * math.cos(a)),
                (1.48, 1.25, 1.04),
                "braid",
                3,
                (45 * j, (-1) ** j * 22, 0),
            )
        self.box(bun, (6 * s, 36, 0.52), (1.18, 0.44, 1.3), "cord", 4)
        for j, color in enumerate(("cream", "pink")):
            self.box(
                bun,
                ((6.55 + 0.35 * j) * s, 34.45, 0.5 + j * 0.55),
                (0.76, 3.45, 0.26),
                color,
                5,
                (7 + j * 5, 14 * s, (-21 - 12 * j) * s),
            )
        self.pendant(bun, 6.43 * s, 35.75, -0.43, "cord", 1.57)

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
                material = "hand_skin" if name in (fore, side + "Hand") else "leg_skin"
                if name == fore and i == 7:
                    n["size"]["y"] = 1.78
                if name == arm or (name == fore and i != 7):
                    material = "sleeve" if name == fore and i in (0, 12) else "cream"
                if name == foot:
                    material = "sole" if i in (2, 4, 5) else "cream"
                if name == lower and i == 1:
                    material = "boot"
                    n["size"]["y"] = 3.1
                    n["offset"]["y"] = 2.91
                self.atlas.paint(
                    n,
                    material,
                    {"boot": 4, "sleeve": 3, "leg_skin": 4, "hand_skin": 4}.get(material, 1),
                )
        for parent, name, x, y in [
            (fore, side + "WinterFurCuff", 3.44, 17.65),
            (lower, side + "BootFur", 2.08, 7.13),
        ]:
            band = self.add(parent, name, (x * s, y, 0))
            self.box(band, (x * s, y, 0), (3.94, 1.31, 4.23), "fur", 2)
            for i in range(4):
                for j in (-1, 1):
                    self.box(
                        band,
                        ((x + (i - 1.5) * 0.95) * s, y + 0.16 * math.sin(i * 4), j * 2),
                        (1.12, 1.22, 0.77),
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
                self.atlas.paint(n, "hem" if hem else "silk", 3 if hem else 1)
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
            self.pendant(sash, 1.49 * s, 22.27, -3.74)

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
                    ((1.1 + j * 0.89) * s, 29.48 + 0.38 * min(j, 2) - 0.29 * max(j - 2, 0), -3.05 + 0.11 * j),
                    (1.55, 1.64 + 0.17 * (j % 2), 1.85),
                    "fur",
                    3,
                    (9, 0, (-21 + j * 11) * s),
                )
            self.box(collar, (4.52 * s, 30, 0.25), (1.6, 1.54, 4.8), "fur", 2, (0, 0, 17 * s))
            self.box(collar, (2.27 * s, 30.21, 2.71), (4.68, 1.4, 1.42), "fur", 2)
            for y in (28.18, 26.28):
                for j in (-1, 1):
                    self.box(
                        clasps, ((1.61 + 0.39 * j) * s, y, -4.14), (0.62, 0.48, 0.2), "gold", 6, (0, 0, j * 38)
                    )
                    self.box(clasps, (1.61 * s, y + 0.4 * j, -4.18), (0.4, 0.48, 0.21), "gold", 6, (0, 0, 45))
                self.box(clasps, (1.61 * s, y, -4.48), (0.43, 0.43, 0.3), "cord", 5)
            self.pendant(clasps, 1.76 * s, 25.37, -4.15, "cord", 1.61)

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
            self.box(back, (2.02 * s, 20.16, 4.67), (0.86, 4.61, 1.04), "fur", 2, (10, 0, -16 * s))
            for j in range(7):
                self.box(
                    back,
                    ((3.04 + j * 0.95) * s, 16.46 + 0.275 * j, 5.39),
                    (1.16, 0.91 + 0.14 * (j % 2), 0.93),
                    "fur",
                    2,
                    (10, 0, (-24 + j % 3 * 10) * s),
                )

    def unify_face_skin(self):
        # Smooth out the abrupt salmon-red forehead band (#FEA5A4 / #FBC1B6) on Head_c0
        # into one clean, uniform natural face tone matching the warm cheeks (#FCE2D2),
        # leaving all hair, eyes, eyebrows, eyelashes, and 3D mouths untouched.
        arr = np.array(self.atlas.image)
        face_rgb = (252, 226, 210)
        for y in range(0, 14):
            for x in range(0, 28):
                r, g, b, a = map(int, arr[y, x])
                if a > 0 and r >= 240 and (r - b) >= 18 and g >= 150:
                    arr[y, x, :3] = face_rgb
        self.atlas.image.paste(Image.fromarray(arr, "RGBA"))

    def build(self):
        self.unify_face_skin()
        self.dress()
        self.cape()
        for side, s in (("Left", 1), ("Right", -1)):
            self.hair(side, s)
            self.limbs(side, s)
        self.atlas.pack()


def preview(config, image):
    geo = preview_geo(config)
    canvas = Image.new("RGBA", (1360, 680), "#13172C")
    d = ImageDraw.Draw(canvas)
    d.text((32, 23), "G E M I N I C A T    /    WINTER CLOAK     +     Plum blossoms in snow", fill="#FFF8F2")
    d.text((1110, 23), "CPM    /    03     +     FOXDREAM", fill="#F6D67A")
    pixels = np.array(image, dtype=np.float32)
    for i, (label, yaw) in enumerate([("Front", 0), ("3/4 Front", -32), ("Side", -87), ("3/4 Back", -153)]):
        x = i * 336 + 8
        d.rounded_rectangle((x + 4, 58, x + 331, 657), 12, "#212640", outline="#3F4562")
        d.ellipse((x + 98, 572, x + 238, 596), "#13172C")
        view = base.render_uv_view(geo, pixels, 336, 544, yaw, 4, 10.98)
        canvas.alpha_composite(view, (x, 75))
        d.text((x + 26, 617), f"0{i+1}    /    {label}", fill="#F7EEF0")
    canvas.save(str(OUT) + "_preview.png")


def main():
    with zipfile.ZipFile(base.PROJECT_OUT) as z:
        config = json.loads(z.read("config.json"))
        image = Image.open(io.BytesIO(z.read("skin.png"))).convert("RGBA")
    reference = base.build_cpm_animations_from_config(config)
    config["modelId"] = "geminicat_winter_cloak"
    outfit = Outfit(config, image)
    outfit.build()
    anims = base.build_cpm_animations_from_config(config)
    ids = [n["storeID"] for n, *_ in tree(config)]
    for n, *_ in tree(config):
        # The fixed-point wire format must not shift the box UV boundaries.
        quantized = np.trunc(xyz(n, "size") * 682) / 682
        assert dimensions(n) == tuple(np.ceil(quantized * n["textureSize"])), n["name"]
    known = set(ids) | set(base.VANILLA_ROOT_STORE_IDS.values())
    missing = {c["storeID"] for a in reference.values() for f in a["frames"] for c in f["components"]} - known
    assert not missing and anims == reference and len(anims) == 19
    assert len(ids) == len(set(ids)) and 450 <= len(ids) <= 850
    png = io.BytesIO()
    image.save(png, format="PNG")
    data = png.getvalue()
    raw = encode(config, data, anims)
    with zipfile.ZipFile(OUT.with_suffix(".cpmproject"), "w") as z:

        def save(name, content):
            z.writestr(zipfile.ZipInfo(name), content, compress_type=zipfile.ZIP_DEFLATED)

        save("config.json", json.dumps(config))
        save("skin.png", data)
        for name, anim in anims.items():
            save("animations/" + name, json.dumps(anim))
    OUT.with_suffix(".b64").write_bytes(base64.b64encode(raw) + b"\n")
    OUT.with_name(OUT.name + "_texture.png").write_bytes(data)
    preview(config, image)
    print(
        f"nodes={len(ids)} meshes={sum(n['texture'] for n,*_ in tree(config))} animations={len(anims)} "
        f"missing_refs={len(missing)} atlas={outfit.atlas.used.sum()} bytes={len(raw)}"
    )


if __name__ == "__main__":
    main()
