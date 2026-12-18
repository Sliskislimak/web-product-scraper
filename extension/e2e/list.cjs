// End-to-end: the scraped list across websites, Re-generate, and the question after a download.
// Two generated shops on two hosts (localhost and 127.0.0.1) stand for two websites.
const { chromium } = require('playwright');
const { launch, openPanel, serve, status, show, answerScrapeAgain, suite, expectEqual, until } = require('./lib.cjs');
const { shopServer } = require('./pages.cjs');

async function main() {
  const shops = await shopServer();
  const port = new URL(shops.base).port;
  const A = `http://localhost:${port}/shop`;
  const B = `http://127.0.0.1:${port}/list`;
  const env = await launch('list');
  const s = suite('list');
  console.log('the list across websites');
  const { shop, panel, errors } = await openPanel(env, A);

  const listCount = () => panel.evaluate(() => Number(document.getElementById('grid4').dataset.total ?? 0));
  const notice = () => panel.evaluate(() => ({ shown: !document.getElementById('list-notice').hidden, text: document.getElementById('list-notice-text').textContent }));
  const dialog = () => panel.evaluate(() => {
    const d = document.getElementById('modal');
    return { open: d.open, title: document.getElementById('modal-title').textContent, buttons: [...d.querySelectorAll('#modal-actions button')].map((b) => b.textContent) };
  });
  const press = (label) => panel.locator('#modal-actions button', { hasText: label }).click();
  const hosts = async () => {
    const st = await env.sw.evaluate(async () => (await chrome.storage.local.get('state')).state);
    return [...new Set(st.items.map((i) => new URL(i.url).hostname))].sort();
  };
  const runHere = async (expectDialog) => {
    const before = await env.sw.evaluate(async () => (await chrome.storage.local.get('state')).state?.pages ?? null);
    await panel.evaluate(() => {
      const f = document.getElementById('follow'); f.checked = false; f.dispatchEvent(new Event('change'));
      document.getElementById('delay').value = '1';
      document.getElementById('skip-existing').checked = false;
    });
    await show(panel, 'scrape');
    await panel.click('#start');
    if (expectDialog) return;
    await answerScrapeAgain(panel);
    const st = await until(async () => { const st = await env.sw.evaluate(async () => (await chrome.storage.local.get('state')).state); return st && !st.running && st.items.length ? st : null; }, { timeoutMs: 30000, what: 'the run' });
    // the panel's list catches up with the finished run on its next poll
    await until(async () => (await listCount()) === st.items.length, { what: 'the list to show the run' }).catch(() => undefined);
    void before;
  };

  try {
    await s.check('another website: the list offers to clear it, and clearing asks first', async () => {
      await runHere(false);
      expectEqual(await listCount(), 5, 'rows scraped on the first website');
      expectEqual((await notice()).shown, false, 'no notice on the same website');
      await shop.goto(B);
      await until(async () => (await notice()).shown, { what: 'the notice on the second website' });
      const n = await notice();
      if (!/5 products from localhost/.test(n.text) || !/now on 127\.0\.0\.1/.test(n.text)) throw new Error(`notice: ${n.text}`);
      await panel.click('#list-notice-clear');
      const d = await dialog();
      expectEqual({ open: d.open, title: d.title }, { open: true, title: 'Clear the scraped list?' }, 'confirmation');
      await press('Cancel');
      expectEqual(await listCount(), 5, 'rows after Cancel');
      await panel.click('#list-notice-clear');
      await press('Clear the list');
      await until(async () => (await listCount()) === 0, { what: 'an empty list' });
      expectEqual((await notice()).shown, false, 'notice after clearing');
      return n.text;
    });

    await s.check('starting on another website asks: Clear and start leaves only this website', async () => {
      await shop.goto(A);
      await until(async () => (await status(panel)).includes('products found') && (await panel.evaluate(() => document.getElementById('page').textContent)) === A, { what: 'the first website read' });
      await runHere(false);
      await shop.goto(B);
      await until(async () => (await notice()).shown, { what: 'the notice' });
      await runHere(true);
      await until(async () => (await dialog()).open, { what: 'the question before the run' });
      const d = await dialog();
      expectEqual(d.buttons, ['Cancel', 'Keep and add', 'Clear and start'], 'choices');
      await press('Clear and start');
      // the list is emptied first, then this website's run fills it
      const done = await until(async () => { const st = await env.sw.evaluate(async () => (await chrome.storage.local.get('state')).state); const h = st ? [...new Set(st.items.map((i) => new URL(i.url).hostname))] : []; return st && !st.running && h.length === 1 && h[0] === '127.0.0.1' ? h : null; }, { timeoutMs: 30000, what: 'a list with only the second website' });
      expectEqual(done, ['127.0.0.1'], 'websites in the list');
      return d.title;
    });

    await s.check('Keep and add keeps both websites in the list', async () => {
      await shop.goto(A);
      await until(async () => (await notice()).shown, { what: 'the notice back on the first website' });
      await runHere(true);
      await until(async () => (await dialog()).open, { what: 'the question' });
      await press('Keep and add');
      await until(async () => { const h = await hosts(); return h.length === 2 ? h : null; }, { timeoutMs: 30000, what: 'both websites' });
      await until(async () => { const st = await env.sw.evaluate(async () => (await chrome.storage.local.get('state')).state); return !st.running; }, { timeoutMs: 30000, what: 'the run to finish' });
      expectEqual((await notice()).shown, false, 'no notice once the user chose to keep both');
      return (await hosts()).join(' + ');
    });

    await s.check('Re-generate reads the page again and says so', async () => {
      await panel.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); // scroll away on purpose
      await panel.evaluate(() => document.getElementById('regenerate').click());
      const st = await until(async () => { const t = await panel.evaluate(() => document.getElementById('regen-note').textContent); return /Page read again at .*: 5 product/.test(t) ? t : null; }, { what: 'the Re-generate note' });
      const open = await panel.evaluate(() => !document.getElementById('view-page').hidden && window.scrollY === 0);
      expectEqual(open, true, 'This page shown, from its top, after Re-generate');
      expectEqual(errors, [], 'panel errors');
      return st;
    });
  } finally {
    await env.close();
    await shops.close();
  }

  // the download question runs in the harness (fake chrome.downloads), since a real Save As dialog cannot be answered headlessly
  const files = await serve();
  const browser = await chromium.launch();
  try {
    await s.check('after a download the panel asks: Continue or Close', async () => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.goto(`${files.base}/extension-harness/harness.html?mode=listing`);
      await page.waitForTimeout(2500);
      await page.evaluate(() => { document.getElementById('export-page').open = true; }); await page.click('#chip-xlsx');
      await until(() => page.evaluate(() => document.getElementById('modal').open), { what: 'the question after the download' });
      const d = await page.evaluate(() => ({ title: document.getElementById('modal-title').textContent, text: document.getElementById('modal-text').textContent, buttons: [...document.querySelectorAll('#modal-actions button')].map((b) => b.textContent) }));
      // a fresh profile's first download also carries the one-time rating request (1.6.1)
      expectEqual(d.buttons, ['Rate it ★', 'Close', 'Continue'], 'choices');
      if (!/saved as XLSX/.test(d.text) || !/download more data or another format/.test(d.text)) throw new Error(`text: ${d.text}`);
      await page.locator('#modal-actions button', { hasText: 'Continue' }).click();
      // the harness list is empty, so Continue goes back to the format buttons on This page (with a list it opens My list)
      const after = await until(() => page.evaluate(() => { const a = { open: document.getElementById('modal').open, status: document.getElementById('status').textContent, step1: !document.getElementById('view-page').hidden }; return !a.open && /another format/.test(a.status) ? a : null; }), { what: 'the panel after Continue' });
      expectEqual(after.step1, true, 'This page (with the format buttons) is shown');
      await page.evaluate(() => { document.getElementById('export-page').open = true; }); await page.click('#chip-csv');
      await until(() => page.evaluate(() => document.getElementById('modal').open), { what: 'the question after the second download' });
      await page.locator('#modal-actions button', { hasText: 'Close' }).click();
      expectEqual(await page.evaluate(() => document.getElementById('modal').open), false, 'closed');
      expectEqual(pageErrors, [], 'page errors');
      return `${d.title}: ${d.text}`;
    });

    // 1.2.1: "Site read wrong? Report it" drafts an email about the page shown, with what the panel said
    await s.check('the report link drafts an email about this page', async () => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.goto(`${files.base}/extension-harness/harness.html?mode=listing`);
      await until(() => page.evaluate(() => /Collection page: \d+ products/.test(document.getElementById('status')?.textContent ?? '')), { what: 'the page read' });
      const r = await page.evaluate(() => {
        const box = document.getElementById('report');
        const a = document.getElementById('report-link');
        const [to, query] = a.getAttribute('href').replace(/^mailto:/, '').split('?');
        const q = new URLSearchParams(query);
        return { visible: !box.hidden && box.getBoundingClientRect().height > 0, text: a.textContent, to, subject: q.get('subject'), body: q.get('body'), status: document.getElementById('status').textContent };
      });
      expectEqual(r.visible, true, 'link visible');
      expectEqual(r.text, 'Site read wrong? Report it', 'label');
      expectEqual(r.to, 'hello@webproductscraper.com', 'recipient');
      expectEqual(r.subject, 'Site not read well: deodap.in', 'subject');
      if (!r.body.includes('Page: https://deodap.in/collections/mangalsutra-1') || !r.body.includes(`What the panel said: ${r.status}`)) throw new Error(`body: ${r.body}`);
      expectEqual(pageErrors, [], 'page errors');
      return `${r.subject} · "${r.status}"`;
    });

    // 1.2.0: one rating request, on the first successful download only (the second before 1.6.1); "Rate it" opens the store's reviews
    await s.check('the first download asks once for a rating, never again', async () => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.goto(`${files.base}/extension-harness/harness.html?mode=listing`);
      await page.waitForTimeout(2500);
      const dialogAfter = async (chip, what) => {
        await page.evaluate(() => { document.getElementById('export-page').open = true; });
        await page.click(chip);
        await until(() => page.evaluate(() => document.getElementById('modal').open), { what });
        return page.evaluate(() => ({ text: document.getElementById('modal-text').textContent, buttons: [...document.querySelectorAll('#modal-actions button')].map((b) => b.textContent) }));
      };
      const first = await dialogAfter('#chip-json', 'the first download');
      expectEqual(first.buttons, ['Rate it ★', 'Close', 'Continue'], 'first download: the rating request');
      if (!/a rating on the Chrome Web Store helps other sellers/.test(first.text)) throw new Error(`text: ${first.text}`);
      await page.locator('#modal-actions button', { hasText: 'Rate it' }).click();
      const opened = await until(() => page.evaluate(() => /tabs\.create https:\/\/chromewebstore\.google\.com\/detail\/web-product-scraper\/kadmncbolnfbdlklpnghcgagelbljjhn\/reviews/.test(document.getElementById('harness-log').textContent)), { what: 'the reviews page opened' });
      expectEqual(opened, true, 'reviews page opened');
      expectEqual(await page.evaluate(() => document.getElementById('modal').open), false, 'dialog closed after Rate it');
      const second = await dialogAfter('#chip-csv', 'the second download');
      expectEqual(second.buttons, ['Close', 'Continue'], 'second download: not asked again');
      await page.locator('#modal-actions button', { hasText: 'Close' }).click();
      const third = await dialogAfter('#chip-xlsx', 'the third download');
      expectEqual(third.buttons, ['Close', 'Continue'], 'third download: never asked again');
      await page.locator('#modal-actions button', { hasText: 'Close' }).click();
      const stored = await page.evaluate(async () => (await chrome.storage.local.get('reviewAsk')).reviewAsk);
      expectEqual(stored, { downloads: 3, asked: true }, 'stored state');
      expectEqual(pageErrors, [], 'page errors');
      return `asked on download 1 of 3; Rate it opened the reviews page`;
    });
  } finally {
    await browser.close();
    await files.close();
  }
  return s.save();
}

if (require.main === module) main().then((ok) => process.exit(ok ? 0 : 1), (err) => { console.error(err); process.exit(1); });
module.exports = main;
