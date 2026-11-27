"""Deterministic, premium pixel-art generator for the four playable characters.

Design rules (this file was rewritten because the old renderer marked every
silhouette pixel as ``shadow`` and produced noisy, cheap-looking sprites):

  * 24x32 cells, transparent background, NO anti-aliasing (alpha is 0 or 255).
  * ONE light direction: top-left. Every material has 4 tones.
  * The silhouette gets a 1px light rim on its top/left and a 1px dark
    contour on its bottom/right. Large volumes get one extra 1px core-shadow
    band on the bottom/right; thin shapes never do. No per-material edge
    noise, no ordered dithering, no isolated shadow specks.
  * Eyes, noses, seams, straps, claws and emblems are explicit pixels so
    they never inherit a random edge tone.
  * 8 frames: stand, run_0..run_4, roll_0, roll_1.

Frame order in every sheet:
    0 stand   1 run_0   2 run_1   3 run_2   4 run_3   5 run_4   6 roll_0   7 roll_1

Sheet: 192x32 px. Run with no arguments to (re)write assets/characters/*.png.
"""
import math
import os
import sys

from PIL import Image

CELL_W = 24
CELL_H = 32
FRAME_COUNT = 8
SHEET_W = CELL_W * FRAME_COUNT
SHEET_H = CELL_H

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "assets", "characters")

INK = (24, 26, 44)
WHITE = (255, 255, 255)

# material -> (base, light, dark, contour). Contour is the 1px bottom/right
# rim; dark is the optional 1px core-shadow band. Nothing else is shaded.
PAL = {
    # COBALT - blue speedster, swept quills
    "cobalt":    ((46, 112, 218), (112, 176, 250), (24, 64, 150), (14, 38, 96)),
    "cobalt_dk": ((34, 86, 190), (84, 142, 238), (18, 50, 126), (10, 30, 82)),
    "skin":      ((246, 214, 176), (255, 242, 216), (204, 156, 110), (150, 106, 70)),
    "shoe":      ((226, 58, 66), (255, 124, 114), (154, 26, 36), (98, 14, 24)),
    "shoe_dk":   ((186, 42, 52), (232, 96, 92), (122, 18, 28), (74, 10, 18)),
    "white":     ((236, 242, 252), (255, 255, 255), (182, 192, 214), (126, 136, 162)),
    "gold":      ((250, 198, 72), (255, 234, 150), (184, 126, 20), (120, 78, 8)),

    # VERDA - green kangaroo-frog, tall ears, long feet
    "verda":     ((58, 188, 102), (128, 232, 152), (28, 120, 64), (14, 74, 40)),
    "verda_dk":  ((44, 160, 88), (104, 210, 132), (22, 100, 54), (10, 60, 32)),
    "belly":     ((230, 246, 196), (255, 255, 228), (176, 204, 140), (122, 152, 96)),
    "claw":      ((250, 246, 226), (255, 255, 250), (206, 190, 154), (150, 134, 100)),

    # RUBI - red armoured beetle, horn, shield
    "rubi":      ((196, 54, 68), (246, 114, 120), (120, 20, 34), (74, 10, 22)),
    "rubi_dk":   ((160, 40, 54), (210, 88, 96), (96, 14, 26), (58, 8, 18)),
    "plate":     ((196, 206, 224), (240, 248, 255), (138, 150, 176), (90, 98, 122)),
    "horn":      ((236, 224, 188), (255, 250, 224), (182, 156, 108), (124, 100, 66)),

    # AURA - yellow bird, crest, wings
    "aura":      ((242, 192, 54), (255, 230, 128), (172, 114, 18), (112, 70, 8)),
    "aura_dk":   ((214, 162, 38), (246, 208, 96), (146, 92, 12), (94, 58, 6)),
    "wing":      ((250, 226, 138), (255, 248, 202), (206, 162, 54), (152, 110, 24)),
    "beak":      ((238, 130, 40), (255, 196, 120), (154, 70, 12), (100, 42, 4)),
}

ACCENT = {
    "cobalt": (255, 214, 96),
    "verda":  (226, 255, 128),
    "rubi":   (255, 228, 148),
    "aura":   (255, 252, 236),
}

KEYS = ("base", "light", "dark", "contour")

MAT_CHAR = {
    "cobalt": "C", "cobalt_dk": "c", "skin": "s", "shoe": "R", "shoe_dk": "r",
    "white": "W", "gold": "G", "verda": "V", "verda_dk": "v", "belly": "b",
    "claw": "k", "rubi": "U", "rubi_dk": "u", "plate": "P", "horn": "H",
    "aura": "A", "aura_dk": "a", "wing": "w", "beak": "B",
}


def tone(name, key):
    return PAL[name][KEYS.index(key)]


def clamp_byte(v):
    return 0 if v < 0 else 255 if v > 255 else int(v)


def shade(col, amt):
    return (clamp_byte(col[0] + amt), clamp_byte(col[1] + amt), clamp_byte(col[2] + amt))


# ---------------------------------------------------------------------------
# geometry masks
# ---------------------------------------------------------------------------
class Mask:
    """A 1-bit coverage mask. All coordinates are inclusive cell pixels."""

    __slots__ = ("px",)

    def __init__(self):
        self.px = [[0] * CELL_W for _ in range(CELL_H)]

    def set(self, x, y, v=1):
        if 0 <= x < CELL_W and 0 <= y < CELL_H:
            self.px[y][x] = v
        return self

    def rect(self, x0, y0, x1, y1, v=1):
        for y in range(max(0, min(y0, y1)), min(CELL_H - 1, max(y0, y1)) + 1):
            for x in range(max(0, min(x0, x1)), min(CELL_W - 1, max(x0, x1)) + 1):
                self.px[y][x] = v
        return self

    def ellipse(self, x0, y0, x1, y1, v=1):
        cx = (x0 + x1 + 1) / 2.0
        cy = (y0 + y1 + 1) / 2.0
        rx = max(0.5, (x1 - x0 + 1) / 2.0)
        ry = max(0.5, (y1 - y0 + 1) / 2.0)
        for y in range(max(0, y0), min(CELL_H - 1, y1) + 1):
            for x in range(max(0, x0), min(CELL_W - 1, x1) + 1):
                dx = (x + 0.5 - cx) / rx
                dy = (y + 0.5 - cy) / ry
                if dx * dx + dy * dy <= 1.0:
                    self.px[y][x] = v
        return self

    def poly(self, pts, v=1):
        """Even-odd scanline fill sampled at pixel centres (no AA)."""
        n = len(pts)
        if n < 3:
            return self
        ymin = max(0, int(math.floor(min(p[1] for p in pts))))
        ymax = min(CELL_H - 1, int(math.ceil(max(p[1] for p in pts))))
        for y in range(ymin, ymax + 1):
            yc = y + 0.5
            xs = []
            for i in range(n):
                x1, y1 = pts[i]
                x2, y2 = pts[(i + 1) % n]
                if (y1 <= yc < y2) or (y2 <= yc < y1):
                    xs.append(x1 + (yc - y1) * (x2 - x1) / (y2 - y1))
            xs.sort()
            for k in range(0, len(xs) - 1, 2):
                xa = int(math.ceil(xs[k] - 0.5))
                xb = int(math.floor(xs[k + 1] - 0.5))
                for x in range(max(0, xa), min(CELL_W - 1, xb) + 1):
                    self.px[y][x] = v
        return self


def limb(mask, x0, y0, x1, y1, w0=3.0, w1=2.0):
    """Tapered quad between two points, used for arms and legs."""
    dx, dy = x1 - x0, y1 - y0
    ln = math.hypot(dx, dy) or 1.0
    nx, ny = -dy / ln, dx / ln
    mask.poly([
        (x0 + nx * w0 * 0.5, y0 + ny * w0 * 0.5),
        (x1 + nx * w1 * 0.5, y1 + ny * w1 * 0.5),
        (x1 - nx * w1 * 0.5, y1 - ny * w1 * 0.5),
        (x0 - nx * w0 * 0.5, y0 - ny * w0 * 0.5),
    ])
    return mask


# ---------------------------------------------------------------------------
# sprite canvas + the clean 4-tone renderer
# ---------------------------------------------------------------------------
class Sprite:
    """Material grid plus explicit (flat) detail pixels."""

    __slots__ = ("mat", "flat")

    def __init__(self):
        self.mat = [[None] * CELL_W for _ in range(CELL_H)]
        self.flat = [[None] * CELL_W for _ in range(CELL_H)]

    def paint(self, mask, name):
        px = mask.px
        for y in range(CELL_H):
            row = px[y]
            mrow = self.mat[y]
            for x in range(CELL_W):
                if row[x]:
                    mrow[x] = name
        return self

    def paint_patch(self, mask, name):
        """Paint an internal patch (belly, muzzle, shield...) with its own
        1px light/dark bevel so it reads as a separate volume."""
        self.paint(mask, name)
        light = PAL[name][1]
        dark = PAL[name][2]
        contour = PAL[name][3]
        px = mask.px
        for y in range(CELL_H):
            for x in range(CELL_W):
                if not px[y][x]:
                    continue
                up = y > 0 and px[y - 1][x]
                left = x > 0 and px[y][x - 1]
                down = y < CELL_H - 1 and px[y + 1][x]
                right = x < CELL_W - 1 and px[y][x + 1]
                if not up or not left:
                    self.flat[y][x] = light
                elif not down or not right:
                    self.flat[y][x] = contour if (not down and not right) else dark
        return self

    def put(self, x, y, col):
        if 0 <= x < CELL_W and 0 <= y < CELL_H:
            self.flat[y][x] = col
        return self

    def put_rect(self, x0, y0, x1, y1, col):
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                self.put(x, y, col)
        return self

    def line(self, x0, y0, x1, y1, col):
        dx, dy = abs(x1 - x0), -abs(y1 - y0)
        sx = 1 if x0 < x1 else -1
        sy = 1 if y0 < y1 else -1
        err = dx + dy
        while True:
            self.put(x0, y0, col)
            if x0 == x1 and y0 == y1:
                break
            e2 = 2 * err
            if e2 >= dy:
                err += dy
                x0 += sx
            if e2 <= dx:
                err += dx
                y0 += sy
        return self

    def _tone_grid(self):
        """Return a CELL_H x CELL_W grid of tone keys.

        top/left distance == 1 -> light rim.
        bottom/right distance == 1 -> contour.
        bottom/right distance == 2 (and the shape is at least 3px thick
        from the lit side) -> core-shadow band.
        Everything else stays base: no per-pixel edge noise.
        """
        mat = self.mat
        occ = [[mat[y][x] is not None for x in range(CELL_W)] for y in range(CELL_H)]
        top = [[0] * CELL_W for _ in range(CELL_H)]
        left = [[0] * CELL_W for _ in range(CELL_H)]
        bottom = [[0] * CELL_W for _ in range(CELL_H)]
        right = [[0] * CELL_W for _ in range(CELL_H)]
        for y in range(CELL_H):
            for x in range(CELL_W):
                if occ[y][x]:
                    top[y][x] = 1 + (top[y - 1][x] if y else 0)
                    left[y][x] = 1 + (left[y][x - 1] if x else 0)
        for y in range(CELL_H - 1, -1, -1):
            for x in range(CELL_W - 1, -1, -1):
                if occ[y][x]:
                    bottom[y][x] = 1 + (bottom[y + 1][x] if y < CELL_H - 1 else 0)
                    right[y][x] = 1 + (right[y][x + 1] if x < CELL_W - 1 else 0)
        grid = [[None] * CELL_W for _ in range(CELL_H)]
        for y in range(CELL_H):
            for x in range(CELL_W):
                if not occ[y][x]:
                    continue
                tl = min(top[y][x], left[y][x])
                br = min(bottom[y][x], right[y][x])
                if tl == 1:
                    grid[y][x] = "light"
                elif br == 1:
                    grid[y][x] = "contour"
                elif br == 2 and tl >= 4:
                    grid[y][x] = "dark"
                else:
                    grid[y][x] = "base"
        # drop 1px shadow specks: a dark pixel with no dark neighbour is noise
        for y in range(CELL_H):
            for x in range(CELL_W):
                if grid[y][x] != "dark":
                    continue
                linked = False
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        if dx == 0 and dy == 0:
                            continue
                        xx, yy = x + dx, y + dy
                        if 0 <= xx < CELL_W and 0 <= yy < CELL_H and grid[yy][xx] == "dark":
                            linked = True
                            break
                    if linked:
                        break
                if not linked:
                    grid[y][x] = "base"
        return grid

    def render(self):
        grid = self._tone_grid()
        img = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
        px = img.load()
        for y in range(CELL_H):
            for x in range(CELL_W):
                name = self.mat[y][x]
                if name is None:
                    continue
                col = self.flat[y][x]
                if col is None:
                    col = PAL[name][KEYS.index(grid[y][x])]
                px[x, y] = (col[0], col[1], col[2], 255)
        return img


# ---------------------------------------------------------------------------
# small explicit details
# ---------------------------------------------------------------------------
def eye(s, x, y, w=3, h=3, iris=INK):
    """White sclera with a lower-right pupil and one glint pixel."""
    s.put_rect(x, y, x + w - 1, y + h - 1, WHITE)
    px = x + w - 1
    py = y + h - 1
    s.put(px, py - 1, iris)
    s.put(px, py, iris)
    s.put(px - 1, py, iris)
    if w >= 3 and h >= 3:
        s.put(px - 1, py - 1, iris)
        s.put(px - 1, py - 1, WHITE)
    return s


def shoe(s, x, y, mat, accent):
    """6x4 shoe, bottom row at y+3, toe pointing right."""
    s.paint(Mask().rect(x, y, x + 5, y + 3), mat)
    s.put_rect(x, y + 3, x + 5, y + 3, tone("white", "base"))
    s.put(x, y + 3, tone("white", "dark"))
    s.put(x + 5, y + 3, tone("white", "dark"))
    s.put_rect(x + 2, y, x + 4, y, tone("white", "light"))
    s.put(x + 3, y + 1, accent)
    return s


def foot(s, x, y, w, mat, accent, claws="claw"):
    """3-row foot: two solid rows plus a rounded toe row at the bottom."""
    s.paint(Mask().rect(x, y, x + w - 1, y + 1), mat)
    s.paint(Mask().rect(x + 1, y + 2, x + w - 2, y + 2), mat)
    s.put(x + w // 2, y + 1, tone(mat, "dark"))
    s.put(x + w // 2, y + 2, tone(mat, "contour"))
    s.put(x + w - 2, y + 1, tone(claws, "base"))
    s.put(x + 1, y + 2, tone(mat, "dark"))
    return s


# ---------------------------------------------------------------------------
# run cycle shared by the four characters
#   bob, lean, near_dx, near_lift, far_dx, far_lift, arm_dy
# lift raises the foot (shoe top = 26 - lift), so lift 0 plants it.
# ---------------------------------------------------------------------------
RUN = (
    (0, 1,  2, 0, -2, 0,  0),   # run_0 contact, near foot forward
    (1, 1,  1, 0, -1, 1, -1),   # run_1 down, far foot lifting
    (0, 0, -1, 0,  0, 2,  1),   # run_2 pass, far foot up
    (1, 1, -2, 1,  2, 0,  0),   # run_3 contact opposite
    (-1, 0,  0, 2,  1, 0, -1),  # run_4 high, near foot up
)


# ---------------------------------------------------------------------------
# COBALT - blue speedster with swept-back quills
# ---------------------------------------------------------------------------
def _cobalt(s, idx, accent):
    if idx >= 6:
        _cobalt_roll(s, idx - 6, accent)
        return
    if idx == 0:
        bob = lean = ady = 0
        near = (1, 0)
        far = (-1, 0)
    else:
        bob, lean, ndx, nl, fdx, fl, ady = RUN[idx - 1]
        near = (ndx, nl)
        far = (fdx, fl)

    # three separated quills sit behind the head; they never lean so the
    # 2px margin holds
    s.paint(Mask().poly([(10, 5 + bob), (3, 3 + bob), (5, 7 + bob), (10, 8 + bob)]), "cobalt_dk")
    s.paint(Mask().poly([(10, 10 + bob), (2, 9 + bob), (4, 13 + bob), (10, 12 + bob)]), "cobalt_dk")
    s.paint(Mask().poly([(9, 15 + bob), (3, 16 + bob), (5, 20 + bob), (9, 17 + bob)]), "cobalt_dk")

    # far leg + far shoe (darker material = depth)
    _cobalt_leg(s, 10, 22 + bob, 8 + far[0], far[1], "cobalt_dk", "shoe_dk", accent)

    # torso
    s.paint(Mask().ellipse(9 + lean, 14 + bob, 17 + lean, 24 + bob), "cobalt")

    # near leg + shoe
    _cobalt_leg(s, 14 + lean, 22 + bob, 13 + near[0], near[1], "cobalt", "shoe", accent)

    # head, ear, muzzle
    s.paint(Mask().ellipse(8 + lean, 5 + bob, 18 + lean, 16 + bob), "cobalt")
    s.paint(Mask().poly([(12 + lean, 6 + bob), (14 + lean, 3 + bob), (16 + lean, 6 + bob)]), "cobalt")
    s.put(14 + lean, 4 + bob, tone("cobalt", "dark"))
    s.paint_patch(Mask().ellipse(14 + lean, 10 + bob, 19 + lean, 15 + bob), "skin")
    s.put(19 + lean, 11 + bob, INK)
    s.put(18 + lean, 11 + bob, INK)
    s.put(16 + lean, 14 + bob, INK)

    # eye + arm
    eye(s, 12 + lean, 8 + bob, 3, 3)
    m = Mask()
    limb(m, 15 + lean, 17 + bob, 18 + lean, 20 + bob + ady, 3.0, 2.2)
    s.paint(m, "cobalt")
    s.paint(Mask().ellipse(17 + lean, 19 + bob + ady, 19 + lean, 21 + bob + ady), "white")
    s.put(17 + lean, 20 + bob + ady, tone("gold", "base"))
    return s


def _cobalt_leg(s, hip_x, hip_y, shoe_x, lift, leg_mat, shoe_mat, accent):
    ankle_y = 26 - lift
    m = Mask()
    limb(m, hip_x, hip_y, shoe_x + 2, ankle_y, 3.2, 2.6)
    s.paint(m, leg_mat)
    shoe(s, shoe_x, ankle_y, shoe_mat, accent)
    return s


def _cobalt_roll(s, i, accent):
    # ball first, then quills on top so the spin silhouette is spiky
    s.paint(Mask().ellipse(4, 8, 20, 27), "cobalt")
    if i == 0:
        quills = (
            ((7, 9), (2, 6), (6, 15)),
            ((6, 17), (2, 20), (8, 23)),
            ((9, 25), (6, 29), (14, 25)),
            ((15, 9), (20, 5), (17, 14)),
        )
        shoe_xy = (15, 21)
        glove_xy = (5, 13)
    else:
        quills = (
            ((9, 8), (5, 4), (13, 9)),
            ((16, 11), (21, 10), (17, 17)),
            ((16, 20), (20, 26), (12, 23)),
            ((8, 23), (4, 29), (13, 26)),
        )
        shoe_xy = (4, 11)
        glove_xy = (15, 22)
    for pts in quills:
        s.paint(Mask().poly(pts), "cobalt_dk")
    s.paint(Mask().rect(shoe_xy[0], shoe_xy[1], shoe_xy[0] + 4, shoe_xy[1] + 2), "shoe")
    s.put_rect(shoe_xy[0], shoe_xy[1] + 2, shoe_xy[0] + 4, shoe_xy[1] + 2, tone("white", "base"))
    s.put(shoe_xy[0] + 2, shoe_xy[1] + 1, accent)
    s.paint(Mask().rect(glove_xy[0], glove_xy[1], glove_xy[0] + 1, glove_xy[1] + 1), "white")
    s.put(12, 17, accent)
    return s


# ---------------------------------------------------------------------------
# VERDA - green kangaroo-frog with tall ears and long feet
# ---------------------------------------------------------------------------
def _verda(s, idx, accent):
    if idx >= 6:
        _verda_roll(s, idx - 6, accent)
        return
    if idx == 0:
        bob = lean = ady = 0
        near = (1, 0)
        far = (-1, 0)
    else:
        bob, lean, ndx, nl, fdx, fl, ady = RUN[idx - 1]
        near = (ndx // 2, nl)
        far = (fdx // 2, fl)

    # curved tail behind the body: thick at the hip, tapering to a tip
    s.paint(Mask().poly([(10, 17 + bob), (4, 21 + bob), (3, 24 + bob),
                         (7, 24 + bob), (10, 22 + bob)]), "verda_dk")
    s.put(4, 23 + bob, tone("verda_dk", "contour"))
    # far ear behind the head
    s.paint(Mask().poly([(6 + lean, 10 + bob), (4 + lean, 3 + bob), (8 + lean, 3 + bob), (9 + lean, 9 + bob)]), "verda_dk")

    # far leg + foot
    _verda_leg(s, 8, 21 + bob, 4 + far[0], far[1], "verda_dk", accent)

    # body + belly
    s.paint(Mask().ellipse(6 + lean, 15 + bob, 17 + lean, 26 + bob), "verda")
    s.paint_patch(Mask().ellipse(8 + lean, 18 + bob, 15 + lean, 25 + bob), "belly")

    # near leg + foot
    _verda_leg(s, 14 + lean, 21 + bob, 12 + near[0], near[1], "verda", accent)

    # head + near ear
    s.paint(Mask().ellipse(6 + lean, 8 + bob, 18 + lean, 17 + bob), "verda")
    s.paint(Mask().poly([(13 + lean, 9 + bob), (15 + lean, 3 + bob), (19 + lean, 3 + bob), (17 + lean, 10 + bob)]), "verda")
    s.put(16 + lean, 5 + bob, tone("belly", "light"))

    # muzzle + mouth
    s.paint_patch(Mask().ellipse(10 + lean, 13 + bob, 17 + lean, 16 + bob), "belly")
    s.put_rect(11 + lean, 14 + bob, 14 + lean, 14 + bob, INK)

    # eyes + small arm
    eye(s, 7 + lean, 10 + bob, 3, 3)
    eye(s, 13 + lean, 10 + bob, 3, 3)
    m = Mask()
    limb(m, 15 + lean, 17 + bob, 17 + lean, 20 + bob + ady, 2.4, 2.0)
    s.paint(m, "verda")
    s.put(17 + lean, 20 + bob + ady, accent)
    return s


def _verda_leg(s, hip_x, hip_y, foot_x, lift, mat, accent):
    top = 27 - lift
    m = Mask()
    limb(m, hip_x, hip_y, foot_x + 3, top, 4.2, 2.8)
    s.paint(m, mat)
    foot(s, foot_x, top, 8, mat, accent)
    return s


def _verda_roll(s, i, accent):
    if i == 0:
        # ears above the ball, then ball + belly
        s.paint(Mask().poly([(6, 13), (4, 7), (8, 8), (9, 13)]), "verda_dk")
        s.paint(Mask().poly([(15, 12), (17, 6), (21, 8), (18, 14)]), "verda")
        s.paint(Mask().ellipse(3, 8, 20, 27), "verda")
        s.paint_patch(Mask().ellipse(8, 15, 16, 26), "belly")
        # one long foot kicks out bottom-right, tail curls bottom-left
        foot(s, 13, 26, 8, "verda", accent)
        s.paint(Mask().poly([(7, 23), (2, 25), (4, 28), (9, 26)]), "verda_dk")
        s.put(6, 18, accent)
    else:
        s.paint(Mask().poly([(6, 12), (3, 6), (7, 7), (9, 13)]), "verda_dk")
        s.paint(Mask().ellipse(3, 8, 20, 27), "verda")
        s.paint_patch(Mask().ellipse(8, 15, 16, 26), "belly")
        # rotated: foot up-right, tail up-left
        foot(s, 13, 6, 8, "verda", accent)
        s.paint(Mask().poly([(7, 9), (2, 7), (3, 11), (8, 12)]), "verda_dk")
        s.put(18, 18, accent)
    return s


# ---------------------------------------------------------------------------
# RUBI - wide armoured beetle, ivory horn, steel shield
# ---------------------------------------------------------------------------
def _rubi(s, idx, accent):
    if idx >= 6:
        _rubi_roll(s, idx - 6, accent)
        return
    if idx == 0:
        bob = lean = 0
        near = (1, 0)
        far = (-1, 0)
    else:
        bob, lean, ndx, nl, fdx, fl, _ady = RUN[idx - 1]
        near = (ndx, nl)
        far = (fdx, fl)

    # horn + far leg behind the shell
    s.paint(Mask().poly([(11 + lean, 9 + bob), (12 + lean, 5 + bob), (18 + lean, 3 + bob),
                         (16 + lean, 6 + bob), (14 + lean, 9 + bob)]), "horn")
    _rubi_leg(s, 6, 23 + bob, 4 + far[0], far[1], "rubi_dk", accent)

    # shell
    s.paint(Mask().ellipse(4 + lean, 13 + bob, 20 + lean, 25 + bob), "rubi")
    s.line(6 + lean, 15 + bob, 9 + lean, 23 + bob, tone("rubi", "dark"))
    s.line(11 + lean, 14 + bob, 12 + lean, 22 + bob, tone("rubi", "dark"))
    s.put(6 + lean, 15 + bob, tone("rubi", "light"))
    s.put(8 + lean, 17 + bob, tone("rubi", "light"))

    # near leg + foot
    _rubi_leg(s, 12 + lean, 23 + bob, 11 + near[0], near[1], "rubi", accent)

    # head + helmet
    s.paint(Mask().ellipse(7 + lean, 6 + bob, 17 + lean, 14 + bob), "rubi")
    s.line(9 + lean, 8 + bob, 15 + lean, 8 + bob, tone("rubi", "contour"))
    s.put(15 + lean, 5 + bob, tone("horn", "light"))

    # visor eyes
    _eye2(s, 9 + lean, 9 + bob)
    _eye2(s, 13 + lean, 9 + bob)

    # steel shield in front
    s.paint_patch(Mask().ellipse(15 + lean, 16 + bob, 20 + lean, 22 + bob), "plate")
    s.put_rect(17 + lean, 18 + bob, 17 + lean, 19 + bob, accent)
    s.put(16 + lean, 17 + bob, tone("plate", "light"))
    return s


def _eye2(s, x, y):
    s.put_rect(x, y, x + 1, y + 1, WHITE)
    s.put(x + 1, y + 1, INK)
    s.put(x, y, WHITE)
    return s


def _rubi_leg(s, hip_x, hip_y, foot_x, lift, mat, accent):
    top = 27 - lift
    s.paint(Mask().rect(hip_x, hip_y, hip_x + 3, top - 1), mat)
    foot(s, foot_x, top, 7, mat, accent, claws="plate")
    return s


def _rubi_roll(s, i, accent):
    if i == 0:
        s.paint(Mask().rect(6, 25, 9, 28), "rubi_dk")
        s.paint(Mask().rect(13, 25, 16, 28), "rubi")
        s.paint(Mask().ellipse(3, 7, 20, 27), "rubi")
        s.paint(Mask().poly([(12, 10), (13, 6), (19, 3), (17, 7), (15, 10)]), "horn")
        shield = (4, 16, 10, 23)
        gem = (6, 19)
    else:
        s.paint(Mask().rect(5, 5, 8, 7), "rubi_dk")
        s.paint(Mask().rect(12, 5, 15, 7), "rubi")
        s.paint(Mask().ellipse(3, 7, 20, 27), "rubi")
        s.paint(Mask().poly([(2, 28), (4, 22), (7, 24), (8, 27)]), "horn")
        shield = (13, 8, 19, 14)
        gem = (15, 10)
    s.line(5, 12, 8, 22, tone("rubi", "dark"))
    s.line(15, 13, 17, 22, tone("rubi", "dark"))
    s.put(5, 10, tone("rubi", "light"))
    s.paint_patch(Mask().ellipse(*shield), "plate")
    s.put_rect(gem[0], gem[1], gem[0], gem[1] + 1, accent)
    return s


# ---------------------------------------------------------------------------
# AURA - slim yellow bird, crest, big wing, tail feathers
# ---------------------------------------------------------------------------
def _aura(s, idx, accent):
    if idx >= 6:
        _aura_roll(s, idx - 6, accent)
        return
    if idx == 0:
        bob = lean = ady = 0
        near = (2, 0)
        far = (-1, 0)
        wdy = 0
    else:
        bob, lean, ndx, nl, fdx, fl, ady = RUN[idx - 1]
        near = (ndx, nl)
        far = (fdx, fl)
        wdy = -1 if idx in (2, 4) else 0

    # two short forked tail feathers, above the legs and below the wing
    s.paint(Mask().poly([(10, 17 + bob), (3, 19 + bob), (4, 21 + bob),
                         (9, 21 + bob)]), "wing")
    s.paint(Mask().poly([(10, 19 + bob), (4, 22 + bob), (5, 24 + bob),
                         (9, 22 + bob)]), "wing")
    s.put(4, 20 + bob, tone("wing", "dark"))

    # wing = three overlapping feathers fanned from one shoulder; the two
    # seams keep the lobes readable inside the shared silhouette
    for base, tip in (((10, 9), (3, 6)), ((10, 11), (2, 10)), ((10, 13), (3, 15))):
        m = Mask()
        limb(m, base[0] + lean, base[1] + bob + wdy,
             tip[0] + lean, tip[1] + bob + wdy, 4.2, 1.8)
        s.paint(m, "wing")
    s.line(5 + lean, 9 + bob + wdy, 9 + lean, 9 + bob + wdy, tone("wing", "dark"))
    s.line(5 + lean, 12 + bob + wdy, 9 + lean, 12 + bob + wdy, tone("wing", "dark"))

    # far leg
    _aura_leg(s, 10, 21 + bob, far[0], far[1])

    # body + chest
    s.paint(Mask().ellipse(9 + lean, 12 + bob, 15 + lean, 22 + bob), "aura")
    s.put(11 + lean, 16 + bob, tone("wing", "light"))
    s.put(11 + lean, 17 + bob, tone("wing", "light"))

    # head, crest, beak
    s.paint(Mask().ellipse(9 + lean, 6 + bob, 17 + lean, 14 + bob), "aura")
    s.paint(Mask().poly([(11 + lean, 7 + bob), (7 + lean, 3 + bob), (9 + lean, 3 + bob),
                         (12 + lean, 6 + bob)]), "wing")
    s.paint(Mask().poly([(12 + lean, 6 + bob), (11 + lean, 3 + bob), (13 + lean, 4 + bob),
                         (14 + lean, 6 + bob)]), "wing")
    s.paint(Mask().poly([(17 + lean, 8 + bob), (20 + lean, 9 + bob), (20 + lean, 10 + bob),
                         (17 + lean, 11 + bob)]), "beak")
    s.line(17 + lean, 10 + bob, 19 + lean, 10 + bob, tone("beak", "contour"))

    # eye + near leg
    eye(s, 12 + lean, 7 + bob, 3, 3)
    _aura_leg(s, 14 + lean, 21 + bob, near[0], near[1])
    s.put(15 + lean, 20 + bob, accent)
    return s


def _aura_leg(s, hip_x, hip_y, dx, lift):
    top = 27 - lift
    m = Mask()
    limb(m, hip_x, hip_y, hip_x + dx, top - 1, 2.2, 2.0)
    s.paint(m, "beak")
    fx = hip_x + dx - 2
    s.paint(Mask().rect(fx, top, fx + 3, top + 1), "beak")
    # two separated toes, both reaching the ground line
    s.paint(Mask().rect(fx, top + 2, fx, top + 2), "claw")
    s.paint(Mask().rect(fx + 3, top + 2, fx + 3, top + 2), "claw")
    s.put(fx, top + 1, tone("wing", "light"))
    return s


def _aura_roll(s, i, accent):
    if i == 0:
        s.paint(Mask().poly([(9, 10), (5, 5), (7, 4), (11, 8)]), "wing")
        s.paint(Mask().poly([(6, 14), (2, 12), (5, 16)]), "wing")
        s.paint(Mask().poly([(6, 17), (2, 19), (6, 20)]), "wing")
        s.paint(Mask().poly([(18, 12), (21, 13), (18, 15)]), "beak")
        band = [(4, 13), (9, 10), (13, 14), (9, 18), (4, 17)]
    else:
        s.paint(Mask().poly([(15, 24), (19, 28), (17, 28), (14, 26)]), "wing")
        s.paint(Mask().poly([(17, 10), (21, 9), (19, 13)]), "wing")
        s.paint(Mask().poly([(17, 16), (21, 18), (17, 19)]), "wing")
        s.paint(Mask().poly([(5, 11), (2, 13), (5, 15), (4, 13)]), "beak")
        band = [(20, 13), (15, 10), (11, 14), (15, 18), (20, 17)]
    s.paint(Mask().ellipse(4, 8, 20, 27), "aura")
    s.paint_patch(Mask().poly(band), "wing")
    s.put(9, 12 if i == 0 else 18, tone("wing", "light"))
    s.put(14, 21 if i == 0 else 12, accent)
    return s


CHARACTERS = (
    ("cobalt", _cobalt),
    ("verda", _verda),
    ("rubi", _rubi),
    ("aura", _aura),
)


def _check_margin(name, idx, img):
    """Fail loudly if a sprite breaks the 2px transparent margin."""
    px = img.load()
    for y in range(CELL_H):
        for x in range(CELL_W):
            if px[x, y][3] == 0:
                continue
            if x < 2 or x > CELL_W - 3 or y < 2 or y > CELL_H - 3:
                raise AssertionError(
                    "%s frame %d: opaque pixel at (%d,%d) breaks the 2px margin"
                    % (name, idx, x, y)
                )


def _check_connectivity(name, idx, img):
    """Fail loudly if a frame has a detached speck (floating detail)."""
    px = img.load()
    seen = set()
    comps = 0
    for y in range(CELL_H):
        for x in range(CELL_W):
            if px[x, y][3] == 0 or (x, y) in seen:
                continue
            comps += 1
            stack = [(x, y)]
            seen.add((x, y))
            while stack:
                cx, cy = stack.pop()
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = cx + dx, cy + dy
                    if (0 <= nx < CELL_W and 0 <= ny < CELL_H
                            and (nx, ny) not in seen and px[nx, ny][3]):
                        seen.add((nx, ny))
                        stack.append((nx, ny))
    if comps != 1:
        raise AssertionError("%s frame %d: %d disconnected parts"
                             % (name, idx, comps))


def build_sheet(name, draw_fn):
    accent = ACCENT[name]
    sheet = Image.new("RGBA", (SHEET_W, SHEET_H), (0, 0, 0, 0))
    for i in range(FRAME_COUNT):
        s = Sprite()
        draw_fn(s, i, accent)
        img = s.render()
        _check_margin(name, i, img)
        sheet.paste(img, (i * CELL_W, 0))
    return sheet


def generate_all(out_dir=OUT_DIR):
    """Write the four sheets and return {name: path}. Idempotent."""
    os.makedirs(out_dir, exist_ok=True)
    written = {}
    for name, draw_fn in CHARACTERS:
        path = os.path.join(out_dir, name + ".png")
        build_sheet(name, draw_fn).save(path)
        written[name] = path
    return written


def debug_dump(name, idx, tones=False):
    """ASCII view of one frame, for development without opening images."""
    draw = dict(CHARACTERS)[name]
    s = Sprite()
    draw(s, idx, ACCENT[name])
    grid = s._tone_grid() if tones else None
    tone_char = ".+-#"
    for y in range(CELL_H):
        row = []
        for x in range(CELL_W):
            mat = s.mat[y][x]
            if mat is None:
                row.append(" ")
            elif tones:
                col = s.flat[y][x]
                if col is None:
                    col = PAL[mat][KEYS.index(grid[y][x])]
                try:
                    row.append(tone_char[PAL[mat].index(col)])
                except ValueError:
                    row.append("*")
            else:
                row.append(MAT_CHAR.get(mat, "?"))
        print("".join(row))


def main():
    for name, path in generate_all().items():
        im = Image.open(path)
        print(name, im.size, "->", os.path.relpath(path, ROOT))
    if "--dump" in sys.argv:
        frames = [int(a) for a in sys.argv[sys.argv.index("--dump") + 1:]
                  if a.isdigit()] or [0, 1, 6, 7]
        tones = "--tones" in sys.argv
        for name, _fn in CHARACTERS:
            for idx in frames:
                print("\n== %s frame %d%s ==" % (name, idx, " (tones)" if tones else ""))
                debug_dump(name, idx, tones)


if __name__ == "__main__":
    main()
