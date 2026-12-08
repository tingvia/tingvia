"""
管理后台「琥珀藏书室」的素材和字体：原件 → server/admin/assets/（随开源仓库导出）。

    uv run --with pillow --with numpy python scripts/admin-assets.py          # 图片
    uv run --with fonttools --with brotli python scripts/admin-assets.py font <LXGWNeoZhiSong.ttf> <CormorantGaramond[wght].ttf>

图片原件是 Codex image_gen 出的 PNG（design/admin-style/parts/，私有、几 MB 一张，不进包）：
- 透明底的件：裁掉透明边、缩到显示尺寸的 2 倍、转 WebP
- 纸纹 / 书布：做成可平铺（错半张叠一次，用十字羽化蒙版盖住接缝）；原件还没出时用噪声合成一张顶上
- 手绘图标：potrace 描成矢量 → admin/src/ui/iconsHand.ts
- 生成 admin/src/ui/art.ts：只 import 实际存在的图，缺的件组件里就不画（退回纯 CSS）

字体：IPA 许可要求衍生字体（裁剪也算）不能再叫原名，所以内部名和文件名都改成 Tingvia Song，
许可证和来源写在 assets/fonts/README.md。
"""

from __future__ import annotations

import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PARTS = ROOT / 'design/admin-style/parts'
ADMIN = ROOT / 'server/admin'
OUT = ADMIN / 'assets'
ART_TS = ADMIN / 'src/ui/artFiles.ts'
ICONS_TS = ADMIN / 'src/ui/iconsHand.ts'

# 名字 → (原件, 处理方式, 尺寸)。尺寸是实际显示的 2 倍
#   w: 宽度  l: 长边  tile: 平铺纹理边长  box: 裁成固定宽高（cover 方式）
THEMES = ('light', 'dark')
SPECS: dict[str, tuple[str, str, object]] = {}
for th in THEMES:
    SPECS[f'login-{th}'] = (f'A/login-{th}.png', 'w', 1600)
    SPECS[f'exlibris-{th}'] = (f'B/exlibris-{th}.png', 'w', 240)
    for n in ('works', 'libraries', 'access', 'home'):
        SPECS[f'empty-{n}-{th}'] = (f'B/empty-{n}-{th}.png', 'l', 480)
    for n in ('works', 'home', 'libraries', 'access', 'settings'):
        SPECS[f'head-{n}-{th}'] = (f'B/head-{n}-{th}.png', 'w', 400)
for n in ('ochre', 'umber', 'indigo', 'sage'):
    SPECS[f'cover-{n}'] = (f'A/cover-{n}.png', 'box', (360, 540))
SPECS['invite-frame'] = ('C/invite-frame.png', 'w', 1200)
SPECS['invite-paper'] = ('C/invite-paper.png', 'box', (1200, 800))
SPECS['ribbon'] = ('C/ribbon.png', 'w', 96)

# 平铺纹理：名字 → (原件, 合成时的底色, 纤维 / 织纹)
TILES = {
    'paper-light': ('A/paper-light.png', (245, 242, 236), 'fiber'),
    'paper-dark': ('A/paper-dark.png', (11, 12, 15), 'fiber'),  # 底色和 app.css 的 --c-bg / --c-side 一致
    'linen-light': ('A/linen-light.png', (237, 232, 223), 'weave'),
    'linen-dark': ('A/linen-dark.png', (17, 19, 23), 'weave'),
}
TILE = 512

ICONS = {  # 原件 → icons.tsx 里的导出名
    'works': 'IconBooks',
    'home': 'IconMegaphone',
    'libraries': 'IconFolder',
    'access': 'IconDevices',
    'settings': 'IconSliders',
    'logout': 'IconLogout',
    'phone': 'IconPhone',
    'tablet': 'IconTablet',
    'tv': 'IconTv',
    'laptop': 'IconLaptop',
}


def rel(p: Path) -> str:
    return str(p.relative_to(ROOT))


# ---------- 图片 ----------
def trim(im, pad: int = 2):
    """按 alpha 裁掉透明边。抗锯齿的半透明边要留着，阈值取很低"""
    box = im.getchannel('A').point(lambda v: 255 if v > 8 else 0).getbbox()
    if not box:
        return im
    l, t, r, b = box
    return im.crop((max(0, l - pad), max(0, t - pad), min(im.width, r + pad), min(im.height, b + pad)))


def corners_transparent(im) -> bool:
    a = im.getchannel('A')
    w, h = im.size
    return all(a.getpixel(p) <= 4 for p in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)))


def save(im, name: str, quality: int = 80) -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    p = OUT / f'{name}.webp'
    im.save(p, 'WEBP', quality=quality, method=6)
    size = p.stat().st_size
    print(f'{rel(p)}  {im.width}×{im.height}  {size // 1024}KB')
    return size


def process(name: str, src: str, mode: str, size) -> int:
    from PIL import Image, ImageOps

    im = Image.open(PARTS / src)
    if mode == 'box':
        im = ImageOps.fit(im.convert('RGB'), size, Image.LANCZOS)
        return save(im, name, quality=78)
    im = im.convert('RGBA')
    transparent = name not in ('login-light', 'login-dark')
    if transparent and not corners_transparent(im):
        print(f'  ! {src} 四角不透明（原件要透明底）')
    if transparent:
        im = trim(im)
    w, h = im.size
    s = size / w if mode == 'w' else size / max(w, h)
    if s < 1:
        im = im.resize((round(w * s), round(h * s)), Image.LANCZOS)
    if not transparent:
        im = im.convert('RGB')
    return save(im, name)


def seamless(im):
    """错开半张再叠回去：原图的四边移到中间，十字形羽化蒙版把这道缝用原图盖住"""
    import numpy as np
    from PIL import Image

    a = np.asarray(im.convert('RGB'), dtype=np.float32)
    h, w, _ = a.shape
    shifted = np.roll(a, (h // 2, w // 2), axis=(0, 1))
    y = np.abs(np.arange(h) - h / 2) / (h / 2)
    x = np.abs(np.arange(w) - w / 2) / (w / 2)
    # 原图只在四边不连续，错开的那张只在中间十字线上不连续：靠近四边用错开的，其余用原图
    m = np.clip((1 - np.maximum(y[:, None], x[None, :])) * 4, 0, 1)
    out = a * m[..., None] + shifted * (1 - m[..., None])
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))


def match_mean(im, base: tuple[int, int, int]):
    """把纹理的平均色挪到 app.css 里的底色上：纹理没加载出来时的纯色底和纹理看起来是同一个颜色"""
    import numpy as np
    from PIL import Image

    a = np.asarray(im, dtype=np.float32)
    a += np.array(base, dtype=np.float32) - a.reshape(-1, 3).mean(0)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def synth_tile(base: tuple[int, int, int], kind: str, seed: int):
    """原件还没出时的替身：极淡的纤维 / 织纹，周期边界天然无缝"""
    import numpy as np
    from PIL import Image

    rng = np.random.default_rng(seed)
    n = TILE
    dark = sum(base) < 200
    amp = 2.2 if dark else 3.2

    def smooth(scale: int) -> np.ndarray:
        # 周期噪声：低分辨率随机格子用 FFT 插值放大，边界自然首尾相接
        g = rng.standard_normal((scale, scale))
        f = np.fft.fft2(g)
        big = np.zeros((n, n), dtype=complex)
        k = scale // 2
        big[:k, :k] = f[:k, :k]
        big[:k, -k:] = f[:k, -k:]
        big[-k:, :k] = f[-k:, :k]
        big[-k:, -k:] = f[-k:, -k:]
        r = np.real(np.fft.ifft2(big))
        return r / (r.std() + 1e-6)

    if kind == 'fiber':
        v = 0.25 * smooth(8) + 0.35 * smooth(64) + 0.3 * rng.standard_normal((n, n))
        # 零星的长纤维：短线段，方向随机
        fib = np.zeros((n, n))
        for _ in range(260):
            x0, y0 = rng.integers(0, n, 2)
            ang = rng.uniform(0, np.pi)
            ln = rng.integers(12, 48)
            t = np.arange(ln)
            xs = (x0 + t * np.cos(ang)).astype(int) % n
            ys = (y0 + t * np.sin(ang) + 3 * np.sin(t / 7)).astype(int) % n
            fib[ys, xs] += rng.uniform(0.6, 1.4)
        v += fib * (1.2 if dark else -1.2)
    else:
        yy, xx = np.mgrid[0:n, 0:n]
        period = 4  # 512 / 4 = 128 根线，整除才无缝
        warp = np.sin(2 * np.pi * xx / period + 0.6 * smooth(16)) * (0.8 + 0.3 * smooth(32))
        weft = np.sin(2 * np.pi * yy / period + 0.6 * smooth(16)) * (0.8 + 0.3 * smooth(32))
        v = 1.0 * np.maximum(warp, weft) + 0.15 * smooth(24) + 0.25 * rng.standard_normal((n, n))
    v = v * amp
    rgb = np.stack([base[0] + v, base[1] + v * 0.96, base[2] + v * 0.9], axis=-1)
    return Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8))


def tiles() -> int:
    from PIL import Image

    total = 0
    for i, (name, (src, base, kind)) in enumerate(TILES.items()):
        p = PARTS / src
        if p.exists():
            im = Image.open(p).convert('RGB')
            side = min(im.size)
            im = seamless(im.crop((0, 0, side, side))).resize((TILE, TILE), Image.LANCZOS)
            im = match_mean(im, base)
            note = ''
        else:
            im = synth_tile(base, kind, seed=20261123 + i)
            note = '（合成替身）'
        total += save(im, name, quality=90)
        if note:
            print(f'  {note}{src} 还没有')
    return total


def icons() -> list[str]:
    from PIL import Image

    entries = []
    with tempfile.TemporaryDirectory() as tmp:
        for src, name in ICONS.items():
            p = PARTS / 'C' / f'icon-{src}.png'
            if not p.exists():
                continue
            im = Image.open(p).convert('L').resize((512, 512), Image.LANCZOS)
            bw = im.point(lambda v: 0 if v < 128 else 255).convert('1')
            pbm = Path(tmp) / f'{src}.pbm'
            bw.save(pbm)
            svg = Path(tmp) / f'{src}.svg'
            subprocess.run(['potrace', str(pbm), '-s', '-o', str(svg), '-t', '12', '-a', '1.1', '-O', '0.6', '--flat'], check=True)
            text = svg.read_text()
            g = re.search(r'<g transform="([^"]+)"', text)
            paths = re.findall(r'<path d="([^"]+)"', text, re.S)
            d = ' '.join(re.sub(r'\s+', ' ', x).strip() for x in paths)
            entries.append((name, g.group(1) if g else '', d))
    if not entries:
        return []
    lines = [
        '// 由 scripts/admin-assets.py 生成，别手改。手绘线描图标（Codex 出图 → potrace 描成矢量），颜色跟 currentColor。',
        '// 坐标是 512 的画布；视框统一裁掉四周 48，同一套的视觉大小才一致。',
        "export const HAND_VIEWBOX = '48 48 416 416';",
        '',
        'export const HAND_ICONS: Record<string, { transform: string; d: string }> = {',
    ]
    for name, tf, d in entries:
        lines.append(f"  {name}: {{ transform: '{tf}', d: '{d}' }},")
    lines.append('};')
    ICONS_TS.write_text('\n'.join(lines) + '\n')
    print(f'{rel(ICONS_TS)}  {len(entries)} 个  {ICONS_TS.stat().st_size // 1024}KB')
    return [e[0] for e in entries]


def art_module(names: list[str]) -> None:
    """只 import 存在的图：缺的件在 ART 里就是 undefined，组件退回纯 CSS"""
    ident = lambda n: re.sub(r'-(\w)', lambda m: m.group(1).upper(), n)
    lines = [
        '// 由 scripts/admin-assets.py 生成，别手改。素材在 server/admin/assets/，来源和许可见那里的 README.md',
        '// 打包时 Bun 会把 import 的图片带上 hash 输出到 admin/dist；没出的图不在这里，用到它的地方退回纯 CSS',
    ]
    for n in names:
        lines.append(f'import {ident(n)} from "../../assets/{n}.webp";')
    lines.append('')
    all_names = sorted(SPECS)
    lines.append('export type ArtName =\n' + '\n'.join(f'  | "{n}"' for n in all_names) + ';')
    lines.append('')
    lines.append('export const ART: Partial<Record<ArtName, string>> = {')
    for n in names:
        lines.append(f'  "{n}": {ident(n)},')
    lines.append('};')
    ART_TS.write_text('\n'.join(lines) + '\n')
    print(f'{rel(ART_TS)}  {len(names)}/{len(SPECS)} 张')


def images() -> None:
    total = tiles()
    done = []
    missing = []
    for name, (src, mode, size) in SPECS.items():
        if (PARTS / src).exists():
            total += process(name, src, mode, size)
            done.append(name)
        else:
            missing.append(src)
            stale = OUT / f'{name}.webp'
            stale.unlink(missing_ok=True)
    art_module(sorted(done))
    icons()
    if missing:
        print(f'缺 {len(missing)} 张原件：' + '、'.join(missing))
    print(f'图片合计 {total / 1024 / 1024:.2f} MB（预算 1.5 MB）')


# ---------- 字体 ----------
FONT_DIR = OUT / 'fonts'
FAMILY = 'Tingvia Song'


def gb2312() -> str:
    chars = []
    for hi in range(0xA1, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                chars.append(bytes([hi, lo]).decode('gb2312'))
            except UnicodeDecodeError:
                pass
    return ''.join(chars)


def source_chars() -> str:
    """后台源码里出现的字（中文源文案）都要覆盖，哪怕不在 GB2312 里"""
    text = ''.join(p.read_text() for p in (ADMIN / 'src').rglob('*.ts*'))
    return ''.join(sorted({c for c in text if ord(c) > 0x2E80}))


def rename(font, family: str) -> None:
    name = font['name']
    ps = family.replace(' ', '')
    for rec in list(name.names):
        if rec.nameID in (1, 4, 16, 21):
            rec.string = family
        elif rec.nameID == 3:
            rec.string = f'{ps}-Regular;subset'
        elif rec.nameID == 6:
            rec.string = f'{ps}-Regular'
        elif rec.nameID in (17, 22):
            rec.string = 'Regular'


def subset(src: Path, out: Path, text: str, unicodes: list[int], family: str | None) -> None:
    from fontTools import subset as fs
    from fontTools.ttLib import TTFont

    opts = fs.Options()
    opts.flavor = 'woff2'
    opts.layout_features = ['kern', 'liga', 'vert', 'vrt2', 'vkna', 'palt', 'vpal', 'halt', 'vhal', 'locl', 'ccmp', 'onum', 'lnum']
    opts.name_IDs = ['*']
    opts.name_languages = ['*']
    opts.notdef_outline = True
    opts.hinting = False
    font = TTFont(src)
    sub = fs.Subsetter(opts)
    sub.populate(text=text, unicodes=unicodes)
    sub.subset(font)
    if family:
        rename(font, family)
    font.flavor = 'woff2'
    out.parent.mkdir(parents=True, exist_ok=True)
    font.save(out)
    print(f'{rel(out)}  {len(font.getBestCmap())} 字  {out.stat().st_size // 1024}KB')


def fonts(song: Path, cormorant: Path) -> None:
    ascii_ = [*range(0x20, 0x7F)]
    punct = [*range(0x2000, 0x206F), *range(0x3000, 0x303F), *range(0xFF00, 0xFFEF), 0x00B7, 0x00A9]
    text = gb2312() + source_chars()
    subset(song, FONT_DIR / 'tingvia-song.woff2', text, ascii_ + punct, FAMILY)
    # 西文标题：拉丁基本 + 拉丁补充 + 常用标点，可变字重原样保留
    latin = [*range(0x20, 0x7F), *range(0xA0, 0x180), 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026, 0x2022, 0x00B7]
    subset(cormorant, FONT_DIR / 'cormorant-garamond.woff2', '', latin, None)


def main() -> None:
    if sys.argv[1:2] == ['font']:
        fonts(Path(sys.argv[2]), Path(sys.argv[3]))
        return
    images()


if __name__ == '__main__':
    main()
