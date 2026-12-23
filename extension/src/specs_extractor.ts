// Deterministic product specs, JSON-LD, parameter tables, and CAPTCHA/DataDome extractor (0 LLM).
import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import { extractJsonLd, findJsonLdGroups, findJsonLdProducts } from '../../src/parse/structured.js';
import { extractProduct, fetchJsonFetcher } from './extract.js';
import type { SiteProfile } from '../../src/profile/profile.js';

export interface ExtractedOfferSpecs {
  url: string;
  title: string;
  price_pln: number | null;
  currency: string;
  selected_variant: string | null;
  seller: string | null;
  free_return: boolean | null;
  attributes: Record<string, string>;
  raw_description: string;
  image_urls: string[];
  is_blocked_captcha: boolean;
  block_reason: string | null;
}

function cleanText(raw: unknown): string {
  return String(raw ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parsePlnPrice(raw: unknown): number | null {
  const s = cleanText(raw);
  if (!s) return null;
  const m = s.match(/(\d+(?:[\s\u00a0\u202f]\d{3})*)(?:[,.](\d{1,2}))?/);
  if (!m || !m[1]) return null;
  const major = m[1].replace(/[\s\u00a0\u202f]/g, '');
  const frac = m[2] ? `.${m[2].padEnd(2, '0')}` : '';
  const num = Number(`${major}${frac}`);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : null;
}

export function detectBotBlock($: CheerioAPI, url: string, hasStructuredSignals: boolean): { blocked: boolean; reason: string | null } {
  const pageTitle = cleanText($('title').first().text()).toLowerCase();
  const hasCaptchaEl =
    $('iframe[src*="captcha" i], iframe[src*="datadome" i], [class*="captcha" i], [id*="captcha" i]').length > 0;
  const bodyText = cleanText($('body').text()).toLowerCase();
  const hasDataDomeText =
    /geo\.captcha-delivery\.com|datadome|potwierd[źz],\s*[żz]e\s*nie\s*jeste[śs]\s*robotem|verify you are human/i.test(
      $.html().slice(0, 12000) + ' ' + bodyText.slice(0, 2000),
    );

  if (hasCaptchaEl || hasDataDomeText) {
    return { blocked: true, reason: 'Wykryto wyzwanie antybotowe (CAPTCHA / DataDome).' };
  }

  let isAllegro = false;
  try {
    isAllegro = /(^|\.)allegro\.(pl|cz|sk)$/.test(new URL(url).hostname.toLowerCase());
  } catch {
    isAllegro = /allegro\.pl/i.test(url);
  }

  if (isAllegro && pageTitle === 'allegro.pl' && !hasStructuredSignals) {
    return { blocked: true, reason: 'Strona Allegro zwróciła pusty tytuł „allegro.pl” bez danych oferty (prawdopodobny DataDome).' };
  }
  return { blocked: false, reason: null };
}

function addAttr(attrs: Record<string, string>, rawKey: unknown, rawVal: unknown): void {
  const key = cleanText(rawKey).replace(/:$/, '');
  const val = cleanText(rawVal);
  if (!key || !val) return;
  if (key.length > 60 || val.length > 260) return;
  if (/^(skocz do|pokaż|zobacz|kup teraz|dodaj do koszyka)/i.test(key)) return;
  if (!(key in attrs)) {
    attrs[key] = val;
  }
}

function mapSchemaCondition(raw: unknown): string | null {
  const s = cleanText(raw).toLowerCase();
  if (!s) return null;
  if (s.includes('newcondition')) return 'Nowy';
  if (s.includes('usedcondition')) return 'Używany';
  if (s.includes('refurbishedcondition')) return 'Powystawowy';
  if (s.includes('damagedcondition')) return 'Uszkodzony';
  return null;
}

function normalizeImageUrlCandidate(raw: unknown, baseUrl: string): string | null {
  const s = cleanText(raw);
  if (!s || /^data:/i.test(s) || /\.svg(?:$|[?#])/i.test(s)) return null;
  if (/(?:smart|logo|icon|badge|avatar|banner|sprite|pixel|1x1|placeholder)/i.test(s)) return null;
  try {
    const abs = new URL(s, baseUrl);
    if (abs.protocol !== 'https:') return null;
    if (/allegroimg\.com$/i.test(abs.hostname)) {
      abs.pathname = abs.pathname.replace(/\/s(?:64|128|144|256|360|512|720)\//i, '/s1024/');
    }
    return abs.toString();
  } catch {
    return null;
  }
}

function extractFromJsonLd($: CheerioAPI, attrs: Record<string, string>, baseUrl: string): {
  title: string | null;
  price: number | null;
  currency: string | null;
  seller: string | null;
  description: string | null;
  images: string[];
} {
  const nodes = extractJsonLd($);
  const products = [...findJsonLdProducts(nodes), ...findJsonLdGroups(nodes)];
  let title: string | null = null;
  let price: number | null = null;
  let currency: string | null = null;
  let seller: string | null = null;
  let description: string | null = null;
  const images: string[] = [];
  const seenImg = new Set<string>();

  const pushImg = (raw: unknown): void => {
    if (typeof raw === 'string') {
      const norm = normalizeImageUrlCandidate(raw, baseUrl);
      if (norm && !seenImg.has(norm)) {
        seenImg.add(norm);
        images.push(norm);
      }
    } else if (Array.isArray(raw)) {
      for (const item of raw) pushImg(item);
    } else if (raw && typeof raw === 'object') {
      const rec = raw as Record<string, unknown>;
      pushImg(rec.url ?? rec.contentUrl);
    }
  };

  for (const p of products) {
    if (!title && typeof p.name === 'string') title = cleanText(p.name);
    if (!description && typeof p.description === 'string') description = cleanText(p.description);
    if (typeof p.sku === 'string') addAttr(attrs, 'SKU', p.sku);
    if (typeof p.mpn === 'string') addAttr(attrs, 'Kod producenta', p.mpn);
    if (typeof p.model === 'string') addAttr(attrs, 'Model', p.model);
    if (typeof p.gtin13 === 'string') addAttr(attrs, 'EAN', p.gtin13);
    if (typeof p.color === 'string') addAttr(attrs, 'Kolor', p.color);
    if (typeof p.size === 'string') addAttr(attrs, 'Rozmiar', p.size);
    if (typeof p.material === 'string') addAttr(attrs, 'Materiał dominujący', p.material);
    pushImg(p.image);

    const pCond = mapSchemaCondition(p.itemCondition);
    if (pCond) addAttr(attrs, 'Stan', pCond);

    const brand = p.brand as Record<string, unknown> | string | undefined;
    if (typeof brand === 'string') addAttr(attrs, 'Marka', brand);
    else if (brand && typeof brand.name === 'string') addAttr(attrs, 'Marka', brand.name);

    const addProps = Array.isArray(p.additionalProperty) ? p.additionalProperty : [];
    for (const ap of addProps) {
      if (ap && typeof ap === 'object') {
        const rec = ap as Record<string, unknown>;
        addAttr(attrs, rec.name, rec.value);
      }
    }

    const offersRaw = Array.isArray(p.offers) ? p.offers : p.offers ? [p.offers] : [];
    for (const off of offersRaw) {
      if (!off || typeof off !== 'object') continue;
      const o = off as Record<string, unknown>;
      if (price === null && o.price !== undefined) price = parsePlnPrice(o.price);
      if (!currency && typeof o.priceCurrency === 'string') currency = cleanText(o.priceCurrency).toUpperCase();
      const sObj = o.seller as Record<string, unknown> | undefined;
      if (!seller && sObj && typeof sObj.name === 'string') seller = cleanText(sObj.name);
      const oCond = mapSchemaCondition(o.itemCondition);
      if (oCond) addAttr(attrs, 'Stan', oCond);
    }
  }
  return { title, price, currency, seller, description, images };
}

function extractGalleryImages($: CheerioAPI, baseUrl: string, seedImages: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown): void => {
    if (out.length >= 12) return;
    const norm = normalizeImageUrlCandidate(raw, baseUrl);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  };
  for (const s of seedImages) add(s);

  const excluded =
    'header, nav, footer, [data-box-name*="cross-sell" i], [data-box-name*="carousel" i], [data-box-name*="recommend" i], [data-box-name*="seller" i], [class*="avatar" i], [class*="logo" i], [class*="banner" i]';
  const gallerySelectors = [
    '[data-box-name*="gallery" i] img',
    '[data-testid*="gallery" i] img',
    'main img[src*="allegroimg.com"]',
    'img[src*="allegroimg.com"]',
  ];
  for (const sel of gallerySelectors) {
    $(sel).each((_, el) => {
      if (out.length >= 12) return;
      const $el = $(el);
      if ($el.closest(excluded).length > 0) return;
      const w = Number($el.attr('width') || 0);
      const h = Number($el.attr('height') || 0);
      if ((w > 0 && w < 80) || (h > 0 && h < 80)) return;
      add($el.attr('data-src') || $el.attr('src'));
    });
  }
  return out.slice(0, 12);
}

function extractParameterTables($: CheerioAPI, attrs: Record<string, string>): void {
  // 1. Allegro & generic <dl><dt><dd>
  $('dl').each((_, dl) => {
    const dts = $(dl).find('dt');
    const dds = $(dl).find('dd');
    if (dts.length > 0 && dts.length === dds.length) {
      dts.each((i, dt) => {
        addAttr(attrs, $(dt).text(), $(dds[i]).text());
      });
    }
  });

  // 2. HTML <table> rows with 2 columns
  $('table tr').each((_, tr) => {
    const cells = $(tr).find('th, td');
    if (cells.length === 2) {
      addAttr(attrs, $(cells[0]).text(), $(cells[1]).text());
    }
  });

  // 3. Dedicated Allegro parameter containers (li / div key-value pairs)
  const allegroContainers = $(
    '[data-box-name*="parametry" i], [data-box-name*="parameters" i], [data-testid*="parameters" i], [data-box-name*="spec" i]',
  );
  allegroContainers.find('li, tr, div[class]').each((_, el) => {
    const children = $(el).children();
    if (children.length === 2) {
      const k = cleanText($(children[0]).text());
      const v = cleanText($(children[1]).text());
      if (k && v && k !== v) addAttr(attrs, k, v);
      return;
    }
    if (el.tagName === 'li') {
      const txt = cleanText($(el).text());
      const idx = txt.indexOf(':');
      if (idx > 1 && idx < 45) {
        addAttr(attrs, txt.slice(0, idx), txt.slice(idx + 1));
      }
    }
  });

  // 4. Generic <li>Key: Value</li> inside product spec lists
  $('ul li').each((_, li) => {
    if ($(li).closest('header, nav, footer').length) return;
    const txt = cleanText($(li).text());
    if (txt.length > 160) return;
    const m = txt.match(/^([A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż0-9 /\-().]{2,42}):\s*(.{1,110})$/);
    if (m) addAttr(attrs, m[1], m[2]);
  });
}

function extractDescription($: CheerioAPI, jsonLdDesc: string | null): string {
  const selectors = [
    '[data-box-name*="description" i]',
    '[data-testid*="description" i]',
    '#description',
    '[itemprop="description"]',
    '.product-description',
  ];
  for (const sel of selectors) {
    const block = $(sel).first();
    if (block.length) {
      const clone = block.clone();
      clone.find('script, style, noscript, nav').remove();
      const text = cleanText(clone.text());
      if (text.length >= 25) return text.slice(0, 4000);
    }
  }
  if (jsonLdDesc && jsonLdDesc.length >= 20) return jsonLdDesc.slice(0, 4000);

  const mainClone = ($('main').first().length ? $('main').first() : $('body').first()).clone();
  mainClone.find('script, style, noscript, header, footer, nav').remove();
  return cleanText(mainClone.text()).slice(0, 3000);
}

export async function extractProductSpecs(
  url: string,
  html: string,
  opts?: { profile?: SiteProfile | null; fetchImpl?: typeof fetch; selectedVariant?: string | null },
): Promise<ExtractedOfferSpecs> {
  const $ = cheerio.load(html);
  const attrs: Record<string, string> = {};

  const jld = extractFromJsonLd($, attrs, url);
  extractParameterTables($, attrs);
  const image_urls = extractGalleryImages($, url, jld.images);

  // Also run upstream extractProduct as an auxiliary source (OpenGraph / microdata / adapters)
  let upstreamTitle: string | null = null;
  let upstreamPrice: number | null = null;
  let upstreamCurrency: string | null = null;
  try {
    const fetcher = opts?.fetchImpl ? fetchJsonFetcher(opts.fetchImpl) : undefined;
    const up = await extractProduct(url, html, $, $('title').first().text(), fetcher as any, opts?.profile ?? null);
    upstreamTitle = up.fields.name ?? null;
    upstreamPrice = up.fields.price ?? null;
    upstreamCurrency = up.fields.currency ?? null;
    if (up.fields.brand) addAttr(attrs, 'Marka', up.fields.brand);
    if (up.fields.sku) addAttr(attrs, 'SKU', up.fields.sku);
  } catch {
    // Non-fatal fallback
  }

  // Allegro semantic price & seller fallbacks
  const priceText =
    $('[itemprop="price"]').attr('content') ||
    $('meta[property="product:price:amount"]').attr('content') ||
    $('[data-testid*="price" i]').first().text() ||
    $('[aria-label*="cena" i]').first().text() ||
    '';

  const title =
    jld.title ||
    cleanText($('h1').first().text()) ||
    upstreamTitle ||
    cleanText($('meta[property="og:title"]').attr('content')) ||
    cleanText($('title').first().text()) ||
    url;

  const price_pln = jld.price ?? parsePlnPrice(priceText) ?? upstreamPrice ?? null;
  const currency = jld.currency || upstreamCurrency || 'PLN';

  const seller =
    jld.seller ||
    cleanText($('[data-box-name*="seller" i] a, [data-testid*="seller" i]').first().text()) ||
    null;

  const fullBodyLow = cleanText($('body').text()).toLowerCase();
  let free_return: boolean | null = null;
  if (/darmow[ye]\s+zwrot|bezp[łl]atn[ye]\s+zwrot|free\s+return/i.test(fullBodyLow)) {
    free_return = true;
  } else if (attrs['Darmowy zwrot']) {
    free_return = /^tak|true|yes$/i.test(attrs['Darmowy zwrot']);
  }

  const hasSignals = price_pln !== null || Object.keys(attrs).length > 0;
  const block = detectBotBlock($, url, hasSignals);

  const raw_description = extractDescription($, jld.description);

  return {
    url,
    title,
    price_pln,
    currency,
    selected_variant: opts?.selectedVariant ?? null,
    seller: seller || null,
    free_return,
    attributes: attrs,
    raw_description,
    image_urls,
    is_blocked_captcha: block.blocked,
    block_reason: block.reason,
  };
}
