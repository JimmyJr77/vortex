from io import BytesIO
from pathlib import Path

from pypdf import PdfReader, PdfWriter, Transformation
from reportlab.pdfgen import canvas


HERE = Path(__file__).resolve().parent
source = PdfReader(HERE / 'vortex-job-announcement.pdf')
assert len(source.pages) == 1
flyer = source.pages[0]
assert tuple(float(v) for v in flyer.mediabox) == (0, 0, 612, 396)

writer = PdfWriter()
sheet = writer.add_blank_page(width=612, height=792)
margin = 18  # Quarter-inch minimum clearance on every edge of each half sheet.
scale = min((612 - 2 * margin) / 612, (396 - 2 * margin) / 396)
left = (612 - 612 * scale) / 2
bottom = (396 - 396 * scale) / 2
for offset in (396, 0):
    sheet.merge_transformed_page(
        flyer,
        Transformation().scale(scale).translate(tx=left, ty=offset + bottom),
    )

guide_bytes = BytesIO()
guide = canvas.Canvas(guide_bytes, pagesize=(612, 792))
guide.setStrokeColorRGB(0.45, 0.45, 0.45)
guide.setLineWidth(0.45)
guide.setDash(3, 3)
guide.line(margin, 396, 612 - margin, 396)
guide.showPage()
guide.save()
guide_bytes.seek(0)
sheet.merge_page(PdfReader(guide_bytes).pages[0])
writer.add_metadata({
    '/Title': 'Vortex Athletics Job Announcement Two Copies with Printer Safe Margins',
    '/Author': 'Vortex Athletics & Gymnastics',
})
output = HERE / 'vortex-job-announcement-two-per-page.pdf'
with output.open('wb') as stream:
    writer.write(stream)

result = PdfReader(output)
assert len(result.pages) == 1
assert tuple(float(v) for v in result.pages[0].mediabox) == (0, 0, 612, 792)
extracted = result.pages[0].extract_text()
for phrase in ['FOR IMMEDIATE HIRE', 'Gymnastics Careers', '619-838-5897']:
    assert extracted.count(phrase) == 2, phrase
print(output)
