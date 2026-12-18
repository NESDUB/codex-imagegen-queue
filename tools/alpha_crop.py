# Vendored unchanged from NESDUB/technique-library @ 5685b61a862a94d60d74ec18276dffaf429463a1
# techniques/image-processing/alpha-bounding-box-cropping/alpha_crop.py
# Crop to the alpha bounding box without resampling; keeps ICC; verifies the saved pixels.
import argparse
from PIL import Image

parser = argparse.ArgumentParser(description='Crop to the alpha bounding box without resampling.')
parser.add_argument('source')
parser.add_argument('output')
parser.add_argument('--threshold', type=int, default=0, choices=range(256), metavar='0-255', help='Ignore alpha values at or below this level when finding bounds.')
args = parser.parse_args()
with Image.open(args.source) as source:
    image = source.convert('RGBA')
    alpha = image.getchannel('A')
    bounds = alpha.point(lambda value: 255 if value > args.threshold else 0).getbbox()
    if bounds is None:
        raise SystemExit('No pixels exceed the alpha threshold.')
    cropped = image.crop(bounds)
    cropped.save(args.output, format='PNG', **({'icc_profile': source.info['icc_profile']} if source.info.get('icc_profile') else {}))
    with Image.open(args.output) as result:
        assert result.tobytes() == cropped.tobytes()
    print(f'{image.size} -> {cropped.size}; bounds={bounds}; threshold={args.threshold}')
