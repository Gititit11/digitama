"""PDF 줄이기 앱 아이콘 만들기: python3 pdf/tools/build-icons.py

짙은 바다색 바탕에 하늘색 문서, 오른쪽 아래에 분홍 동그라미 속 아래 화살표(용량이 준다).
안드로이드 런처 아이콘(옛 모양 ic_launcher, 적응형 아이콘 앞면 ic_launcher_foreground)을 만든다.
"""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(HERE, '..', 'android', 'app', 'src', 'main', 'res')
SEA, PANEL, SKY, PINK, INK = (10, 37, 64), (14, 48, 83), (143, 211, 255), (255, 92, 138), (42, 6, 18)
DENSITIES = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}


def glyph(d, n, box):
    """box(왼, 위, 크기) 안에 문서와 화살표 배지를 그린다. n 은 그림 전체 크기 (선 굵기 기준)"""
    x0, y0, s = box
    w = max(2, round(s * 0.055))
    # 문서
    L, T, R, B = x0 + s * 0.14, y0 + s * 0.04, x0 + s * 0.74, y0 + s * 0.86
    fold = s * 0.18
    page = [(L, T), (R - fold, T), (R, T + fold), (R, B), (L, B)]
    d.polygon(page, fill=PANEL)
    d.line(page + [page[0], page[1]], fill=SKY, width=w, joint='curve')
    d.line([(R - fold, T), (R - fold, T + fold), (R, T + fold)], fill=SKY, width=w, joint='curve')
    # 글줄
    for i, k in enumerate((0.62, 0.48, 0.62, 0.36)):
        y = T + s * (0.30 + i * 0.12)
        d.rounded_rectangle([L + s * 0.09, y, L + s * 0.09 + s * k * 0.62, y + w], radius=w // 2, fill=SKY)
    # 분홍 배지: 위아래 꺾쇠가 가운데 선으로 모인다 (꾹 눌러 줄인다)
    cx, cy, r = x0 + s * 0.72, y0 + s * 0.72, s * 0.24
    d.ellipse([cx - r - w, cy - r - w, cx + r + w, cy + r + w], fill=SEA)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=PINK)
    a, g, h, t = r * 0.4, r * 0.24, r * 0.26, round(w * 1.15)
    d.line([(cx - r * 0.55, cy), (cx + r * 0.55, cy)], fill=INK, width=t)  # 가운데 선
    d.line([(cx - a, cy - g - h), (cx, cy - g), (cx + a, cy - g - h)], fill=INK, width=t, joint='curve')
    d.line([(cx - a, cy + g + h), (cx, cy + g), (cx + a, cy + g + h)], fill=INK, width=t, joint='curve')


def legacy(size):
    S = 4
    n = size * S
    im = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * 0.22), fill=SEA)
    glyph(d, n, (n * 0.15, n * 0.15, n * 0.7))
    return im.resize((size, size), Image.LANCZOS)


def foreground(size):
    # 적응형 아이콘은 108dp 중 가운데 66dp 원 안만 늘 보인다
    S = 4
    n = size * S
    im = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    k = 0.56
    glyph(d, n, (n * (1 - k) / 2, n * (1 - k) / 2, n * k))
    return im.resize((size, size), Image.LANCZOS)


for name, scale in DENSITIES.items():
    folder = os.path.join(RES, 'mipmap-' + name)
    os.makedirs(folder, exist_ok=True)
    legacy(round(48 * scale)).save(os.path.join(folder, 'ic_launcher.png'), optimize=True)
    foreground(round(108 * scale)).save(os.path.join(folder, 'ic_launcher_foreground.png'), optimize=True)
print('아이콘을 만들었어:', os.path.normpath(RES))
