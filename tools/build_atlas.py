"""Crop the CC-BY sprite sheet into a single padded atlas with alpha.

Source: "8 Color Full Game Sprite & Tiles" by Amaweks (OpenGameArt, CC-BY 4.0).
Magenta (#ff00ff) is the sheet's transparent key and is converted to alpha.
"""
from PIL import Image
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "sheet.png")
OUT_PNG = os.path.join(ROOT, "assets", "atlas.png")
OUT_JSON = os.path.join(ROOT, "assets", "atlas.json")

# name: (x, y, width, height) in source-sheet pixels
FRAMES = {
    "hero_stand": (469, 10, 20, 23),
    "hero_run_0": (495, 10, 21, 23),
    "hero_run_1": (517, 10, 21, 23),
    "hero_run_2": (540, 10, 21, 23),
    "hero_run_3": (563, 10, 21, 23),
    "hero_run_4": (588, 10, 20, 23),
    "hero_roll_0": (631, 15, 18, 20),
    "hero_roll_1": (648, 15, 17, 20),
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


def tint_blue(img):
    """Recolour a hero frame to a blue hedgehog while keeping its shading."""
    px = img.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            px[x, y] = (
                min(255, int(lum * 0.18)),
                min(255, int(lum * 0.46 + 8)),
                min(255, int(lum * 0.96 + 26)),
                a,
            )
    return img


def main():
    src = Image.open(SRC).convert("RGBA")
    crops = {}
    for name, (x, y, w, h) in FRAMES.items():
        img = transparent(src.crop((x, y, x + w, y + h)))
        crops[name] = tint_blue(img) if name.startswith("hero_") else img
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
