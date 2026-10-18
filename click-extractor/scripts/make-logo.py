"""Genera los PNG del logo de Click Extract con Pillow.

El SVG en assets/click-extract-logo.svg es la fuente editable. Este script
mantiene los tamaños que Chrome necesita para la action y la barra.
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SIZES = (16, 32, 48, 128, 256)
SCALE = 8
CANVAS = 128 * SCALE

BG = "#0b1220"
CYAN = "#22d3ee"
ORANGE = "#fb923c"
TEXT = "#e8eef7"


def scaled(value):
    return int(value * SCALE)


def draw_logo():
    image = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle(
        (scaled(12), scaled(12), scaled(116), scaled(116)),
        radius=scaled(26),
        fill=BG,
        outline=CYAN,
        width=scaled(4),
    )

    bracket_width = scaled(7)
    bracket = [
        [(32, 48), (32, 32), (48, 32)],
        [(80, 32), (96, 32), (96, 48)],
        [(96, 80), (96, 96), (80, 96)],
        [(48, 96), (32, 96), (32, 80)],
    ]
    for points in bracket:
        draw.line(
            [(scaled(x), scaled(y)) for x, y in points],
            fill=CYAN,
            width=bracket_width,
            joint="curve",
        )

    draw.rounded_rectangle(
        (scaled(43), scaled(43), scaled(85), scaled(85)),
        radius=scaled(8),
        fill=ORANGE,
    )
    draw.ellipse(
        (scaled(58), scaled(58), scaled(70), scaled(70)),
        fill=(11, 18, 32, 110),
    )

    cursor = [
        (70, 70),
        (101, 101),
        (91, 101),
        (99, 112),
        (91, 116),
        (83, 105),
        (76, 113),
    ]
    draw.polygon(
        [(scaled(x), scaled(y)) for x, y in cursor],
        fill=TEXT,
        outline=BG,
        width=scaled(3),
    )
    return image


def main():
    ASSETS.mkdir(parents=True, exist_ok=True)
    source = draw_logo()
    for size in SIZES:
        output = source.resize((size, size), Image.Resampling.LANCZOS)
        output.save(ASSETS / f"click-extract-logo-{size}.png", optimize=True)
    source.resize((512, 512), Image.Resampling.LANCZOS).save(
        ASSETS / "click-extract-logo.png", optimize=True
    )


if __name__ == "__main__":
    main()
