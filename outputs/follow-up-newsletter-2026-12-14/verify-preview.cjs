const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const root = __dirname;

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 330, height: 330 }, deviceScaleFactor: 2 });
  await page.goto(`file://${root}/assets/enrollment-qr.svg`);
  await page.locator('svg').screenshot({ path: path.join(root, 'assets/enrollment-qr.png') });

  const results = [];
  for (const version of ['inquiry', 'trial']) {
    for (const width of [880, 390, 320]) {
      await page.setViewportSize({ width, height: 1100 });
      await page.goto(`file://${root}/post-${version}-email.html`);
      await page.evaluate(() => Promise.all(Array.from(document.images).map(img => img.decode())));
      const inspection = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth,
        images: Array.from(document.images).map(img => ({ src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0 })),
        scheduleRows: document.querySelectorAll('.schedule tbody tr').length,
        discountRows: document.querySelectorAll('.discount tbody tr').length,
        flyerHref: document.querySelector('a[download]').getAttribute('href'),
        hasJanuary: /January|2027/.test(document.body.textContent),
        hasAge7: /Ages 7\+/.test(document.body.textContent),
        height: document.documentElement.scrollHeight,
        links: Array.from(document.querySelectorAll('a')).map(a => a.getAttribute('href')),
      }));
      if (inspection.overflow || inspection.images.some(img => !img.loaded) || inspection.scheduleRows !== 5 || inspection.discountRows !== 7 || inspection.hasJanuary || !inspection.hasAge7) {
        throw new Error(JSON.stringify({ version, width, inspection }));
      }
      if (width === 880 || width === 390) {
        await page.screenshot({ path: path.join(root, `${version}-${width}-full.png`), fullPage: true });
        if (width === 880) await page.screenshot({ path: path.join(root, `${version}-preview.png`) });
      }
      results.push({ version, width, ...inspection });
    }
  }
  await page.setViewportSize({ width: 1200, height: 1000 });
  await page.goto(`file://${root}/preview.html`);
  await page.getByRole('button', { name: 'Post trial', exact: true }).click();
  await page.frameLocator('iframe').getByRole('link', { name: /Keep training/ }).waitFor();
  await page.getByRole('button', { name: 'Mobile', exact: true }).click();
  await page.waitForTimeout(300);
  const holderWidth = await page.locator('#holder').evaluate(el => el.getBoundingClientRect().width);
  if (holderWidth !== 390) throw new Error(`Mobile preview width ${holderWidth}`);
  await page.getByRole('button', { name: 'Desktop', exact: true }).click();
  await page.getByRole('button', { name: 'Post inquiry', exact: true }).click();
  await page.frameLocator('iframe').getByRole('link', { name: /Book a free trial/, exact: false }).first().waitFor();
  if (!fs.existsSync(path.join(root, 'vortex-info-packet.pdf'))) throw new Error('Missing flyer');
  fs.writeFileSync(path.join(root, 'verification.json'), JSON.stringify({ checkedAt: new Date().toISOString(), cases: results, previewControls: 'Passed', flyerFileExists: true }, null, 2));
  await browser.close();
  console.log(JSON.stringify({ checked: results.map(({ version, width, height, overflow }) => ({ version, width, height, overflow })), images: 'All loaded', schedules: '5 rows each', discounts: '7 tiers each', previewControls: 'Passed', flyerFileExists: true }, null, 2));
})().catch(error => { console.error(error); process.exit(1); });
