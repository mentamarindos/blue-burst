"""Build one padded RGBA atlas from four ORIGINAL characters + CC-BY items/enemies.

The playable characters are generated as brand-new pixel-art designs by
`gen_characters.py` (distinct silhouettes, not recolours of the source sheet).
Rings, enemies and power-ups come from the CC-BY sheet by Amaweks or are drawn
procedurally. Magenta (#ff00ff) is the source sheet's transparent key.
"""
from PIL import Image, ImageDraw
import json
import os

import gen_characters

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "sheet.png")
SONIC_SRC = os.path.join(ROOT, "assets", "sonic_sheet.png")
OUT_PNG = os.path.join(ROOT, "assets", "atlas.png")
OUT_JSON = os.path.join(ROOT, "assets", "atlas.json")

# Generated character sheets -> atlas frame prefix.
CHARACTER_SHEETS = {
    "cobalt": "blue",
    "verda": "green",
    "rubi": "red",
    "aura": "yellow",
}

FRAME_SLOTS = (
    "stand", "run_0", "run_1", "run_2", "run_3", "run_4", "roll_0", "roll_1"
)

# Real Sonic frames from the user-supplied sheet (32x40 cells). They replace
# the generated Cobalt frames so Cobalt/Sonic plays with the authentic sprite.
SONIC_FRAMES = {
    "stand": (7, 5, 32, 40),
    "run_0": (7, 120, 32, 40),
    "run_1": (43, 120, 32, 40),
    "run_2": (79, 120, 32, 40),
    "run_3": (114, 120, 32, 40),
    "run_4": (149, 120, 32, 40),
    "roll_0": (176, 177, 32, 40),
    "roll_1": (210, 177, 32, 40),
}

OTHER_FRAMES = {
    "ring_0": (570, 45, 8, 10),
    "ring_1": (579, 45, 8, 10),
    "ring_2": (588, 45, 5, 10),
    "ring_3": (595, 45, 8, 10),
    "enemy_jumper_0": (466, 145, 17, 19),
    "enemy_jumper_1": (483, 145, 17, 19),
    "enemy_walker_0": (506, 146, 18, 18),
    "enemy_walker_1": (527, 146, 18, 18),
    "enemy_firewalker_0": (547, 146, 18, 18),
    "enemy_firewalker_1": (565, 146, 18, 18),
    "enemy_firestand_0": (587, 146, 14, 18),
    "enemy_firestand_1": (602, 146, 14, 18),
    "enemy_flying_0": (634, 146, 14, 18),
    "enemy_flying_1": (648, 146, 16, 18),
}

PAD = 2


def transparent(src):
    img = src.copy().convert("RGBA")
    px = img.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            r, g, b, _ = px[x, y]
            if r > 200 and g < 70 and b > 200:
                px[x, y] = (0, 0, 0, 0)
    return img


def sonic_frame(src, rect):
    """Crop a Sonic frame and turn both magenta backgrounds transparent."""
    x, y, w, h = rect
    im = src.crop((x, y, x + w, y + h)).convert("RGBA")
    px = im.load()
    for yy in range(h):
        for xx in range(w):
            r, g, b, _ = px[xx, yy]
            # dark frame background and light sheet background
            if (abs(r - 138) < 26 and abs(g - 43) < 26 and abs(b - 108) < 26) or \
               (abs(r - 215) < 26 and abs(g - 123) < 26 and abs(b - 186) < 26):
                px[xx, yy] = (0, 0, 0, 0)
    return im


def background_icon(kind):
    """Tiny decorative sprites for the scrolling parallax background."""
    sizes = {
        "bg_cloud": (32, 16),
        "bg_hill": (48, 24),
        "bg_tree": (24, 32),
        "bg_bush": (20, 12),
        "bg_sun": (16, 16),
    }
    w, h = sizes[kind]
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if kind == "bg_cloud":
        d.ellipse((2, 6, 16, 15), fill=(196, 226, 246, 225))
        d.ellipse((11, 2, 27, 14), fill=(232, 245, 255, 240))
        d.ellipse((20, 7, 31, 15), fill=(196, 226, 246, 225))
        d.rectangle((4, 14, 29, 15), fill=(150, 194, 228, 210))
    elif kind == "bg_hill":
        d.ellipse((-8, 8, 26, 34), fill=(30, 74, 104, 255))
        d.ellipse((18, 2, 56, 34), fill=(40, 94, 126, 255))
        d.rectangle((0, 22, w, h), fill=(30, 74, 104, 255))
    elif kind == "bg_tree":
        d.rectangle((10, 20, 14, h), fill=(74, 48, 34, 255))
        d.ellipse((2, 4, 22, 22), fill=(28, 96, 74, 255))
        d.ellipse((6, 1, 19, 14), fill=(42, 128, 92, 255))
        d.ellipse((4, 12, 20, 24), fill=(22, 78, 62, 255))
    elif kind == "bg_bush":
        d.ellipse((0, 4, 9, 12), fill=(24, 82, 58, 255))
        d.ellipse((6, 1, 16, 12), fill=(38, 112, 74, 255))
        d.ellipse((12, 4, 20, 12), fill=(24, 82, 58, 255))
    elif kind == "bg_sun":
        d.ellipse((2, 2, 13, 13), fill=(255, 236, 150, 255))
        d.ellipse((4, 4, 11, 11), fill=(255, 250, 210, 255))
    return im


def powerup_icon(kind):
    """Small hand-drawn 16x16 pixel icons, kept in the same atlas."""
    im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if kind == "shield":
        d.ellipse((2, 1, 13, 12), outline=(80, 230, 255, 255), width=2)
        d.line((8, 3, 8, 10), fill=(235, 255, 255, 255), width=2)
        d.line((5, 6, 11, 6), fill=(235, 255, 255, 255), width=2)
    elif kind == "life":
        d.ellipse((3, 3, 8, 9), fill=(70, 240, 120, 255))
        d.ellipse((8, 3, 13, 9), fill=(70, 240, 120, 255))
        d.polygon([(3, 6), (13, 6), (8, 14)], fill=(70, 240, 120, 255))
        d.rectangle((7, 5, 9, 9), fill=(255, 255, 255, 255))
    elif kind == "fly":
        d.polygon([(7, 8), (1, 3), (2, 12)], fill=(255, 220, 80, 255))
        d.polygon([(9, 8), (15, 3), (14, 12)], fill=(255, 220, 80, 255))
        d.rectangle((7, 7, 9, 12), fill=(255, 255, 235, 255))
    elif kind == "magnet":
        d.arc((2, 2, 13, 13), 0, 180, fill=(255, 90, 190, 255), width=3)
        d.rectangle((1, 7, 4, 10), fill=(240, 240, 240, 255))
        d.rectangle((11, 7, 14, 10), fill=(240, 240, 240, 255))
    elif kind == "speed":
        d.polygon([(9, 1), (3, 9), (7, 9), (5, 15), (13, 6), (9, 6)],
                  fill=(255, 160, 60, 255))
    return im


def main():
    src = Image.open(SRC).convert("RGBA")
    crops = {}

    # Regenerate and crop the four original character designs.
    sheets = gen_characters.generate_all()
    for char_name, prefix in CHARACTER_SHEETS.items():
        sheet = Image.open(sheets[char_name]).convert("RGBA")
        for i, slot in enumerate(FRAME_SLOTS):
            x = i * gen_characters.CELL_W
            crops[f"hero_{prefix}_{slot}"] = sheet.crop(
                (x, 0, x + gen_characters.CELL_W, gen_characters.CELL_H)
            )

    # Cobalt uses the real Sonic sprite sheet supplied by the user.
    if os.path.exists(SONIC_SRC):
        sonic_src = Image.open(SONIC_SRC).convert("RGB")
        for slot, rect in SONIC_FRAMES.items():
            crops["hero_blue_" + slot] = sonic_frame(sonic_src, rect)

    for name, (x, y, w, h) in OTHER_FRAMES.items():
        crops[name] = transparent(src.crop((x, y, x + w, y + h)))

    for kind in ("shield", "life", "fly", "magnet", "speed"):
        crops[f"power_{kind}"] = powerup_icon(kind)

    for kind in ("bg_cloud", "bg_hill", "bg_tree", "bg_bush", "bg_sun"):
        crops[kind] = background_icon(kind)

    cols = 8
    cell_w = max(im.width for im in crops.values()) + PAD * 2
    cell_h = max(im.height for im in crops.values()) + PAD * 2
    rows = (len(crops) + cols - 1) // cols
    atlas = Image.new("RGBA", (cols * cell_w, rows * cell_h), (0, 0, 0, 0))
    out = {}
    for i, (name, im) in enumerate(crops.items()):
        cx = (i % cols) * cell_w + PAD
        cy = (i // cols) * cell_h + PAD
        atlas.paste(im, (cx, cy))
        out[name] = {"x": cx, "y": cy, "w": im.width, "h": im.height}

    atlas.save(OUT_PNG)
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump({"image": "atlas.png", "width": atlas.width,
                   "height": atlas.height, "frames": out}, f,
                  separators=(",", ":"))
    print("atlas", atlas.size, "frames", len(out))


if __name__ == "__main__":
    main()
