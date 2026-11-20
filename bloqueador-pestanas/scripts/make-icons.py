"""
Genera los íconos PNG de la extensión (16, 32, 48, 128) sin dependencias externas
salvo Pillow.

    python scripts/make-icons.py

Diseño: cuadrado redondeado con degradado índigo→violeta, una ventana de navegador
blanca y una raya roja que la tacha (pestaña bloqueada).
"""
from pathlib import Path

from PIL import Image, ImageDraw

SIZES = [16, 32, 48, 128]
SS = 8  # supersampling: se dibuja grande y se reduce
DESIGN = 128
OUT_DIR = Path(__file__).resolve().parent.parent / "icons"

TOP = (79, 70, 229)  # #4f46e5
BOTTOM = (124, 58, 237)  # #7c3aed
WINDOW = (255, 255, 255)
BAR = (203, 213, 225)
SLASH = (239, 68, 68)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def draw(size):
    n = size * SS
    s = n / DESIGN  # escala del lienzo lógico al lienzo grande

    image = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)

    # fondo redondeado con degradado vertical
    bg = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    bg_draw = ImageDraw.Draw(bg)
    for y in range(n):
        bg_draw.line([(0, y), (n, y)], fill=lerp(TOP, BOTTOM, y / max(1, n - 1)) + (255,))
    mask = Image.new("L", (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [4 * s, 4 * s, (DESIGN - 4) * s, (DESIGN - 4) * s], radius=28 * s, fill=255
    )
    image.paste(bg, (0, 0), mask)
    draw = ImageDraw.Draw(image)

    # ventana de navegador
    draw.rounded_rectangle(
        [26 * s, 34 * s, 102 * s, 94 * s], radius=10 * s, fill=WINDOW + (255,)
    )
    draw.rectangle([26 * s, 34 * s, 102 * s, 52 * s], fill=BAR + (255,))
    draw.rounded_rectangle(
        [26 * s, 34 * s, 102 * s, 52 * s], radius=10 * s, fill=BAR + (255,)
    )
    draw.rectangle([26 * s, 44 * s, 102 * s, 52 * s], fill=BAR + (255,))

    # raya roja que tacha la ventana (con contorno blanco para que se lea)
    def line(drawer, color, width):
        drawer.line(
            [(30 * s, 98 * s), (98 * s, 30 * s)],
            fill=color,
            width=int(width * s),
        )
        for point in [(30 * s, 98 * s), (98 * s, 30 * s)]:
            drawer.ellipse(
                [
                    point[0] - width * s / 2,
                    point[1] - width * s / 2,
                    point[0] + width * s / 2,
                    point[1] + width * s / 2,
                ],
                fill=color,
            )

    line(draw, WINDOW + (255,), 18)
    line(draw, SLASH + (255,), 11)

    return image.resize((size, size), Image.LANCZOS)


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        path = OUT_DIR / f"icon{size}.png"
        draw(size).save(path)
        print(f"{path} ok")


if __name__ == "__main__":
    main()
