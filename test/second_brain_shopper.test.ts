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

  it('extracts and normalizes gallery image_urls (/s128 -> /s1024), skips icons/cross-sell, and maps itemCondition', async () => {
    const html = `
      <!doctype html>
      <html>
      <head>
        <title>Dresy vintage - Allegro.pl</title>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Dresy Adidas Vintage",
            "image": [
              "https://a.allegroimg.com/s128/11a1b2/img1.jpg",
              "https://a.allegroimg.com/s512/11a1b2/img2.jpg"
            ],
            "offers": {
              "@type": "Offer",
              "price": "149.00",
              "priceCurrency": "PLN",
              "itemCondition": "https://schema.org/UsedCondition"
            }
          }
        </script>
      </head>
      <body>
        <div data-box-name="gallery">
          <img src="https://a.allegroimg.com/s256/11a1b2/img1.jpg" />
          <img src="https://a.allegroimg.com/s128/11a1b2/img3.jpg" />
          <img src="https://a.allegroimg.com/s128/smart-logo.png" />
        </div>
        <div data-box-name="cart.cross-sell">
          <img src="https://a.allegroimg.com/s1024/11a1b2/crosssell.jpg" />
        </div>
      </body>
      </html>
    `;
    const res = await extractProductSpecs('https://allegro.pl/oferta/dresy-vintage-123', html);
    expect(res.attributes['Stan']).toBe('Używany');
    expect(res.image_urls).toEqual([
      'https://a.allegroimg.com/s1024/11a1b2/img1.jpg',
      'https://a.allegroimg.com/s1024/11a1b2/img2.jpg',
      'https://a.allegroimg.com/s1024/11a1b2/img3.jpg',
    ]);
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
    expect(checkedOnly.usingCheckedOnly).toBe(true);
    expect(checkedOnly.checkedCount).toBe(1);
    expect(checkedOnly.totalInCart).toBe(2);
    expect(checkedOnly.items).toHaveLength(1);
    expect(checkedOnly.items[0]).toMatchObject({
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
    expect(all.usingCheckedOnly).toBe(false);
    expect(all.checkedCount).toBe(0);
    expect(all.totalInCart).toBe(2);
    expect(all.items).toHaveLength(2);
    expect(all.items.map((i) => i.url)).toEqual([
      'https://allegro.pl/oferta/spodnie-1',
      'https://allegro.pl/oferta/spodnie-2',
    ]);
  });

  it('matches live Allegro cart DOM (allegro.cart.view + offer-title-* + 6-level div wrapper) and ignores cross-sell', () => {
    const liveCartHtml = `
      <html><body>
        <div data-box-name="allegro.cart.view">
          <div>
            <div><a href="/uzytkownik/SklepSportowy">SklepSportowy</a></div>
            <div>
              <div><input type="checkbox" data-sb-checked="1" /></div>
              <div><div><div><div><div><div>
                <a href="https://allegro.pl/oferta/spodnie-dresowe-11980569883"></a>
                <a id="offer-title-11980569883" href="https://allegro.pl/oferta/spodnie-dresowe-11980569883?bi_s=cart">Spodnie dresowe Adidas M czarne</a>
                <span>Rozmiar: M</span>
                <span>179,90 zł</span>
                <span>89,95 zł/szt.</span>
              </div></div></div></div></div></div>
            </div>
            <div>
              <div><input type="checkbox" data-sb-checked="0" /></div>
              <div><div><div><div><div><div>
                <a href="https://allegro.pl/oferta/inne-spodnie-99999999999"></a>
                <a id="offer-title-99999999999" href="https://allegro.pl/oferta/inne-spodnie-99999999999">Inne spodnie niezaznaczone</a>
                <span>219,00 zł</span>
              </div></div></div></div></div></div>
            </div>
          </div>
        </div>
        <div data-box-name="cart.cross-sell.offers">
          <a id="offer-title-77777777777" href="https://allegro.pl/oferta/przyneta-77777777777">Przynęta cross-sell</a>
        </div>
      </body></html>
    `;
    const res = extractAllegroCartFromHtml(liveCartHtml, 'https://allegro.pl/koszyk');
    expect(res.usingCheckedOnly).toBe(true);
    expect(res.checkedCount).toBe(1);
    expect(res.totalInCart).toBe(2);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      url: 'https://allegro.pl/oferta/spodnie-dresowe-11980569883',
      title: 'Spodnie dresowe Adidas M czarne',
      price_pln: 179.9,
      selected_variant: 'M',
      seller: 'SklepSportowy',
      checked: true,
    });
  });
});
