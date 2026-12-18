import { z } from 'zod';

/**
 * Per-site scraper configuration.
 *
 * Everything that varies between websites lives here so the engine stays generic.
 * CSS selectors are intentionally optional: the structured-data extractors (JSON-LD,
 * OpenGraph, Shopify / WooCommerce JSON) work without them, and selectors are only
 * added after inspecting the target website (`jewellery-scraper inspect <url>`).
 */

/** Empty strings in config files mean "not set" so templates can list every key. */
const selectorSchema = z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().min(1).optional());

export const siteSelectorsSchema = z
  .object({
    /** Container of each product card on listing pages (used for the Web Scraper sitemap). */
    productList: selectorSchema,
    /** Anchor elements linking to product detail pages. */
    productLinks: selectorSchema,
    /** Anchor elements linking to category / collection pages. */
    categoryLinks: selectorSchema,
    /** Next-page link on listing pages. */
    nextPage: selectorSchema,
    /** Product detail page fields. */
    name: selectorSchema,
    sku: selectorSchema,
    price: selectorSchema,
    /** The struck-out list / MRP / compare-at price, when the shop shows one. */
    mrp: selectorSchema,
    brand: selectorSchema,
    currency: selectorSchema,
    description: selectorSchema,
    category: selectorSchema,
    /** The overall rating ("3.8 out of 5 stars" in its title or text) and the number of reviews / ratings ("(382)"). */
    rating: selectorSchema,
    reviewCount: selectorSchema,
    /** Gallery container; when set, generic <img> scanning is limited to it. */
    gallery: selectorSchema,
    /** Explicit image elements (img or a[href]) inside the gallery. */
    galleryImages: selectorSchema,
  })
  .prefault({});

export const siteConfigSchema = z.object({
  /** Folder name under output/; derived from the first start URL host when omitted. */
  name: z.string().min(1).optional(),
  /** Listing / collection / search pages to crawl. May be empty when sitemapUrls is used. */
  startUrls: z.array(z.string().url()).default([]),
  /** Sitemap or sitemap-index URLs; matching product URLs are queued directly (no listing pages needed). */
  sitemapUrls: z.array(z.string().url()).default([]),
  /** Regex applied to child sitemap URLs of an index (e.g. "sitemap_products"); empty = follow all. */
  sitemapChildFilter: z.string().min(1).optional(),
  /** Regex applied to each entry's URL and image titles; only matches are queued. Empty = everything. */
  sitemapFilter: z.string().min(1).optional(),
  /** Safety cap on how many child sitemaps of an index are fetched. */
  sitemapMaxChildren: z.number().int().positive().default(100),
  /** Hosts the crawler may visit. Defaults to the hosts of the start URLs. */
  allowedHosts: z.array(z.string().min(1)).optional(),
  /** Force a platform adapter instead of auto-detecting. */
  platform: z.enum(['auto', 'shopify', 'woocommerce', 'magento', 'bigcommerce', 'myntra', 'flipkart', 'nykaa', 'meesho', 'nykaafashion', 'generic']).default('auto'),
  /**
   * How the listing's further pages are reached. 'auto' reads the page links; 'buttons' always presses the shop's own
   * Next / page buttons in one tab, for shops whose page addresses show page 1 again (Myntra's ?p=2).
   */
  pagination: z.enum(['auto', 'buttons']).default('auto'),
  /** Regular expressions (tested against the full URL) that identify product detail pages. */
  productUrlPatterns: z.array(z.string().min(1)).default([]),
  /** Regular expressions for listing / category / collection pages worth crawling. When empty, any same-host page is crawled up to maxDepth. */
  listingUrlPatterns: z.array(z.string().min(1)).default([]),
  /** Regular expressions for URLs that must never be visited. */
  excludeUrlPatterns: z.array(z.string().min(1)).default([]),
  /** Extra query parameters to strip in addition to the built-in tracking list. */
  extraTrackingParams: z.array(z.string().min(1)).default([]),
  /** Query parameters that must be kept even if they look like tracking (e.g. a real pagination param). */
  keepParams: z.array(z.string().min(1)).default([]),
  /** Query parameters ignored when deciding whether two product URLs are the same product. */
  productIdentityIgnoredParams: z.array(z.string().min(1)).default(['variant', 'view', 'sort', 'sort_by', 'page']),
  selectors: siteSelectorsSchema,
  shopify: z
    .object({
      /** Fetch `/products/<handle>.json` (public storefront endpoint) to get original image URLs. */
      useProductJsonEndpoint: z.boolean().default(true),
      /** Read collections and products from the store's feeds (`products.json`, `/products/<handle>.js`); off for a shop whose shown prices differ (a discount app). */
      useStoreFeeds: z.boolean().default(true),
    })
    .prefault({}),
});

export const limitsSchema = z
  .object({
    maxProducts: z.number().int().positive().default(500),
    maxPages: z.number().int().positive().default(2000),
    maxDepth: z.number().int().nonnegative().default(4),
    maxRequests: z.number().int().positive().default(5000),
    maxImagesPerProduct: z.number().int().positive().default(20),
  })
  .prefault({});

export const politenessSchema = z
  .object({
    requestDelayMs: z.number().int().nonnegative().default(1500),
    /** Random extra delay added to each request, in ms. */
    jitterMs: z.number().int().nonnegative().default(500),
    concurrency: z.number().int().positive().default(1),
    respectRobots: z.boolean().default(true),
    userAgent: z
      .string()
      .min(1)
      .default('JewelleryScraper/0.1 (+authorized catalogue collection; contact site owner)'),
    timeoutMs: z.number().int().positive().default(30_000),
  })
  .prefault({});

export const retrySchema = z
  .object({
    maxRetries: z.number().int().nonnegative().default(3),
    backoffMs: z.number().int().positive().default(2000),
    maxBackoffMs: z.number().int().positive().default(60_000),
    /** Stop the whole crawl after this many 403 responses (never try to circumvent blocking). */
    stopOn403After: z.number().int().positive().default(3),
    /** Stop the whole crawl after this many 429 responses even after backoff. */
    stopOn429After: z.number().int().positive().default(5),
  })
  .prefault({});

export const imagesSchema = z
  .object({
    download: z.boolean().default(true),
    /** Try one deterministic higher-resolution URL derived from known CDN naming (no brute force). */
    upgradeThumbnails: z.boolean().default(true),
    /**
     * Scan the whole page for <img> tags in addition to the structured sources. Finds extra photos on plain
     * sites, but also picks up "recommended" / "recently viewed" products; false = only when nothing structured
     * gave an image (a configured gallery scope is always scanned).
     */
    genericScan: z.boolean().default(true),
    /** Extra regex patterns for images that are never product images (logos, banners, icons). */
    excludePatterns: z.array(z.string().min(1)).default([]),
    /** Reject downloaded files smaller than this many bytes (guards against placeholders). */
    minBytes: z.number().int().nonnegative().default(1024),
  })
  .prefault({});

export const renderSchema = z
  .object({
    /** `http` fetches raw HTML; `browser` renders with Playwright (must be installed separately). */
    mode: z.enum(['http', 'browser']).default('http'),
    /** In browser mode: render every page, or only start URLs / listing pages (product pages stay on plain HTTP). */
    scope: z.enum(['all', 'listings']).default('listings'),
    /** In browser mode: wait (up to timeoutMs) for this selector before reading the DOM, e.g. a JS-rendered result card. */
    waitForSelector: z.string().min(1).optional(),
    waitMs: z.number().int().nonnegative().default(1500),
    /** Number of scroll-to-bottom rounds for infinite-scroll listings. */
    scrollRounds: z.number().int().nonnegative().default(0),
    /** CSS selector of a "load more" button to click repeatedly. */
    loadMoreSelector: z.string().min(1).optional(),
    loadMoreMaxClicks: z.number().int().nonnegative().default(20),
    /** Extension: scroll the listing this many rounds before reading it, once per page (cards that fill in as you scroll). */
    readScrollRounds: z.number().int().nonnegative().default(0),
    /** Extension: scroll those rounds a screen at a time (photos that load only on screen) instead of jumping to the bottom. */
    readScrollSteps: z.boolean().default(false),
  })
  .prefault({});

export const outputSchema = z
  .object({
    dir: z.string().min(1).default('output'),
    /** Write products.json / products.csv every N completed products so a stopped run keeps its data. */
    checkpointEvery: z.number().int().positive().default(25),
  })
  .prefault({});

export const scraperConfigSchema = z
  .object({
    site: siteConfigSchema,
    limits: limitsSchema,
    politeness: politenessSchema,
    retry: retrySchema,
    images: imagesSchema,
    render: renderSchema,
    output: outputSchema,
  })
  .superRefine((cfg, ctx) => {
    if (cfg.site.startUrls.length === 0 && cfg.site.sitemapUrls.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['site', 'startUrls'], message: 'provide at least one of site.startUrls or site.sitemapUrls' });
    }
    if (!cfg.site.name && cfg.site.startUrls.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['site', 'name'], message: 'site.name is required when startUrls is empty' });
    }
  });

export type ScraperConfig = z.infer<typeof scraperConfigSchema>;
export type SiteConfig = z.infer<typeof siteConfigSchema>;
export type SiteSelectors = z.infer<typeof siteSelectorsSchema>;
