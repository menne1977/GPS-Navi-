# Erzeugt das Navi-Symbol (Straße mit Zielmarkierung auf blauem Grund) aus tools/icon/*.svg in allen Android-Größen
# Benötigt: rsvg-convert und Pillow
import os, subprocess
from PIL import Image, ImageDraw
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(HERE, '..', 'android-overlay', 'res')
def render(svg, px):
    p = f'/tmp/_ic_{px}.png'; subprocess.run(['rsvg-convert', '-w', str(px), '-h', str(px), os.path.join(HERE, 'icon', svg), '-o', p], check=True); return Image.open(p).convert('RGBA')
def save(img, path): os.makedirs(os.path.dirname(path), exist_ok=True); img.save(path)
for name, px in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]:
    full = render('bg.svg', px); full.alpha_composite(render('fg.svg', px))
    save(full, f'{OUT}/mipmap-{name}/ic_launcher.png')
    mask = Image.new('L', (px, px), 0); ImageDraw.Draw(mask).ellipse([0, 0, px - 1, px - 1], fill=255)
    rnd = Image.new('RGBA', (px, px), (0, 0, 0, 0)); rnd.paste(full, (0, 0), mask); save(rnd, f'{OUT}/mipmap-{name}/ic_launcher_round.png')
save(render('fg.svg', 432), f'{OUT}/mipmap-xxxhdpi/navi_fg.png'); save(render('bg.svg', 432), f'{OUT}/mipmap-xxxhdpi/navi_bg.png')
xml = '<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@mipmap/navi_bg"/>\n    <foreground android:drawable="@mipmap/navi_fg"/>\n</adaptive-icon>\n'
for n in ('ic_launcher.xml', 'ic_launcher_round.xml'): open(f'{OUT}/mipmap-anydpi-v26/{n}', 'w').write(xml)
