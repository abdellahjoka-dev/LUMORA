const { chromium } = require('playwright');
const fs = require('node:fs');

const SITE = process.env.SITE_URL || 'https://lumora-77l.pages.dev';
const API = process.env.API_URL || 'https://lumora-q55u.onrender.com';
const VISITORS = Math.max(1, Math.min(5, Number(process.env.TEST_VISITORS || 3)));
const report = {
  test: 'LUMORA browser journey (automated test visitors)',
  generatedAt: new Date().toISOString(),
  site: SITE,
  visitorsRequested: VISITORS,
  visitors: [],
  adPolicy: 'No Smartlink URL is opened and no ad click is generated. Ad placements are read and interactions that could open ads are skipped.',
};

(async () => {
  const adResponse = await fetch(API + '/api/ad-settings');
  const adConfig = adResponse.ok ? await adResponse.json() : null;
  report.adSettings = {
    httpStatus: adResponse.status,
    configured: !!(adConfig && adConfig.url),
    https: !!(adConfig && typeof adConfig.url === 'string' && adConfig.url.startsWith('https://')),
    activePlacements: adConfig ? ['detail','cardWatch','modalWatch'].filter(k => !!adConfig[k]) : [],
  };

  const browser = await chromium.launch({ headless: true });
  try {
    const results = await Promise.all(Array.from({length: VISITORS}, async (_, index) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const item = { visitor: index + 1, homepage: null, catalogue: null, posterLoaded: false, detailOpened: false, watchPath: 'not attempted', iframeLoaded: false, pageErrors: [], httpErrors: [] };
      page.on('pageerror', e => item.pageErrors.push(String(e.message).slice(0,240)));
      page.on('response', r => { if (r.status() >= 500 && new URL(r.url()).origin === new URL(SITE).origin) item.httpErrors.push({status:r.status(),url:r.url()}); });
      try {
        const response = await page.goto(SITE + '/?lumora_browser_test=1&visitor=' + (index+1), { waitUntil: 'domcontentloaded', timeout: 45000 });
        item.homepage = response ? response.status() : null;
        await page.locator('#movies .movie').first().waitFor({ state: 'visible', timeout: 30000 });
        item.catalogue = await page.locator('#movies .movie').count();
        item.posterLoaded = await page.locator('#movies .movie img').first().evaluate(img => img.complete && img.naturalWidth > 0).catch(() => false);

        // Only exercise the detail/watch journey when it cannot open a Smartlink popup.
        const detailSafe = !report.adSettings.activePlacements.includes('detail') && !report.adSettings.activePlacements.includes('cardWatch');
        if (detailSafe) {
          await page.locator('#movies .movie [data-detail-watch]').first().click();
          await page.locator('#detail.open').waitFor({ state: 'visible', timeout: 10000 });
          item.detailOpened = true;
          if (!report.adSettings.activePlacements.includes('modalWatch')) {
            await page.locator('#detailWatch').click();
            await page.locator('#player.open iframe').waitFor({ state: 'attached', timeout: 15000 });
            item.watchPath = 'watch button clicked; iframe attached';
            item.iframeLoaded = await page.locator('#player iframe').evaluate(iframe => !!iframe.contentWindow).catch(() => false);
          } else item.watchPath = 'skipped: modal ad placement enabled';
        } else item.watchPath = 'skipped: card/detail ad placement enabled';
      } catch (e) {
        item.failure = String(e.message).slice(0,500);
      } finally {
        await context.close();
      }
      return item;
    }));
    report.visitors = results;
    report.summary = {
      homepagePass: results.filter(x => x.homepage === 200).length,
      cataloguePass: results.filter(x => (x.catalogue || 0) > 0).length,
      posterPass: results.filter(x => x.posterLoaded).length,
      detailPass: results.filter(x => x.detailOpened).length,
      iframeAttached: results.filter(x => x.iframeLoaded).length,
      failures: results.filter(x => x.failure || x.pageErrors.length || x.httpErrors.length).length,
    };
    fs.writeFileSync('lumora-browser-report.json', JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (report.summary.homepagePass !== VISITORS || report.summary.cataloguePass !== VISITORS) process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
