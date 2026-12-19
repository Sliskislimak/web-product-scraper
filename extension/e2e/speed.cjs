// End-to-end (1.10.0): auto speed. A Full run on the local photo shop, whose item pages hold no product, fails
// every page: the run slows down at each failure and the speed it ended at is remembered for the website; the
// next run there starts from it (step 2 says so and estimates with it).
const { serve, launch, openPanel, show, suite, expectEqual, until } = require('./lib.cjs');

async function main() {
  const s = suite('speed');
  console.log('auto speed');
  const server = await serve();
  const env = await launch('speed');
  let panel;
  try {
    ({ panel } = await openPanel(env, `${server.base}/extension-harness/photo-shop/shop.html`));
    await s.check('auto speed starts fast, slows down at each failure and remembers the speed for this website', async () => {
      await show(panel, 'scrape');
      const before = await panel.evaluate(() => [document.getElementById('auto-speed').checked, document.getElementById('concurrency').hidden, document.getElementById('speed-summary').textContent]);
      expectEqual(before.slice(0, 2), [true, true], 'Auto speed on, At a time hidden');
      if (!/starts at 5 product pages at a time, 1 s between page loads/.test(before[2])) throw new Error(`summary: ${before[2]}`);
      await panel.click('#start');
      const st = await until(async () => { const x = await env.sw.evaluate(async () => (await chrome.storage.local.get('state')).state); return x && !x.running && x.failed.length >= 3 ? x : null; }, { timeoutMs: 60000, what: 'the run' });
      // three failures: 5 → 4 → 3 → 2 at a time, 1 → 2 → 4 → 8 s pause
      const saved = await env.sw.evaluate(async () => (await chrome.storage.local.get('speeds')).speeds);
      const host = new URL(server.base).hostname;
      expectEqual(saved?.[host], { concurrency: 2, delayMs: 8000 }, 'remembered speed');
      if (!/auto speed: 2 at a time, 8 s pause/.test(st.message)) throw new Error(`message: ${st.message}`);
      return st.message.split(' · ').find((p) => p.startsWith('auto speed'));
    });

    await s.check('the next run on the website starts at the remembered speed; unticking Auto uses your own', async () => {
      await panel.evaluate(() => { const d = document.getElementById('modal'); if (d.open) d.close(); });
      await show(panel, 'scrape');
      const summary = await until(() => panel.evaluate(() => { const t = document.getElementById('speed-summary').textContent; return /starts at 2 product pages at a time, 8 s between page loads \(what worked on your last run here\)/.test(t) ? t : null; }), { what: 'the remembered speed in step 2' });
      await panel.click('#more-options > summary');
      await panel.click('#auto-speed');
      const manual = await panel.evaluate(() => [document.getElementById('concurrency').hidden, document.getElementById('delay').hidden, document.getElementById('speed-summary').textContent]);
      expectEqual(manual, [false, false, 'Your own speed: product pages at a time and the pause between page loads below.'], 'manual speed');
      return summary;
    });
    // a failed address or error can come from the page being read: the panel must show it as text, never as HTML
    await s.check('the failed list in the progress panel shows markup as text', async () => {
      await panel.evaluate(() => {
        const send = chrome.runtime.sendMessage.bind(chrome.runtime);
        chrome.runtime.sendMessage = async (msg, ...rest) => {
          const res = await send(msg, ...rest);
          if (msg && msg.type === 'crawl-status' && res && Array.isArray(res.failed)) res.failed = res.failed.map((f) => ({ ...f, error: '<img id="e2e-injected" src="x">bad' }));
          return res;
        };
      });
      await show(panel, 'scrape');
      await panel.click('#start');
      const shown = await until(() => panel.evaluate(() => { const b = document.getElementById('progress-failed'); return b.textContent.includes('<img id="e2e-injected"') ? { html: b.innerHTML, injected: !!document.getElementById('e2e-injected'), others: [...b.children].filter((c) => c.tagName !== 'BR').length } : null; }), { timeoutMs: 60000, what: 'the failed list' });
      expectEqual([shown.injected, shown.others], [false, 0], 'markup shown as text, no elements made from it');
      return 'the error text stayed text (no element was created)';
    });
  } finally {
    await panel?.close().catch(() => undefined);
    await env.close();
    await server.close();
  }
  return s.save();
}

if (require.main === module) main().then((ok) => process.exit(ok ? 0 : 1), (err) => { console.error(err); process.exit(1); });
module.exports = main;
