from pathlib import Path
import argparse
from io import BytesIO

from PIL import Image
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor, Color, black
from reportlab.lib.utils import ImageReader
from reportlab.platypus import Paragraph
from reportlab.lib.styles import ParagraphStyle
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.graphics import renderPDF

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
URL = 'https://vortexathletics.com/jobs#job-application'
RED = HexColor('#CF1425')
GRAY = HexColor('#454545')
LIGHT = HexColor('#DCDCDC')
for name, file in [('Body', 'Arial.ttf'), ('Bold', 'Arial Bold.ttf')]:
    pdfmetrics.registerFont(TTFont(name, '/System/Library/Fonts/Supplemental/' + file))


def text(c, x, y, value, size=9, font='Body', color=black):
    c.setFillColor(color)
    c.setFont(font, size)
    c.drawString(x, y, value)


def para(c, x, top, value, width, size=9, leading=12, color=GRAY):
    style = ParagraphStyle('body', fontName='Body', fontSize=size, leading=leading, textColor=color)
    p = Paragraph(value, style)
    _, height = p.wrap(width, 300)
    p.drawOn(c, x, top - height)
    return height


def icon(c, x, y, kind):
    c.saveState()
    c.translate(x, y)
    c.setStrokeColor(RED)
    c.setFillColor(RED)
    c.setLineWidth(1.7)
    c.setLineCap(1)
    c.setLineJoin(1)
    if kind == 'team':
        for cx, cy, r in [(16, 22, 4.2), (4, 19, 3.2), (28, 19, 3.2)]:
            c.circle(cx, cy, r, stroke=1, fill=0)
        p = c.beginPath()
        p.moveTo(8, 5); p.lineTo(8, 10); p.curveTo(8, 19, 24, 19, 24, 10); p.lineTo(24, 5)
        c.drawPath(p)
        c.line(8, 5, 24, 5)
        for a, b in [(0, 6), (26, 32)]:
            c.line(a, 6, b, 6); c.line(a, 6, a, 11)
    elif kind == 'growth':
        c.line(1, 4, 1, 28)
        c.line(1, 4, 32, 4)
        p = c.beginPath(); p.moveTo(7, 10); p.lineTo(16, 18); p.lineTo(22, 16); p.lineTo(32, 28)
        c.drawPath(p)
        c.line(24, 28, 32, 28); c.line(32, 28, 32, 20)
    else:
        c.circle(17, 26, 3.8, stroke=1, fill=0)
        c.line(17, 21, 17, 12)
        c.line(17, 19, 3, 26); c.line(17, 19, 31, 26)
        c.line(17, 12, 5, 2); c.line(17, 12, 29, 2)
    c.restoreState()


def make_pdf(path, phone):
    c = canvas.Canvas(str(path), pagesize=(612, 396))
    c.setTitle('Vortex Athletics Gymnastics Careers')
    c.setAuthor('Vortex Athletics & Gymnastics')
    c.setFillColor(RED)
    c.rect(0, 389, 612, 7, stroke=0, fill=1)

    logo = Image.open(ROOT / 'public/vortex-athletics-gymnastics-logo.png')
    buffer = BytesIO()
    logo.save(buffer, format='PNG')
    c.drawImage(ImageReader(buffer), 25, 327, width=231, height=77, mask='auto')
    hiring_heading = 'FOR IMMEDIATE HIRE'
    hiring_x = 583 - pdfmetrics.stringWidth(hiring_heading, 'Bold', 13)
    text(c, hiring_x, 368, hiring_heading, 13, 'Bold', RED)
    text(c, hiring_x, 354, 'BOWIE, MARYLAND', 8, 'Bold', GRAY)
    text(c, 28, 276, 'Gymnastics Careers', 27, 'Bold')
    text(c, 29, 258, 'Coach and develop young athletes ages 2 to approximately 14.', 10, color=GRAY)

    jobs = [
        ('team', ['Experienced Program', 'Director / Head Coach'], 'Full-time', '$60,000-$75,000 / year',
         'Lead the gymnastics team, build curriculum and mentor coaches. Seeking proven gymnastics coaching and program leadership experience.'),
        ('growth', ['Program Director / Head Coach', 'Growth Opportunity'], 'Full-time', '$50,000-$65,000 / year',
         'Develop athletes and help lead the program with owner guidance. Strong gymnasts and coaches ready for leadership are encouraged to apply.'),
        ('coach', ['Gymnastics and', 'Tumbling Coach'], 'Part-time | Flexible hours', '$18-$25 / hour',
         'Teach gymnastics and tumbling classes using planned skill progressions. Bring strong fundamentals and a positive approach to coaching kids.'),
    ]
    for index, (kind, titles, schedule, pay, description) in enumerate(jobs):
        x = 29 + index * 190
        for i, title in enumerate(titles):
            text(c, x, 236 - i * 13, title, 10.3, 'Bold')
        text(c, x, 207, schedule, 8.6, color=GRAY)
        text(c, x, 192, pay, 11.1, 'Bold', RED)
        height = para(c, x, 180, description, 173, 9, 12)
        assert height <= 66, (index, height)
        if index < 2:
            c.setStrokeColor(LIGHT); c.setLineWidth(.55)
            c.line(x + 181, 128, x + 181, 245)

    text(c, 29, 104, 'Pay depends on experience. Earned sick and safe leave.', 7.6, color=GRAY)
    c.setStrokeColor(LIGHT); c.setLineWidth(.6); c.line(29, 95, 583, 95)
    text(c, 29, 78, 'Apply online', 12.6, 'Bold')
    text(c, 29, 61, 'vortexathletics.com/jobs', 14, 'Bold', RED)
    c.linkURL(URL, (29, 57, 217, 75), relative=0)
    text(c, 29, 46, 'Select your role and submit your experience and availability.', 8.5, color=GRAY)
    if phone:
        text(c, 29, 29, "Jimmy O'Brien - Owner (cell): " + phone, 9.5, 'Bold')
        digits = ''.join(ch for ch in phone if ch.isdigit())
        c.linkURL('tel:+' + ('1' + digits if len(digits) == 10 else digits), (29, 25, 455, 40), relative=0)
    else:
        text(c, 29, 29, "DRAFT - Jimmy O'Brien personal cell number needed", 9.5, 'Bold', RED)

    qr = QrCodeWidget(URL, barLevel='M')
    bounds = qr.getBounds(); size = 74
    d = Drawing(size, size, transform=[size / (bounds[2] - bounds[0]), 0, 0, size / (bounds[3] - bounds[1]), 0, 0])
    d.add(qr); renderPDF.draw(d, c, 514, 17)
    c.linkURL(URL, (514, 17, 588, 91), relative=0)
    text(c, 528, 11, 'Scan to apply', 7, color=GRAY)
    text(c, 29, 14, '4961 Tesla Dr, Suite E, Bowie, MD 20715 | All positions are in person', 7.5, color=GRAY)
    c.showPage(); c.save()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--phone', default='')
    args = parser.parse_args()
    path = HERE / ('vortex-job-announcement.pdf' if args.phone else 'qa/vortex-job-announcement-draft.pdf')
    make_pdf(path, args.phone)
    print(path)
