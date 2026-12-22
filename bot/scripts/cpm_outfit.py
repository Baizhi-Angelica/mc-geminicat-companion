"""Shared offline CPM project, atlas, preview and wire format helpers. Dimensions in the design helpers use FoxDream units, Y up."""
import base64
import io
import json
import math
import struct
import zipfile

import numpy as np
from PIL import Image, ImageDraw

import build_cpm_catgirl_assets as base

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


FACES = ("top", "bottom", "left", "front", "right", "back")


def load_project(path):
    with zipfile.ZipFile(path) as z:
        return json.loads(z.read("config.json")), Image.open(io.BytesIO(z.read("skin.png"))).convert("RGBA")


def uv_box(n):
    k = n["textureSize"]
    x, y = n["u"] * k, n["v"] * k
    w, h, d = dimensions(n)
    return x, y, x + 2 * (w + d), y + h + d


def validate_uv(config, image):
    """Mirrored or repeated meshes may reference the exact same box layout."""
    used = np.zeros((image.height, image.width), dtype=bool)
    seen = set()
    for n, *_ in tree(config):
        if not n["texture"]:
            continue
        x, y, r, b = uv_box(n)
        key = x, y, dimensions(n)
        if key in seen:
            continue
        seen.add(key)
        assert 0 <= x < r <= image.width and 0 <= y < b <= image.height, n["name"]
        assert not used[y:b, x:r].any(), n["name"]
        used[y:b, x:r] = True
    return used


class Atlas:
    """Reserve unchanged art first. Pack on CPM's textureSize grid, including transparent texels."""

    def __init__(self, image, painter):
        self.image = image
        self.painter = painter
        self.used = np.zeros((image.height, image.width), dtype=bool)
        self.tiles = []

    def paint(self, n, kind, density=2):
        n["textureSize"] = density
        w, h, d = dimensions(n)
        self.tiles.append((2 * (w + d), h + d, n, kind))

    def allocate(self, width, height, n):
        k = n["textureSize"]
        # Summed-area table gives the number of occupied pixels per candidate.
        s = np.pad(self.used, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
        free = s[height:, width:] + s[:-height, :-width] == s[:-height, width:] + s[height:, :-width]
        choices = np.argwhere(free[::k, ::k])
        if not len(choices):
            raise ValueError(f"Atlas full at {n['name']} ({self.used.sum()} pixels)")
        v, u = map(int, choices[0])
        x, y = u * k, v * k
        self.used[y : y + height, x : x + width] = True
        return x, y

    def pack(self, config):
        # The source has several partially overlapping mouth, ear and star UVs.
        # Copy them losslessly before painting. Do not reserve obsolete outfit
        # pixels, since the dress project is itself the input on the next run.
        source = self.image.copy()
        self.image.paste((0, 0, 0, 0), (0, 0, *source.size))
        painted = {id(n) for _, _, n, _ in self.tiles}
        groups = {}
        for n, *_ in tree(config):
            if n["texture"] and id(n) not in painted:
                groups.setdefault((uv_box(n), dimensions(n)), []).append(n)
        displaced = []
        for (box, _), nodes in groups.items():
            x, y, r, b = box
            if self.used[y:b, x:r].any():
                displaced.append((source.crop(box), nodes))
            else:
                self.image.paste(source.crop(box), (x, y))
                self.used[y:b, x:r] = True
        for tile, nodes in displaced:
            x, y = self.allocate(*tile.size, nodes[0])
            self.image.paste(tile, (x, y))
            for n in nodes:
                n.update(u=x // n["textureSize"], v=y // n["textureSize"])

        cache = {}
        for width, height, n, kind in sorted(self.tiles, key=lambda t: -t[0] * t[1] * t[2]["textureSize"]):
            k = n["textureSize"]
            w, h, d = dimensions(n)
            key = (w, h, d, k, kind)
            if key in cache:
                n["u"], n["v"] = cache[key]
                continue
            x, y = self.allocate(width, height, n)
            n["u"], n["v"] = cache[key] = (x // k, y // k)
            for face, (dx, dy, a, b) in zip(
                FACES,
                [
                    (d, 0, w, d),
                    (d + w, 0, w, d),
                    (0, d, d, h),
                    (d, d, w, h),
                    (w + d, d, d, h),
                    (w + 2 * d, d, w, h),
                ],
            ):
                self.image.paste(self.painter(kind, a, b, face), (x + dx, y + dy))


def preview(config, image, out, title, number):
    geo = preview_geo(config)
    canvas = Image.new("RGBA", (1360, 680), "#13172C")
    d = ImageDraw.Draw(canvas)
    d.text((32, 23), f"G E M I N I C A T    /    {title}", fill="#FFF8F2")
    d.text((1110, 23), f"CPM    /    {number}     +     FOXDREAM", fill="#F6D67A")
    pixels = np.array(image, dtype=np.float32)
    for i, (label, yaw) in enumerate([("Front", 0), ("3/4 Front", -32), ("Side", -87), ("3/4 Back", -153)]):
        x = i * 336 + 8
        d.rounded_rectangle((x + 4, 58, x + 331, 657), 12, "#212640", outline="#3F4562")
        d.ellipse((x + 98, 572, x + 238, 596), "#13172C")
        view = base.render_uv_view(geo, pixels, 336, 544, yaw, 4, 10.98)
        canvas.alpha_composite(view, (x, 75))
        d.text((x + 26, 617), f"0{i+1}    /    {label}", fill="#F7EEF0")
    canvas.save(str(out) + "_preview.png")


def export(config, image, reference, out, title, number, limit=1024):
    assert image.size == (256, 256)
    used = validate_uv(config, image)
    anims = base.build_cpm_animations_from_config(config)
    assert sum(name.startswith("g_") for name in anims) == 18 and anims["g_offer_food.json"]["loop"]
    ids = [n["storeID"] for n, *_ in tree(config)]
    for n, *_ in tree(config):
        # The fixed-point wire format must not shift the box UV boundaries.
        quantized = np.trunc(xyz(n, "size").astype(np.float32) * 682) / 682
        assert dimensions(n) == tuple(np.ceil(quantized * n["textureSize"])), n["name"]
    known = set(ids) | set(base.VANILLA_ROOT_STORE_IDS.values())
    missing = {c["storeID"] for a in reference.values() for f in a["frames"] for c in f["components"]} - known
    assert not missing and anims == reference and len(anims) == 19
    assert len(ids) == len(set(ids)) and 450 <= len(ids) <= limit
    png = io.BytesIO()
    image.save(png, format="PNG")
    data = png.getvalue()
    raw = encode(config, data, anims)
    # The dress builder reads its own project. Replace it only after the zip
    # is closed so an interrupted build never truncates the source rig.
    project = out.with_suffix(".cpmproject")
    tmp = project.with_suffix(".cpmproject.tmp")
    with zipfile.ZipFile(tmp, "w") as z:

        def save(name, content):
            z.writestr(zipfile.ZipInfo(name), content, compress_type=zipfile.ZIP_DEFLATED)

        save("config.json", json.dumps(config))
        save("skin.png", data)
        for name, anim in anims.items():
            save("animations/" + name, json.dumps(anim))
    tmp.replace(project)
    out.with_suffix(".b64").write_bytes(base64.b64encode(raw) + b"\n")
    out.with_name(out.name + "_texture.png").write_bytes(data)
    preview(config, image, out, title, number)
    print(
        f"nodes={len(ids)} meshes={sum(n['texture'] for n,*_ in tree(config))} animations={len(anims)} "
        f"missing_refs={len(missing)} uv_overlaps=0 atlas={used.sum()} bytes={len(raw)}"
    )


def pixels(rows, colors, w, h):
    """Scale a small hand-drawn tile with whole texels only."""
    tile = Image.new("RGBA", (len(rows[0]), len(rows)))
    palette = [tuple(bytes.fromhex(c)) + (255,) for c in colors.split()]
    tile.putdata([palette[int(i)] for row in rows for i in row])
    return tile.resize((w, h), Image.Resampling.NEAREST)


def face_and_hands(config, image):
    nodes = {n["name"]: n for n, *_ in tree(config)}
    head = nodes["Head_c0"]
    assert dimensions(head) == (6, 6, 6)
    x, y, *_ = uv_box(head)
    # The old 7x7 layout left salmon texels in the two unused top corners.
    for dx in (0, 18):
        image.paste((0, 0, 0, 0), (x + dx, y, x + dx + 6, y + 6))
    skin = "FBC1B6 FCDCC8 FEEDDE"
    for dx, dy, rows in [
        (6, 6, ["011110", "122221", "222222", "222222", "122221", "112211"]),
        (0, 6, ["000001", "111111", "111122", "111222", "111122", "111111"]),
        (12, 6, ["100000", "111111", "221111", "222111", "221111", "111111"]),
        (12, 0, ["111111", "112211", "122221", "122221", "112211", "111111"]),
    ]:
        image.paste(pixels(rows, skin, 6, 6), (x + dx, y + dy))
    for side in ("Left", "Right"):
        hand = nodes[side + "ForeArm_c7"]
        assert (hand["u"], hand["v"], hand["textureSize"]) == (102, 88, 1)
        assert np.all(xyz(hand, "size") == 2.16)


def braid(w, h):
    return pixels(
        [
            "11233211",
            "12344321",
            "12333232",
            "21222343",
            "23212332",
            "24321122",
            "13223321",
            "01112210",
        ],
        "565598 7276BB 8992D4 A4B0EF C3CAFA",
        w,
        h,
    )


def leg(kind, w, h, face):
    # Front runs from the inner thigh to the outside. Mirror on the opposite leg.
    colors = (
        "F4ACA6 FBC1B6 FCDCC8 FEEDDE FFF4EB" if kind.startswith("winter") else "F2A4A0 FBC1B6 FCDCC8 FEEDDE"
    )
    if face in ("top", "bottom"):
        return pixels(["222", "232", "222"], colors, w, h)
    if kind == "winter_thigh":
        rows = ["22222"] * 10 + ["00000", "11111", "12221"]
    elif kind == "winter_shin":
        rows = ["11112", "23223", "23113", "23433", "23333", "23332", "22332", "22222"]
        rows += ["22222"] * 4
    elif kind == "thigh":
        rows = ["22222"] * 5 + ["00000", "11112", "12222", "23333", "23333", "23332", "23112", "22332"]
    else:
        rows = ["22222", "23112", "22332"]
    if face == "back":
        rows = [r[::-1].replace("4", "3").replace("1", "2") if "3" in r else r[::-1] for r in rows]
    elif face != "front":
        rows = ["22332" if "3" in r else r for r in rows]
    return pixels(rows, colors, w, h)
