#!/usr/bin/env python3
"""Generate the extension's PNG icons (16/48/128) deterministically with PIL.

Run:    python3 extension/icons/make_icons.py
Output: icon16.png, icon48.png, icon128.png next to this file.

Design: a rounded square in X blue with a white download glyph (a down-arrow
plus a base bar), readable at 16px and crisp at 128px.
"""
import math
import os
from PIL import Image, ImageDraw

BG = (29, 155, 240, 255)     # X blue #1d9bf0
BG_DARK = (26, 140, 216, 255)
FG = (255, 255, 255, 255)

SIZES = (16, 48, 128)
CORNER_RATIO = 0.22  # rounded-corner radius as a fraction of side length


def _rounded_rect(d, box, r):
    d.rounded_rectangle(box, radius=r, fill=BG)
    # subtle darker stripe at the bottom for depth
    x0, y0, x1, y1 = box
    stripe_h = (y1 - y0) * 0.18
    d.rounded_rectangle(
        (x0, y1 - stripe_h * 1.2, x1, y1 + 1),
        radius=r * 0.6,
        fill=BG_DARK,
    )


def _download_glyph(d, side):
    # Arrow head (triangle) + base bar, centered, occupying ~55% of side.
    cx = side / 2
    w = side * 0.50
    # triangle
    top = side * 0.24
    mid = side * 0.62
    d.polygon(
        [(cx - w / 2, top), (cx + w / 2, top), (cx, mid)],
        fill=FG,
    )
    # base bar
    bar_h = max(side * 0.08, 1.5)
    bar_w = w * 0.95
    d.rectangle(
        (cx - bar_w / 2, mid - side * 0.04, cx + bar_w / 2, mid - side * 0.04 + bar_h),
        fill=FG,
    )
    # stem connecting arrow head to base bar (so it reads as "download")
    stem_w = max(side * 0.10, 1.0)
    d.rectangle(
        (cx - stem_w / 2, top, cx + stem_w / 2, mid + bar_h * 0.6),
        fill=FG,
    )


def render(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = max(1, round(size * 0.04))
    r = max(2, round(size * CORNER_RATIO))
    _rounded_rect(d, (pad, pad, size - pad, size - pad), r)
    _download_glyph(d, size)
    # 16px is tiny: drop the stem to keep it legible
    if size <= 16:
        # redraw background + simpler glyph
        img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle((0, 0, size - 1, size - 1), radius=max(2, size // 5), fill=BG)
        # thick down arrow only
        cx = size / 2
        w = size * 0.55
        top = size * 0.26
        mid = size * 0.60
        bar_h = max(size * 0.12, 1.5)
        d.polygon(
            [(cx - w / 2, top), (cx + w / 2, top), (cx, mid)],
            fill=FG,
        )
        d.rectangle((cx - w / 2, mid - bar_h, cx + w / 2, mid), fill=FG)
    return img


def main() -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    for s in SIZES:
        out = os.path.join(here, f"icon{s}.png")
        render(s).save(out, "PNG")
        print("wrote", out)


if __name__ == "__main__":
    main()
