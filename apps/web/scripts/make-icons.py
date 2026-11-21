"""Generate the PWA icons (a desk tile in a pocket). Run: python3 scripts/make-icons.py"""
from PIL import Image, ImageDraw

def icon(size: int, maskable: bool) -> Image.Image:
    img = Image.new("RGBA", (size, size), (24, 24, 27, 255) if maskable else (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = size * (0.2 if maskable else 0.06)
    r = size * 0.18
    if not maskable:
        d.rounded_rectangle([pad, pad, size - pad, size - pad], radius=r, fill=(24, 24, 27, 255))
    inner = size * (0.32 if maskable else 0.24)
    # screen
    d.rounded_rectangle([inner, inner, size - inner, size * 0.62], radius=size * 0.04, fill=(250, 250, 250, 255))
    # prompt chevron
    w = size * 0.035
    cx, cy = inner + size * 0.08, (inner + size * 0.62) / 2
    d.line([(cx, cy - size * 0.05), (cx + size * 0.05, cy), (cx, cy + size * 0.05)], fill=(24, 24, 27, 255), width=int(w))
    # pocket
    d.rounded_rectangle([inner - size * 0.04, size * 0.66, size - inner + size * 0.04, size - inner + size * 0.04], radius=size * 0.05, fill=(16, 185, 129, 255))
    return img

for s in (192, 512):
    icon(s, False).save(f"public/icons/icon-{s}.png")
    icon(s, True).save(f"public/icons/maskable-{s}.png")
icon(180, True).convert("RGB").save("public/icons/apple-touch-icon.png")
