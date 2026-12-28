#!/usr/bin/env python3
"""Generate the installer artwork committed next to this file.

    python src-tauri/installer/generate.py

Outputs, all committed so a build never depends on this script running:

    header.bmp          150x57   NSIS page header (Tauri: bundle.windows.nsis.headerImage)
    sidebar.bmp         164x314  NSIS welcome/finish panel (sidebarImage)
    dmg-background.png  660x400  macOS DMG window (bundle.macOS.dmg.background)

The two BMPs are 24-bit, which is what NSIS wants; an alpha channel there
renders as garbage rather than transparency, so everything is flattened onto
the ink ground.

The mark is src-tauri/icons/icon.png scaled down, so regenerate the icons first.

Requires Pillow. Text uses Segoe UI, so regenerating on a machine without it
will substitute a different face; the committed output is the reference.
"""

from PIL import Image, ImageDraw, ImageFont
import os

HERE = os.path.dirname(os.path.abspath(__file__))

INK = (0x0F, 0x10, 0x14)
INK_DEEP = (0x0A, 0x0B, 0x0E)
CLOUD = (0xF6, 0xF7, 0xF8)
BLUE = (0x6C, 0x8C, 0xFF)
MUTED = (0x8A, 0x97, 0xA3)
LABEL = (0x52, 0x74, 0xD6)


def font(name, size):
    for candidate in (name, "segoeui.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    return ImageFont.load_default()


def draw_mark(size):
    """The app icon, `size` px square."""
    icon = Image.open(os.path.join(HERE, "..", "icons", "icon.png")).convert("RGBA")
    return icon.resize((size, size), Image.LANCZOS)


def vertical_gradient(size, top, bottom):
    w, h = size
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line(
            [(0, y), (w, y)],
            fill=tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)),
        )
    return img


def save_bmp(img, name):
    path = os.path.join(HERE, name)
    img.convert("RGB").save(path, "BMP")
    print(f"  {name}  {img.size[0]}x{img.size[1]}")


# --- header.bmp: 150x57, sits in the NSIS page header -----------------------
# MUI pins this flush to the window's right edge, so whatever sits at the right
# of the bitmap sits against the window border. An earlier draft carried a
# "Claude Code accounts" subtitle here and left 3px of right padding, which read
# as clipped text rather than a caption. 150x57 has room for the mark and the
# wordmark, and nothing else.
def header():
    img = Image.new("RGB", (150, 57), INK)
    mark = draw_mark(34)
    img.paste(mark, (14, (57 - 34) // 2), mark)

    d = ImageDraw.Draw(img)
    f = font("segoeuib.ttf", 15)
    text = "CC Logins"
    bbox = d.textbbox((0, 0), text, font=f)
    d.text((56, (57 - (bbox[3] - bbox[1])) / 2 - bbox[1]), text, font=f, fill=CLOUD)
    save_bmp(img, "header.bmp")


# --- sidebar.bmp: 164x314, the welcome and finish panels --------------------
def sidebar():
    img = vertical_gradient((164, 314), INK, INK_DEEP)
    mark = draw_mark(92)
    img.paste(mark, ((164 - 92) // 2, 54), mark)

    d = ImageDraw.Draw(img)

    def centred(y, text, f, fill):
        w = d.textbbox((0, 0), text, font=f)[2]
        d.text(((164 - w) / 2, y), text, font=f, fill=fill)

    centred(168, "CC Logins", font("segoeuib.ttf", 19), CLOUD)
    centred(194, "See what's left on every", font("segoeui.ttf", 10), MUTED)
    centred(208, "Claude account,", font("segoeui.ttf", 10), MUTED)
    centred(222, "and switch in time", font("segoeui.ttf", 10), MUTED)

    # A blue rule, well clear of the NSIS button row.
    d.line([(46, 248), (118, 248)], fill=BLUE, width=1)
    save_bmp(img, "sidebar.bmp")


# --- dmg-background.png: 660x400 --------------------------------------------
# Matches bundle.macOS.dmg.windowSize. The drag arrow is positioned against
# appPosition (180,170) and applicationFolderPosition (480,170), which are icon
# centres in this same coordinate space — so the arrow spans the gap between
# them and nothing is drawn underneath either icon.
def dmg():
    img = vertical_gradient((660, 400), INK, INK_DEEP)
    d = ImageDraw.Draw(img)

    mark = draw_mark(44)
    img.paste(mark, (24, 22), mark)
    d.text((78, 28), "CC Logins", font=font("segoeuib.ttf", 21), fill=CLOUD)
    d.text((80, 55), "See what's left on every Claude account, and switch in time",
           font=font("segoeui.ttf", 11), fill=MUTED)

    # Arrow between the two icons, at their shared centre height.
    y = 170
    x0, x1 = 268, 392
    d.line([(x0, y), (x1 - 12, y)], fill=BLUE, width=3)
    d.polygon([(x1, y), (x1 - 14, y - 8), (x1 - 14, y + 8)], fill=BLUE)

    def centred(y_, text, f, fill):
        w = d.textbbox((0, 0), text, font=f)[2]
        d.text(((660 - w) / 2, y_), text, font=f, fill=fill)

    centred(196, "Drag to install", font("segoeui.ttf", 12), MUTED)
    # Finder writes the icon names here, in black or white. Both read on this blue.
    for x in (180, 480):
        d.rounded_rectangle([x - 60, 242, x + 60, 267], radius=8, fill=LABEL)

    centred(300, "Blocked by macOS the first time? Click Done, then open",
            font("segoeui.ttf", 13), CLOUD)
    centred(321, "System Settings → Privacy & Security → Open Anyway",
            font("segoeuib.ttf", 13), BLUE)

    path = os.path.join(HERE, "dmg-background.png")
    img.save(path, "PNG")
    print(f"  dmg-background.png  {img.size[0]}x{img.size[1]}")


if __name__ == "__main__":
    print("writing installer artwork:")
    header()
    sidebar()
    dmg()
