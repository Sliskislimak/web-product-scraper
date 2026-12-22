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

export interface CartExtractionResult {
  items: CartOfferSeed[];
  totalInCart: number;
  checkedCount: number;
  usingCheckedOnly: boolean;
}

const EXCLUDED_CART_CONTAINERS = [
  '[data-box-name*="cross-sell" i]',
  '[data-box-name*="carousel" i]',
  '[data-box-name="allegro.cart.preview"]',
  '[data-box-name*="excluded-products" i]',
  '[data-box-name*="modal" i]',
  '[data-box-name*="recommend" i]',
].join(', ');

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

export function extractAllegroOfferId(urlOrId: string, attrId?: string): string {
  if (attrId && /^offer-title-(\d+)/.test(attrId)) {
    return attrId.replace(/^offer-title-/, '');
  }
  const m = urlOrId.match(/-(\d{6,})(?:[/?#]|$)/);
  if (m && m[1]) return m[1];
  return urlOrId;
}

function countUniqueOffersInContainer($: cheerio.CheerioAPI, $container: cheerio.Cheerio<any>, useTitleId: boolean): number {
  const ids = new Set<string>();
  const selector = useTitleId ? 'a[id^="offer-title-"][href*="/oferta/"]' : 'a[href*="/oferta/"]';
  $container.find(selector).each((_, el) => {
    const $el = $(el);
    if ($el.closest(EXCLUDED_CART_CONTAINERS).length > 0) return;
    if (!useTitleId && !cleanText($el.text())) return;
    const norm = normalizeAllegroOfferUrl($el.attr('href') || '');
    if (!norm) return;
    ids.add(extractAllegroOfferId(norm, $el.attr('id')));
  });
  return ids.size;
}

function findSingleOfferRowContainer(
  $: cheerio.CheerioAPI,
  $link: cheerio.Cheerio<any>,
  rootEl: any,
  useTitleId: boolean,
): cheerio.Cheerio<any> {
  let curr = $link.parent();
  for (let depth = 1; depth <= 12 && curr.length; depth++) {
    const node = curr.get(0);
    if (!node || node === rootEl || node.tagName === 'body' || node.tagName === 'html') break;
    const hasCheckbox = curr.find('input[type="checkbox"], [role="checkbox"]').length > 0;
    if (hasCheckbox) {
      const uniqueOffers = countUniqueOffersInContainer($, curr, useTitleId);
      if (uniqueOffers === 1) {
        return curr;
      }
      if (uniqueOffers > 1) {
        break;
      }
    }
    curr = curr.parent();
  }
  const fallback = $link.closest('[data-role="offer"], article, li, [data-sb-cart-row]');
  return fallback.length ? fallback.first() : $link.parent().parent();
}

function extractOfferPrice($: cheerio.CheerioAPI, $scope: cheerio.Cheerio<any>): number | null {
  const clone = $scope.clone();
  clone.find('del, s, [style*="line-through" i]').remove();
  const preferredText =
    clone.find('[data-testid*="price" i], [itemprop="price"], [aria-label*="cena" i]').first().text() || '';
  if (preferredText && !/z[łl]\s*\/\s*(?:szt|kg|l|m|ml|g)/i.test(preferredText)) {
    const p = parsePlnPrice(preferredText);
    if (p !== null) return p;
  }
  const text = cleanText(clone.text());
  const matches = [...text.matchAll(/(\d+(?:[\s\u00a0\u202f]\d{3})*[,.]\d{2})\s*z[łl](?!\s*\/\s*(?:szt|kg|l|m|ml|g))/gi)];
  for (const m of matches) {
    const p = parsePlnPrice(m[1]);
    if (p !== null) return p;
  }
  return null;
}

/**
 * Reads cart offers from Allegro `/koszyk` HTML (0 HTTP requests).
 * Supports live Allegro DOM (`[data-box-name="allegro.cart.view"]` + `a[id^="offer-title-"]` with checkbox 6+ levels up).
 */
export function extractAllegroCartFromHtml(html: string, baseUrl = 'https://allegro.pl/koszyk'): CartExtractionResult {
  const $ = cheerio.load(html);
  const $root = $('[data-box-name="allegro.cart.view"]').first().length
    ? $('[data-box-name="allegro.cart.view"]').first()
    : $('main').first().length
      ? $('main').first()
      : $('body').first();
  const rootEl = $root.get(0);

  const primaryLinks = $root.find('a[id^="offer-title-"][href*="/oferta/"]').filter((_, el) => {
    return $(el).closest(EXCLUDED_CART_CONTAINERS).length === 0;
  });

  const useTitleId = primaryLinks.length > 0;
  const offerLinks = useTitleId
    ? primaryLinks
    : $root.find('a[href*="/oferta/"]').filter((_, el) => {
        const $el = $(el);
        return $el.closest(EXCLUDED_CART_CONTAINERS).length === 0 && cleanText($el.text()).length >= 3;
      });

  const seenOfferKeys = new Set<string>();
  const candidates: CartOfferSeed[] = [];

  offerLinks.each((_, linkEl) => {
    const $link = $(linkEl);
    const normUrl = normalizeAllegroOfferUrl($link.attr('href') || '', baseUrl);
    if (!normUrl) return;
    const offerKey = extractAllegroOfferId(normUrl, $link.attr('id'));
    if (seenOfferKeys.has(offerKey)) return;

    const $scope = findSingleOfferRowContainer($, $link, rootEl, useTitleId);
    if (!$scope.length || $scope.closest(EXCLUDED_CART_CONTAINERS).length > 0) return;

    const title =
      cleanText($link.text()) ||
      cleanText($scope.find('h2, h3, [data-testid*="title" i]').first().text()) ||
      normUrl;
    if (title.length < 3) return;

    const $cb = $scope.find('input[type="checkbox"], [role="checkbox"]').first();
    let checked = false;
    if ($cb.length) {
      const sbAttr = $cb.attr('data-sb-checked');
      if (sbAttr !== undefined) checked = sbAttr === '1';
      else checked = $cb.is('[checked]') || $cb.attr('aria-checked') === 'true';
    }

    const price_pln = extractOfferPrice($, $scope);

    let selected_variant: string | null = null;
    const variantNodes = $scope.find('[data-testid*="variant" i], [class*="variant" i], [class*="parameter" i], select option[selected]');
    if (variantNodes.length) {
      const vtxt = cleanText(variantNodes.map((__, n) => $(n).text()).get().join(' / '));
      if (vtxt && vtxt.length <= 80) selected_variant = vtxt;
    }
    if (!selected_variant) {
      const textWithBreaks = $scope.find('span, div, p, li').map((__, n) => cleanText($(n).clone().children().remove().end().text())).get().filter(Boolean).join('\n');
      const mVar = (textWithBreaks || cleanText($scope.text())).match(/(?:Rozmiar|Kolor|Wariant)\s*:\s*([^|•\n]{1,40})/i);
      if (mVar && mVar[1]) {
        selected_variant = cleanText(mVar[1].replace(/\s+\d+(?:[,.]\d{2})?\s*z[łl].*$/i, ''));
      }
    }

    // Seller: check 1-3 levels above $scope (seller group container)
    let seller: string | null = null;
    let sellerScope = $scope.parent();
    for (let d = 0; d < 3 && sellerScope.length; d++) {
      const sRaw =
        sellerScope.find('[data-testid*="seller-name" i], [data-box-name*="seller" i] a, a[href*="/uzytkownik/"]').first().text() ||
        '';
      const cleaned = cleanText(sRaw).replace(/^od\s+/i, '');
      if (cleaned && cleaned.length <= 60) {
        seller = cleaned;
        break;
      }
      sellerScope = sellerScope.parent();
    }

    seenOfferKeys.add(offerKey);
    candidates.push({
      url: normUrl,
      title,
      price_pln,
      selected_variant,
      seller,
      checked,
    });
  });

  const checkedItems = candidates.filter((c) => c.checked);
  const checkedCount = checkedItems.length;
  const usingCheckedOnly = checkedCount > 0;

  return {
    items: usingCheckedOnly ? checkedItems : candidates,
    totalInCart: candidates.length,
    checkedCount,
    usingCheckedOnly,
  };
}

/**
 * Browser helper: stamps live `input.checked` states into `data-sb-checked` so `cheerio` sees exact live selections.
 */
export function extractAllegroCartFromDocument(doc: Document, url: string): CartExtractionResult {
  const inputs = [...doc.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
  for (const inp of inputs) {
    inp.setAttribute('data-sb-checked', inp.checked ? '1' : '0');
  }
  return extractAllegroCartFromHtml(doc.documentElement.outerHTML, url);
}
