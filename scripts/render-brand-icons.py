"""Export the approved Ateam mark for the shared UI and each platform."""

import argparse
import subprocess
import tempfile
from base64 import b64encode
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
BRAND = ROOT / "packages/app-ui/src/components/brand"
SOURCE = ROOT / "website/assets/mark.svg"
MACOS = ROOT / "apps/desktop/build"
IOS = ROOT / "apps/ios/ios/App/App/Assets.xcassets"
CHROME = ROOT / "packages/host/src/browser-use/chrome-extension"
CONSOLE = ROOT / "rust/crates/backend-app/src/foundation/operator-console.html"
SIZE = 1024
PAPER = "#FFFFFF"
SVG = "http://www.w3.org/2000/svg"


def place_mark(mark: Image.Image, canvas: Image.Image, width: int) -> Image.Image:
    height = round(width * mark.height / mark.width)
    fitted = mark.resize((width, height), Image.Resampling.LANCZOS)
    offset = ((canvas.width - width) // 2, (canvas.height - height) // 2)
    canvas.alpha_composite(fitted, offset)
    return canvas


def write_console_mark(icon: Image.Image) -> None:
    png = BytesIO()
    icon.resize((96, 96), Image.Resampling.LANCZOS).save(png, format="PNG", optimize=True)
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


def render_icon(*, full_bleed: bool = False) -> Image.Image:
    ElementTree.register_namespace("", SVG)
    svg = ElementTree.parse(SOURCE)
    root = svg.getroot()
    root.attrib.update(width=str(SIZE), height=str(SIZE))
    if full_bleed:
        # The system applies the iOS icon mask. Use the same fill out to all edges.
        plate = root.find(f"./{{{SVG}}}path[@fill='url(#plate)']")
        if plate is None:
            raise ValueError("The Ateam source icon is missing its background plate.")
        x, y, width, height = root.attrib["viewBox"].split()
        fill = plate.attrib["fill"]
        plate.clear()
        plate.tag = f"{{{SVG}}}rect"
        plate.attrib.update(x=x, y=y, width=width, height=height, fill=fill)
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
    icon = render_icon()
    for name, pixels in (("ateam-mark.png", 256), ("ateam-icon.png", 128)):
        icon.resize((pixels, pixels), Image.Resampling.LANCZOS).save(BRAND / name, optimize=True)
    write_console_mark(icon)

    # The source includes its plate and a small gutter. Add the macOS Dock margin.
    mac_icon = place_mark(icon, Image.new("RGBA", (SIZE, SIZE)), 880)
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
        render_icon(full_bleed=True).convert("RGB").save(
            IOS / "AppIcon.appiconset/AppIcon-512@2x.png", optimize=True,
        )
        splash = place_mark(icon, Image.new("RGBA", (2732, 2732), PAPER), 338).convert("RGB")
        for name in ("splash-2732x2732-2.png", "splash-2732x2732-1.png", "splash-2732x2732.png"):
            splash.save(IOS / "Splash.imageset" / name, optimize=True)

    for pixels in (16, 32, 48, 128):
        icon.resize((pixels, pixels), Image.Resampling.LANCZOS).save(
            CHROME / f"icon-{pixels}.png", optimize=True,
        )


if __name__ == "__main__":
    main()
