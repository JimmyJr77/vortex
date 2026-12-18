from pathlib import Path
from PIL import Image
from pypdf import PdfReader, PdfWriter
import re

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / 'assets'
ASSETS.mkdir(exist_ok=True)
logo = Image.open(ROOT.parents[1] / 'public/vortex-athletics-gymnastics-logo.png').convert('RGBA')
logo = logo.crop(logo.getchannel('A').point(lambda alpha: 255 if alpha > 128 else 0).getbbox())
logo.thumbnail((1120, 280), Image.Resampling.LANCZOS)
logo.save(ASSETS / 'vortex-logo.png', optimize=True)

for source, target in [
    ('/Users/jimmy_mac/.codex/attachments/cce293d2-95a1-4543-a1ee-ff19ffb4888f/Pasted text.txt', 'enrollment-qr.svg'),
    ('/Users/jimmy_mac/.codex/attachments/e4c68926-11db-4fb6-aeff-98ad2c0bcf8d/Pasted text.txt', 'vortex-wordmark.svg'),
]:
    svg = Path(source).read_text()
    assert '<svg' in svg and '</svg>' in svg
    assert not re.search(r'<script|<foreignObject|onload=|javascript:', svg, re.I)
    (ASSETS / target).write_text(svg)

reader = PdfReader('/Users/jimmy_mac/Desktop/VORTEX FLYER with border.ai')
writer = PdfWriter()
for page in reader.pages:
    writer.add_page(page)
    writer.pages[-1].pop('/PieceInfo', None)
    for image in writer.pages[-1].images:
        image.replace(image.image.convert('RGB'), quality=88)
    writer.pages[-1].compress_content_streams()
writer.add_metadata({'/Title': 'Vortex Athletics & Gymnastics | Information Packet', '/Author': 'Vortex Athletics & Gymnastics'})
writer.compress_identical_objects(remove_identicals=True, remove_orphans=True)
writer.write(ROOT / 'vortex-info-packet.pdf')
print(f'Prepared {len(reader.pages)}-page flyer and brand assets in {ROOT}')
