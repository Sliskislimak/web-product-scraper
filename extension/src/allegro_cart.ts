// Allegro Cart DOM reader (0 HTTP requests) + DataDome/CAPTCHA detector (inspired by Veatec22/alledrogo).
import * as cheerio from 'cheerio';
import { parsePlnPrice } from './specs_extractor.js';

export interface CartOfferSeed {
  url: string;
  title: string;
  price_pln: number | null;
  selected_variant: string | null;
  seller: string | null;
  checked: boolean;
}

function cleanText(raw: unknown): string {
  return String(raw ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isAllegroUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'allegro.pl' || host.endsWith('.allegro.pl') || host === 'allegrolokalnie.pl' || host.endsWith('.allegrolokalnie.pl');
  } catch {
    return false;
  }
}

export function isAllegroCartUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return isAllegroUrl(url) && /\/koszyk(?:\/|$|\?)/i.test(u.pathname);
  } catch {
    return /allegro\.pl\/koszyk/i.test(url);
  }
}

export function normalizeAllegroOfferUrl(href: string, baseUrl = 'https://allegro.pl/koszyk'): string | null {
  try {
    const abs = new URL(href, baseUrl);
    if (!/\/oferta\//i.test(abs.pathname)) return null;
    abs.hash = '';
    for (const param of [...abs.searchParams.keys()]) {
      if (/^(utm_|bi_s|bi_m|bi_c|bi_t|fromVariant|reco_id|context|snapshot)/i.test(param)) {
        abs.searchParams.delete(param);
      }
    }
    return abs.toString();
  } catch {
    return null;
  }
}

/**
 * Reads cart offers from Allegro `/koszyk` HTML (0 HTTP requests).
 * If checkboxes exist on cart rows and at least one is checked, returns ONLY checked items;
 * otherwise falls back to all visible cart items.
 */
export function extractAllegroCartFromHtml(html: string, baseUrl = 'https://allegro.pl/koszyk'): CartOfferSeed[] {
  const $ = cheerio.load(html);
  const seenUrls = new Set<string>();
  const candidates: CartOfferSeed[] = [];

  // Exclude recommendation/upsell carousels outside the main cart
  const isRecommendation = (el: cheerio.Cheerio<any>): boolean =>
    el.closest('[data-box-name*="recommend" i], [data-box-name*="carousel" i], [class*="recommend" i], [class*="carousel" i]').length > 0;

  const offerLinks = $('a[href*="/oferta/"]');
  offerLinks.each((_, linkEl) => {
    const $link = $(linkEl);
    if (isRecommendation($link)) return;
    const normUrl = normalizeAllegroOfferUrl($link.attr('href') || '', baseUrl);
    if (!normUrl || seenUrls.has(normUrl)) return;

    // Locate closest offer row/container
    const $row = $link.closest('[data-testid*="offer" i], [data-box-name*="offer" i], [data-role="offer"], article, li, [data-sb-cart-row]');
    const $scope = $row.length ? $row.first() : $link.parent().parent();
    if (!$scope.length || isRecommendation($scope)) return;

    // Title: prefer link text or heading inside row
    const title =
      cleanText($link.text()) ||
      cleanText($scope.find('h2, h3, [data-testid*="title" i]').first().text()) ||
      normUrl;
    if (title.length < 3) return;

    // Checkbox state (supports DOM-stamped data-sb-checked, checked attribute, and aria-checked)
    const $cb = $scope.find('input[type="checkbox"], [role="checkbox"]').first();
    let checked = false;
    if ($cb.length) {
      const sbAttr = $cb.attr('data-sb-checked');
      if (sbAttr !== undefined) checked = sbAttr === '1';
      else checked = $cb.is('[checked]') || $cb.attr('aria-checked') === 'true';
    }

    // Price inside the offer row
    const priceRaw =
      $scope.find('[data-testid*="price" i], [itemprop="price"], [aria-label*="cena" i]').first().text() ||
      $scope.text().match(/\d[\d\s\u00a0]*[,.]\d{2}\s*z[łl]/i)?.[0] ||
      '';
    const price_pln = parsePlnPrice(priceRaw);

    // Selected variant (size/color)
    let selected_variant: string | null = null;
    const variantNodes = $scope.find('[data-testid*="variant" i], [class*="variant" i], [class*="parameter" i], select option[selected]');
    if (variantNodes.length) {
      const vtxt = cleanText(variantNodes.map((__, n) => $(n).text()).get().join(' / '));
      if (vtxt && vtxt.length <= 80) selected_variant = vtxt;
    }
    if (!selected_variant) {
      const mVar = cleanText($scope.text()).match(/(?:Rozmiar|Kolor|Wariant)\s*:\s*([^|•\n]{1,40})/i);
      if (mVar) selected_variant = cleanText(mVar[1]);
    }

    // Seller from enclosing seller group
    const $sellerGroup = $scope.closest('[data-box-name*="seller" i], [data-testid*="seller-group" i], section');
    const sellerRaw =
      $sellerGroup.find('[data-testid*="seller-name" i], [data-box-name*="seller" i] a, [class*="seller" i] a').first().text() ||
      '';
    const seller = cleanText(sellerRaw).replace(/^od\s+/i, '') || null;

    seenUrls.add(normUrl);
    candidates.push({
      url: normUrl,
      title,
      price_pln,
      selected_variant,
      seller,
      checked,
    });
  });

  const anyChecked = candidates.some((c) => c.checked);
  return anyChecked ? candidates.filter((c) => c.checked) : candidates;
}

/**
 * Browser helper: stamps live `input.checked` states into `data-sb-checked` so `cheerio` sees exact live selections.
 */
export function extractAllegroCartFromDocument(doc: Document, url: string): CartOfferSeed[] {
  const inputs = [...doc.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
  for (const inp of inputs) {
    inp.setAttribute('data-sb-checked', inp.checked ? '1' : '0');
  }
  return extractAllegroCartFromHtml(doc.documentElement.outerHTML, url);
}
