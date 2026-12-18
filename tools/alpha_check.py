# Report alpha statistics for an image as one JSON line; exit 1 if it fails the minimum.
# usage: python3 alpha_check.py image.png [--min-transparent 0.05]
# A real cutout has an alpha channel and a meaningful share of fully transparent pixels;
# a flat backdrop (white, checkerboard painted in) has none.
import argparse
import json
from PIL import Image

parser = argparse.ArgumentParser(description='Check that an image has real transparency.')
parser.add_argument('image')
parser.add_argument('--min-transparent', type=float, default=0.05)
args = parser.parse_args()
with Image.open(args.image) as source:
    has_alpha = 'A' in source.getbands() or source.info.get('transparency') is not None
    image = source.convert('RGBA')
    hist = image.getchannel('A').histogram()
    total = sum(hist)
    transparent = hist[0] / total
    partial = sum(hist[1:255]) / total
    report = {
        'size': image.size, 'hasAlpha': has_alpha,
        'transparent': round(transparent, 4), 'partial': round(partial, 4), 'opaque': round(hist[255] / total, 4),
        'bbox': image.getchannel('A').getbbox(),
        'min': args.min_transparent,
    }
    report['ok'] = bool(has_alpha and transparent >= args.min_transparent and report['bbox'] is not None)
    print(json.dumps(report))
    raise SystemExit(0 if report['ok'] else 1)
