from pathlib import Path
from html.parser import HTMLParser
from html import escape, unescape
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
import json
import re

ROOT = Path(__file__).resolve().parent
template = (ROOT / 'newsletter-template.html').read_text()
hosting_path = ROOT / 'hosting.json'
hosted_assets = {asset['local']: asset['url'] for asset in json.loads(hosting_path.read_text())['assets']} if hosting_path.exists() else {}

def apply_hosting(html):
    for local, url in hosted_assets.items():
        html = html.replace(f'src="{local}"', f'src="{url}"')
        html = html.replace(f'href="{local}"', f'href="{url}"')
    return html

def campaign_links(html, version):
    link_number = 0
    def tag(match):
        nonlocal link_number
        url = urlsplit(unescape(match.group(1)))
        if url.scheme != 'https' or url.hostname not in ('vortexathletics.com', 'www.vortexathletics.com'):
            return match.group(0)
        link_number += 1
        query = dict(parse_qsl(url.query))
        query.update(utm_source='vortex_follow_up', utm_medium='email', utm_campaign=f'post_{version}_follow_up', utm_content=f'link_{link_number:02}')
        tagged = urlunsplit((url.scheme, url.netloc, url.path, urlencode(query), url.fragment))
        return f'href="{escape(tagged, quote=True)}"'
    return re.sub(r'href="([^"]+)"', tag, html)
tiers = [(150, 2, 5), (250, 2, 10), (300, 2, 15), (450, 3, 20), (600, 3, 25), (750, 3, 30), (900, 3, 35)]
rows = []
for i, (tuition, minimum, discount) in enumerate(tiers):
    fill = '#fafafa' if i % 2 else '#ffffff'
    style = f'padding:12px 14px;border-bottom:1px solid #e3e3e3;background-color:{fill};font-size:15px;line-height:23px;'
    rows.append(f'<tr><td style="{style}">${tuition}/month</td><td style="{style}">{minimum} classes</td><td style="{style}text-align:right;color:#c71922;font-weight:bold;">{discount}% off</td></tr>')

versions = {
    'inquiry': {
        'SUBJECT': 'Welcome to Vortex | Find your athlete’s next step',
        'PREHEADER': 'Your guide to Vortex programs, class times, tuition, and family discounts. Book a free trial and meet your next challenge.',
        'THANKYOU': 'Thank you for your interest in <strong>Vortex Athletics &amp; Gymnastics!</strong> We’re excited to help your child build skills, strength, and confidence—and discover what they’re capable of.',
        'PRIMARY_URL': 'https://vortexathletics.com/#open-free-trial-from-navigation',
        'PRIMARY_LABEL': 'Book a free trial',
        'SECONDARY': 'Ready to join? <a href="https://vortexathletics.com/enroll" target="_blank" rel="noopener" style="color:#c71922;font-weight:bold;text-decoration:underline;">Explore classes &amp; enroll</a>',
        'WEBSITE_LINE': 'See our new website and easily <a href="https://vortexathletics.com/#open-free-trial-from-navigation" target="_blank" rel="noopener" style="color:#ffffff;text-decoration:underline;">book a free trial at vortexathletics.com</a>.',
    },
    'trial': {
        'SUBJECT': 'Thanks for trying Vortex | Let’s keep the progress going',
        'PREHEADER': 'Ready for the next class? Explore programs, schedules, tuition, and family discounts, then enroll online.',
        'THANKYOU': 'Thank you for bringing your athlete to <strong>Vortex Athletics &amp; Gymnastics</strong> for a trial class! We appreciate the opportunity to introduce your family to our training and help your child take on a new challenge.',
        'PRIMARY_URL': 'https://vortexathletics.com/enroll',
        'PRIMARY_LABEL': 'Keep training—enroll today',
        'SECONDARY': 'Questions after your visit? <a href="mailto:team@vortexathletics.com" style="color:#c71922;font-weight:bold;text-decoration:underline;">Talk with our team</a>',
        'WEBSITE_LINE': 'Explore our new site at <a href="https://vortexathletics.com/" target="_blank" rel="noopener" style="color:#ffffff;text-decoration:underline;">vortexathletics.com</a>. Families who haven’t visited yet can also <a href="https://vortexathletics.com/#open-free-trial-from-navigation" target="_blank" rel="noopener" style="color:#ffffff;text-decoration:underline;">book a free trial</a>.',
    },
}

class TextExport(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.skip = 0
        self.href = None
    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag in ('head', 'style'):
            self.skip += 1
        if self.skip:
            return
        if tag == 'a':
            self.href = attr.get('href')
        if tag in ('p', 'h1', 'h2', 'h3', 'tr', 'br'):
            self.parts.append('\n')
        if tag in ('td', 'th'):
            self.parts.append(' | ')
    def handle_endtag(self, tag):
        if tag in ('head', 'style'):
            self.skip -= 1
            return
        if not self.skip and tag == 'a' and self.href:
            if self.href.startswith('https:'):
                self.parts.append(f' ({self.href})')
            self.href = None
    def handle_data(self, data):
        if not self.skip and data.strip():
            self.parts.append(data.strip())

rendered = {}
for version, values in versions.items():
    html = template.replace('%%DISCOUNT_ROWS%%', ''.join(rows))
    for key, value in values.items():
        html = html.replace(f'%%{key}%%', value)
    html = campaign_links(apply_hosting(html), version)
    assert '%%' not in html
    rendered[version] = html
    (ROOT / f'post-{version}-email.html').write_text(html)
    parser = TextExport()
    parser.feed(html)
    lines = [line.strip(' | ') for line in ''.join(parser.parts).splitlines() if line.strip(' | ')]
    (ROOT / f'post-{version}-email.txt').write_text('Subject: ' + values['SUBJECT'] + '\n\n' + '\n\n'.join(lines) + '\n')

(ROOT / 'subjects.json').write_text(json.dumps({k: {'subject':v['SUBJECT'], 'preheader': v['PREHEADER']} for k,v in versions.items()}, indent=2, ensure_ascii=False))
(ROOT / 'preview.html').write_text(apply_hosting((ROOT / 'preview-template.html').read_text()).replace('%%NEWSLETTERS%%', json.dumps(rendered, ensure_ascii=False)))
(ROOT / 'campaign-tags.json').write_text(json.dumps({'source': 'vortex_follow_up', 'medium': 'email', 'campaigns': {version: f'post_{version}_follow_up' for version in versions}, 'scope': 'Campaign attribution for consented website activity; no per-recipient tracking or email sending is enabled.'}, indent=2) + '\n')
print('Built inquiry and trial newsletters with all 7 discount tiers.')
