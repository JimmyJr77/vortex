import { expect, test } from '@playwright/test'

const guides = [
  { slug: 'athletic-development-young-athletes', href: '/fit-and-flip#training-fit', section: '#training-fit' },
  { slug: 'youth-sports-bowie', href: '/gymnastics#first-visit', section: '#first-visit' },
  { slug: 'preschool-gymnastics-what-toddlers-learn', href: '/gymnastics#first-visit', section: '#first-visit' },
  { slug: 'gymnastics-vs-tumbling', href: '/gymnastics#open-free-trial', section: null },
  { slug: 'returning-to-gymnastics-as-an-adult', href: '/drop-in?program=Adult%20Fitness%20%26%20Acrobatics', section: null },
]

for (const guide of guides) {
  test(`${guide.slug} leads mobile readers into a Vortex first visit`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/blog/${guide.slug}`)
    const article = page.getByRole('article')
    const primary = article.locator('header [data-analytics-cta="guide_start_training"]')
    await expect(primary).toHaveAttribute('href', guide.href)
    await expect(primary).toHaveAttribute('data-analytics-section', /.+_guide$/)
    await expect(article.locator('header')).toContainText('Vortex')
    const competitorLinks = await article.locator('a[href]').evaluateAll(links => links
      .map(link => (link as HTMLAnchorElement).href)
      .filter(href => /(?:redlineathletics|goatlabperformance|trainforgreatnessmd|docksidersgymnastics|mga-gymnastics|eagcgym|thrivegym|dynamitegc|skyzone|marlborocheer|platinumforceathletics|powerathleticsmd)\./.test(href)))
    expect(competitorLinks).toEqual([])
    await primary.click()
    await expect(page).toHaveURL(guide.href)
    if (guide.section) {
      await expect(page.locator(guide.section).getByRole('heading', { level: 2 })).toBeInViewport()
    } else if (guide.slug === 'gymnastics-vs-tumbling') {
      await expect(page.getByRole('dialog', { name: 'How old is your athlete?' })).toBeVisible()
    } else {
      await expect(page.getByRole('heading', { name: 'Adult gymnastics drop-ins.' })).toBeVisible()
    }
  })
}
