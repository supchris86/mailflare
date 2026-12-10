"""Clock for Pebble banner (720x320), in the style of the Earth, Pay, Raincheck and Tasks & Notes banners."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np

W, H = 720, 320
S = 2  # draw at 2x, then downscale for smooth edges
FONT = "/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf"
FONT_M = "/usr/share/fonts/truetype/google-fonts/Poppins-Medium.ttf"
SHOTS = "/tmp/cks/"
STEEL = "/home/claude/mailflare/worker/earth-site/pebble-steel.png"
SCREEN_BOX = (95, 207, 241, 281)  # x, y, w, h of the display in the Steel photo
OUT = "/home/claude/ck-banner/Clock banner 720x320.png"


def lcd(path, size):
    """A black-and-white screenshot tinted like the Steel's grey LCD."""
    g = np.array(Image.open(path).convert("L").resize(size, Image.NEAREST)).astype(float) / 255
    light, dark = np.array([170, 181, 189]), np.array([18, 20, 22])
    return Image.fromarray((dark + (light - dark) * g[..., None]).astype(np.uint8), "RGB")


def background():
    y = np.linspace(0, 1, H * S)[:, None, None]
    x = np.linspace(0, 1, W * S)[None, :, None]
    top, bot = np.array([52, 56, 64]), np.array([16, 17, 20])
    glow = np.clip(1 - np.hypot(x - 0.70, y - 0.40) * 1.5, 0, 1) ** 2
    arr = np.broadcast_to(top * (1 - y) + bot * y + np.array([20, 70, 170]) * glow * 0.55, (H * S, W * S, 3))
    bg = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(bg, "RGBA")
    for gx in range(0, W * S, 24 * S):
        d.line([(gx, 0), (gx, H * S)], fill=(170, 200, 255, 14), width=S)
    for gy in range(0, H * S, 24 * S):
        d.line([(0, gy), (W * S, gy)], fill=(170, 200, 255, 14), width=S)
    return bg


def icon(size):
    """The Clock app icon (worker/clock-icons/icon-512.png)."""
    return Image.open("/home/claude/mailflare/worker/clock-icons/icon-512.png").convert("RGBA").resize((size, size), Image.LANCZOS)


def card(path, w):
    """A colour screenshot in a white frame."""
    src = Image.open(path).convert("RGB")
    h = round(w * src.height / src.width)
    shot = src.resize((w, h), Image.NEAREST).convert("RGBA")
    frame = Image.new("RGBA", (w + 10 * S, h + 10 * S), (245, 245, 245, 255))
    frame.alpha_composite(shot, (5 * S, 5 * S))
    return frame


def shadowed(im, angle, blur=10):
    rot = im.rotate(angle, resample=Image.BICUBIC, expand=True)
    sh = Image.new("RGBA", (rot.width + 60, rot.height + 60), (0, 0, 0, 0))
    sh.paste((0, 0, 0, 255), (30, 36), rot.split()[3].point(lambda v: v * 0.55))
    sh = sh.filter(ImageFilter.GaussianBlur(blur * S / 2))
    sh.alpha_composite(rot, (30, 30))
    return sh


def main():
    out = background().convert("RGBA")
    d = ImageDraw.Draw(out)

    # Colour screens on cards behind the watch: the timer on the left, the world clock on the right.
    left = shadowed(card(SHOTS + "basalt/03.png", 104 * S), 6)
    right = shadowed(card(SHOTS + "basalt/06.png", 100 * S), -6)
    out.alpha_composite(left, (286 * S - 30, 70 * S - 30))
    out.alpha_composite(right, (590 * S - 30, 74 * S - 30))

    # The Pebble Steel with the next alarm.
    steel = Image.open(STEEL).convert("RGBA")
    x, y, w, h = SCREEN_BOX
    steel.paste(lcd(SHOTS + "aplite/00.png", (w, h)), (x, y))
    k = 0.57 * S
    steel = steel.resize((round(steel.width * k), round(steel.height * k)), Image.LANCZOS)
    sh = Image.new("RGBA", (steel.width + 80, steel.height + 80), (0, 0, 0, 0))
    sh.paste((0, 0, 0, 255), (40, 52), steel.split()[3].point(lambda v: v * 0.6))
    sh = sh.filter(ImageFilter.GaussianBlur(14 * S))
    cx = 500 * S
    y0 = (H * S - steel.height) // 2 + 4 * S
    out.alpha_composite(sh, (cx - steel.width // 2 - 40, y0 - 40))
    out.alpha_composite(steel, (cx - steel.width // 2, y0))

    # Left column: name, icon, tagline.
    col = 150 * S
    title = ImageFont.truetype(FONT, 36 * S)
    name = "Clock"
    tw = d.textlength(name, font=title)
    d.text((col - tw / 2 + 3 * S, 22 * S + 3 * S), name, font=title, fill=(0, 0, 0, 150))
    d.text((col - tw / 2, 22 * S), name, font=title, fill=(255, 255, 255))
    ic = icon(92 * S)
    out.alpha_composite(shadowed(ic, 0, 6), (col - ic.width // 2 - 30, 104 * S - 30))
    tag = ImageFont.truetype(FONT, 21 * S)
    for i, line in enumerate(["Your Mailflare alarms", "and timers, on Pebble"]):
        lw = d.textlength(line, font=tag)
        d.text((col - lw / 2, 210 * S + i * 28 * S), line, font=tag, fill=(255, 255, 255))
    sub = ImageFont.truetype(FONT_M, 14 * S)
    line = "Synced with Mailflare Clock"
    lw = d.textlength(line, font=sub)
    d.text((col - lw / 2, 272 * S), line, font=sub, fill=(160, 200, 255))

    out = out.convert("RGB").resize((W, H), Image.LANCZOS)
    out.save(OUT)


if __name__ == "__main__":
    main()
