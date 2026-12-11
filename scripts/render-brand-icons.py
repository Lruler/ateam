"""Export the approved Ateam mark for the shared UI and each platform."""

import argparse
import subprocess
import tempfile
from base64 import b64encode
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
BRAND = ROOT / "packages/app-ui/src/components/brand"
SOURCE = ROOT / "website/assets/mark.svg"
MACOS = ROOT / "apps/desktop/build"
IOS = ROOT / "apps/ios/ios/App/App/Assets.xcassets"
CHROME = ROOT / "packages/host/src/browser-use/chrome-extension"
CONSOLE = ROOT / "rust/crates/backend-app/src/foundation/operator-console.html"
SIZE = 1024
PAPER = "#FFFFFF"


def place_mark(mark: Image.Image, canvas: Image.Image, width: int) -> Image.Image:
    height = round(width * mark.height / mark.width)
    fitted = mark.resize((width, height), Image.Resampling.LANCZOS)
    offset = ((canvas.width - width) // 2, (canvas.height - height) // 2)
    canvas.alpha_composite(fitted, offset)
    return canvas


def app_icon(mark: Image.Image, *, radius: int) -> Image.Image:
    tile = Image.new("RGBA", (SIZE, SIZE))
    ImageDraw.Draw(tile).rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius, fill=PAPER)
    return place_mark(mark, tile, 880)


def write_console_mark(mark: Image.Image) -> None:
    mark_image = place_mark(mark, Image.new("RGBA", (96, 96)), 96)
    png = BytesIO()
    mark_image.save(png, format="PNG", optimize=True)
    data_url = f"data:image/png;base64,{b64encode(png.getvalue()).decode('ascii')}"
    markup = (
        '          <symbol id="ateam-mark" viewBox="0 0 96 96">\n'
        f'            <image width="96" height="96" href="{data_url}" />\n'
        '          </symbol>\n'
    )

    html = CONSOLE.read_text(encoding="utf-8")
    before, start, generated = html.partition("          <!-- Begin generated Ateam mark -->\n")
    _, end, after = generated.partition("          <!-- End generated Ateam mark -->\n")
    if not start or not end:
        raise ValueError("The operator console is missing its brand mark markers.")
    CONSOLE.write_text(before + start + markup + end + after, encoding="utf-8")


def render_mark() -> Image.Image:
    ElementTree.register_namespace("", "http://www.w3.org/2000/svg")
    svg = ElementTree.parse(SOURCE)
    svg.getroot().attrib.update(width=str(SIZE), height=str(SIZE))
    with tempfile.TemporaryDirectory(prefix="ateam-mark-") as directory:
        vector = Path(directory) / "mark.svg"
        bitmap = Path(directory) / "mark.png"
        svg.write(vector, encoding="utf-8")
        subprocess.run(
            ["sips", "-s", "format", "png", str(vector), "--out", str(bitmap)],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        with Image.open(bitmap) as source:
            return source.convert("RGBA")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--desktop-only", action="store_true")
    args = parser.parse_args()
    mark = render_mark()
    # Negligible alpha pixels outside the drawing skew the visual center.
    visible = mark.getchannel("A").point(lambda value: 255 if value >= 8 else 0)
    left, top, right, bottom = visible.getbbox()
    mark = mark.crop((left - 2, top - 2, right + 2, bottom + 2))

    mark.resize((256, round(256 * mark.height / mark.width)), Image.Resampling.LANCZOS).save(
        BRAND / "ateam-mark.png", optimize=True,
    )
    rounded_icon = app_icon(mark, radius=232)
    rounded_icon.resize((128, 128), Image.Resampling.LANCZOS).save(
        BRAND / "ateam-icon.png", optimize=True,
    )
    write_console_mark(mark)

    # macOS expects a safe margin outside the visible plate. iOS applies its own
    # mask and requires a full-bleed, opaque icon.
    mac_icon = place_mark(rounded_icon, Image.new("RGBA", (SIZE, SIZE)), 832)
    mac_icon.save(MACOS / "icon.png", optimize=True)
    with tempfile.TemporaryDirectory(prefix="ateam-icons-") as directory:
        iconset = Path(directory) / "Ateam.iconset"
        iconset.mkdir()
        for dimension in (16, 32, 128, 256, 512):
            for scale, suffix in ((1, ""), (2, "@2x")):
                pixels = dimension * scale
                mac_icon.resize((pixels, pixels), Image.Resampling.LANCZOS).save(
                    iconset / f"icon_{dimension}x{dimension}{suffix}.png"
                )
        subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(MACOS / "icon.icns")],
            check=True,
        )

    if IOS.is_dir() and not args.desktop_only:
        app_icon(mark, radius=0).convert("RGB").save(
            IOS / "AppIcon.appiconset/AppIcon-512@2x.png", optimize=True,
        )
        splash = place_mark(mark, Image.new("RGBA", (2732, 2732), PAPER), 338).convert("RGB")
        for name in ("splash-2732x2732-2.png", "splash-2732x2732-1.png", "splash-2732x2732.png"):
            splash.save(IOS / "Splash.imageset" / name, optimize=True)

    for pixels in (16, 32, 48, 128):
        rounded_icon.resize((pixels, pixels), Image.Resampling.LANCZOS).save(
            CHROME / f"icon-{pixels}.png", optimize=True,
        )


if __name__ == "__main__":
    main()
