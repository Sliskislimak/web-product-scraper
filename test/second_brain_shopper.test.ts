import { describe, expect, it } from 'vitest';
import { extractAllegroCartFromHtml, isAllegroCartUrl, normalizeAllegroOfferUrl } from '../extension/src/allegro_cart.js';
import { extractProductSpecs } from '../extension/src/specs_extractor.js';

describe('Second Brain Shopper — specs_extractor', () => {
  it('extracts JSON-LD, Allegro dl/table parameters, price, free return, and description', async () => {
    const html = `
      <!doctype html>
      <html lang="pl">
      <head>
        <title>Spodnie dresowe Adidas M czarne - Allegro.pl</title>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Spodnie dresowe Adidas M Essentials",
            "brand": { "@type": "Brand", "name": "Adidas" },
            "sku": "ADI-123",
            "offers": {
              "@type": "Offer",
              "price": "179.99",
              "priceCurrency": "PLN",
              "seller": { "@type": "Organization", "name": "SportSklepPL" }
            }
          }
        </script>
      </head>
      <body>
        <h1>Spodnie dresowe Adidas M Essentials</h1>
        <div data-box-name="Parametry">
          <dl>
            <dt>Stan</dt><dd>Nowy</dd>
            <dt>Szerokość w pasie</dt><dd>42 cm</dd>
            <dt>Długość całkowita</dt><dd>102 cm</dd>
            <dt>Skład materiałowy</dt><dd>85% bawełna, 15% poliester</dd>
          </dl>
        </div>
        <div>Allegro Smart! Darmowy zwrot</div>
        <div data-box-name="Description">
          Wygodne spodnie dresowe regular fit z grubszej bawełny. Idealne na co dzień.
        </div>
      </body>
      </html>
    `;

    const res = await extractProductSpecs('https://allegro.pl/oferta/spodnie-adidas-123', html, {
      selectedVariant: 'M / Czarny',
    });

    expect(res.is_blocked_captcha).toBe(false);
    expect(res.title).toBe('Spodnie dresowe Adidas M Essentials');
    expect(res.price_pln).toBe(179.99);
    expect(res.currency).toBe('PLN');
    expect(res.seller).toBe('SportSklepPL');
    expect(res.free_return).toBe(true);
    expect(res.selected_variant).toBe('M / Czarny');
    expect(res.attributes['Marka']).toBe('Adidas');
    expect(res.attributes['Szerokość w pasie']).toBe('42 cm');
    expect(res.attributes['Długość całkowita']).toBe('102 cm');
    expect(res.attributes['Skład materiałowy']).toBe('85% bawełna, 15% poliester');
    expect(res.raw_description).toContain('grubszej bawełny');
  });

  it('detects DataDome / CAPTCHA challenge and empty allegro.pl title block', async () => {
    const captchaHtml = `
      <html>
        <head><title>allegro.pl</title></head>
        <body>
          <iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=abc"></iframe>
        </body>
      </html>
    `;
    const blocked1 = await extractProductSpecs('https://allegro.pl/oferta/test-1', captchaHtml);
    expect(blocked1.is_blocked_captcha).toBe(true);
    expect(blocked1.block_reason).toBeTruthy();

    const emptyShell = `<html><head><title>allegro.pl</title></head><body></body></html>`;
    const blocked2 = await extractProductSpecs('https://allegro.pl/oferta/test-2', emptyShell);
    expect(blocked2.is_blocked_captcha).toBe(true);
  });
});

describe('Second Brain Shopper — allegro_cart', () => {
  it('recognizes cart URLs and strips tracking query params', () => {
    expect(isAllegroCartUrl('https://allegro.pl/koszyk')).toBe(true);
    expect(isAllegroCartUrl('https://allegro.pl/oferta/abc-123')).toBe(false);
    expect(normalizeAllegroOfferUrl('/oferta/dresy-123?utm_source=x&bi_s=y')).toBe(
      'https://allegro.pl/oferta/dresy-123',
    );
  });

  it('extracts ONLY checked cart items when checkboxes are selected, ignoring recommendations', () => {
    const cartHtml = `
      <html>
      <body>
        <section data-box-name="seller-group">
          <div data-testid="seller-name">od SportMax</div>
          <div data-testid="offer-row">
            <input type="checkbox" data-sb-checked="1" />
            <a href="/oferta/dresy-adidas-m-111?bi_m=cart">Spodnie dresowe Adidas M czarne</a>
            <span data-testid="variant-label">Rozmiar: M</span>
            <span data-testid="price">189,50 zł</span>
          </div>
          <div data-testid="offer-row">
            <input type="checkbox" data-sb-checked="0" />
            <a href="/oferta/dresy-nike-l-222">Spodnie Nike L szare</a>
            <span data-testid="price">210,00 zł</span>
          </div>
        </section>
        <div data-box-name="recommended-carousel">
          <a href="/oferta/polecana-oferta-999">Polecany produkt</a>
        </div>
      </body>
      </html>
    `;

    const checkedOnly = extractAllegroCartFromHtml(cartHtml, 'https://allegro.pl/koszyk');
    expect(checkedOnly).toHaveLength(1);
    expect(checkedOnly[0]).toMatchObject({
      url: 'https://allegro.pl/oferta/dresy-adidas-m-111',
      title: 'Spodnie dresowe Adidas M czarne',
      price_pln: 189.5,
      selected_variant: 'Rozmiar: M',
      seller: 'SportMax',
      checked: true,
    });
  });

  it('falls back to all cart items when no checkboxes are checked', () => {
    const cartHtml = `
      <html><body>
        <article>
          <input type="checkbox" data-sb-checked="0" />
          <a href="https://allegro.pl/oferta/spodnie-1">Spodnie nr 1</a>
          <span>120,00 zł</span>
        </article>
        <article>
          <input type="checkbox" data-sb-checked="0" />
          <a href="https://allegro.pl/oferta/spodnie-2">Spodnie nr 2</a>
          <span>145,00 zł</span>
        </article>
      </body></html>
    `;
    const all = extractAllegroCartFromHtml(cartHtml, 'https://allegro.pl/koszyk');
    expect(all).toHaveLength(2);
    expect(all.map((i) => i.url)).toEqual([
      'https://allegro.pl/oferta/spodnie-1',
      'https://allegro.pl/oferta/spodnie-2',
    ]);
  });
});
