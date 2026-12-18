import { parse as parseSelector } from 'css-what';
import { z } from 'zod';
import type { ScraperConfig } from '../config/schema.js';

/**
 * A site profile: what a person taught the scraper about one shop by clicking on its pages.
 *
 * Host-scoped (one profile per hostname), editable, deletable, and never learnt silently: every rule in it came
 * from an explicit pick. It is MERGED over the bundled config for the host, one field at a time, so teaching
 * Amazon a better price selector does not throw away the maintained Amazon rules.
 */
export const PROFILE_SELECTOR_KEYS = ['name', 'sku', 'price', 'mrp', 'brand', 'category', 'description', 'galleryImages', 'productList', 'productLinks', 'nextPage'] as const;
export type ProfileSelectorKey = (typeof PROFILE_SELECTOR_KEYS)[number];

const selector = z
  .string()
  .trim()
  .min(1)
  .max(400)
  .refine(isValidSelector, { message: 'not a valid CSS selector' });

const pattern = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => { try { new RegExp(p); return true; } catch { return false; } }, { message: 'not a valid regular expression' });

export const siteProfileSchema = z.object({
  version: z.literal(1).default(1),
  host: z.string().min(1).max(253).regex(/^[a-z0-9.-]+$/i),
  savedAt: z.number().int().nonnegative().default(0),
  selectors: z.object(Object.fromEntries(PROFILE_SELECTOR_KEYS.map((k) => [k, selector.optional()])) as Record<ProfileSelectorKey, z.ZodOptional<typeof selector>>).prefault({}),
  productUrlPatterns: z.array(pattern).max(10).default([]),
  listingUrlPatterns: z.array(pattern).max(10).default([]),
  excludeUrlPatterns: z.array(pattern).max(20).default([]),
  platform: z.enum(['shopify', 'woocommerce', 'magento', 'bigcommerce', 'generic']).optional(),
  /** Pages (other than the one it was taught on) where the profile's rules found values: the "does it generalise" check. */
  checkedOn: z.array(z.string().url()).max(10).default([]),
  /** The page the rules were picked on. */
  taughtOn: z.string().url().optional(),
});

export type SiteProfile = z.infer<typeof siteProfileSchema>;

/** The storage key of a host's profile (one key per host keeps each item far below chrome.storage.sync's 8 KB item limit). */
export const profileKey = (host: string): string => `profile:${host.toLowerCase()}`;

/**
 * Is this selector well-formed? Parsed with css-what, the parser the scraper's own selector engine uses, so the
 * panel can check edited profiles without bundling an HTML parser. Only the selector's syntax is involved.
 */
export function isValidSelector(sel: string): boolean {
  try {
    return parseSelector(sel).length > 0;
  } catch {
    return false;
  }
}

/**
 * The profile without selectors the reading engine cannot run (well-formed but unsupported, e.g. an unknown
 * pseudo-class). `canRun` tries one; the content script passes its cheerio. A bad rule is dropped, not fatal.
 */
export function withUsableSelectors(profile: SiteProfile, canRun: (selector: string) => boolean): SiteProfile {
  const selectors = { ...profile.selectors };
  for (const key of PROFILE_SELECTOR_KEYS) if (selectors[key] && !canRun(selectors[key]!)) delete selectors[key];
  return { ...profile, selectors };
}

/** Parse untrusted stored / edited JSON into a profile, or explain why not. */
export function parseProfile(raw: unknown): { ok: true; profile: SiteProfile } | { ok: false; error: string } {
  const r = siteProfileSchema.safeParse(raw);
  if (r.success) return { ok: true, profile: r.data };
  return { ok: false, error: r.error.issues.map((i) => `${i.path.join('.') || 'profile'}: ${i.message}`).join('; ') };
}

/** How many rules a profile holds, for the panel. */
export function ruleCount(p: SiteProfile): number {
  return Object.values(p.selectors).filter(Boolean).length + p.productUrlPatterns.length + p.listingUrlPatterns.length + p.excludeUrlPatterns.length + (p.platform ? 1 : 0);
}

/**
 * The config with the profile's rules on top. Each selector the profile sets replaces the bundled one; URL
 * pattern lists replace the bundled list only when the profile has any; exclusions are added, never removed.
 * The input config is not modified.
 */
export function applyProfile(config: ScraperConfig, profile: SiteProfile | null | undefined): ScraperConfig {
  if (!profile) return config;
  const site = { ...config.site, selectors: { ...config.site.selectors } };
  for (const key of PROFILE_SELECTOR_KEYS) {
    const v = profile.selectors[key];
    if (v) site.selectors[key] = v;
  }
  if (profile.productUrlPatterns.length) site.productUrlPatterns = [...profile.productUrlPatterns];
  if (profile.listingUrlPatterns.length) site.listingUrlPatterns = [...profile.listingUrlPatterns];
  if (profile.excludeUrlPatterns.length) site.excludeUrlPatterns = [...new Set([...site.excludeUrlPatterns, ...profile.excludeUrlPatterns])];
  if (profile.platform) site.platform = profile.platform;
  return { ...config, site };
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * A product URL pattern from the product links of a picked card grid: the path prefix every product shares
 * ("/p/", "/products/", "/item/"), or the shape of the last segment ("…-p-12345.html"). Null when the URLs have
 * nothing in common, rather than a pattern that would match the whole shop.
 */
export function inferProductUrlPattern(productUrls: string[]): string | null {
  const parsed = productUrls.map((u) => { try { return new URL(u); } catch { return null; } }).filter((u): u is URL => u !== null);
  if (parsed.length < 2) return null;
  // host includes a port when the shop has one (the pattern is tested against the full URL)
  const host = parsed[0]!.host;
  if (parsed.some((u) => u.host !== host)) return null;
  const origin = `^https?://${escapeRe(host)}`;
  const segs = parsed.map((u) => u.pathname.split('/').filter(Boolean));
  // shared leading segments, as long as something product-specific still follows them
  const prefix: string[] = [];
  for (let i = 0; ; i++) {
    const s = segs[0]![i];
    if (s === undefined || segs.some((p) => p[i] !== s || p.length <= i + 1)) break;
    prefix.push(s);
  }
  if (prefix.length) {
    // a numeric id right after the prefix is part of the shape (Decathlon: /p/8772946/slug)
    const next = segs.map((p) => p[prefix.length]!);
    const idAfter = next.every((s) => /^\d+$/.test(s)) ? '/\\d+' : '';
    return `${origin}/${prefix.map(escapeRe).join('/')}${idAfter}/`;
  }
  // no shared folder: a shared ending of the last segment ("-p-123.html", ".html", "/dp/ASIN")
  const lasts = segs.map((p) => p[p.length - 1] ?? '');
  if (lasts.every((s) => /-p-\d+\.html?$/i.test(s))) return `${origin}/.*-p-\\d+\\.html?(?:[?#]|$)`;
  if (lasts.every((s) => /-i\.\d+\.\d+$/i.test(s))) return `${origin}/.*-i\\.\\d+\\.\\d+(?:[?#]|$)`;
  const dp = segs.map((p) => p.indexOf('dp'));
  if (dp.every((i, k) => i >= 0 && /^[A-Z0-9]{10}$/.test(segs[k]![i + 1] ?? ''))) return `${origin}/(?:[^/?#]+/)?dp/[A-Z0-9]{10}`;
  return null;
}

/**
 * A listing URL pattern from the page where cards were picked: its first path segment ("/collections/",
 * "/search") or its search parameter. Null when that would also match the product URLs, because a listing
 * pattern overrides every product signal.
 */
export function inferListingUrlPattern(listingUrl: string, productUrls: string[]): string | null {
  let u: URL;
  try { u = new URL(listingUrl); } catch { return null; }
  const origin = `^https?://${escapeRe(u.host)}`;
  const first = u.pathname.split('/').filter(Boolean)[0];
  const candidates: string[] = [];
  if (first) candidates.push(`${origin}/${escapeRe(first)}(?:[/?#]|$)`);
  const searchParam = [...u.searchParams.keys()].find((k) => /^(?:q|k|query|search|s|keyword|keywords|term)$/i.test(k));
  if (searchParam) candidates.push(`${origin}/[^?#]*\\?(?:[^#]*&)?${escapeRe(searchParam)}=`);
  for (const c of candidates) {
    const re = new RegExp(c, 'i');
    if (re.test(listingUrl) && !productUrls.some((p) => re.test(p))) return c;
  }
  return null;
}
