// Sidebar page (also opens as a wide window): a four-step flow like a scraping tool.
//   1 Data Setup   – what this page gives (product, or the listing as records) in a table: columns, search, filters, pages
//   2 Pagination   – next pages detected, how many to follow, pause
//   3 Item links   – open every product page for full details, or keep the listing data; send to image generator
//   4 Scrape       – run, live results grid, export tabs with a five-row preview, media download
import { assignCodes, columns, descriptionOf, downloadMediaZip, exportCsv, exportReviews, exportReviewSummary, exportStoreCsv, judgemeTable, reviewTable, reviewsText, reviewsWidget, showDate, wooReviewsTable, type ReviewsKind, productsOf, storeTable, variantRows, type PhotoNames, type StoreKind, exportJson, exportXlsx, jsonRecords, mediaJobs, mediaOrigins, rows, tableText, withExt, type MediaProgress } from './exports.js';
import { ADDED_IN_1_6, ALL_FIELDS, DEFAULT_FIELDS, FIELD_DEFS, applyFields, bodyFor, recordFor } from './record.js';
import type { CrawlState, CrawlStart, ExtractedProduct, ListStart, Watch, ExtractedRecords, FieldKey, ScrapedItem, SendResult } from './types.js';
import type { Pagination } from '../../src/parse/pagination.js';
import { afterRead, initTeach, messageFor } from './teach.js';
import { emptyBusiness, parseBusiness, waNumber, type Business } from './contact.js';
import { PAGE_SIZES, VIEW_COLS, activeFilters, applyView, emptyView, exportRows, filterActive, forExport, pageOf, parseMarkup, pickRows, valueOptions, withYourPrice, type Filter, type Markup, type ViewState, type RowsPick } from './view.js';
import { icon } from './icons.js';
import { reportMailto } from './report.js';
import { SAMPLE_SHOP_URL, showSampleShop } from './install.js';
import { checkRows, checkSummary } from './checks.js';
import { estimateSeconds, formatDuration, timeLeft } from './estimate.js';
import { speedFor, type Speed } from './speed.js';
import { SITE_PHOTOS, colourTokens, downloadWebsite, logoColour, siteItems, sitePrefix, siteProducts } from './website.js';
import { installId, parseCategories, suggestTags, summarizeReviews, summaryBatches, writeDescriptions } from './aitags.js';
import { afterDownload as reviewAfterDownload, parseState as parseReviewState, REVIEW_TEXT, REVIEW_URL, STORAGE_KEY as REVIEW_KEY } from './review.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const params = new URLSearchParams(location.search);
const WINDOW_MODE = params.get('window') === '1';
const PINNED_TAB = Number(params.get('tab')) || null;

function setStatus(text: string, cls = 'muted'): void {
  status.textContent = text;
  status.className = cls;
  status.hidden = false;
  updateReport();
}

/** Keep "Site read wrong? Report it" pointing at the page shown and at what the panel just said. */
function updateReport(): void {
  const link = document.getElementById('report-link') as HTMLAnchorElement | null;
  if (!link) return;
  const url = $('page').textContent?.trim() ?? '';
  let version = '';
  try { version = chrome.runtime.getManifest().version; } catch { /* harness */ }
  $('report').hidden = !url;
  link.href = reportMailto(url, version, status.textContent ?? '');
}

/** Image generator address; empty means collect only. */
async function apiUrl(): Promise<string> {
  const { api } = await chrome.storage.sync.get('api');
  return typeof api === 'string' ? api.trim() : '';
}

// ---- data to keep ---------------------------------------------------------------------------------
let fields: FieldKey[] = [...DEFAULT_FIELDS];
/** Optional code prefix (XX -> XX-001 …); empty = no code column. */
let codePrefix = '';

async function loadFields(): Promise<void> {
  const { fields: saved, fieldsSeen, codePrefix: savedPrefix, markup: savedMarkup, business: savedBusiness } = await chrome.storage.sync.get(['fields', 'fieldsSeen', 'codePrefix', 'markup', 'business']);
  markup = parseMarkup(savedMarkup);
  business = parseBusiness(savedBusiness);
  // a field the saved list has never seen (added in a later version) starts ticked
  const seen: FieldKey[] = Array.isArray(fieldsSeen) ? fieldsSeen : ALL_FIELDS.filter((f) => !ADDED_IN_1_6.includes(f));
  if (Array.isArray(saved) && saved.length) fields = ALL_FIELDS.filter((f) => saved.includes(f) || !seen.includes(f));
  if (typeof savedPrefix === 'string') codePrefix = savedPrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4);
}

function setField(key: FieldKey, on: boolean): void {
  fields = ALL_FIELDS.filter((f) => (f === key ? on : fields.includes(f)));
  void chrome.storage.sync.set({ fields, fieldsSeen: ALL_FIELDS });
  renderFieldsSettings();
  renderAll();
}

function renderFieldsSettings(): void {
  const box = $('fields-settings');
  box.innerHTML = '';
  for (const def of FIELD_DEFS) {
    const label = document.createElement('label');
    label.innerHTML = `<input type="checkbox"> <span>${def.label}</span>`;
    const input = label.querySelector('input') as HTMLInputElement;
    input.checked = fields.includes(def.key);
    input.addEventListener('change', () => setField(def.key, input.checked));
    box.appendChild(label);
  }
}

// ---- page state -----------------------------------------------------------------------------------
type Page = { tabId: number; url: string; kind: 'product'; product: ExtractedProduct } | { tabId: number; url: string; kind: 'listing'; listing: ExtractedRecords } | { tabId: number; url: string; kind: 'none' };
let page: Page | null = null;
let lastItems: ScrapedItem[] = [];
/** Bumped by Add product / Edit, so the list redraws. */
let listRevision = 0;
let api = '';

// ---- what the tables show: removed rows (kept by the background), search, filters and sort (this panel
// session only: they reset when the panel closes, so nothing is hidden without the user seeing why)
type GridId = '1' | '4';
let removedSet = new Set<string>();
const views: Record<GridId, ViewState> = { '1': emptyView(), '4': emptyView() };
let markup: Markup = { kind: 'off', value: 0 };
let business: Business = emptyBusiness();
/** step 1 rows as shown, and the scraped list's rows as the exports get them */
let shown1: ScrapedItem[] = [];
let export4: ScrapedItem[] = [];
/** Step 4 "Show them" (1.8.0): the list shows only the rows the check above the downloads flags. */
let onlyIssues = false;
/** the last removal (one row, or the ticked rows), for Undo */
let undo: { entries: Array<{ url: string; item: ScrapedItem | null; index: number }>; grid: GridId; title: string } | null = null;
/** per table: the page shown and its size (back to page 1 when the search, a filter or the sort changes) */
const pager: Record<GridId, { page: number; size: number; view: string }> = { '1': { page: 0, size: 25, view: '' }, '4': { page: 0, size: 25, view: '' } };
/** per table: the ticked rows, by URL; kept across pages, filters and sorts, as long as the product is in the table */
const ticked: Record<GridId, Set<string>> = { '1': new Set(), '4': new Set() };

/** Message the background worker; a missing answer (worker crashed or restarted) becomes a visible error. */
async function ask<T>(msg: unknown, timeoutMs = 15_000): Promise<T> {
  const answer = chrome.runtime.sendMessage(msg) as Promise<T | undefined>;
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the background worker did not answer in time; reload the extension on chrome://extensions')), timeoutMs));
  const res = await Promise.race([answer, timeout]);
  if (res === undefined) throw new Error('no answer from the background worker; reload the extension on chrome://extensions');
  // the worker answers a failed request with its reason
  const e = res as { ok?: unknown; error?: unknown };
  if (e && typeof e === 'object' && e.ok === false && typeof e.error === 'string') throw new Error(e.error);
  return res;
}

/** "Try it on a sample shop": load the sample shop in the panel's own tab, so the panel reads it there. */
async function openSampleShop(): Promise<void> {
  const id = PINNED_TAB ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  if (id !== undefined) await chrome.tabs.update(id, { url: SAMPLE_SHOP_URL });
}

async function activeTab(): Promise<{ id: number; url: string }> {
  if (PINNED_TAB) {
    const t = await chrome.tabs.get(PINNED_TAB).catch(() => null);
    if (!t?.url || !/^https?:/.test(t.url)) throw new Error('the tab this window was opened for is gone; open the sidebar again from a shop page');
    return { id: PINNED_TAB, url: t.url };
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) throw new Error('open a product or collection page in this tab');
  return { id: tab.id, url: tab.url };
}

/** Open `url` in the tab and wait until it has loaded (30 s at most); the tab's address then: a sign-in page when the site asks for one. */
function openInTab(tabId: number, url: string): Promise<string> {
  return new Promise((done) => {
    const finish = (at: string) => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(on); done(at); };
    const on = (id: number, info: chrome.tabs.OnUpdatedInfo, t: chrome.tabs.Tab) => { if (id === tabId && info.status === 'complete') finish(t.url ?? ''); };
    const timer = setTimeout(() => void chrome.tabs.get(tabId).then((t) => finish(t.url ?? ''), () => finish('')), 30_000);
    chrome.tabs.onUpdated.addListener(on);
    void chrome.tabs.update(tabId, { url });
  });
}

async function askPage<T>(tabId: number, type: 'extract' | 'links' | 'records' | 'expand' | 'reviews-load', extra: Record<string, unknown> = {}): Promise<T> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['dist/content.js'] });
  const result = (await chrome.tabs.sendMessage(tabId, { type, ...extra })) as T | { error: string };
  if (result && typeof result === 'object' && 'error' in result) throw new Error((result as { error: string }).error);
  return result as T;
}

// ---- grid -----------------------------------------------------------------------------------------
interface GridCol { key: string; label: string; field: FieldKey | null; render: (it: ScrapedItem, td: HTMLTableCellElement) => void }

const text = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : String(v));

/** Grid columns for the ticked fields: the optional code, thumbnails for the first images, counts for the rest. */
function gridColumns(withStatus: boolean, codes?: Map<string, string>, issues?: Map<ScrapedItem, string[]>): GridCol[] {
  const revs = scrapeWhat === 'reviews';
  const keep = new Set<FieldKey>(revs ? ['images', 'name', 'rating'] : fields);
  const cols: GridCol[] = [];
  if (codes) cols.push({ key: 'code', label: 'code', field: null, render: (it, td) => { td.textContent = codes.get(it.url) ?? ''; } });
  // each cell says where its value came from (product pages carry per-field evidence); low-confidence or missing essentials are marked for review
  const plain = (key: string, label: string, field: FieldKey, get: (it: ScrapedItem) => string | number | null, cls?: string) => cols.push({ key, label, field, render: (it, td) => {
    const v = get(it); td.textContent = key === 'description' ? text(v).slice(0, 80) : text(v);
    const e = it.evidence?.[field]; const review = it.review?.includes(field);
    td.title = `${text(v)}${e ? `\nsource: ${e.source} (${Math.round(e.confidence * 100)}%)${e.evidence ? ` · ${e.evidence}` : ''}` : ''}${review ? '\nneeds review' : ''}`;
    td.className = [cls, review ? 'review' : '', e && e.confidence < 0.6 ? 'low' : ''].filter(Boolean).join(' ');
  } });
  if (keep.has('images')) {
    for (let i = 0; i < (revs ? 1 : 3); i++) cols.push({ key: `image${i + 1}`, label: i === 0 ? 'image' : `image${i + 1}`, field: 'images', render: (it, td) => { const u = it.images[i]; if (u) { const img = document.createElement('img'); img.src = u; img.alt = ''; img.title = u; td.appendChild(img); } } });
    if (!revs) cols.push({ key: 'image_count', label: 'images', field: 'images', render: (it, td) => { td.textContent = String(it.images.length); td.className = 'num'; } });
  }
  if (keep.has('name')) plain('name', 'name', 'name', (it) => it.name);
  if (issues) cols.push({ key: 'issues', label: 'needs a look', field: null, render: (it, td) => { td.textContent = (issues.get(it) ?? []).join('; '); td.className = 'review'; } });
  if (keep.has('variants')) plain('variant', 'variant', 'variants', (it) => it.variant ?? null);
  if (keep.has('sku')) plain('sku', 'sku', 'sku', (it) => it.sku);
  if (keep.has('price')) plain('price', 'price', 'price', (it) => it.price, 'num');
  if (keep.has('price') && markup.kind !== 'off') plain('your_price', 'your price', 'price', (it) => it.yourPrice ?? null, 'num');
  // after a re-run: how the price moved (hidden when no row has a change, like any empty column)
  if (keep.has('price') && withStatus) cols.push({ key: 'change', label: 'change', field: 'price', render: (it, td) => {
    if (it.change === 'up' || it.change === 'down') {
      td.textContent = `${it.change === 'up' ? '▲' : '▼'} ${text(it.prevPrice ?? null)} → ${text(it.price)}`;
      td.className = `num chg-${it.change}`;
      td.title = `price ${it.change === 'up' ? 'went up' : 'went down'} since the last read`;
    } else if (it.change === 'new') { td.textContent = 'new'; td.className = 'chg-new'; td.title = 'not in the list at the last read of this shop'; }
  } });
  if (keep.has('mrp')) plain('mrp', 'mrp', 'mrp', (it) => it.mrp ?? null, 'num');
  if (keep.has('currency')) plain('currency', 'currency', 'currency', (it) => it.currency);
  if (keep.has('category')) plain('category', 'category', 'category', (it) => it.category);
  if (keep.has('brand')) plain('brand', 'brand', 'brand', (it) => it.brand ?? null);
  if (keep.has('stock')) plain('stock', 'stock', 'stock', (it) => it.stock ?? null);
  if (keep.has('rating')) plain('rating', 'rating', 'rating', (it) => it.rating ?? null, 'num');
  if (keep.has('rating')) plain('reviews', 'reviews', 'rating', (it) => it.reviewCount ?? null, 'num');
  if (keep.has('description')) plain('description', 'description', 'description', (it) => it.description);
  if (keep.has('description')) cols.push({ key: 'ai_description', label: 'ai description', field: 'description', render: (it, td) => { const v = (it.of ?? it).aiDescription ?? ''; td.textContent = v.slice(0, 80); td.title = v; } }); // 1.14.0
  if (keep.has('videos')) cols.push({ key: 'videos', label: 'videos', field: 'videos', render: (it, td) => { td.textContent = String(it.videos.length); td.title = it.videos.join('\n'); td.className = 'num'; } });
  if (keep.has('url')) plain('url', 'product url', 'url', (it) => it.url);
  if (keep.has('sourceWebsite')) plain('website', 'website', 'sourceWebsite', (it) => it.sourceWebsite);
  if (keep.has('platform')) plain('platform', 'platform', 'platform', (it) => it.platform);
  if (keep.has('externalId')) plain('external_id', 'shop id', 'externalId', (it) => it.externalId);
  if (withStatus) {
    cols.push({ key: 'status', label: 'status', field: null, render: (it, td) => { td.innerHTML = `<span class="dot ${it.detail ? 'detail' : 'listing'}" title="${it.detail ? 'read from the product page' : 'from the listing page'}"></span><span class="badge ${it.status}">${it.status}</span>${it.review?.length ? ` <span class="badge review" title="check: ${it.review.join(', ')}">review</span>` : ''}${it.code ? ` ${it.code}` : ''}`; if (it.error) { td.title = it.error; } } });
  }
  return cols;
}

/** A small round icon button (filter, pager arrows, clear). */
function iconButton(cls: string, name: Parameters<typeof icon>[0], label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button'; b.className = `ib ${cls}`.trim(); b.title = label; b.setAttribute('aria-label', label);
  b.innerHTML = icon(name);
  return b;
}

/**
 * One table: a page of the shown rows (`items` is every shown row, in order), a tick box per row and one for the
 * page, sortable headers with a filter button each, and the pager below. `data-total` carries the shown rows.
 */
function renderGrid(container: HTMLElement, items: ScrapedItem[], opts: { status: boolean; empty: string; codes?: Map<string, string>; grid: GridId; onPage?: number; issues?: Map<ScrapedItem, string[]> }): void {
  const grid = opts.grid;
  container.innerHTML = '';
  container.dataset.total = String(items.length);
  container.classList.toggle('grid', tableMode);
  container.classList.toggle('list-box', !tableMode);
  const vkey = JSON.stringify(views[grid]);
  if (pager[grid].view !== vkey) { pager[grid].view = vkey; pager[grid].page = 0; } // a new search / filter / sort starts at page 1
  const pg = pageOf(items.length, pager[grid].page, pager[grid].size);
  pager[grid].page = pg.page;
  renderPager(grid, items.length);
  renderBulk(grid, items);
  if (items.length === 0) {
    const v = views[grid];
    const box = document.createElement('div'); box.className = 'empty-st';
    box.innerHTML = `${icon('search')}<div class="s"></div>`;
    (box.querySelector('.s') as HTMLElement).textContent = opts.empty;
    if (activeFilters(v) || v.search.trim()) {
      const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'plain small'; reset.textContent = 'Reset filters';
      reset.addEventListener('click', () => resetView(grid));
      box.appendChild(reset);
    } else if (opts.onPage !== undefined && showSampleShop(opts.onPage, !$('allow').hidden)) {
      const sample = document.createElement('button'); sample.type = 'button'; sample.id = 'sample-shop'; sample.className = 'small'; sample.textContent = 'Try it on a sample shop';
      sample.addEventListener('click', () => void openSampleShop());
      box.appendChild(sample);
    }
    container.appendChild(box);
    return;
  }
  if (!tableMode) { renderRows(container, items.slice(pg.from, pg.to), opts); return; }
  // the header follows the data: a kept field whose column is empty for every row on this site is not shown
  // (Amazon has no brand, Flipkart cards no MRP); name, price and the photos stay so the shape is stable
  const probe = document.createElement('td');
  const cols = gridColumns(opts.status, opts.codes, opts.issues).filter((c) => {
    if (c.key === 'change') return items.some((it) => it.change && it.change !== 'same');
    if (c.field === null || c.field === 'name' || c.field === 'price' || c.field === 'images') return true;
    return items.some((it) => { probe.textContent = ''; probe.innerHTML = ''; c.render(it, probe); return (probe.textContent !== '' && probe.textContent !== '0') || probe.childElementCount > 0; });
  });
  const rowsOnPage = items.slice(pg.from, pg.to);
  const sel = ticked[grid];
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  // tick box for the whole page: ticked when every row on it is, half when some are
  const allTh = document.createElement('th'); allTh.className = 'tick';
  const all = document.createElement('input'); all.type = 'checkbox'; all.setAttribute('aria-label', 'Tick every row on this page');
  const onPage = rowsOnPage.filter((it) => sel.has(it.url)).length;
  all.checked = onPage > 0 && onPage === rowsOnPage.length;
  all.indeterminate = onPage > 0 && onPage < rowsOnPage.length;
  all.addEventListener('change', () => { for (const it of rowsOnPage) { if (all.checked) sel.add(it.url); else sel.delete(it.url); } rerender(grid); });
  allTh.appendChild(all);
  hr.appendChild(allTh);
  const num = document.createElement('th'); num.textContent = '#'; hr.appendChild(num);
  for (const c of cols) {
    const th = document.createElement('th');
    const h = document.createElement('div'); h.className = 'h';
    const span = document.createElement('span'); span.textContent = c.label; h.appendChild(span);
    if (VIEW_COLS[c.key]) {
      // click the name to sort: up, down, off
      const v = views[grid];
      const on = v.sort?.key === c.key ? v.sort.dir : 0;
      span.className = `sort${on ? ' on' : ''}`; span.title = 'Sort by this column';
      if (on) span.insertAdjacentHTML('beforeend', icon(on === 1 ? 'up' : 'down'));
      span.addEventListener('click', () => { v.sort = on === 0 ? { key: c.key, dir: 1 } : on === 1 ? { key: c.key, dir: -1 } : null; rerender(grid); });
      const f = iconButton(`fx${filterActive(v.filters[c.key]) ? ' on' : ''}`, 'filter', `Filter by ${c.label}`);
      f.addEventListener('click', (e) => { e.stopPropagation(); openFilter(grid, c.key, c.label, f); });
      h.appendChild(f);
    }
    th.appendChild(h);
    hr.appendChild(th);
  }
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  rowsOnPage.forEach((it, i) => {
    const tr = document.createElement('tr');
    if (sel.has(it.url)) tr.className = 'picked';
    const tick = document.createElement('td'); tick.className = 'tick';
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = sel.has(it.url);
    box.setAttribute('aria-label', `Tick ${it.name ?? it.url}`);
    box.addEventListener('change', () => { if (box.checked) sel.add(it.url); else sel.delete(it.url); rerender(grid); });
    tick.appendChild(box);
    tr.appendChild(tick);
    const idx = document.createElement('td'); idx.className = 'idx'; idx.textContent = String(pg.from + i + 1); tr.appendChild(idx);
    if (it.url) {
      if (grid === '4') {
        const ed = document.createElement('button'); ed.type = 'button'; ed.className = 'ed'; ed.innerHTML = icon('edit'); ed.title = 'Edit this product';
        ed.setAttribute('aria-label', `Edit ${it.name ?? it.url}`);
        ed.addEventListener('click', () => openProductForm(it));
        idx.appendChild(ed);
      }
      const rx = document.createElement('button'); rx.type = 'button'; rx.className = 'rx'; rx.innerHTML = icon('close'); rx.title = 'Remove this product (later runs skip it too)';
      rx.setAttribute('aria-label', `Remove ${it.name ?? it.url}`);
      rx.addEventListener('click', () => void removeRows(grid, [it]));
      idx.appendChild(rx);
    }
    for (const c of cols) { const td = document.createElement('td'); c.render(it, td); tr.appendChild(td); }
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  container.appendChild(table);
}

/** A price with its currency sign when the currency is known (₹349), else the plain number. */
function money(n: number, currency: string | null): string {
  const digits = Number.isInteger(n) ? 0 : 2;
  try { return currency ? new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(n) : n.toLocaleString(); } catch { return n.toLocaleString(); }
}

/** The compact list (1.9.0, the default): photo, name, then code, price, list price and SKU; a tag for price changes and rows to check. */
/** The list's rows at its last render: during a run, a row that was not there slides in (null: not drawn yet). */
let seen4: Set<string> | null = null;
function renderRows(container: HTMLElement, rowsOnPage: ScrapedItem[], opts: { grid: GridId; codes?: Map<string, string>; issues?: Map<ScrapedItem, string[]> }): void {
  const revs = scrapeWhat === 'reviews';
  const keep = new Set<FieldKey>(revs ? ['images', 'name'] : fields);
  const ul = document.createElement('ul'); ul.className = 'plist';
  for (const it of rowsOnPage) {
    const li = document.createElement('li');
    if (ticked[opts.grid].has(it.url)) li.className = 'picked';
    if (opts.grid === '4' && seen4 && lastCrawl?.running && !seen4.has(it.url)) li.classList.add('in');
    const src = keep.has('images') ? it.images[0] : undefined;
    const th = document.createElement(src ? 'img' : 'span'); th.className = 'th';
    if (src) { (th as HTMLImageElement).src = src; (th as HTMLImageElement).alt = ''; (th as HTMLImageElement).loading = 'lazy'; }
    const tx = document.createElement('div'); tx.className = 'tx';
    const nm = document.createElement('div'); nm.className = 'nm';
    nm.textContent = [it.name ?? it.url, it.variant].filter(Boolean).join(' · '); nm.title = nm.textContent;
    const mt = document.createElement('div'); mt.className = 'mt';
    const add = (el: HTMLElement) => { if (mt.childNodes.length) mt.append(' · '); mt.append(el); };
    const span = (tag: string, t: string) => { const e = document.createElement(tag); e.textContent = t; return e; };
    const code = opts.codes?.get(it.url); if (code) add(span('span', code));
    // 1.10.2: the price on the right, the list price struck out under it
    const pr = document.createElement('div'); pr.className = 'pr';
    if (revs) {
      if (it.rating !== null && it.rating !== undefined) pr.textContent = `★ ${it.rating}`;
      if (it.reviewCount !== null && it.reviewCount !== undefined) add(span('span', `${it.reviewCount} reviews`));
    }
    if (keep.has('price') && it.price !== null) {
      pr.textContent = money(it.yourPrice ?? it.price, it.currency);
      if (it.yourPrice !== null && it.yourPrice !== undefined) pr.title = `your price; the shop's is ${money(it.price, it.currency)}`;
      if (keep.has('mrp') && it.mrp !== null && it.mrp !== undefined) pr.append(span('s', money(it.mrp, it.currency)));
    }
    if (keep.has('brand') && it.brand) add(span('span', it.brand));
    if (keep.has('sku') && it.sku && it.sku !== code) add(span('span', it.sku));
    if (keep.has('stock') && it.stock && it.stock !== 'in stock') add(span('span', it.stock));
    tx.append(nm, mt);
    const why = opts.issues?.get(it);
    if (why?.length) { const w = span('div', why.join('; ')); w.className = 'why'; tx.append(w); }
    li.append(th, tx, pr);
    const tag = (t: string, cls: string, title: string) => { const e = span('span', t); e.className = `tag ${cls}`; e.title = title; li.append(e); };
    if (it.status === 'failed') tag('failed', 'chg-up', it.error ?? 'could not be read');
    else if (it.change === 'up' || it.change === 'down') tag(`${it.change === 'up' ? '▲' : '▼'} ${money(Math.abs((it.price ?? 0) - (it.prevPrice ?? 0)), it.currency)}`, `chg-${it.change}`, `${it.change === 'up' ? 'up' : 'down'} from ${it.prevPrice ?? '?'} since the last read`);
    else if (it.change === 'new') tag('new', 'chg-new', 'not in the list at the last read of this shop');
    else if (it.review?.length) tag('check', 'chg-new', `check: ${it.review.join(', ')}`);
    if (it.url && opts.grid === '4') {
      const ed = document.createElement('button'); ed.type = 'button'; ed.className = 'ed'; ed.innerHTML = icon('edit');
      ed.title = 'Edit this product'; ed.setAttribute('aria-label', `Edit ${it.name ?? it.url}`);
      ed.addEventListener('click', () => openProductForm(it));
      li.append(ed);
    }
    if (it.url) {
      const rx = document.createElement('button'); rx.type = 'button'; rx.className = 'rx'; rx.innerHTML = icon('close');
      rx.title = 'Remove this product (later runs skip it too)'; rx.setAttribute('aria-label', `Remove ${it.name ?? it.url}`);
      rx.addEventListener('click', () => void removeRows(opts.grid, [it]));
      li.append(rx);
    }
    ul.append(li);
  }
  if (opts.grid === '4') seen4 = new Set(rowsOnPage.map((it) => it.url));
  container.append(ul);
}

/** Rows per page, "26–50 of 140", and first / previous / next / last. Hidden while everything fits on 10 rows. */
function renderPager(grid: GridId, total: number): void {
  const box = $(`pager${grid}`);
  box.innerHTML = '';
  box.hidden = total <= Math.min(...PAGE_SIZES);
  if (box.hidden) return;
  const p = pager[grid];
  const pg = pageOf(total, p.page, p.size);
  const lbl = document.createElement('label'); lbl.textContent = 'Rows ';
  const size = document.createElement('select'); size.id = `pagesize${grid}`; size.setAttribute('aria-label', 'Rows per page');
  for (const n of PAGE_SIZES) size.add(new Option(String(n), String(n), false, n === p.size));
  size.addEventListener('change', () => { p.size = Number(size.value); p.page = 0; rerender(grid); });
  lbl.appendChild(size);
  const range = document.createElement('span'); range.className = 'range'; range.textContent = `${pg.from + 1}–${pg.to} of ${total}`;
  box.append(lbl, range);
  const go = (name: 'first' | 'prev' | 'next' | 'last', label: string, to: number, off: boolean) => {
    const b = iconButton('', name, label); b.disabled = off;
    b.addEventListener('click', () => { p.page = to; rerender(grid); });
    box.appendChild(b);
  };
  go('first', 'First page', 0, pg.page === 0);
  go('prev', 'Previous page', pg.page - 1, pg.page === 0);
  go('next', 'Next page', pg.page + 1, pg.page >= pg.pages - 1);
  go('last', 'Last page', pg.pages - 1, pg.page >= pg.pages - 1);
}

/** The bar over a table while rows are ticked: how many, that the exports take them, Remove and Clear. */
function renderBulk(grid: GridId, shown: ScrapedItem[]): void {
  const picked = shown.filter((it) => ticked[grid].has(it.url));
  $(`bulk${grid}`).hidden = picked.length === 0;
  $(`bulk${grid}-n`).textContent = picked.length ? `${picked.length} ticked: only these are exported` : '';
}

/** Ticked products that are no longer in the table (removed, cleared, another page read) are forgotten. */
function keepTicked(grid: GridId, items: ScrapedItem[]): void {
  const here = new Set(items.map((it) => it.url));
  for (const u of ticked[grid]) if (!here.has(u) || removedSet.has(u)) ticked[grid].delete(u);
}

/** The "Columns" menu: the kept fields, ticked on or off (the same choice as "Data to keep": it shapes the exports too). */
function openColumns(anchor: HTMLElement): void {
  const pop = $('filter-pop');
  pop.innerHTML = '<div class="fp-h">Columns</div><div class="fp-list" id="cols-list"></div><div class="hint">A column you untick is also left out of the exports.</div><div class="fp-row fp-a"><button type="button" class="small" id="cols-done">Done</button></div>';
  const list = $('cols-list');
  for (const d of FIELD_DEFS) {
    const row = document.createElement('label');
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = fields.includes(d.key);
    box.addEventListener('change', () => setField(d.key, box.checked));
    const name = document.createElement('span'); name.textContent = d.label;
    row.append(box, name);
    list.appendChild(row);
  }
  $('cols-done').addEventListener('click', () => { pop.hidden = true; });
  placePop(pop, anchor);
}

/** Show the floating box under its button, inside the panel. */
function placePop(pop: HTMLElement, anchor: HTMLElement): void {
  const r = anchor.getBoundingClientRect();
  pop.hidden = false;
  pop.style.top = `${r.bottom + window.scrollY + 4}px`;
  pop.style.left = `${Math.max(8, Math.min(r.left + window.scrollX - 120, document.documentElement.clientWidth - pop.offsetWidth - 8))}px`;
  pop.querySelector<HTMLInputElement>('input')?.focus();
}

// ---- views (1.9.0): four numbered steps, 1 Products, 2 Scrape, 3 List, 4 Download; Settings with a Back button ----
type View = 'page' | 'scrape' | 'list' | 'download' | 'settings';
let view: View = 'page';
/** Where Back goes from Settings: the tab it was opened from. */
let backTo: View = 'page';
function showView(v: View): void {
  if (v === 'settings' && view !== 'settings') backTo = view;
  if (v === 'settings') placeCatalogueForm('settings');
  view = v;
  document.body.dataset.view = v;
  for (const x of ['page', 'scrape', 'list', 'download', 'settings'] as View[]) $(`view-${x}`).hidden = x !== v;
  $('tabbar').hidden = v === 'settings';
  $('subbar').hidden = v !== 'settings';
  $('subbar-title').textContent = 'Settings';
  for (const x of ['page', 'scrape', 'list', 'download']) $(`tab-${x}`).setAttribute('aria-selected', String(v === x));
  renderSteps();
  $('start-actions').hidden = v !== 'page' && v !== 'scrape';
  $('list-actions').hidden = v !== 'list';
  $('filter-pop').hidden = true;
  closeMenus();
  window.scrollTo(0, 0);
}

/** The step bar (1.10.2): each step's state under its name, and a tick on the steps before the one open. */
function renderSteps(): void {
  const order: View[] = ['page', 'scrape', 'list', 'download'];
  const at = order.indexOf(view);
  const run = lastCrawl?.running ? lastCrawl : null;
  const kept = lastItems.filter((it) => !removedSet.has(it.url)).length;
  let pages = 0;
  if (page?.kind === 'listing') {
    const r = rangeMode() ? productRange() : null;
    const g = r ? null : pageRange();
    pages = r ? (r.error ? 0 : r.pTo - r.pFrom + 1) : g!.error ? 0 : g!.to - g!.from + 1;
  }
  const revs = scrapeWhat === 'reviews';
  const nRev = (items: ScrapedItem[]) => items.reduce((n, it) => n + (it.reviews?.length ?? 0), 0);
  const reviewsIn = nRev(lastItems.filter((it) => !removedSet.has(it.url)));
  const reviewsOut = nRev(reviewItems());
  const c: Record<string, string> = revs ? {
    page: page?.kind === 'listing' ? `${page.listing.records.length} found` : page?.kind === 'product' ? `${page.product.reviews?.length ?? 0} reviews` : '',
    scrape: run ? 'running' : pages ? `${pages} page${pages === 1 ? '' : 's'}` : '',
    list: run ? `${run.done} of ${run.total}` : reviewsIn ? reviewsIn.toLocaleString() : 'empty',
    download: reviewsOut ? `${reviewsOut.toLocaleString()} review${reviewsOut === 1 ? '' : 's'}` : '',
  } : {
    page: page?.kind === 'listing' ? `${page.listing.records.length} found` : page?.kind === 'product' ? '1 product' : '',
    scrape: run ? 'running' : pages ? `${pages} page${pages === 1 ? '' : 's'}` : '',
    list: run ? `${run.done} of ${run.total}` : kept ? String(kept) : 'empty',
    download: export4.length ? `${export4.length} row${export4.length === 1 ? '' : 's'}` : '',
  };
  order.forEach((x, i) => { $(`c-${x}`).textContent = c[x]!; $(`tab-${x}`).classList.toggle('done', at > i); });
}

/** Step 1's page card: the site's first letter, then tags for what the page is and how it is read. */
function renderPageCard(): void {
  const host = page ? siteOf(page.url) : '';
  $('page-badge').textContent = host ? host[0]!.toUpperCase() : '';
  const tags: Array<[string, string]> = [];
  if (page?.kind === 'listing') {
    const p = paginationOf(page.listing);
    tags.push(['Collection page', '']);
    if (p.total && p.total > 1) tags.push([`Page ${p.current} of ${p.total}`, '']);
    const src = page.listing.source;
    tags.push([src === 'shopify-collection-json' ? 'Shop feed' : src === 'cards' ? 'Product cards' : 'Product links', 'gold']);
  } else if (page?.kind === 'product') tags.push(['Product page', '']);
  $('page-tags').replaceChildren(...tags.map(([t, cls]) => Object.assign(document.createElement('span'), { className: `tag ${cls}`.trim(), textContent: t })));
}

/** The ⋯, Export page and Download menus close after a choice or a click elsewhere. */
function closeMenus(except?: Element): void {
  for (const d of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) if (d !== except) d.open = false;
}

function wireViewsNav(): void {
  for (const x of ['page', 'scrape', 'list', 'download'] as View[]) $(`tab-${x}`).addEventListener('click', () => showView(x));
  $('next-scrape').addEventListener('click', () => showView('scrape'));
  $('next-download').addEventListener('click', () => showView('download'));
  $('open-settings').addEventListener('click', () => showView(view === 'settings' ? backTo : 'settings'));
  $('view-back').addEventListener('click', () => showView(backTo));
  for (const b of document.querySelectorAll<HTMLElement>('.menu-pop button, .menu-pop a')) b.addEventListener('click', () => closeMenus());
  document.addEventListener('click', (e) => closeMenus((e.target as Element).closest('details.menu') ?? undefined));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });
}

/** Table view (every column, filters, ticks) or the compact list, for both tables; remembered on this computer. */
let tableMode = false;
function setTableMode(on: boolean, save = true): void {
  tableMode = on;
  document.body.classList.toggle('table-mode', on);
  for (const id of ['mode1', 'mode4']) {
    $(id).setAttribute('aria-pressed', String(on));
    ($(id).querySelector('.mode-l') as HTMLElement).textContent = on ? 'List view' : 'Table view';
    $(id).title = on ? 'Back to the compact list' : 'Every column, with filters, sorting and ticks';
  }
  if (save) void chrome.storage.local.set({ gridMode: on ? 'table' : 'list' });
  rerender('1');
  rerender('4');
}

/** System notification (Chrome shows it even when the panel is closed or hidden). */
function notify(title: string, message: string): void {
  try {
    chrome.notifications.create({ type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message });
  } catch { /* notifications are a nicety */ }
}

function wireSteps(): void {
  $('regenerate').addEventListener('click', async () => {
    const button = $<HTMLButtonElement>('regenerate');
    button.disabled = true;
    try {
      await refresh();
    } finally {
      button.disabled = false;
    }
    showView('page');
    // the same result looks like nothing happened, so say when the page was read (in its own line: the status
    // line is rewritten by the list and the run)
    const rows = page?.kind === 'listing' ? `${page.listing.records.length} product(s)` : page?.kind === 'product' ? '1 product' : 'nothing found';
    $('regen-note').textContent = `Page read again at ${new Date().toLocaleTimeString()}: ${rows}.`;
  });
}

/** Records shown in step 1 for the current page (product: the edited one; listing: what the page says), fields applied. */
function step1Records(): ScrapedItem[] {
  if (!page) return [];
  if (page.kind === 'product') return [editedRecord(page.product)];
  if (page.kind === 'listing') return page.listing.records.map((r) => applyFields(r, fields));
  return [];
}

/** "Showing 12 of 31" when something is hidden, with Clear filters; the Undo line after a removal. */
function renderViewbar(grid: GridId, shown: number, total: number): void {
  const v = views[grid];
  const n = activeFilters(v) + (v.search.trim() ? 1 : 0);
  $(`vcount${grid}`).textContent = shown < total || n ? `Showing ${shown} of ${total}${n ? ` · ${n} filter${n === 1 ? '' : 's'} on` : ''}` : '';
  $(`clearview${grid}`).hidden = !n && !v.sort;
  $(`search${grid}-clear`).hidden = !v.search;
  const u = $(`undo${grid}`);
  u.hidden = !undo || undo.grid !== grid;
  if (undo && undo.grid === grid) $(`undo${grid}-text`).textContent = `Removed: ${undo.title}.`;
}

function rerender(grid: GridId): void {
  if (grid === '1') renderStep1();
  else { resultsKey = ''; renderResults(lastItems); }
}

function renderStep1(): void {
  renderPageCard();
  const all = step1Records();
  keepTicked('1', all);
  shown1 = applyView(tableRows(all), removedSet, views['1']);
  const recs = shown1;
  const codes = assignCodes(exportRows(recs, ticked['1']), codePrefix, true);
  renderViewbar('1', recs.length, all.length);
  // no rows to search, arrange or tick: no toolbar and no table hint
  const none = !page || page.kind === 'none';
  document.querySelector<HTMLElement>('#view-page .viewbar')!.hidden = none;
  $('hint1').hidden = none;
  if (!page || page.kind === 'none') {
    $('count1').textContent = 'No product data on this page';
    renderGrid($('grid1'), [], { status: false, empty: 'Open a product page or a collection page of a shop.', grid: '1', onPage: 0 });
    $('product-edit').hidden = true; $('banner1').hidden = true; $('page-reviews').hidden = true;
    return;
  }
  if (page.kind === 'product') {
    $('count1').textContent = `Product page · 1 record`;
    renderGrid($('grid1'), recs, { status: false, empty: all.length ? 'This product is removed or filtered out.' : '', codes, grid: '1' });
    $('product-edit').hidden = false;
    $('banner1').hidden = scrapeWhat === 'reviews';   // where each product field was read: a Products matter
    const p = page.product;
    renderPageReviews(p);
    const review = p.needsReview ?? [];
    const why = p.page ? ` Product page: ${p.page.reasons.join('; ')} (${Math.round(p.page.confidence * 100)}%).` : '';
    const check = review.length ? ` Please check: ${review.join(', ')} (missing, or read from weak markup; hover a field to see its source).` : ' Hover a field to see where its value was read.';
    $('banner1-text').textContent = `Read from ${p.sources.join(', ') || 'the page markup'} (${p.platform}).${why}${check} Edit any value below, untick photos you do not want.`;
  } else {
    const l = page.listing;
    $('count1').textContent = `${all.length} record${all.length === 1 ? '' : 's'} on this page`;
    renderGrid($('grid1'), recs, { status: false, empty: all.length ? 'No products match: change the search or the filters.' : 'No products found on this page.', codes, grid: '1', onPage: all.length });
    $('product-edit').hidden = true; $('page-reviews').hidden = true;
    const why = l.source === 'shopify-collection-json' ? 'Complete data read from the shop’s collection feed (no page visits needed).' : l.source === 'cards' ? 'Only what the product cards show (name, brand, price, list price, id, one image). Choose "Full" in Scrape settings to open each product for the description and all photos.' : 'Only product links were found here. Scrape opens each product page.';
    $('banner1').hidden = false;
    $('banner1-text').textContent = scrapeWhat === 'reviews'
      ? `Scrape opens each product’s page and reads its reviews.${l.nextPages.length ? ' More pages detected: choose them in step 2.' : ''}`
      : `${why}${l.nextPages.length ? ' More pages detected: choose them in Scrape settings.' : ''}`;
  }
}

/** At most this many listing pages in one run (each is a page load with a pause). */
const MAX_PAGE_RANGE = 500;
/** The listing whose page numbers are in the From / To boxes, so a re-render does not overwrite what the user typed. */
let pagesFor: string | null = null;

/** The listing's pagination, with a fallback for listings read before it existed. */
function paginationOf(l: ExtractedRecords): Pagination {
  return l.pagination ?? { mode: l.nextPages.length ? 'next-link' : 'none', current: 1, total: null, template: null };
}

/** The From / To page range as typed, checked against the listing. */
function pageRange(): { from: number; to: number; error: string | null } {
  const l = page?.kind === 'listing' ? page.listing : null;
  const p = l ? paginationOf(l) : null;
  const from = clamp($<HTMLInputElement>('page-from').value, 1, 99999) || 1;
  const to = clamp($<HTMLInputElement>('page-to').value, 1, 99999) || from;
  let error: string | null = null;
  if (to < from) error = '"To" is before "From".';
  else if (p?.total && to > p.total) error = `This listing has ${p.total} pages.`;
  else if (to - from + 1 > MAX_PAGE_RANGE) error = `At most ${MAX_PAGE_RANGE} pages in one run; split the range.`;
  else if (p && p.mode === 'none' && (from !== p.current || to !== p.current)) error = 'No other pages were found on this listing.';
  return { from, to, error };
}

/** Speeds remembered per website by auto speed (chrome.storage.local "speeds"). */
let speeds: unknown;
const autoSpeed = (): boolean => $<HTMLInputElement>('auto-speed').checked;
/** The speed a run of this page starts at: auto (this website's remembered speed, or fast) or the boxes below. */
function runSpeed(): Speed {
  if (autoSpeed() && page) return speedFor(speeds, new URL(page.url).hostname);
  return { concurrency: Math.max(1, Math.min(10, Number($<HTMLInputElement>('concurrency').value) || 3)), delayMs: Math.max(1, Number($<HTMLInputElement>('delay').value) || 3) * 1000 };
}

function renderStep2(): void {
  const l = page?.kind === 'listing' ? page.listing : null;
  const info = $('pagination-info');
  const fromBox = $<HTMLInputElement>('page-from');
  const toBox = $<HTMLInputElement>('page-to');
  const all = $<HTMLButtonElement>('pages-all');
  if (!l || !page) {
    info.textContent = page?.kind === 'product' ? 'A single product page has no pagination.' : '';
    fromBox.disabled = true; toBox.disabled = true; $('page-total').textContent = '';
    all.hidden = true;
    return;
  }
  const p = paginationOf(l);
  if (pagesFor !== page.url) {
    pagesFor = page.url;
    fromBox.value = String(p.current);
    toBox.value = String(p.current);
  }
  fromBox.disabled = p.mode === 'none';
  toBox.disabled = p.mode === 'none';
  if (p.total) { fromBox.max = String(p.total); toBox.max = String(p.total); } else { fromBox.removeAttribute('max'); toBox.removeAttribute('max'); }
  $('page-total').textContent = p.total ? `of ${p.total}` : '';
  all.hidden = !(p.total && p.total > 1 && p.mode !== 'none');
  all.textContent = p.total ? `All ${p.total} pages` : '';
  $('pages-this').hidden = p.mode === 'none';
  $('pages-choose').hidden = p.mode === 'none';
  info.textContent = p.mode === 'next-link'
    ? 'Pages are reached one after another through the shop\'s "Next" link, so pages before "from" are opened too.'
    : p.mode === 'click'
      ? 'Pages are reached by pressing the shop\'s page buttons in one background tab.'
      : p.mode === 'none'
        ? `No other pages were found: only this page is read.${l.loadMore ? ' It has a "Load more" button: see More options.' : ''}`
        : '';
  const note = $('pages-note');
  if (rangeMode()) {
    // a product range decides the pages: shown, not typed
    const r = productRange();
    if (!r.error) { fromBox.value = String(r.pFrom); toBox.value = String(r.pTo); }
    fromBox.disabled = true; toBox.disabled = true;
    $('pages-this').hidden = true; all.hidden = true; $('pages-choose').hidden = true;
    note.className = 'hint';
    note.textContent = r.error ? '' : `Products ${r.from}–${r.to} are on page${r.pFrom === r.pTo ? ` ${r.pFrom}` : `s ${r.pFrom}–${r.pTo}`} (${r.per} per page).`;
    return;
  }
  const range = pageRange();
  // which of This page / All / Choose… the From / To boxes match
  const which = range.from === p.current && range.to === p.current ? 'this' : p.total && range.from === 1 && range.to === p.total ? 'all' : 'choose';
  for (const w of ['this', 'all', 'choose']) $(`pages-${w}`).classList.toggle('on', which === w);
  note.className = range.error ? 'hint err' : 'hint';
  note.textContent = range.error ?? ''; // the product estimate is shown once, under "How many"
}

/** Products per listing page, in the order a run takes them (product links when product pages are opened, else the cards). */
function perPage(): number {
  if (page?.kind !== 'listing') return 0;
  return $<HTMLInputElement>('follow').checked ? page.listing.productUrls.length : page.listing.records.length;
}

const rangeMode = (): boolean => $<HTMLInputElement>('count-range').checked;

/** "Products 201 to 300", and the listing pages that hold them (positions counted page by page). */
function productRange(): { from: number; to: number; pFrom: number; pTo: number; per: number; error: string | null } {
  const from = clamp($<HTMLInputElement>('prod-from').value, 1, 999999) || 1;
  const to = clamp($<HTMLInputElement>('prod-to').value, 1, 999999) || from;
  const per = perPage();
  const p = page?.kind === 'listing' ? paginationOf(page.listing) : null;
  const pFrom = per ? Math.ceil(from / per) : 1;
  const pTo = per ? Math.ceil(to / per) : 1;
  let error: string | null = null;
  if (!per) error = 'No products on this page to count from.';
  else if (to < from) error = '"to" is before "from".';
  else if (to - from + 1 > 1000) error = 'At most 1,000 products in one run; split the range.';
  else if (p?.mode === 'none' && pTo > p.current) error = `Only this page can be read: it has ${per} products.`;
  else if (p?.total && pFrom > p.total) error = `This listing has about ${per * p.total} products.`;
  return { from, to, pFrom, pTo: p?.total ? Math.min(pTo, p.total) : pTo, per, error };
}

/** "This page only" / "All N pages": fill the From / To boxes. */
function setPages(which: 'this' | 'all'): void {
  if (page?.kind !== 'listing') return;
  const p = paginationOf(page.listing);
  $<HTMLInputElement>('page-from').value = String(which === 'all' ? 1 : p.current);
  $<HTMLInputElement>('page-to').value = String(which === 'all' ? p.total ?? p.current : p.current);
  renderStep2();
  renderPlan();
}

/** Scroll the listing / press its "Load more" button, then read the page again so the new rows appear in step 1. */
async function expandNow(): Promise<void> {
  if (page?.kind !== 'listing') return;
  const button = $<HTMLButtonElement>('expand-now');
  const rounds = clamp($<HTMLInputElement>('scroll-rounds').value, 0, 10);
  const clicks = clamp($<HTMLInputElement>('load-more').value, 0, 10);
  if (rounds === 0 && clicks === 0) { setStatus('Set "Scroll rounds" or "Load more presses" to at least 1 first.', 'muted'); return; }
  const had = page.listing.records.length;
  button.disabled = true;
  setStatus('Loading more rows on the page…');
  try {
    const r = await askPage<{ scrolls: number; clicks: number; stopped: string }>(page.tabId, 'expand', { rounds, clicks, waitMs: 1500 });
    await refresh();
    const now = page?.kind === 'listing' ? page.listing.records.length : had;
    const did = [r.scrolls ? `scrolled ${r.scrolls}×` : '', r.clicks ? `pressed "Load more" ${r.clicks}×` : ''].filter(Boolean).join(', ');
    setStatus(now > had ? `${did}: ${had} → ${now} products.` : `${did || 'Nothing to do'}: still ${now} products (${r.stopped}).`, now > had ? 'ok' : 'muted');
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), 'err');
  } finally {
    button.disabled = false;
  }
}

const clamp = (value: string, min: number, max: number): number => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));

function renderStep3(): void {
  const l = page?.kind === 'listing' ? page.listing : null;
  const follow = $<HTMLInputElement>('follow');
  const quick = $<HTMLInputElement>('how-quick');
  if (page?.kind === 'product') { follow.checked = true; follow.disabled = true; quick.disabled = true; $('follow-note').textContent = 'This is a product page: its full details are read directly.'; }
  else {
    follow.disabled = false; quick.disabled = false;
    follow.checked = !(l && l.source === 'shopify-collection-json');
    $('quick-note').textContent = l?.source === 'shopify-collection-json'
      ? 'The store\'s collection feed: names, prices, descriptions and full-size photos. Fast.'
      : l?.platform === 'myntra'
        ? 'What each Myntra card shows: name, brand, price, MRP and one photo. Fast.'
        : 'What each product card shows: name, price, list price, one photo. Fast.';
    $('follow-note').textContent = l?.platform === 'shopify'
      ? 'Adds the videos and the exact SKU, from the store\'s product feed: no tabs are opened.'
      : l?.platform === 'myntra'
        ? 'Adds every photo, the SKU and the stock from each product page. Slower.'
        : 'Adds the description, SKU, every photo at full size and the videos. Slower: each product page is opened.';
  }
  quick.checked = !follow.checked;
  const shopify = l?.platform === 'shopify';
  $<HTMLInputElement>('concurrency').disabled = shopify;
  // auto speed sets these two itself: their boxes (and labels) show only when it is off
  for (const id of ['concurrency', 'delay']) { $(id).hidden = autoSpeed(); $(id).previousElementSibling!.toggleAttribute('hidden', autoSpeed()); }
  $<HTMLInputElement>('settle').disabled = shopify;
  $('speed-summary').textContent = shopify
    ? 'This shop is Shopify: product details come from its feed, so no tabs are opened and the speed settings do not apply.'
    : autoSpeed() && page
      ? `Auto speed on ${new URL(page.url).hostname}: starts at ${runSpeed().concurrency} product pages at a time, ${runSpeed().delayMs / 1000} s between page loads${(speeds as Record<string, unknown> | undefined)?.[new URL(page.url).hostname] ? ' (what worked on your last run here)' : ''}.`
      : 'Your own speed: product pages at a time and the pause between page loads below.';
  $('speed-note').textContent = '"At a time": product pages opened together in one collapsed tab group (3 is safe; some shops block at 5 or more). "Pause": wait between page loads. "Settle wait": extra time after a page loads, for galleries that fill late.';
  $('send-wrap').hidden = !api;
  $('send-note').textContent = api ? `Each product is posted to ${api}; products already there (same SKU or URL) are skipped.` : '';
}

/** Step 4: what is on this page, then the four choices, and a Start button that says what will happen. */
function renderPlan(): void {
  renderSteps();
  const start = $<HTMLButtonElement>('start');
  const send = Boolean(api) && $<HTMLInputElement>('send-api').checked;
  $('run').hidden = page?.kind !== 'listing';
  $('what-box').hidden = !page || page.kind === 'none';   // products or reviews: on product pages too (1.12.0)
  $('estimate').textContent = '';
  $('quick-time').textContent = ''; $('follow-time').textContent = '';
  if (!page || page.kind === 'none') { $('run-what').textContent = 'Open a product page or a collection page of a shop.'; start.textContent = 'Start scraping'; return; }
  if (page.kind === 'product') {
    const upTo = reviewsPer === 500 ? 'all (up to 500)' : `up to ${reviewsPer}`;
    const hint = page.product.reviewPages;
    if (scrapeWhat === 'reviews' && hint?.kind === 'inpage') {
      // a review page (Amazon's "all reviews"): more load here, in this tab
      $('run-what').textContent = `This is a review page: ${page.product.reviews?.length ?? 0}${hint.total ? ` of ${hint.total}` : ''} reviews shown. More are loaded in this tab, ${upTo}.`;
      start.textContent = 'Load and read the reviews';
      return;
    }
    if (scrapeWhat === 'reviews' && hint?.kind === 'amazon') {
      // an Amazon product page (1.13.0): its few reviews here, the rest on its "all reviews" page
      const n = page.product.reviews?.length ?? 0;
      $('run-what').textContent = `Amazon shows ${n} review${n === 1 ? '' : 's'} on this page. Reading opens its "all reviews" page in this tab and reads ${upTo} there.`;
      start.textContent = 'Open all reviews and read';
      return;
    }
    if (scrapeWhat === 'reviews') {
      $('run-what').textContent = `This is a product page: its reviews are read, ${upTo}.`;
      start.textContent = "Read this product's reviews";
      return;
    }
    $('run-what').textContent = 'This is a product page: 1 product, with the photos you ticked above.';
    start.textContent = send ? 'Send this product to the Image Generator' : 'Add this product to the list';
    return;
  }
  const l = page.listing;
  const p = paginationOf(l);
  const n = l.records.length;
  const site = siteOf(page.url);
  const have = lastItems.filter((it) => it.status !== 'failed' && siteOf(it.url) === site).length;
  $('run-what').textContent = `This page: ${n} product${n === 1 ? '' : 's'}${p.total && p.total > 1 ? ` · the listing has ${p.total} pages` : ''}${have ? ` · your list has ${have} from this shop` : ''}.`;
  renderContinue();
  const per = perPage();
  $('prod-total').textContent = per && p.total ? `of about ${(per * p.total).toLocaleString()}` : '';
  if (rangeMode()) {
    const r = productRange();
    const note = $('howmany-note');
    note.className = r.error ? 'hint err' : 'hint';
    note.textContent = r.error ?? `${r.to - r.from + 1} products by their place in the listing; any you already have are skipped.`;
    start.textContent = r.error ? 'Start scraping' : `Scrape products ${r.from}–${r.to}`;
    if (!r.error) showEstimate(r.pTo - r.pFrom + 1, r.to - r.from + 1);
    return;
  }
  $('howmany-note').className = 'hint';
  const range = pageRange();
  const pages = range.to - range.from + 1;
  const max = Math.max(1, Number($<HTMLInputElement>('max-products').value) || 100);
  const about = n * pages;
  $('howmany-note').textContent = range.error ? '' : about > max
    ? `About ${about} products on ${pages === 1 ? 'this page' : `pages ${range.from}–${range.to}`}: the run stops at ${max}.`
    : `About ${about} products on ${pages === 1 ? 'this page' : `pages ${range.from}–${range.to}`}.`;
  const listed = new Set(lastItems.map((it) => it.url));
  const already = l.records.filter((r) => listed.has(r.url)).length;
  $('skip-note').textContent = already
    ? `${already} of the ${n} products on this page ${already === 1 ? 'is' : 'are'} already in your list. Untick to read them again: price changes are then marked in the list.`
    : 'Untick to read them again: price changes are then marked in the list.';
  const pageText = pages === 1 ? `page ${range.from}` : `pages ${range.from}–${range.to}`;
  start.textContent = range.error ? 'Start scraping' : `Scrape ${pageText}`;
  if (!range.error) showEstimate(pages, Math.min(about, max));
}

/** Step 2: how long the scrape will take, with the pages, the products, Quick / Full and the speed settings chosen. */
function showEstimate(pages: number, products: number): void {
  if (page?.kind !== 'listing') return;
  const l = page.listing;
  const est = (follow: boolean) => estimateSeconds({
    pages,
    products,
    follow,
    platform: l.platform,
    paging: paginationOf(l).mode,
    delayS: runSpeed().delayMs / 1000,
    concurrency: runSpeed().concurrency,
  });
  $('estimate').textContent = `Estimated time: ${formatDuration(est($<HTMLInputElement>('follow').checked))}`;
  // each Detail card says how long it would take
  $('quick-time').textContent = formatDuration(est(false));
  $('follow-time').textContent = formatDuration(est(true));
}

// ---- product editing (step 1, product page) ----------------------------------------------------------
/** Step 1 on a product page (1.12.0): the reviews the page shows, the first five listed, all of them to download. */
let pageReviewsFor: ExtractedProduct | null = null;
function renderPageReviews(p: ExtractedProduct): void {
  const list = p.reviews ?? [];
  $('page-reviews').hidden = list.length === 0;
  pageReviewsFor = p;
  if (!list.length) return;
  $('page-reviews-title').textContent = `Reviews on this page: ${list.length}`;
  ratingFig($('page-reviews-rating'), p.fields.rating ?? null);
  const ul = $('page-reviews-list');
  ul.innerHTML = '';
  for (const r of list.slice(0, 3)) ul.appendChild(reviewRow(r, 'li'));
  if (list.length > 3) { const li = document.createElement('li'); li.className = 'muted'; li.textContent = `and ${list.length - 3} more in the download`; ul.appendChild(li); }
}

function renderProductEdit(p: ExtractedProduct): void {
  const set = (id: string, key: keyof ExtractedProduct['fields'], value: string | number | null | undefined): void => {
    const input = $<HTMLInputElement>(id);
    input.value = value === null || value === undefined ? '' : String(value);
    const e = p.evidence?.[key];
    const review = (p.needsReview ?? []).includes(key);
    input.title = e ? `source: ${e.source} (${Math.round(e.confidence * 100)}%)${e.evidence ? ` · ${e.evidence}` : ''}` : 'not found on the page';
    input.classList.toggle('review', review);
  };
  set('name', 'name', p.fields.name);
  set('sku', 'sku', p.fields.sku);
  set('price', 'price', p.fields.price);
  set('mrp', 'mrp', p.fields.mrp);
  set('brand', 'brand', p.fields.brand);
  set('category', 'category', p.fields.category);
  const grid = $('images');
  grid.innerHTML = '';
  p.images.forEach((img, i) => {
    const label = document.createElement('label');
    label.innerHTML = `<img alt=""><input type="checkbox" checked data-i="${i}"><span class="pos">${i + 1}</span>`;
    (label.querySelector('img') as HTMLImageElement).src = img.url;
    label.title = `${img.type}${img.width ? ` · ${img.width}px` : ''}${img.reasons?.length ? `\n${img.reasons.join(' · ')}` : ''}\n${img.upgradeUrl ?? img.url}`;
    grid.appendChild(label);
  });
  grid.onchange = () => renderStep1();
  for (const id of ['name', 'sku', 'price', 'mrp', 'brand', 'category']) $(id).oninput = () => renderStep1();
  const videos = $('videos');
  videos.innerHTML = p.videos.length ? `<b>${p.videos.length} video(s)</b>` : '';
  for (const v of p.videos) { const a = document.createElement('a'); a.href = v; a.target = '_blank'; a.textContent = v; a.title = v; videos.appendChild(a); }
}

function chosenImages(p: ExtractedProduct): ExtractedProduct['images'] {
  return [...document.querySelectorAll<HTMLInputElement>('#images input:checked')].map((c) => p.images[Number(c.dataset.i)]!);
}

function editedRecord(p: ExtractedProduct): ScrapedItem {
  const num = (id: string): number | null => { const t = $<HTMLInputElement>(id).value.trim(); const n = t ? Number(t.replace(/[^\d.]/g, '')) : NaN; return Number.isFinite(n) ? n : null; };
  const str = (id: string): string | null => $<HTMLInputElement>(id).value.trim() || null;
  return applyFields(recordFor(p, chosenImages(p), {
    name: str('name'),
    sku: str('sku'),
    price: num('price'),
    mrp: num('mrp'),
    brand: str('brand'),
    category: str('category'),
  }), fields);
}

// ---- step 4: run --------------------------------------------------------------------------------------
let poll: number | null = null;

async function start(): Promise<void> {
  const button = $<HTMLButtonElement>('start');
  try {
    await startInner();
  } catch (err) {
    setStatus(`Could not start: ${err instanceof Error ? err.message : String(err)}`, 'err');
    button.disabled = false;
  }
}

/** Site permission for a collection run: asked on the click; if the browser refuses the prompt, an existing grant still counts. */
async function sitePermission(origin: string): Promise<boolean> {
  try {
    return await chrome.permissions.request({ origins: [origin] });
  } catch {
    return chrome.permissions.contains({ origins: [origin] });
  }
}

async function startInner(): Promise<void> {
  const button = $<HTMLButtonElement>('start');
  if (!page || page.kind === 'none') { setStatus('Nothing to scrape: open a product or collection page and press Read again.', 'err'); return; }
  if (!(await guardOtherSites())) { setStatus('Nothing started; the list is unchanged.', 'muted'); return; }
  const send = Boolean(api) && $<HTMLInputElement>('send-api').checked;
  const target = send ? api : '';
  if (page.kind === 'product') {
    const record = editedRecord(page.product);
    if (scrapeWhat === 'reviews') {
      // the reviews of this one product: the page's, then its site's review pages (Chrome asks to allow the site once)
      if (!(await sitePermission(`${new URL(page.url).origin}/*`))) { setStatus('Chrome did not allow this site, so its review pages cannot be read.', 'err'); return; }
      button.disabled = true;
      setStatus(`Reading reviews… up to ${reviewsPer} (the site's review pages are read one at a time).`);
      const product = page.product;
      const pauseMs = Math.max(1, Number($<HTMLInputElement>('delay').value) || 3) * 1000;
      const hint = product.reviewPages;
      reviewsTotal = hint?.kind === 'inpage' ? hint.total : null;
      if (hint?.kind === 'amazon') {
        // an Amazon product page (1.13.0): its "all reviews" page opens in this tab (the user's own sign-in), then
        // its reviews load there like on any review page
        setStatus('Opening Amazon\'s "all reviews" page in this tab…');
        const at = await openInTab(page.tabId, hint.allReviews);
        if (/\/ap\/signin/.test(at)) { setStatus('Amazon asks you to sign in: sign in in this tab, then press Read again.', 'err'); button.disabled = false; return; }
        setStatus(`Loading reviews in this tab… up to ${reviewsPer}.`);
      }
      if (hint && hint.kind !== 'inpage' && hint.kind !== 'amazon') {
        // the site's review pages: step 3 shows the reviews as each page is read
        reviewsTotal = hint.kind === 'judgeme' || hint.kind === 'myntra' ? (hint.total === null ? null : Math.min(hint.total, reviewsPer)) : null;
        liveReviews = { item: { ...record, reviews: [] }, from: product.url, pages: 0 };
        showView('list');
        showLiveReviews();
      }
      const got = hint?.kind === 'inpage' || hint?.kind === 'amazon'
        // only the open tab (the user's own page) can load these: its "show more reviews" button, pressed until enough
        ? await askPage<{ reviews: NonNullable<ScrapedItem['reviews']> }>(page.tabId, 'reviews-load', { max: reviewsPer, pauseMs: Math.round(pauseMs / 2) })
          .catch(() => ({ reviews: product.reviews ?? [] }))
        : await ask<{ reviews: NonNullable<ScrapedItem['reviews']> }>({ type: 'reviews-more', product, max: reviewsPer, delayMs: pauseMs }, 900_000)
          .catch(() => ({ reviews: product.reviews ?? [] }));
      liveReviews = null;
      record.reviews = got.reviews;
    } else {
      record.reviews = undefined;   // a products run keeps no reviews (the step 1 card downloads the page's)
    }
    button.disabled = true;
    setStatus(target ? 'Sending… the image generator downloads the photos, this can take a moment.' : 'Adding to the list…');
    const res = await ask<SendResult>({ type: 'send', api: target, record, body: bodyFor(record, chosenImages(page.product)) }, 120_000);
    const d = res.data;
    if (!res.ok) setStatus(`Failed: ${d?.message ?? d?.error ?? (res.status === 0 ? 'cannot reach the image generator' : `HTTP ${res.status}`)}`, 'err');
    else if (d.collected && d.unreachable) setStatus(`Added to the list with ${record.images.length} image(s). The image generator at ${api} is not running, so nothing was sent there; change or clear the address in Settings to hide this note.`, 'muted');
    else if (d.collected && record.reviews) setStatus(`Added to the list with ${record.reviews.length} review${record.reviews.length === 1 ? '' : 's'}.`, 'ok');
    else if (d.collected) setStatus(`Added to the list with ${record.images.length} image(s).`, 'ok');
    else setStatus(d.imported ? `Imported as ${d.product?.code ?? '?'} with ${d.images} image(s).` : `Skipped: ${d.message}`, d.imported ? 'ok' : 'muted');
    button.disabled = false;
    showView('list');
    await refreshItems();
    return;
  }
  if (!(await askScrapeAgain())) { setStatus('Nothing started; the list is unchanged.', 'muted'); return; }
  const l = page.listing;
  renderStep2();
  const products = rangeMode() ? productRange() : null;
  if (products?.error) { showView('page'); setStatus(`Products: ${products.error}`, 'err'); return; }
  const range = pageRange();
  if (range.error) { showView('page'); setStatus(`Pages: ${range.error}`, 'err'); return; }
  setStatus('Starting…');
  const origin = `${new URL(page.url).origin}/*`;
  const granted = await sitePermission(origin);
  if (!granted) { setStatus('Permission for this site was not granted; cannot open its pages. Press Start again and allow it.', 'err'); return; }
  void chrome.runtime.sendMessage({ type: 'site-allowed' });
  button.disabled = true;
  const msg: CrawlStart = {
    type: 'crawl-start',
    fields,
    api: target,
    startUrl: page.url,
    follow: scrapeWhat === 'reviews' || $<HTMLInputElement>('follow').checked,
    reviews: scrapeWhat === 'reviews' ? reviewsPer : 0,
    platform: l.platform,
    autoSpeed: autoSpeed(),
    concurrency: Math.max(1, Math.min(10, Number($<HTMLInputElement>('concurrency').value) || 3)),
    skipExisting: scrapeWhat === 'products' && $<HTMLInputElement>('skip-existing').checked,
    records: l.records,
    productUrls: l.productUrls,
    nextPages: l.nextPages,
    delayMs: Math.max(1, Number($<HTMLInputElement>('delay').value) || 3) * 1000,
    loadWaitMs: Math.round(Math.max(0, Math.min(10, Number($<HTMLInputElement>('settle').value) || 0)) * 1000),
    maxProducts: products ? products.to - products.from + 1 : Math.max(1, Number($<HTMLInputElement>('max-products').value) || 100),
    maxPages: range.to - range.from + 1,
    pageFrom: range.from,
    pageTo: range.to,
    pagination: paginationOf(l),
    scrollRounds: clamp($<HTMLInputElement>('scroll-rounds').value, 0, 10),
    loadMoreClicks: clamp($<HTMLInputElement>('load-more').value, 0, 10),
    tabId: page.tabId,
    ...(products ? { productFrom: products.from, productTo: products.to, perPage: products.per } : {}),
  };
  const res = await ask<{ ok: boolean; message?: string }>(msg);
  if (!res.ok) { setStatus(res.message ?? 'could not start', 'err'); button.disabled = false; return; }
  showView('list'); // the products arrive there
  const every = $<HTMLSelectElement>('repeat').value;
  const drop = Number($<HTMLInputElement>('drop-pct').value);
  const dropPct = Number.isFinite(drop) && drop >= 1 && drop <= 90 ? Math.round(drop) : null;
  if (every === 'day' || every === 'week') {
    const w = await ask<{ ok: boolean; message?: string; watches: Watch[] }>({ type: 'schedule-set', start: msg, every, dropPct });
    renderWatches(w.watches);
    if (!w.ok) setStatus(`Not repeated: ${w.message}`, 'err');
  }
  await watchCrawl();
}

/** The repeating runs ("watches"), listed in step 4 on every page, each with its next run and Turn off. */
function renderWatches(list: Watch[]): void {
  $('watches').hidden = list.length === 0;
  $('watches-count').textContent = `${list.length} of 10`;
  const box = $('watch-list');
  box.innerHTML = '';
  for (const w of list) {
    const next = w.next ? new Date(w.next).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'when Chrome next starts';
    const u = new URL(w.start.startUrl);
    const row = document.createElement('div');
    row.className = 'banner';
    row.dataset.id = w.id;
    row.innerHTML = '<span class="i">↻</span><span><span class="t"></span><br><button type="button" class="plain small" style="margin-top:6px">Turn off</button></span>';
    row.querySelector('.t')!.textContent = `Every ${w.every}: ${u.hostname}${u.pathname}${u.search} (pages ${w.start.pageFrom}–${w.start.pageTo}). Next run: ${next}. ${w.dropPct ? `Notifies when a price falls by ${w.dropPct}% or more.` : 'Notifies after every run.'}`;
    row.querySelector('button')!.addEventListener('click', () => void ask<Watch[]>({ type: 'schedule-off', id: w.id }).then(renderWatches));
    box.appendChild(row);
  }
}

/** "Or scrape a list of links": every http(s) link in the box, no repeats, at most 500. */
function listLinks(): string[] {
  const urls = new Set<string>();
  for (const m of $<HTMLTextAreaElement>('list-urls').value.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    try { urls.add(new URL(m[0]).toString()); } catch { /* not a link */ }
  }
  return [...urls].slice(0, 500);
}

async function startList(): Promise<void> {
  const note = $('list-note');
  const fail = (text: string) => { note.className = 'hint err'; note.textContent = text; };
  const urls = listLinks();
  if (!urls.length) { fail('Paste at least one link starting with http:// or https://.'); return; }
  // asked straight away, while the click still counts as the user's gesture
  const origins = [...new Set(urls.map((u) => `${new URL(u).origin}/*`))];
  let ok = false;
  try { ok = await chrome.permissions.request({ origins }); } catch { ok = await chrome.permissions.contains({ origins }).catch(() => false); }
  if (!ok) { fail(`Permission for ${origins.length === 1 ? 'this site' : 'these sites'} was not granted; nothing started.`); return; }
  void chrome.runtime.sendMessage({ type: 'site-allowed' });
  const send = Boolean(api) && $<HTMLInputElement>('send-api').checked;
  const msg: ListStart = {
    type: 'list-start',
    urls,
    fields,
    api: send ? api : '',
    follow: $<HTMLInputElement>('list-full').checked,
    reviews: scrapeWhat === 'reviews' ? reviewsPer : 0,
    skipExisting: scrapeWhat === 'products' && $<HTMLInputElement>('skip-existing').checked,
    maxProducts: 1000,
    concurrency: Math.max(1, Math.min(10, Number($<HTMLInputElement>('concurrency').value) || 3)),
    delayMs: Math.max(1, Number($<HTMLInputElement>('delay').value) || 3) * 1000,
    loadWaitMs: Math.round(Math.max(0, Math.min(10, Number($<HTMLInputElement>('settle').value) || 0)) * 1000),
  };
  const res = await ask<{ ok: boolean; message?: string }>(msg);
  if (!res.ok) { fail(res.message ?? 'could not start'); return; }
  showView('list');
  note.className = 'hint';
  note.textContent = `${urls.length} link${urls.length === 1 ? '' : 's'} on ${origins.length} site${origins.length === 1 ? '' : 's'}: scraping…`;
  await watchCrawl();
}

/** When this panel first saw the current run going: the pace so far gives the time left. */
let runSeenAt: number | null = null;

function renderProgress(s: CrawlState): void {
  $('progress').hidden = false;
  if (s.running) runSeenAt ??= Date.now(); else runSeenAt = null;
  const left = runSeenAt ? timeLeft(Date.now() - runSeenAt, s.done, s.total) : null;
  $('progress').classList.toggle('done', !s.running);
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  $('bar').style.width = `${pct}%`;
  const ready = s.items.filter((it) => it.status !== 'failed').length;
  const nRev = s.items.reduce((k, it) => k + (it.reviews?.length ?? 0), 0);
  $('run-title').textContent = s.running ? (s.total ? `Reading product ${Math.min(s.done + 1, s.total)} of ${s.total}` : 'Reading the listing…')
    : scrapeWhat === 'reviews' && nRev ? `${nRev} review${nRev === 1 ? '' : 's'} from ${ready} product${ready === 1 ? '' : 's'}` : `${ready} product${ready === 1 ? '' : 's'} ready`;
  $('run-count').textContent = s.total ? `${s.done} of ${s.total} products` : '';
  $('run-left').textContent = left !== null ? `${formatDuration(left)} left` : '';
  $('run-download').hidden = s.running;
  $('progress-text').textContent = `added ${s.imported} · skipped ${s.skipped} · failed ${s.failed.length} · ${s.pages} listing page(s)`;
  $('progress-current').textContent = s.current ? `Now: ${s.current}` : '';
  // text nodes, not innerHTML: a failed address or error can come from the page being read
  $('progress-failed').replaceChildren(...s.failed.slice(-5).flatMap((f, i) => [...(i ? [document.createElement('br')] : []), f.url, document.createElement('br'), `\u00a0\u00a0${f.error}`]));
  $('progress-message').textContent = s.message;
  $<HTMLButtonElement>('stop').disabled = !s.running;
  $<HTMLButtonElement>('start').disabled = s.running;
  $('grid4').classList.toggle('loading', s.running);
  if (s.running) setStatus('Scraping in progress (you can close this panel).');
  else setStatus(`Scraping ${s.message}.`, 'ok');
  takeState(s);
  if (!s.running && poll !== null) {
    clearInterval(poll); poll = null; void afterRunAi();
    // a Reviews run ends on its download (1.12.0)
    if (scrapeWhat === 'reviews' && s.items.some((it) => it.reviews?.length)) { tab = 'reviews'; showView('download'); renderPreview(); }
  }
}

async function watchCrawl(): Promise<void> {
  const tick = async () => renderProgress(await ask<CrawlState>({ type: 'crawl-status' }));
  await tick();
  if (poll === null) poll = window.setInterval(tick, 1500);
}

let resultsKey = '';

// ---- questions the panel asks: one dialog ----------------------------------------------------------------
interface Choice { label: string; value: string; primary?: boolean }

/** Ask with the panel's own dialog; resolves with the chosen value, or `dismissed` when closed with Esc. */
function choose(title: string, text: string, choices: Choice[], dismissed = 'cancel'): Promise<string> {
  const dialog = $<HTMLDialogElement>('modal');
  if (dialog.open) dialog.close();
  $('modal-title').textContent = title;
  $('modal-text').textContent = text;
  const box = $('modal-actions');
  box.innerHTML = '';
  return new Promise((resolve) => {
    for (const c of choices) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = c.label;
      b.dataset.value = c.value;
      if (!c.primary) b.className = 'plain';
      b.addEventListener('click', () => dialog.close(c.value));
      box.appendChild(b);
    }
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue || dismissed), { once: true });
    dialog.showModal();
    box.querySelector<HTMLButtonElement>('button:not(.plain)')?.focus();
  });
}

// ---- the list and the website in front of the user ------------------------------------------------------
const siteOf = (u: string): string => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
/** Websites for which the user chose to keep other websites' products in the list (this panel session). */
const keptTogether = new Set<string>();

/** Products in the list that come from another website than the page in front of the user. */
function otherSiteItems(): { count: number; sites: string[]; here: string } {
  const here = page ? siteOf(page.url) : '';
  const others = here ? lastItems.filter((it) => siteOf(it.url) !== here) : [];
  return { count: others.length, sites: [...new Set(others.map((it) => siteOf(it.url)))], here };
}

/** The notice above the steps: the list still holds another website's products. */
function renderListNotice(): void {
  const o = otherSiteItems();
  const show = o.count > 0 && Boolean(o.here) && !keptTogether.has(o.here);
  $('list-notice').hidden = !show;
  if (show) $('list-notice-text').textContent = `The list still holds ${o.count} product${o.count === 1 ? '' : 's'} from ${o.sites.join(', ')}. You are now on ${o.here}: clear the list to keep this website's data apart, or keep both.`;
}

/** Empty the list after the user confirms. Downloaded files are not touched. */
async function clearList(): Promise<boolean> {
  const n = lastItems.length;
  if (!n) return true;
  const sites = [...new Set(lastItems.map((it) => siteOf(it.url)))];
  const answer = await choose('Clear the scraped list?', `${n} product${n === 1 ? '' : 's'} from ${sites.join(', ')} will be removed from the list. Files you already downloaded are not affected.`, [
    { label: 'Cancel', value: 'cancel' },
    { label: 'Clear the list', value: 'clear', primary: true },
  ]);
  if (answer !== 'clear') return false;
  await chrome.runtime.sendMessage({ type: 'items-clear' });
  await refreshItems();
  renderListNotice();
  setStatus('The list is empty.', 'ok');
  return true;
}

/** Before a run on a website while the list holds another website's products: clear, keep both, or stop. */
async function guardOtherSites(): Promise<boolean> {
  const o = otherSiteItems();
  if (!o.count || keptTogether.has(o.here)) return true;
  const answer = await choose('The list has another website’s data', `It holds ${o.count} product${o.count === 1 ? '' : 's'} from ${o.sites.join(', ')}. Clear it before scraping ${o.here}, or add this website's products to the same list?`, [
    { label: 'Cancel', value: 'cancel' },
    { label: 'Keep and add', value: 'keep' },
    { label: 'Clear and start', value: 'clear', primary: true },
  ]);
  if (answer === 'keep') { keptTogether.add(o.here); renderListNotice(); return true; }
  if (answer !== 'clear') return false;
  await chrome.runtime.sendMessage({ type: 'items-clear' });
  await refreshItems();
  renderListNotice();
  return true;
}

/** Set while "Continue" starts the next products: adding to the list is the point, so nothing is asked. */
let continuing = false;

/** Scraping again while the list has products: clear it first, or add to it. */
async function askScrapeAgain(): Promise<boolean> {
  const n = lastItems.length;
  if (!n || continuing || otherSiteItems().count) return true;
  const answer = await choose('Your list already has products', `It holds ${n} product${n === 1 ? '' : 's'}. Clear it and scrape again, or add this scrape to the list?`, [
    { label: 'Cancel', value: 'cancel' },
    { label: 'Add to the list', value: 'add' },
    { label: 'Clear and scrape again', value: 'clear', primary: true },
  ]);
  if (answer === 'add') return true;
  if (answer !== 'clear') return false;
  await chrome.runtime.sendMessage({ type: 'items-clear' });
  await refreshItems();
  return true;
}

/** Count this successful download on this device; true when its dialog should carry the one rating request. */
async function countDownload(): Promise<boolean> {
  try {
    const stored = await chrome.storage.local.get(REVIEW_KEY);
    const { state, ask } = reviewAfterDownload(parseReviewState(stored[REVIEW_KEY]));
    await chrome.storage.local.set({ [REVIEW_KEY]: state });
    return ask;
  } catch {
    return false; // storage unavailable: never ask rather than ask repeatedly
  }
}

/** After a file was saved: download more / another format, or close. On the second download ever, also "Rate it". */
async function afterDownload(what: string): Promise<void> {
  const rate = await countDownload();
  const answer = await choose('Download complete', `${what} Do you want to download more data or another format?${rate ? `\n\n${REVIEW_TEXT}` : ''}`, [
    ...(rate ? [{ label: 'Rate it ★', value: 'rate' }] : []),
    { label: 'Close', value: 'close' },
    { label: 'Continue', value: 'continue', primary: true },
  ], 'close');
  if (answer === 'rate') {
    void chrome.tabs.create({ url: REVIEW_URL });
    return;
  }
  if (answer !== 'continue') return;
  if (lastItems.length) {
    showView('download');
    setStatus('Choose another format, or go to step 1 to scrape more.', 'muted');
  } else {
    showView('page');
    $<HTMLDetailsElement>('export-page').open = true;
    setStatus('Choose another format under Export page, or scrape more pages.', 'muted');
  }
}

/** The background's answer: the list and the removed products. */
/** The last run, kept so the "Continue" offer can be shown again when the panel comes back to the same page. */
let lastCrawl: CrawlState | null = null;

/** After a run that stopped at "stop after N products": say which products are in the list and offer the next N. */
function renderContinue(): void {
  const box = $('continue-box');
  const done = lastCrawl?.range;
  if (done && !lastCrawl?.running && page?.kind === 'listing' && page.url === done.startUrl) {
    const n = done.to - done.from + 1;
    $('continue-text').textContent = `Done: products ${done.from}–${done.to} of this listing are in your list (any you already had were skipped).`;
    $('continue-run').textContent = `Next: products ${done.to + 1}–${done.to + n}`;
    box.hidden = false;
    return;
  }
  const lim = lastCrawl?.limit;
  if (!lim || lastCrawl?.running || page?.kind !== 'listing' || page.url !== lim.startUrl) { box.hidden = true; return; }
  const site = siteOf(lim.startUrl);
  const have = lastItems.filter((it) => it.status !== 'failed' && siteOf(it.url) === site).length;
  const total = paginationOf(page.listing).total;
  $('continue-text').textContent = `Stopped at your limit: your list now has ${have} product${have === 1 ? '' : 's'} from this shop (read up to page ${lim.lastPage}${total ? ` of ${total}` : ''}). The next run adds products ${have + 1}–${have + lim.max}, skipping the ones you have.`;
  $('continue-run').textContent = `Continue: products ${have + 1}–${have + lim.max}`;
  box.hidden = false;
}

/** Same settings, from the last page read, with products already in the list skipped. */
async function continueRun(): Promise<void> {
  const done = lastCrawl?.range;
  if (done) {
    const n = done.to - done.from + 1;
    $<HTMLInputElement>('count-range').checked = true;
    $<HTMLInputElement>('prod-from').value = String(done.to + 1);
    $<HTMLInputElement>('prod-to').value = String(done.to + n);
    $<HTMLInputElement>('skip-existing').checked = true;
    renderStep2();
    renderPlan();
    $('continue-box').hidden = true;
    continuing = true;
    try { await start(); } finally { continuing = false; }
    return;
  }
  const lim = lastCrawl?.limit;
  if (!lim) return;
  $<HTMLInputElement>('count-max').checked = true;
  $<HTMLInputElement>('page-from').value = String(lim.lastPage);
  $<HTMLInputElement>('page-to').value = String(Math.max(lim.lastPage, Number($<HTMLInputElement>('page-to').value) || lim.pageTo));
  $<HTMLInputElement>('max-products').value = String(lim.max);
  $<HTMLInputElement>('skip-existing').checked = true;
  renderStep2();
  renderPlan();
  $('continue-box').hidden = true;
  continuing = true;
  try { await start(); } finally { continuing = false; }
}

function takeState(s: CrawlState): void {
  lastCrawl = s;
  const next = new Set(s.removed ?? []);
  const changed = next.size !== removedSet.size || [...next].some((u) => !removedSet.has(u));
  removedSet = next;
  renderResults(s.items);
  renderSteps();
  if (changed) renderStep1(); // e.g. Clear list forgets removed products: the page table shows them again
  renderContinue();
}

function renderResults(items: ScrapedItem[]): void {
  lastItems = items;
  renderListNotice();
  const v = views['4'];
  const key = `${scrapeWhat}:${listRevision}:${items.length}:${items[0]?.at ?? 0}:${items[0]?.status ?? ''}:${fields.join(',')}:${codePrefix}:${removedSet.size}:${JSON.stringify(v)}:${markup.kind}${markup.value}:${onlyIssues}`;
  if (key === resultsKey) return; // nothing changed: keep the DOM (and memory) as it is
  resultsKey = key;
  keepTicked('4', items);
  const all = applyView(tableRows(items), removedSet, v);
  const checked = checkRows(all, fields);
  const issues = new Map(all.map((it, i) => [it, checked.issues[i]!]));
  const flagged = checked.issues.some((r) => r.length);
  if (!flagged) onlyIssues = false;
  const shown = onlyIssues ? all.filter((it) => issues.get(it)!.length) : all;
  $('checks').hidden = all.length === 0;
  $('checks').classList.toggle('clean', !flagged);
  $('checks-text').textContent = onlyIssues ? `Showing only the ${shown.length} row${shown.length === 1 ? '' : 's'} that need a look; the downloads take these rows too.` : checkSummary(checked);
  $('checks-show').hidden = !flagged;
  $('checks-show').textContent = onlyIssues ? 'Show all' : 'Show them';
  export4 = forExport(pickRows(shown, ticked['4'], rowsPick), { pageTable: false, sorted: Boolean(v.sort) });
  renderRowsPick(shown);
  renderViewbar('4', shown.length, items.length);
  $('count4').textContent = items.length ? `${items.length} records scraped` : 'No records yet';
  $('again').hidden = !items.length;
  $('again-text').textContent = `Your list has ${items.length} product${items.length === 1 ? '' : 's'}.`;
  $('count-dl').textContent = export4.length ? `${export4.length} row${export4.length === 1 ? '' : 's'} to download` : items.length ? 'No rows match the search and filters in step 3.' : 'Nothing to download yet: scrape some products in step 2.';
  $<HTMLButtonElement>('clear').disabled = items.length === 0;
  const codes = assignCodes(export4, codePrefix);
  renderGrid($('grid4'), shown, { status: true, empty: items.length ? 'No products match: change the search or the filters.' : 'Scraped products appear here, newest first.', codes, grid: '4', issues: onlyIssues ? issues : undefined });
  renderStats(items);
  if (scrapeWhat === 'reviews') renderReviews3();
  renderSteps();
  renderPreview();
}

/** Step 3's counts (1.10.2): cheaper, dearer and new since the last read; hidden while nothing changed. */
function renderStats(items: ScrapedItem[]): void {
  const n = { down: 0, up: 0, new: 0 };
  for (const it of items) if (!removedSet.has(it.url) && (it.change === 'down' || it.change === 'up' || it.change === 'new')) n[it.change]++;
  $('stats').hidden = !(n.down || n.up || n.new);
  for (const k of ['down', 'up', 'new'] as const) {
    const el = $(`stat-${k}`);
    const b = el.querySelector('b')!;
    const grew = n[k] > Number(b.textContent);
    b.textContent = String(n[k]);
    if (grew) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
  }
}

/** Step 2 (1.12.0): scrape products, or each product's reviews (product pages read in full, then the site's review pages). */
let scrapeWhat: 'products' | 'reviews' = 'products';
/** A review page's total, for the progress line while its reviews load. */
let reviewsTotal: number | null = null;
/** The product whose reviews are being read (1.13.0): step 3 shows it, growing page by page, until it is saved. */
let liveReviews: { item: ScrapedItem; from: string; pages: number } | null = null;   // `from`: the page's address, as the progress names it
function showLiveReviews(): void {
  const live = liveReviews!;
  lastItems = [live.item, ...lastItems.filter((x) => x.url !== live.item.url)];
  renderReviews3(); renderSteps();
}
let reviewsPer = 50;
function setWhat(what: 'products' | 'reviews'): void {
  scrapeWhat = what;
  document.body.dataset.what = what;
  $('l-list').textContent = what === 'reviews' ? 'Reviews' : 'List';
  if ((tab === 'reviews') !== (what === 'reviews')) tab = null;
  $('what-products').classList.toggle('on', what === 'products');
  $('what-reviews').classList.toggle('on', what === 'reviews');
  $('detail-q').hidden = what === 'reviews';
  $('reviews-q').hidden = what !== 'reviews';
  renderStep2(); renderPlan();
  renderStep1(); resultsKey = ''; renderResults(lastItems);
}

/** Step 3 in Reviews (1.12.0): the stars and words the reviews are narrowed to; step 4's files take the same reviews. */
let rStars = '';
let rSearch = '';
const SHOW_REVIEWS = 300;
/** Every review already shown once (product URL and place), so only the ones a run just read slide in. */
let seenReviews: Set<string> | null = null;
type Review = NonNullable<ScrapedItem['reviews']>[number];
/** The search words in a review's title or text, or its product's name. */
const mentions = (r: Review, it: ScrapedItem, q: string): boolean => !q || [r.title, r.text, it.name].some((t) => t?.toLowerCase().includes(q));
/** The list's products with only the reviews step 3 shows; products left without reviews are left out. */
function reviewItems(): ScrapedItem[] {
  const q = rSearch.trim().toLowerCase();
  const out: ScrapedItem[] = [];
  for (const it of lastItems) {
    if (removedSet.has(it.url) || !it.reviews?.length) continue;
    const reviews = it.reviews.filter((r) => (!rStars || Math.round(r.stars ?? 0) === Number(rStars)) && mentions(r, it, q));
    if (reviews.length) out.push({ ...it, reviews });
  }
  return out;
}
/** A rating as five stars, the filled ones in the star colour, read out as "4 out of 5 stars". */
function starsHtml(n: number | null): string {
  if (n === null) return '';
  const k = Math.max(0, Math.min(5, Math.round(n)));
  return `<span class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(k)}<span class="off">${'★'.repeat(5 - k)}</span></span>`;
}
/** A product's rating as a figure with one star before it; nothing when the shop shows none. */
function ratingFig(el: HTMLElement, rating: number | null): void {
  el.textContent = '';
  if (rating === null) return;
  const shown = rating.toLocaleString(undefined, { maximumFractionDigits: 1 });
  el.innerHTML = '<span class="stars" aria-hidden="true">★</span> ';
  el.append(shown);
  el.setAttribute('aria-label', `rated ${shown} out of 5`);
}
/** Past about four lines a review's text folds, with More to open it. */
const LONG_REVIEW = 260;
/** One review as a ledger row: stars and title, the text (a long one folded), then the date and the verified mark. */
function reviewRow(r: Review, tag: 'div' | 'li'): HTMLElement {
  const row = document.createElement(tag);
  row.innerHTML = `<div class="rhead">${starsHtml(r.stars)}<b></b></div>`;
  row.querySelector('b')!.textContent = r.title ?? '';
  if (r.text) {
    const p = document.createElement('p'); p.className = 'rtext'; p.textContent = r.text;
    row.append(p);
    if (r.text.length > LONG_REVIEW || r.text.split('\n').length > 4) {
      p.classList.add('clamp');
      const more = document.createElement('button');
      more.type = 'button'; more.className = 'rmore'; more.textContent = 'More'; more.setAttribute('aria-expanded', 'false');
      more.addEventListener('click', () => {
        const open = !p.classList.toggle('clamp');
        more.textContent = open ? 'Less' : 'More'; more.setAttribute('aria-expanded', String(open));
      });
      row.append(more);
    }
  }
  // customers' photos (1.13.0): small squares that open the photo in a tab
  if (r.photos?.length) {
    const pics = document.createElement('div'); pics.className = 'rphotos';
    r.photos.forEach((u, i) => {
      const a = Object.assign(document.createElement('a'), { href: u, target: '_blank', rel: 'noopener noreferrer' });
      a.setAttribute('aria-label', `Customer photo ${i + 1} of ${r.photos!.length}`);
      a.append(Object.assign(document.createElement('img'), { src: u, alt: '', loading: 'lazy', decoding: 'async' }));
      pics.append(a);
    });
    row.append(pics);
  }
  const meta = document.createElement('div'); meta.className = 'rmeta';
  const when = showDate(r.date);
  if (when) meta.append(Object.assign(document.createElement('span'), { textContent: when }));
  if (r.verified) meta.append(Object.assign(document.createElement('span'), { className: 'vf', textContent: 'Verified purchase' }));
  if (meta.childNodes.length) row.append(meta);
  return row;
}
/** A copy button says it worked in its own label for a moment. */
function copiedFlash(b: HTMLButtonElement): void {
  if (!b.dataset.label) b.dataset.label = b.textContent ?? '';
  b.textContent = 'Copied';
  window.clearTimeout(Number(b.dataset.t));
  b.dataset.t = String(window.setTimeout(() => { b.textContent = b.dataset.label ?? ''; delete b.dataset.label; }, 1500));
}
/** The spreadsheet preview of the reviews (not the file): columns empty in every row left out, the long link last. */
function previewColumns<T extends { header: string[]; rows: unknown[][] }>(t: T): T {
  const keep = t.header.map((_, i) => i).filter((i) => t.rows.some((r) => r[i] !== null && r[i] !== undefined && r[i] !== ''));
  const order = [...keep.filter((i) => t.header[i] !== 'product_url'), ...keep.filter((i) => t.header[i] === 'product_url')];
  return { ...t, header: order.map((i) => t.header[i]!), rows: t.rows.map((r) => order.map((i) => r[i])) };
}
/** Back to every review: no stars chosen, no search. */
function clearReviewFilters(): void {
  rStars = ''; rSearch = '';
  $<HTMLInputElement>('rsearch').value = '';
  for (const o of document.querySelectorAll<HTMLButtonElement>('#rstars button')) o.classList.toggle('on', o.dataset.s === '');
  renderReviews3(); renderSteps(); renderPreview();
}
/** Step 3 in Reviews: the review ledger. Each product's name and rating, then its reviews as rows (the first 300; the files hold all). */
function renderReviews3(): void {
  const items = reviewItems();
  const n = items.reduce((k, it) => k + it.reviews!.length, 0);
  const all = lastItems.filter((it) => !removedSet.has(it.url) && it.reviews?.length);
  const total = all.reduce((k, it) => k + it.reviews!.length, 0);
  $('count4').textContent = total ? `${total.toLocaleString()} review${total === 1 ? '' : 's'} of ${all.length.toLocaleString()} product${all.length === 1 ? '' : 's'}` : 'No reviews yet';
  $('count-dl').textContent = n ? `${n.toLocaleString()} review${n === 1 ? '' : 's'} to download` : 'Nothing to download yet: scrape reviews in step 2.';
  // the stars filter says how many reviews each choice holds (the search applied)
  const q = rSearch.trim().toLowerCase();
  const counts = [0, 0, 0, 0, 0, 0];
  for (const it of all) for (const r of it.reviews!) if (mentions(r, it, q)) { counts[0]!++; const k = Math.round(r.stars ?? 0); if (k >= 1 && k <= 5) counts[k]!++; }
  for (const b of document.querySelectorAll<HTMLButtonElement>('#rstars button')) {
    const st = b.dataset.s!;
    const k = counts[st ? Number(st) : 0]!;
    b.innerHTML = `${st ? `${st}★` : 'All'}<span class="n">${k.toLocaleString()}</span>`;
    b.setAttribute('aria-label', `${st ? `${st} star${st === '1' ? '' : 's'}` : 'All'}: ${k} review${k === 1 ? '' : 's'}`);
    b.setAttribute('aria-pressed', String(st === rStars));
    b.disabled = !k && st !== rStars;
  }
  const before = seenReviews;
  seenReviews = new Set(all.flatMap((it) => it.reviews!.map((_, i) => `${it.url}#${i}`)));
  const list = $('rlist');
  list.innerHTML = '';
  if (!n) {
    // empty, reading, or nothing matches: say which, and the one way on
    const e = document.createElement('div'); e.className = 'rempty';
    const stars = rStars ? `${rStars} star${rStars === '1' ? '' : 's'}` : '';
    const words = rSearch.trim();
    const [head, line, action] = total
      ? ['No reviews match', stars && words ? `No review with ${stars} mentions “${words}”.` : stars ? `No review has ${stars}.` : `No review mentions “${words}”.`, 'Clear filters']
      : lastCrawl?.running ? ['Reading reviews', 'They appear here as each product is read.', '']
        : ['No reviews yet', 'Reviews you scrape appear here, under their product. Choose how many in step 2, then scrape.', 'Go to step 2'];
    e.innerHTML = '<b></b><p></p>';
    e.querySelector('b')!.textContent = head;
    e.querySelector('p')!.textContent = line;
    if (action) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'plain small'; b.textContent = action;
      b.addEventListener('click', () => (total ? clearReviewFilters() : showView('scrape')));
      e.append(b);
    }
    list.append(e);
    return;
  }
  let left = SHOW_REVIEWS;
  let fresh = 0;
  for (const it of items) {
    if (left <= 0) break;
    const h = document.createElement('div'); h.className = 'rgroup';
    h.innerHTML = '<b></b><span class="fig"></span><span class="muted"></span>';
    h.querySelector('b')!.textContent = it.name ?? it.url;
    h.querySelector('b')!.title = it.name ?? it.url;
    ratingFig(h.querySelector('.fig')!, it.rating ?? null);
    h.querySelector('.muted')!.textContent = `${it.reviews!.length} review${it.reviews!.length === 1 ? '' : 's'}`;
    list.append(h);
    const read = lastItems.find((x) => x.url === it.url)!.reviews!;
    for (const r of it.reviews!.slice(0, left)) {
      left--;
      const c = reviewRow(r, 'div');
      c.classList.add('rcard');
      // read since the last look: it rises into place, 30ms after the one before (ten at most)
      if (before && !before.has(`${it.url}#${read.indexOf(r)}`)) { c.classList.add('in'); c.style.animationDelay = `${Math.min(fresh++, 9) * 30}ms`; }
      list.append(c);
    }
  }
  if (n > SHOW_REVIEWS) { const e = document.createElement('p'); e.className = 'muted'; e.textContent = `Showing the first ${SHOW_REVIEWS} of ${n.toLocaleString()} reviews; the downloads hold all ${n.toLocaleString()}.`; list.append(e); }
}

/** Step 4's row choice (1.10.2): All, Ticked (the default once rows are ticked) or Changed. */
let rowsPick: RowsPick = 'auto';
function renderRowsPick(shown: ScrapedItem[]): void {
  const nTicked = shown.filter((it) => ticked['4'].has(it.url)).length;
  const nChanged = pickRows(shown, ticked['4'], 'changed').length;
  const on = rowsPick === 'auto' ? (nTicked ? 'ticked' : 'all') : rowsPick;
  const label: Record<string, string> = { all: `All ${shown.length}`, ticked: `Ticked ${nTicked}`, changed: `Changed ${nChanged}` };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#rows-pick button')) {
    const w = b.dataset.rows!;
    b.textContent = label[w]!;
    b.classList.toggle('on', w === on);
    b.disabled = (w === 'ticked' && !nTicked) || (w === 'changed' && !nChanged);
  }
  $('rows-pick').hidden = shown.length === 0;
}

// ---- removing a row, and Undo -------------------------------------------------------------------------------
/** Remove products (one row's ✕, or every ticked row); one Undo brings them all back. */
async function removeRows(grid: GridId, items: ScrapedItem[]): Promise<void> {
  const entries: Array<{ url: string; item: ScrapedItem | null; index: number }> = [];
  try {
    for (const it of items) {
      const res = await ask<{ ok: boolean; item: ScrapedItem | null; index: number }>({ type: 'items-remove', url: it.url });
      removedSet.add(it.url);
      ticked[grid].delete(it.url);
      entries.push({ url: it.url, item: res.item, index: res.index });
    }
  } catch (err) { setStatus(`Could not remove: ${err instanceof Error ? err.message : String(err)}`, 'err'); }
  if (entries.length) undo = { entries, grid, title: entries.length === 1 ? (items[0]?.name ?? entries[0]!.url) : `${entries.length} products` };
  await refreshItems();
  renderStep1();
  renderPlan();
}

async function undoRemove(): Promise<void> {
  if (!undo) return;
  const u = undo;
  undo = null;
  // last removed first: each one goes back to the place it had when it was taken out
  for (const e of [...u.entries].reverse()) {
    await ask({ type: 'items-restore', url: e.url, item: e.item, index: e.index });
    removedSet.delete(e.url);
  }
  await refreshItems();
  renderStep1();
  renderPlan();
}

/** Search, filters and sort back to none for one table. */
function resetView(grid: GridId): void {
  views[grid] = emptyView();
  $<HTMLInputElement>(`search${grid}`).value = '';
  rerender(grid);
}

// ---- the filter of one column: a small box under its header -----------------------------------------------
/** The rows a table is built from (before its view), with "your price" filled in. */
/** The rows a table shows and exports: one per variant when Variants is ticked, with your price. */
const tableRows = (items: ScrapedItem[]): ScrapedItem[] => withYourPrice(fields.includes('variants') ? variantRows(items) : items, markup);
/** One entry per product (the photo ZIP and the catalogue), with your price. */
const productRows = (items: ScrapedItem[]): ScrapedItem[] => (fields.includes('variants') ? withYourPrice(productsOf(items), markup) : items);
const gridItems = (grid: GridId): ScrapedItem[] => tableRows(grid === '1' ? step1Records() : lastItems);

function openFilter(grid: GridId, key: string, label: string, anchor: HTMLElement): void {
  const pop = $('filter-pop');
  const v = views[grid];
  const f: Filter = v.filters[key] ?? {};
  const isNum = VIEW_COLS[key]?.kind === 'number';
  // a text column whose values repeat (category, brand, website …) gets a list to tick, several at once
  const options = isNum ? null : valueOptions(gridItems(grid), removedSet, v, key);
  pop.innerHTML = `<div class="fp-h">Filter: ${label}</div>${isNum
    ? '<div class="fp-row"><input type="number" id="fp-min" placeholder="min"><span>to</span><input type="number" id="fp-max" placeholder="max"></div>'
    : options
      ? '<div class="fp-row"><input type="text" id="fp-find" placeholder="Find in the list…"></div><div class="fp-row fp-links"><button class="link" id="fp-all">Select all</button><button class="link" id="fp-none">Clear ticks</button><span class="muted" id="fp-n"></span></div><div class="fp-list" id="fp-list"></div>'
      : '<div class="fp-row"><input type="text" id="fp-contains" placeholder="contains…"></div>'}
    <div class="fp-row"><select id="fp-presence"><option value="any">Any value</option><option value="has">Has a value</option><option value="empty">Empty</option></select></div>
    <div class="fp-row fp-a"><button class="plain small" id="fp-clear">Clear</button><button class="small" id="fp-done">Done</button></div>`;
  const num = (id: string) => { const t = $<HTMLInputElement>(id).value.trim(); return t === '' || !Number.isFinite(Number(t)) ? null : Number(t); };
  const ticked = new Set(f.values ?? []);
  const apply = () => {
    const next: Filter = { presence: $<HTMLSelectElement>('fp-presence').value as Filter['presence'] };
    if (isNum) { next.min = num('fp-min'); next.max = num('fp-max'); }
    else if (options) { if (ticked.size) next.values = [...ticked]; }
    else next.contains = $<HTMLInputElement>('fp-contains').value;
    if (filterActive(next)) v.filters[key] = next; else delete v.filters[key];
    rerender(grid);
  };
  if (options) {
    const list = $('fp-list');
    const paint = () => {
      const q = $<HTMLInputElement>('fp-find').value.trim().toLowerCase();
      list.innerHTML = '';
      for (const o of options) {
        if (q && !o.value.toLowerCase().includes(q)) continue;
        const row = document.createElement('label');
        const box = document.createElement('input'); box.type = 'checkbox'; box.checked = ticked.has(o.value);
        box.addEventListener('change', () => { if (box.checked) ticked.add(o.value); else ticked.delete(o.value); count(); apply(); });
        const name = document.createElement('span'); name.textContent = o.value; name.title = o.value;
        const n = document.createElement('span'); n.className = 'muted'; n.textContent = `(${o.count})`;
        row.append(box, name, n);
        list.appendChild(row);
      }
      if (!list.childElementCount) list.innerHTML = '<div class="muted">No value matches.</div>';
    };
    const count = () => { $('fp-n').textContent = ticked.size ? `${ticked.size} ticked` : ''; };
    const shownValues = () => { const q = $<HTMLInputElement>('fp-find').value.trim().toLowerCase(); return options.map((o) => o.value).filter((x) => !q || x.toLowerCase().includes(q)); };
    $('fp-find').addEventListener('input', paint); // narrows the list only; ticking is what filters the rows
    $('fp-all').addEventListener('click', () => { for (const x of shownValues()) ticked.add(x); paint(); count(); apply(); });
    $('fp-none').addEventListener('click', () => { ticked.clear(); paint(); count(); apply(); });
    paint(); count();
  } else if (isNum) {
    $<HTMLInputElement>('fp-min').value = String(f.min ?? ''); $<HTMLInputElement>('fp-max').value = String(f.max ?? '');
    for (const id of ['fp-min', 'fp-max']) $(id).addEventListener('input', apply);
  } else {
    $<HTMLInputElement>('fp-contains').value = f.contains ?? '';
    $('fp-contains').addEventListener('input', apply);
  }
  $<HTMLSelectElement>('fp-presence').value = f.presence ?? 'any';
  $('fp-presence').addEventListener('input', apply);
  $('fp-clear').addEventListener('click', () => { delete v.filters[key]; pop.hidden = true; rerender(grid); });
  $('fp-done').addEventListener('click', () => { pop.hidden = true; });
  placePop(pop, anchor);
}

function wireViews(): void {
  for (const grid of ['1', '4'] as GridId[]) {
    const box = $<HTMLInputElement>(`search${grid}`);
    const clear = $(`search${grid}-clear`);
    clear.innerHTML = icon('close');
    box.addEventListener('input', () => { views[grid].search = box.value; clear.hidden = !box.value; rerender(grid); });
    clear.addEventListener('click', () => { box.value = ''; views[grid].search = ''; clear.hidden = true; rerender(grid); box.focus(); });
    $(`search${grid}-icon`).innerHTML = icon('search');
    $(`clearview${grid}`).addEventListener('click', () => { clear.hidden = true; resetView(grid); });
    $(`undo${grid}-go`).addEventListener('click', () => void undoRemove());
    const cols = $(`cols${grid}`);
    cols.insertAdjacentHTML('afterbegin', icon('columns'));
    cols.addEventListener('click', (e) => { e.stopPropagation(); openColumns(cols); });
    // the bulk bar: Remove the ticked rows, or untick them all
    const pickedShown = () => { const shown = grid === '1' ? shown1 : applyView(tableRows(lastItems), removedSet, views['4']); return shown.filter((it) => ticked[grid].has(it.url)); };
    $(`bulk${grid}-remove`).addEventListener('click', () => void removeRows(grid, pickedShown()));
    const untick = () => { ticked[grid].clear(); rerender(grid); };
    $(`bulk${grid}-clear`).addEventListener('click', untick);
    $(`bulk${grid}-x`).addEventListener('change', untick);
  }
  // the filter box closes on a click elsewhere or Esc
  document.addEventListener('click', (e) => { const pop = $('filter-pop'); if (!pop.hidden && !pop.contains(e.target as Node)) pop.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('filter-pop').hidden = true; });
}

// ---- price markup and business details (Settings) -------------------------------------------------------------
function wireSettings(): void {
  const kind = $<HTMLSelectElement>('markup-kind'), value = $<HTMLInputElement>('markup-value');
  kind.value = markup.kind; value.value = markup.value ? String(markup.value) : '';
  const save = () => {
    markup = parseMarkup({ kind: kind.value, value: Number(value.value) });
    value.disabled = kind.value === 'off';
    void chrome.storage.sync.set({ markup });
    renderAll();
  };
  value.disabled = markup.kind === 'off';
  kind.addEventListener('change', save);
  value.addEventListener('input', save);
  // business details for the PDF catalogue (sync storage: small text); the logo is kept in local storage
  const ids: Array<[keyof Business, string]> = [['name', 'biz-name'], ['whatsapp', 'biz-whatsapp'], ['address', 'biz-address'], ['email', 'biz-email'], ['website', 'biz-website'], ['instagram', 'biz-instagram'], ['gst', 'biz-gst']];
  for (const [k, id] of ids) ($(id) as HTMLInputElement).value = business[k] as string;
  $<HTMLInputElement>('biz-prices').checked = business.showPrices;
  const waNote = () => {
    const raw = $<HTMLInputElement>('biz-whatsapp').value.trim();
    const n = raw ? waNumber(raw) : null;
    $('biz-wa-note').classList.toggle('err', Boolean(raw) && !n);
    $('biz-wa-note').textContent = raw && !n ? 'This WhatsApp number does not look right: use 10 digits for India, or the full number with its country code.' : 'A 10-digit number is taken as Indian (+91); any other number needs its country code. Each product in the PDF or on the website gets a WhatsApp button that opens a chat to this number with the product’s code, name and price typed in.';
  };
  const saveBiz = () => {
    const next = emptyBusiness();
    for (const [k, id] of ids) (next[k] as string) = ($(id) as HTMLInputElement).value.trim();
    next.showPrices = $<HTMLInputElement>('biz-prices').checked;
    business = next;
    void chrome.storage.sync.set({ business });
    waNote();
    renderPreview();
  };
  for (const [, id] of ids) $(id).addEventListener('change', saveBiz);
  $('biz-whatsapp').addEventListener('input', waNote);
  $('biz-prices').addEventListener('change', saveBiz);
  waNote();
  // the logo: scaled to at most 400 px and kept as a data URL in this browser only
  const preview = $<HTMLImageElement>('biz-logo-preview'), remove = $('biz-logo-remove'), file = $<HTMLInputElement>('biz-logo');
  const showLogo = (url: string | null) => { preview.hidden = !url; remove.hidden = !url; if (url) preview.src = url; };
  void chrome.storage.local.get('catalogueLogo').then(({ catalogueLogo }) => showLogo(typeof catalogueLogo === 'string' ? catalogueLogo : null));
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const bitmap = await createImageBitmap(f);
      const scale = Math.min(1, 400 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/png');
      await chrome.storage.local.set({ catalogueLogo: url });
      showLogo(url);
    } catch { setStatus('That file could not be read as an image.', 'err'); }
    file.value = '';
  });
  remove.addEventListener('click', () => { void chrome.storage.local.remove('catalogueLogo'); showLogo(null); });
}

// ---- Add product / Edit (1.10.0) ---------------------------------------------------------------------------------
/** Photos added from the computer: redrawn inside 1000 px (never cropped) and kept as WebP data in the list. */
async function photoData(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const s = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * s)), Math.max(1, Math.round(bitmap.height * s)));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
  return await new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.onerror = () => fail(r.error); r.readAsDataURL(blob); });
}

let editing: ScrapedItem | null = null;
let formPhotos: string[] = [];

function paintFormPhotos(): void {
  const box = $('pd-photos');
  box.innerHTML = '';
  formPhotos.forEach((src, i) => {
    const f = document.createElement('figure');
    const img = document.createElement('img'); img.src = src; img.alt = `Photo ${i + 1}`;
    const x = document.createElement('button'); x.type = 'button'; x.className = 'plain'; x.textContent = '✕'; x.title = 'Remove this photo'; x.setAttribute('aria-label', `Remove photo ${i + 1}`);
    x.addEventListener('click', () => { formPhotos.splice(i, 1); paintFormPhotos(); });
    f.append(img, x); box.append(f);
  });
}

/** The product form: empty for Add product, filled for Edit (a variant row edits its product). */
function openProductForm(row?: ScrapedItem): void {
  const base = row ? lastItems.find((x) => x.url === (row.of ?? row).url) ?? row.of ?? row : null;
  editing = base;
  formPhotos = [...(base?.images ?? [])];
  $('pd-title').textContent = base ? 'Edit product' : 'Add a product';
  const val = (id: string, v: string | number | null | undefined) => { $<HTMLInputElement>(id).value = v === null || v === undefined ? '' : String(v); };
  val('pd-name', base?.name); val('pd-price', base?.price); val('pd-mrp', base?.mrp); val('pd-category', base?.category);
  val('pd-collection', base?.collection); val('pd-desc', base?.description);
  $<HTMLInputElement>('pd-show').checked = !base?.hidden;
  $<HTMLInputElement>('pd-files').value = '';
  const opts = (id: string, values: Array<string | null | undefined>) => { $(id).innerHTML = [...new Set(values.filter(Boolean))].map((v) => `<option value="${String(v).replace(/"/g, '&quot;')}">`).join(''); };
  opts('pd-categories', lastItems.map((x) => x.category)); opts('pd-collections', lastItems.map((x) => x.collection));
  $('pd-note').textContent = base && base.platform !== 'manual'
    ? `From ${base.sourceWebsite}. Your changes stay when this product is scraped again.${markup.kind !== 'off' ? ' Your markup (Settings) is added to the price.' : ''}`
    : `Kept in your list with the scraped products, for every download and the website.${markup.kind !== 'off' ? ' Your markup (Settings) is added to the price.' : ''}`;
  paintFormPhotos();
  $<HTMLDialogElement>('product-dialog').showModal();
  $('pd-name').focus();
}

async function saveProductForm(): Promise<void> {
  const name = $<HTMLInputElement>('pd-name').value.trim();
  if (!name) { $('pd-name').focus(); return; }
  const num = (id: string) => { const v = $<HTMLInputElement>(id).value.trim(); return v === '' ? null : Number(v); };
  const txt = (id: string) => $<HTMLInputElement>(id).value.trim() || null;
  const next = { name, price: num('pd-price'), mrp: num('pd-mrp'), category: txt('pd-category'), collection: txt('pd-collection'), description: txt('pd-desc'), images: [...formPhotos] };
  let item: ScrapedItem;
  if (editing) {
    // remember what the user changed, so a later scrape of this product keeps it
    const edits: NonNullable<ScrapedItem['edits']> = { ...editing.edits };
    for (const k of Object.keys(next) as Array<keyof typeof next>) if (JSON.stringify(next[k]) !== JSON.stringify(editing[k] ?? null)) (edits as Record<string, unknown>)[k] = next[k];
    item = { ...editing, ...next, edits, hidden: !$<HTMLInputElement>('pd-show').checked };
  } else {
    item = {
      at: Date.now(), url: `https://my-products.invalid/${crypto.randomUUID()}`, sourceWebsite: 'My products', platform: 'manual',
      sku: null, externalId: null, currency: lastItems.find((x) => x.currency)?.currency ?? 'INR', brand: null, videos: [], detail: true,
      code: null, status: 'collected', error: null, ...next, hidden: !$<HTMLInputElement>('pd-show').checked,
    };
  }
  await ask({ type: 'items-upsert', item });
  $<HTMLDialogElement>('product-dialog').close();
  listRevision++;
  await refreshItems();
  renderAll();
}

function wireProductForm(): void {
  $('add-product').addEventListener('click', () => openProductForm());
  $('pd-cancel').addEventListener('click', () => $<HTMLDialogElement>('product-dialog').close());
  $('pd-form').addEventListener('submit', (e) => { e.preventDefault(); void saveProductForm(); });
  $('pd-files').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    for (const f of [...(input.files ?? [])]) { try { formPhotos.push(await photoData(f)); } catch { $('pd-note').textContent = `${f.name} could not be read as a photo.`; } }
    input.value = '';
    paintFormPhotos();
  });
}

// ---- the catalogue website (1.10.0): step 4 → Website -----------------------------------------------------------
interface SiteSettings { headline: string; tagline: string; color: string; fromLogo: boolean; url: string; markup: Markup }
const DEFAULT_HEADLINE = 'Pick a piece. Send its code on WhatsApp.';
let siteSettings: SiteSettings = { headline: '', tagline: '', color: '#121212', fromLogo: true, url: '', markup: { kind: 'off', value: 0 } };
/** The logo's main colour, when there is a logo and it has one. */
let logoTone: string | null = null;
const siteColour = (): string => (siteSettings.fromLogo ? logoTone ?? '#121212' : siteSettings.color);

/** The sample under the colour row: the WhatsApp button and a link as the website will show them. */
function paintSiteSample(): void {
  const t = colourTokens(siteColour());
  const btn = $('site-sample-btn');
  btn.style.background = t.accent; btn.style.color = t.on;
  $('site-sample-link').style.color = t.ink;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#site-swatches [data-c]')) {
    b.setAttribute('aria-pressed', String(b.dataset.c === 'logo' ? siteSettings.fromLogo : !siteSettings.fromLogo && b.dataset.c === siteSettings.color));
  }
  $<HTMLInputElement>('site-color').value = t.accent;
  const hex = $<HTMLInputElement>('site-color-hex');
  if (document.activeElement !== hex) hex.value = t.accent;
  $('site-swatches').querySelector<HTMLButtonElement>('[data-c="logo"]')!.title = logoTone ? `The main colour of your logo (${logoTone})` : 'Add a logo below to take its colour';
}

async function refreshLogoTone(): Promise<void> {
  const { catalogueLogo } = await chrome.storage.local.get('catalogueLogo');
  logoTone = typeof catalogueLogo === 'string' ? await logoColour(catalogueLogo) : null;
  paintSiteSample();
}

function wireWebsite(): void {
  const save = () => { void chrome.storage.sync.set({ website: siteSettings }); };
  const text: Array<[keyof SiteSettings, string]> = [['headline', 'site-headline'], ['tagline', 'site-tagline'], ['url', 'site-url']];
  void chrome.storage.sync.get('website').then(({ website }) => {
    if (website && typeof website === 'object') siteSettings = { ...siteSettings, ...(website as Partial<SiteSettings>) };
    siteSettings.markup = parseMarkup(siteSettings.markup);
    for (const [k, id] of text) $<HTMLInputElement>(id).value = String(siteSettings[k] ?? '');
    $<HTMLSelectElement>('site-markup-kind').value = siteSettings.markup.kind;
    $<HTMLInputElement>('site-markup-value').value = siteSettings.markup.value ? String(siteSettings.markup.value) : '';
    paintSiteSample();
  });
  for (const [k, id] of text) $(id).addEventListener('input', (e) => { (siteSettings[k] as string) = (e.target as HTMLInputElement).value; save(); });
  const pick = (c: string) => { if (c === 'logo') siteSettings.fromLogo = true; else { siteSettings.fromLogo = false; siteSettings.color = c.toLowerCase(); } save(); paintSiteSample(); };
  $('site-swatches').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-c]'); if (b) pick(b.dataset.c!); });
  $('site-color').addEventListener('input', (e) => pick((e.target as HTMLInputElement).value));
  $('site-color-hex').addEventListener('change', (e) => {
    const v = (e.target as HTMLInputElement).value.trim().replace(/^#?/, '#');
    if (/^#[0-9a-f]{6}$/i.test(v)) pick(v); else paintSiteSample();
  });
  const siteMarkup = () => { siteSettings.markup = parseMarkup({ kind: $<HTMLSelectElement>('site-markup-kind').value, value: Number($<HTMLInputElement>('site-markup-value').value) }); save(); renderPreview(); };
  $('site-markup-kind').addEventListener('change', siteMarkup);
  $('site-markup-value').addEventListener('input', siteMarkup);
  $('site-products').addEventListener('toggle', () => renderPreview());
  $('site-preview').addEventListener('click', () => void previewWebsite(productRows(export4), (t) => { $('export-status').textContent = t; }));
  chrome.storage.onChanged?.addListener((changes, area) => { if (area === 'local' && 'catalogueLogo' in changes) void refreshLogoTone(); });
  void refreshLogoTone();
}

/** The shop as the website shows it: the business details (Settings / the form) and the Website settings. */
function siteShop(items: ScrapedItem[]) {
  return {
    name: business.name.trim() || 'My shop', headline: siteSettings.headline.trim() || DEFAULT_HEADLINE, tagline: siteSettings.tagline.trim(),
    whatsapp: business.whatsapp, address: business.address, instagram: business.instagram, url: siteSettings.url.trim(),
    showPrices: business.showPrices, currency: items.find((it) => it.currency)?.currency ?? 'INR', accent: colourTokens(siteColour()).accent,
  };
}

/** Preview website: the products and settings saved for extension/website/preview.html, opened in a new tab (no
 *  photos fetched or converted: they load from their addresses). */
async function previewWebsite(items: ScrapedItem[], where: (t: string) => void): Promise<void> {
  items = siteItems(items, siteSettings.markup);
  const products = siteProducts(items, codePrefix, business.name).map((l) => l.product);
  if (!products.length) { where('Nothing to show on the website yet.'); return; }
  const { catalogueLogo } = await chrome.storage.local.get('catalogueLogo');
  await chrome.storage.local.set({ sitePreview: { shop: { ...siteShop(items), logo: typeof catalogueLogo === 'string' ? catalogueLogo : null }, products } });
  await chrome.tabs.create({ url: chrome.runtime.getURL('website/preview.html') });
  where(`Preview opened in a new tab with ${products.length} product(s). Change anything here and press Preview website again to see it.`);
}

/** Build the website ZIP (photos fetched from the shops: Chrome asks once for their hosts, on this click). */
async function saveWebsite(items: ScrapedItem[], where: (t: string) => void): Promise<void> {
  items = siteItems(items, siteSettings.markup);
  const origins = mediaOrigins(items);
  let allowed = true;
  if (origins.length) { try { allowed = await chrome.permissions.request({ origins }); } catch { allowed = await chrome.permissions.contains({ origins }); } }
  if (!allowed) { where('Not allowed to fetch the photos from the shops; nothing downloaded.'); return; }
  const go = $<HTMLButtonElement>('export-go');
  go.disabled = true;
  $('media-progress').hidden = false;
  let last: MediaProgress | null = null;
  const paint = () => { if (last) renderMediaProgress(last); };
  const ticker = window.setInterval(paint, 500);
  try {
    const { catalogueLogo } = await chrome.storage.local.get('catalogueLogo');
    const r = await downloadWebsite(items, siteShop(items), codePrefix, typeof catalogueLogo === 'string' ? catalogueLogo : null, (p) => { last = p; paint(); });
    window.clearInterval(ticker);
    $('media-bar').style.width = '100%';
    $('media-text').textContent = `Done in ${fmtTime(r.ms)} · ${fmtBytes(r.bytes)} ZIP`;
    where(`Website saved: ${r.products} product(s), ${r.photos} photo(s), ${fmtBytes(r.bytes)}${r.failed ? `; ${r.failed} photo(s) could not be fetched` : ''}. Unzip and open index.html to check it, then drag the ZIP onto app.netlify.com/drop.`);
    notify('Website ready', `${r.products} product(s), ${fmtBytes(r.bytes)} · check Chrome's downloads.`);
    void afterDownload(`Your catalogue website is saved: ${r.products} product${r.products === 1 ? '' : 's'}.`);
  } catch (err) { window.clearInterval(ticker); where(`Failed: ${err instanceof Error ? err.message : String(err)}`); }
  go.disabled = false;
}

/** Step 4 → Website → Products on the website: each product's tick, website price and photos (website only). */
function paintSiteProducts(all: ScrapedItem[]): void {
  const site = siteItems(all, siteSettings.markup);
  const codes = new Map(siteProducts(site, codePrefix, business.name).map((l) => [l.item.url, l.product.code]));
  $('site-products-count').textContent = `${codes.size} of ${all.length}`;
  if (!$<HTMLDetailsElement>('site-products').open) return;
  // a change saves and repaints: keep the focus where the user moved it (Tab to the next price)
  const focused = (document.activeElement as HTMLElement | null)?.dataset.sp ?? '';
  const list = $('site-products-list');
  list.innerHTML = '';
  // ponytail: every row at once, photos lazy-loaded; page it if lists of thousands get slow
  for (const it of all) {
    const label = it.name ?? it.url;
    const li = document.createElement('li'); li.classList.toggle('off', !codes.has(it.url));
    const show = document.createElement('input'); show.type = 'checkbox'; show.checked = !it.hidden; show.dataset.sp = `show ${it.url}`;
    show.setAttribute('aria-label', `Show ${label} on the website`);
    show.addEventListener('change', () => void saveSite(it.url, (x) => ({ ...x, hidden: !show.checked })));
    const name = document.createElement('span'); name.className = 'sp-name'; name.title = label;
    const code = codes.get(it.url);
    if (code) { const b = document.createElement('b'); b.textContent = code; name.append(b); }
    name.append(label);
    const price = document.createElement('input'); price.type = 'number'; price.min = '0'; price.step = 'any'; price.dataset.sp = `price ${it.url}`;
    price.value = it.site?.price != null ? String(it.site.price) : '';
    const auto = siteItems([{ ...it, site: { ...it.site, price: null } }], siteSettings.markup)[0]!;
    price.placeholder = String(auto.yourPrice ?? auto.price ?? '');
    price.setAttribute('aria-label', `Website price of ${label}`);
    price.addEventListener('change', () => {
      const v = price.value.trim();
      if (v !== '' && !(Number(v) >= 0)) return;
      void saveSite(it.url, (x) => ({ ...x, site: { ...x.site, price: v === '' ? null : Number(v) } }));
    });
    const photos = document.createElement('div'); photos.className = 'sp-photos';
    const off = new Set(it.site?.photosOff ?? []);
    let on = 0;
    it.images.forEach((u, n) => {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.sp = `photo ${it.url} ${n}`;
      const kept = !off.has(u);
      if (kept && on++ >= SITE_PHOTOS) b.className = 'over';
      b.setAttribute('aria-pressed', String(kept));
      b.setAttribute('aria-label', `Photo ${n + 1} of ${label}`);
      b.title = !kept ? 'Left off the website: tap to put it back' : b.className ? `Not on the website: up to ${SITE_PHOTOS} photos per product` : 'On the website: tap to leave it off';
      const img = document.createElement('img'); img.src = u; img.alt = ''; img.loading = 'lazy'; b.append(img);
      b.addEventListener('click', () => void saveSite(it.url, (x) => {
        const now = new Set(x.site?.photosOff ?? []);
        if (now.has(u)) now.delete(u); else now.add(u);
        return { ...x, site: { ...x.site, photosOff: [...now] } };
      }));
      photos.append(b);
    });
    li.append(show, name, price, photos);
    list.append(li);
  }
  if (focused) list.querySelector<HTMLElement>(`[data-sp="${CSS.escape(focused)}"]`)?.focus();
}

/** Save one product's website change (on the list's own item, so a later scrape keeps it) and repaint. */
async function saveSite(url: string, change: (it: ScrapedItem) => ScrapedItem): Promise<void> {
  const base = lastItems.find((x) => x.url === url);
  if (!base) return;
  await ask({ type: 'items-upsert', item: change(base) });
  listRevision++;
  await refreshItems();
  renderAll();
}

// ---- the PDF catalogue: a print page in a new tab (Chrome's Save as PDF) -------------------------------------
async function openCatalogue(exportInput: ScrapedItem[], where: (t: string) => void): Promise<void> {
  if (!exportInput.length) { where('Nothing to put in the catalogue.'); return; }
  const codes = assignCodes(exportInput, codePrefix);
  const items = [...exportInput].reverse().map((it) => ({ ...it, description: descriptionOf(it), code: codes?.get(it.url) ?? null })); // file order
  await chrome.storage.session.set({ catalogue: { items, business, markupOn: markup.kind !== 'off', at: Date.now() } });
  await chrome.tabs.create({ url: chrome.runtime.getURL('catalogue.html') });
  where(`Catalogue opened in a new tab with ${items.length} product(s): choose "Save as PDF" in the print window.`);
}

// ---- AI tags (1.11.0): a category, tags and SEO keywords from Claude, for the rows step 4 exports ------------
async function runAiTags(untaggedOnly = false): Promise<void> {
  const note = (t: string) => { $('ai-note').textContent = t; setStatus(t); };
  if (!$<HTMLInputElement>('ai-on').checked) return;   // "Add AI tags" is not ticked in step 2
  // the step 4 button: the rows chosen there; after a scrape: every product of the list without tags
  const products = untaggedOnly ? productsOf(lastItems).filter((it) => it.name && !it.ai && it.status !== 'failed') : productsOf(export4).filter((it) => it.name);
  if (!products.length && untaggedOnly) return;
  if (!products.length) { note('No products with a name to tag.'); return; }
  const { aiConsent } = await chrome.storage.local.get('aiConsent');
  if (aiConsent !== true) {
    const answer = await choose('Suggest tags with AI?',
      `To suggest a category, tags and SEO keywords, the name, description and price of these ${products.length} product${products.length === 1 ? '' : 's'} are sent to the Web Product Scraper server and to Anthropic's Claude. Nothing else is sent: no photos, links or settings. Free, up to 300 products a day.`,
      [{ label: 'Send them', value: 'send', primary: true }, { label: 'Cancel', value: 'cancel' }]);
    if (answer !== 'send') return;
    await chrome.storage.local.set({ aiConsent: true });
  }
  const button = $<HTMLButtonElement>('ai-tags');
  button.disabled = true;
  try {
    const categories = parseCategories($<HTMLTextAreaElement>('ai-categories').value);
    const run = await suggestTags(products, await installId(), categories, (done, total) => note(`Tagging ${done} of ${total}…`));
    if (run.results.length) {
      await ask({ type: 'items-ai', results: run.results });
      listRevision++;
      await refreshItems();
      renderAll();
    }
    const left = run.remaining !== null ? ` ${run.remaining} left today.` : '';
    note(run.error
      ? `${run.results.length ? `Tagged ${run.results.length} of ${products.length}. ` : ''}${run.error}`
      : `Tagged ${run.results.length} product${run.results.length === 1 ? '' : 's'}: see the tags column and the files.${left}`);
  } finally {
    button.disabled = false;
  }
}

/** A scrape ended with "Add AI tags" ticked: the background tags the new products once the user has agreed; the first time the panel asks. */
async function afterRunAi(): Promise<void> {
  if (scrapeWhat === 'reviews') return;
  const { aiConsent, aidConsent } = await chrome.storage.local.get(['aiConsent', 'aidConsent']);
  // once agreed, the background does it and tells the panel ('ai-note', 'aid-note')
  const tags = $<HTMLInputElement>('ai-on').checked && aiConsent !== true;
  const descriptions = $<HTMLInputElement>('aid-on').checked && aidConsent !== true;
  if (!tags && !descriptions) return;
  await refreshItems();
  if (tags) await runAiTags(true);
  if (descriptions) await runAiDescriptions(true);
}

// ---- AI descriptions (1.14.0): a short description from Claude, kept beside the shop's own -------------------
async function runAiDescriptions(newOnly = false): Promise<void> {
  const note = (t: string) => { $('aid-note').textContent = t; setStatus(t); };
  if (!$<HTMLInputElement>('aid-on').checked) return;
  const products = newOnly ? productsOf(lastItems).filter((it) => it.name && !it.aiDescription && it.status !== 'failed') : productsOf(export4).filter((it) => it.name);
  if (!products.length && newOnly) return;
  if (!products.length) { note('No products with a name to describe.'); return; }
  const { aidConsent } = await chrome.storage.local.get('aidConsent');
  if (aidConsent !== true) {
    const answer = await choose('Write descriptions with AI?',
      `To write a short description for each product, the name, description and price of these ${products.length} product${products.length === 1 ? '' : 's'} are sent to the Web Product Scraper server and to Anthropic's Claude. Nothing else is sent: no photos, links or settings. The shop's own description is kept. Free, up to 300 products a day together with AI tags.`,
      [{ label: 'Send them', value: 'send', primary: true }, { label: 'Cancel', value: 'cancel' }]);
    if (answer !== 'send') return;
    await chrome.storage.local.set({ aidConsent: true });
  }
  const button = $<HTMLButtonElement>('aid-write');
  button.disabled = true;
  try {
    const run = await writeDescriptions(products, await installId(), (done, total) => note(`Writing ${done} of ${total}…`));
    if (run.results.length) {
      await ask({ type: 'items-aid', results: run.results });
      listRevision++;
      await refreshItems();
      renderAll();
    }
    const left = run.remaining !== null ? ` ${run.remaining} left today.` : '';
    note(run.error
      ? `${run.results.length ? `Wrote ${run.results.length} of ${products.length}. ` : ''}${run.error}`
      : `Wrote descriptions for ${run.results.length} product${run.results.length === 1 ? '' : 's'}: see the ai description column and the files.${left}`);
  } finally {
    button.disabled = false;
  }
}

// ---- AI review summaries (plan step 2): pros, cons and one line per product, straight into an Excel file --------
async function runReviewSummary(): Promise<void> {
  const note = (t: string) => { $('ars-note').textContent = t; setStatus(t); };
  const items = lastItems.filter((it) => !removedSet.has(it.url) && it.reviews?.length);
  const n = summaryBatches(items, 'count-only-0').reduce((k, b) => k + b.products.length, 0);
  if (!n) { note('No product has 3 or more written reviews to summarise. Scrape reviews in step 2.'); return; }
  const { arsConsent } = await chrome.storage.local.get('arsConsent');
  if (arsConsent !== true) {
    const answer = await choose('Summarise reviews with AI?',
      `To summarise them, the names of these ${n} product${n === 1 ? '' : 's'} and the stars, titles and text of up to 30 of their reviews are sent to the Web Product Scraper server and to Anthropic's Claude. Email addresses, phone numbers and links are taken out of the text first; a name someone typed inside a review is sent as written. Reviewer names, dates, photos and settings are not sent. Free, up to 300 products a day together with AI tags.`,
      [{ label: 'Send them', value: 'send', primary: true }, { label: 'Cancel', value: 'cancel' }]);
    if (answer !== 'send') return;
    await chrome.storage.local.set({ arsConsent: true });
  }
  const button = $<HTMLButtonElement>('ars-write');
  button.disabled = true;
  try {
    const run = await summarizeReviews(items, await installId(), (done, total) => note(`Summarising ${done} of ${total}…`));
    if (run.results.length) await exportReviewSummary(items, run.results, codePrefix);
    const left = run.remaining !== null ? ` ${run.remaining} left today.` : '';
    note(run.error
      ? `${run.results.length ? `Summarised ${run.results.length} of ${n}, saved in Chrome's downloads. ` : ''}${run.error}`
      : `Summarised ${run.results.length} product${run.results.length === 1 ? '' : 's'}: saved as Excel in Chrome's downloads.${left}`);
  } finally {
    button.disabled = false;
  }
}

async function refreshItems(): Promise<CrawlState> {
  const s = await ask<CrawlState>({ type: 'crawl-status' });
  takeState(s);
  return s;
}

// ---- exports: chips (step 1, what this page shows) and tabs with preview (step 4) -----------------------
async function exportNow(kind: 'xlsx' | 'csv' | 'json', items: ScrapedItem[], where: (t: string) => void): Promise<void> {
  try {
    where('Preparing…');
    if (kind === 'xlsx') await exportXlsx(items, fields, codePrefix);
    else if (kind === 'csv') await exportCsv(items, fields, codePrefix);
    else await exportJson(items, fields, codePrefix);
    where('Saved through Chrome downloads.');
    notify('Export saved', `${items.length} product(s) as ${kind.toUpperCase()} · check Chrome's downloads.`);
    void afterDownload(`${items.length} product${items.length === 1 ? '' : 's'} saved as ${kind.toUpperCase()} in Chrome's downloads.`);
  } catch (err) { where(`Failed: ${err instanceof Error ? err.message : String(err)}`); }
}

type Tab = 'xlsx' | 'csv' | 'json' | 'media' | 'pdf' | 'store' | 'site' | 'reviews';
let tab: Tab | null = null;
let storeKind: StoreKind = 'shopify';
/** Step 4 → Reviews (1.12.0): the file type. */
let reviewsKind: ReviewsKind = 'xlsx';
const REVIEWS_EXT: Record<ReviewsKind, string> = { xlsx: 'Excel', csv: 'CSV', json: 'JSON', judgeme: 'Judge.me import', woo: 'WooCommerce reviews', widget: 'carousel page' };
let photoNames: PhotoNames = 'name';
void chrome.storage.sync.get('photoNames').then(({ photoNames: saved }) => { if (saved === 'code' || saved === 'sku') photoNames = saved; });
/** Step 4 → Photos & videos: convert every photo that is not JPEG yet (1.7.0), off unless ticked. */
let photosJpg = false;
void chrome.storage.sync.get('photosJpg').then(({ photosJpg: saved }) => { photosJpg = saved === true; });
const STORE_NAME: Record<StoreKind, string> = { shopify: 'Shopify', woocommerce: 'WooCommerce' };
const PREVIEW_ROWS = 5;

/** The catalogue details are one form, shown in Settings and in step 4 under "PDF catalogue" and "Website": moved to where it is seen. */
function placeCatalogueForm(where: 'download' | 'settings' | 'site'): void {
  const slot = $(where === 'download' ? 'pdf-slot' : where === 'site' ? 'site-slot' : 'pdf-settings-slot');
  const form = $('catalogue-form');
  if (form.parentElement !== slot) slot.appendChild(form);
}

function renderPreview(): void {
  if (!tab) { $('preview').hidden = true; return; }
  $('preview').hidden = false;
  // PDF catalogue: its details form (logo, name, WhatsApp …) right here, above Open PDF catalogue
  $('pdf-slot').hidden = tab !== 'pdf';
  if (tab === 'pdf') placeCatalogueForm('download');
  // Website (1.10.0): its own settings and the same business details, above Download website
  $('site-slot').hidden = tab !== 'site';
  if (tab === 'site') placeCatalogueForm('site');
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tabs button.fmt')) b.classList.toggle('on', b.dataset.tab === tab && (!b.dataset.kind || b.dataset.kind === reviewsKind));
  const body = $('preview-body');
  const note = $('preview-note');
  const go = $<HTMLButtonElement>('export-go');
  const items = tab === 'reviews' ? reviewItems() : export4;
  $('reviews-copy').hidden = true;
  const first = items.slice(-PREVIEW_ROWS); // the files are written reversed: preview their first rows
  body.innerHTML = '';
  if (items.length === 0) { note.textContent = tab === 'reviews' ? 'No reviews to download: scrape reviews in step 2, or change the stars or search in step 3.' : lastItems.length ? 'No rows match the search and filters.' : 'Nothing to export yet.'; go.disabled = true; return; }
  go.disabled = false;
  const shown = Math.min(PREVIEW_ROWS, items.length);
  if (tab === 'xlsx' || tab === 'csv') {
    const codes = assignCodes(items, codePrefix);
    const cols = columns(fields, codes, items);
    note.textContent = `First ${shown} of ${items.length} row(s) · ${cols.length} columns (only columns this site fills; scroll sideways).`;
    const wrap = document.createElement('div'); wrap.className = 'grid';
    const table = document.createElement('table');
    table.innerHTML = `<thead><tr><th>#</th>${cols.map((c) => `<th>${c.label}</th>`).join('')}</tr></thead>`;
    const tbody = document.createElement('tbody');
    rows(first, cols).forEach((r, i) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td class="idx">${i + 1}</td>`;
      r.forEach((v) => { const td = document.createElement('td'); td.textContent = text(v as string | number | null); td.title = text(v as string | number | null); if (typeof v === 'number') td.className = 'num'; tr.appendChild(td); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody); wrap.appendChild(table); body.appendChild(wrap);
    go.textContent = tab === 'xlsx' ? 'Download .xlsx' : 'Download .csv';
  } else if (tab === 'json') {
    note.textContent = `First ${shown} of ${items.length} record(s), with the kept fields only.`;
    const pre = document.createElement('pre'); pre.textContent = JSON.stringify(jsonRecords(first, fields, codePrefix, assignCodes(items, codePrefix)), null, 2); body.appendChild(pre);
    go.textContent = 'Download .json';
  } else if (tab === 'reviews') {
    // the reviews read (1.12.0): a file for a spreadsheet, an import file for your own store, or a carousel for any website
    const all = reviewTable(items, codePrefix);
    if (!all.rows.length) {
      note.textContent = 'No reviews in these rows yet. In step 2, choose Reviews and scrape.';
      go.disabled = true;
      return;
    }
    const copy = $<HTMLButtonElement>('reviews-copy');
    window.clearTimeout(Number(copy.dataset.t)); delete copy.dataset.label;
    copy.hidden = false;
    copy.textContent = reviewsKind === 'widget' ? 'Copy code' : 'Copy reviews';
    go.textContent = `Download ${REVIEWS_EXT[reviewsKind]}`;
    if (reviewsKind === 'widget') {
      note.textContent = `${all.rows.length} reviews in a carousel, each card saying which shop it came from. Copy the code into Shopify “Custom liquid”, WordPress “Custom HTML” or Wix “Embed code”, or download it as a page.`;
      const frame = document.createElement('iframe');
      frame.className = 'reviews-frame'; frame.title = 'Carousel preview'; frame.setAttribute('sandbox', 'allow-scripts');
      // the sandboxed preview never starts lazy images (a website does): here the photos load at once
      frame.srcdoc = `<!doctype html><meta charset="utf-8"><body style="margin:8px">${reviewsWidget(items).replace(/ loading="lazy"/g, '')}</body>`;
      body.appendChild(frame);
      return;
    }
    const t = reviewsKind === 'judgeme' ? judgemeTable(items) : reviewsKind === 'woo' ? wooReviewsTable(items, codePrefix) : { ...previewColumns(all), skipped: 0 };
    const left = t.skipped ? ` ${t.skipped} without stars left out (the store needs them).` : '';
    note.textContent = reviewsKind === 'judgeme'
      ? `${t.rows.length} reviews for Judge.me. In Judge.me open Settings, then Import reviews, and choose “Judge.me format”. Products match by their handle, as in the Shopify import file; each reviewer shows as the shop’s customer (“Amazon customer”).${left}`
      : reviewsKind === 'woo'
        ? `${t.rows.length} reviews for WooCommerce, matched by the product SKU the WooCommerce import file uses. For an importer that matches by SKU, such as Webkul’s; the free WebToffee one needs product IDs.${left}`
        : `${all.rows.length.toLocaleString()} review${all.rows.length === 1 ? '' : 's'} of ${all.products} product${all.products === 1 ? '' : 's'}, one row each with the product’s code, name and link. No reviewer names.`;
    const wrap = document.createElement('div'); wrap.className = 'grid';
    const table = document.createElement('table');
    table.innerHTML = `<thead><tr>${t.header.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
    const tbody = document.createElement('tbody');
    for (const r of t.rows.slice(0, PREVIEW_ROWS)) {
      const tr = document.createElement('tr');
      r.forEach((v) => { const td = document.createElement('td'); td.textContent = text(v as string | number | null); td.title = td.textContent; tr.appendChild(td); });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody); wrap.appendChild(table); body.appendChild(wrap);
  } else if (tab === 'store') {
    // the shop's own import format, chosen here; the preview is the file's first rows
    const pickRow = document.createElement('div'); pickRow.className = 'row';
    pickRow.innerHTML = `<label>For <select id="store-kind"><option value="shopify">Shopify</option><option value="woocommerce">WooCommerce</option></select></label>`;
    body.appendChild(pickRow);
    const sel = pickRow.querySelector('select')!;
    sel.value = storeKind;
    sel.addEventListener('change', () => { storeKind = sel.value as StoreKind; renderPreview(); });
    const t = storeTable(storeKind, items, codePrefix);
    note.textContent = `${t.rows.length} row(s) for ${t.products} product(s)${t.skipped ? ` (${t.skipped} without a name or failed, left out)` : ''}. Imported as drafts at ${markup.kind !== 'off' ? 'your price' : 'the price shown'}; the MRP becomes the ${storeKind === 'shopify' ? 'compare-at' : 'regular'} price. ${storeKind === 'shopify' ? 'Shopify admin → Products → Import.' : 'WooCommerce → Products → Import.'}`;
    const wrap = document.createElement('div'); wrap.className = 'grid';
    const table = document.createElement('table');
    table.innerHTML = `<thead><tr>${t.header.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
    const tbody = document.createElement('tbody');
    for (const r of t.rows.slice(0, PREVIEW_ROWS)) {
      const tr = document.createElement('tr');
      r.forEach((v) => { const td = document.createElement('td'); td.textContent = text(v as string | number | null); td.title = td.textContent; tr.appendChild(td); });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody); wrap.appendChild(table); body.appendChild(wrap);
    go.disabled = t.rows.length === 0;
    go.textContent = `Download ${STORE_NAME[storeKind]} CSV`;
  } else if (tab === 'pdf') {
    const wa = waNumber(business.whatsapp);
    note.textContent = `${productRows(items).length} product(s): photos, code, name, short description${business.showPrices ? ` and ${markup.kind !== 'off' ? 'your price' : 'price'}` : ', no prices'}${wa ? ', a WhatsApp button on each product' : ''}. ${business.name ? `"${business.name}" and your details head page 1.` : 'Add your business details and logo below.'} Opens in a new tab; choose "Save as PDF".`;
    go.textContent = 'Open PDF catalogue';
  } else if (tab === 'site') {
    const all = productRows(items);
    const shown = siteItems(all, siteSettings.markup).filter((it) => !it.hidden && it.name);
    const photos = shown.reduce((n, it) => n + Math.min(SITE_PHOTOS, it.images.length), 0);
    const hidden = all.filter((it) => it.hidden).length;
    const prefix = sitePrefix(codePrefix, business.name);
    note.textContent = `${shown.length} product(s) and ${photos} photo(s) on the website${hidden ? ` (${hidden} hidden in your list)` : ''}, codes ${prefix}-001 and on${business.showPrices ? `, ${markup.kind !== 'off' || siteSettings.markup.kind !== 'off' || all.some((it) => it.site?.price != null) ? 'your price' : 'the price shown'}` : ', no prices'}${waNumber(business.whatsapp) ? ', a WhatsApp button on every product' : ' (add your WhatsApp number below for the order buttons)'}.`;
    go.textContent = 'Download website (ZIP)';
    go.disabled = shown.length === 0;
    paintSiteProducts(all);
  } else {
    // what the photo files are called: the product name (default), your product code or the shop's SKU
    const pickRow = document.createElement('div'); pickRow.className = 'row';
    pickRow.innerHTML = `<label>Name the photos by <select id="photo-names"><option value="name">product name</option><option value="code"${codePrefix ? '' : ' disabled'}>product code${codePrefix ? ` (${codePrefix}-001-1.jpg)` : ' (set a code prefix first)'}</option><option value="sku">SKU</option></select></label> <label title="Converts WebP, AVIF, PNG and GIF photos to JPG in your browser; videos stay as they are"><input type="checkbox" id="photos-jpg"> Save photos as JPG</label>`;
    body.appendChild(pickRow);
    const sel = pickRow.querySelector('select')!;
    if (photoNames === 'code' && !codePrefix) photoNames = 'name';
    sel.value = photoNames;
    sel.addEventListener('change', () => { photoNames = sel.value as PhotoNames; void chrome.storage.sync.set({ photoNames }); renderPreview(); });
    const jpg = pickRow.querySelector<HTMLInputElement>('#photos-jpg')!;
    jpg.checked = photosJpg;
    jpg.addEventListener('change', () => { photosJpg = jpg.checked; void chrome.storage.sync.set({ photosJpg }); renderPreview(); });
    // the preview shows the planned names; a photo's real type is known once it has been downloaded
    const jobs = mediaJobs(productRows(items), photoNames, codePrefix).map((j) => (photosJpg && !/-video-\d+\.\w+$/.test(j.path) ? { ...j, path: withExt(j.path, 'jpg') } : j));
    const reviewPhotos = jobs.filter((j) => j.path.split('/').length === 4).length;   // site/product/reviews/file
    note.textContent = jobs.length ? `One ZIP with ${jobs.length} file(s): a folder per product named after it, plus products.csv · first ${Math.min(PREVIEW_ROWS, jobs.length)} shown.${photoNames === 'sku' ? ' Products without a SKU keep their name.' : ''}${reviewPhotos ? ` Customers' review photos (${reviewPhotos}) go in each product's reviews folder.` : ''}` : 'No images or video files in the list.';
    const files = document.createElement('div'); files.className = 'files';
    for (const j of jobs.slice(0, PREVIEW_ROWS)) { const d = document.createElement('div'); d.textContent = `${j.path}  ←  ${j.url}`; d.title = j.url; files.appendChild(d); }
    body.appendChild(files);
    go.textContent = `Download ZIP (${jobs.length} files)`;
    go.disabled = jobs.length === 0;
  }
}

const fmtBytes = (b: number): string => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const fmtTime = (ms: number): string => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** Progress line for the media ZIP: files, data received, speed, elapsed time and an estimate of what is left. */
function renderMediaProgress(p: MediaProgress): void {
  const elapsed = Date.now() - p.startedAt;
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  $('media-bar').style.width = `${p.phase === 'zipping' ? 100 : pct}%`;
  const speed = elapsed > 500 ? p.bytes / (elapsed / 1000) : 0;
  const left = p.done > 0 && p.done < p.total ? (elapsed / p.done) * (p.total - p.done) : null;
  $('media-text').textContent = p.phase === 'zipping'
    ? `Building the ZIP… ${fmtBytes(p.bytes)} in ${p.total} file(s) · ${fmtTime(elapsed)}`
    : `${p.done} / ${p.total} files · ${fmtBytes(p.bytes)} downloaded${speed ? ` · ${fmtBytes(speed)}/s` : ''} · ${fmtTime(elapsed)} elapsed${left !== null ? ` · about ${fmtTime(left)} left` : ''}`;
}

/** The rows as tab-separated text on the clipboard: pasted into Google Sheets or Excel they fill the cells. */
async function copyTable(items: ScrapedItem[], where: (t: string) => void): Promise<boolean> {
  if (!items.length) { where('Nothing to copy yet.'); return false; }
  try {
    await navigator.clipboard.writeText(tableText(items, fields, codePrefix));
    where(`Copied ${items.length} row${items.length === 1 ? '' : 's'}: paste into Google Sheets or Excel.`);
    return true;
  } catch (err) { where(`Failed to copy: ${err instanceof Error ? err.message : String(err)}`); return false; }
}

/** "Open in Google Sheets" (1.7.0): copy the rows as above, then open a new blank sheet to paste them into. */
async function openInSheets(items: ScrapedItem[], where: (t: string) => void): Promise<void> {
  if (!(await copyTable(items, where))) return;
  await chrome.tabs.create({ url: 'https://sheets.new' });
  where(`Copied ${items.length} row${items.length === 1 ? '' : 's'}. In the new Google Sheet, click cell A1 and paste with Ctrl+V (⌘V on a Mac).`);
}

/** Settings → Webhook: Chrome is asked for that one address on Save (a click, so the prompt is allowed). */
async function saveWebhook(): Promise<void> {
  const box = $<HTMLInputElement>('webhook');
  const note = $('webhook-note');
  const value = box.value.trim();
  if (!value) { await chrome.storage.sync.remove('webhook'); note.textContent = 'Webhook removed: nothing is sent.'; return; }
  let origin: string;
  try { const u = new URL(value); if (!/^https?:$/.test(u.protocol)) throw new Error(); origin = `${u.origin}/*`; } catch { note.textContent = 'That is not a web address (it must start with https://).'; return; }
  const granted = await chrome.permissions.request({ origins: [origin] }).catch(() => chrome.permissions.contains({ origins: [origin] }));
  if (!granted) { note.textContent = 'Chrome did not allow this address, so nothing is sent. Press Save again and allow it.'; return; }
  await chrome.storage.sync.set({ webhook: value });
  note.textContent = `Saved: each scraped product is now sent as JSON to ${new URL(value).host}.`;
}

function wireExports(): void {
  const note1 = (t: string) => setStatus(t, t.startsWith('Failed') ? 'err' : 'ok');
  // the page's records are shown oldest-first already; the exports number from the oldest, so hand them over reversed
  const pageRecs = () => forExport(exportRows(shown1, ticked['1']), { pageTable: true, sorted: false });
  $('chip-xlsx').addEventListener('click', () => void exportNow('xlsx', pageRecs(), note1));
  $('chip-csv').addEventListener('click', () => void exportNow('csv', pageRecs(), note1));
  $('chip-json').addEventListener('click', () => void exportNow('json', pageRecs(), note1));
  $('chip-pdf').addEventListener('click', () => void openCatalogue(pageRecs(), note1));
  $('chip-copy').addEventListener('click', () => void copyTable(pageRecs(), note1));
  $('copy4').addEventListener('click', () => void copyTable(export4, (t) => { $('copy-note').textContent = t; }));
  $('page-reviews-copy').addEventListener('click', async () => {
    if (!pageReviewsFor) return;
    try {
      await navigator.clipboard.writeText(reviewsText([editedRecord(pageReviewsFor)], codePrefix));
      copiedFlash($<HTMLButtonElement>('page-reviews-copy'));
    } catch (err) { $('page-reviews-note').textContent = `Failed to copy: ${err instanceof Error ? err.message : String(err)}`; }
  });
  $('reviews-copy').addEventListener('click', async () => {
    const items = reviewItems();
    try {
      await navigator.clipboard.writeText(reviewsKind === 'widget' ? reviewsWidget(items) : reviewsText(items, codePrefix));
      copiedFlash($<HTMLButtonElement>('reviews-copy'));
      $('export-status').textContent = '';
    } catch (err) { $('export-status').textContent = `Failed to copy: ${err instanceof Error ? err.message : String(err)}`; }
  });
  $('page-reviews-go').addEventListener('click', async () => {
    if (!pageReviewsFor) return;
    const kind = $<HTMLSelectElement>('page-reviews-kind').value as 'xlsx' | 'csv' | 'json';
    try {
      await exportReviews(kind, [editedRecord(pageReviewsFor)], codePrefix);
      { const k = pageReviewsFor.reviews?.length ?? 0; $('page-reviews-note').textContent = `Saved ${k} review${k === 1 ? '' : 's'} as ${REVIEWS_EXT[kind]} through Chrome downloads.`; }
    } catch (err) { $('page-reviews-note').textContent = `Failed: ${err instanceof Error ? err.message : String(err)}`; }
  });
  $('ai-tags').addEventListener('click', () => void runAiTags());
  void chrome.storage.sync.get('aiCategories').then(({ aiCategories }) => { if (typeof aiCategories === 'string') $<HTMLTextAreaElement>('ai-categories').value = aiCategories; });
  $('ai-categories').addEventListener('change', () => { void chrome.storage.sync.set({ aiCategories: $<HTMLTextAreaElement>('ai-categories').value.slice(0, 4000) }); });
  // AI tags are off until the user turns them on in Settings (1.11.0): off, the step 4 block is gone and nothing is sent
  const showAi = (on: boolean) => { $<HTMLInputElement>('ai-on').checked = on; $('ai-box').hidden = !on; $('ai-cats-wrap').hidden = !on; };
  void chrome.storage.sync.get('aiOn').then(({ aiOn }) => showAi(aiOn === true));
  $('ai-on').addEventListener('change', () => { const on = $<HTMLInputElement>('ai-on').checked; showAi(on); void chrome.storage.sync.set({ aiOn: on }); });
  // AI descriptions (1.14.0): off until ticked, like AI tags
  const showAid = (on: boolean) => { $<HTMLInputElement>('aid-on').checked = on; $('aid-box').hidden = !on; };
  void chrome.storage.sync.get('aidOn').then(({ aidOn }) => showAid(aidOn === true));
  $('aid-on').addEventListener('change', () => { const on = $<HTMLInputElement>('aid-on').checked; showAid(on); void chrome.storage.sync.set({ aidOn: on }); });
  $('aid-write').addEventListener('click', () => void runAiDescriptions());
  $('ars-write').addEventListener('click', () => void runReviewSummary());
  $('checks-show').addEventListener('click', () => { onlyIssues = !onlyIssues; rerender('4'); });
  $('chip-sheets').addEventListener('click', () => void openInSheets(pageRecs(), note1));
  $('sheets4').addEventListener('click', () => void openInSheets(export4, (t) => { $('copy-note').textContent = t; }));
  const note4 = (t: string) => { $('export-status').textContent = t; };
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tabs button.fmt')) b.addEventListener('click', () => {
    // a review format (Reviews mode) is the Reviews preview in that format
    const kind = b.dataset.kind as ReviewsKind | undefined;
    const same = tab === b.dataset.tab && (!kind || kind === reviewsKind);
    if (kind) reviewsKind = kind;
    tab = same ? null : (b.dataset.tab as Tab);
    renderPreview();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('#rows-pick button')) b.addEventListener('click', () => {
    rowsPick = b.dataset.rows === 'ticked' ? 'auto' : (b.dataset.rows as RowsPick);
    resultsKey = ''; renderResults(lastItems);
  });
  $('export-go').addEventListener('click', async () => {
    const items = export4;
    if (tab === 'pdf') { await openCatalogue(productRows(items), note4); return; }
    if (tab === 'site') { await saveWebsite(productRows(items), note4); return; }
    if (tab === 'reviews') {
      try {
        await exportReviews(reviewsKind, reviewItems(), codePrefix);
        note4(`Saved the reviews as ${REVIEWS_EXT[reviewsKind]} through Chrome downloads.`);
        void afterDownload(`Reviews saved as ${REVIEWS_EXT[reviewsKind]} in Chrome's downloads.`);
      } catch (err) { note4(`Failed: ${err instanceof Error ? err.message : String(err)}`); }
      return;
    }
    if (tab === 'store') {
      try {
        await exportStoreCsv(storeKind, items, codePrefix);
        note4(`Saved the ${STORE_NAME[storeKind]} import file through Chrome downloads.`);
        void afterDownload(`${STORE_NAME[storeKind]} import file saved in Chrome's downloads.`);
      } catch (err) { note4(`Failed: ${err instanceof Error ? err.message : String(err)}`); }
      return;
    }
    if (tab === 'media') {
      const go = $<HTMLButtonElement>('export-go');
      // the images live on the shop's CDN: Chrome asks once for those hosts (must happen on this click)
      const origins = mediaOrigins(productRows(items));
      let allowed = false;
      try { allowed = await chrome.permissions.request({ origins }); } catch { allowed = await chrome.permissions.contains({ origins }); }
      if (!allowed) { note4('Not allowed to fetch from the image hosts; nothing downloaded.'); return; }
      go.disabled = true;
      $('media-progress').hidden = false;
      let last: MediaProgress | null = null;
      const paint = () => { if (last) renderMediaProgress(last); };
      const ticker = window.setInterval(paint, 500); // keeps the clock and the speed moving between chunks
      try {
        const r = await downloadMediaZip(productRows(items), fields, (p) => { last = p; paint(); }, codePrefix, photoNames, photosJpg);
        window.clearInterval(ticker);
        $('media-bar').style.width = '100%';
        $('media-text').textContent = `Done in ${fmtTime(r.ms)} · ${fmtBytes(r.bytes)} ZIP`;
        note4(`ZIP saved: ${r.files} file(s), ${fmtBytes(r.bytes)} in ${fmtTime(r.ms)}${r.failed ? `, ${r.failed} failed (see _failed.txt inside)` : ''}.`);
        notify('Images & videos ZIP ready', `${r.files} file(s), ${fmtBytes(r.bytes)}, ${fmtTime(r.ms)}${r.failed ? ` · ${r.failed} failed` : ''} · check Chrome's downloads.`);
        void afterDownload(`The images & videos ZIP is saved: ${r.files} file(s), ${fmtBytes(r.bytes)}${r.failed ? `, ${r.failed} could not be fetched` : ''}.`);
      } catch (err) { window.clearInterval(ticker); note4(`Failed: ${err instanceof Error ? err.message : String(err)}`); }
      go.disabled = false;
    } else if (tab) await exportNow(tab, items, note4);
  });
  $('clear').addEventListener('click', () => void clearList());
  // step 1: start over: empty the list (asked first), then read the shop page again
  $('again-go').addEventListener('click', async () => { if (await clearList()) $('regenerate').click(); });
  $('list-notice-clear').addEventListener('click', () => void clearList());
  $('list-notice-keep').addEventListener('click', () => {
    const here = page ? siteOf(page.url) : '';
    if (here) keptTogether.add(here);
    renderListNotice();
  });
}

// ---- page reading ----------------------------------------------------------------------------------------
/** SPA navigations come in bursts (pushState per filter click); read the page once the URL has settled. */
let refreshTimer: number | null = null;
function debouncedRefresh(): void {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { refreshTimer = null; void refresh(); }, 800) as unknown as number;
}

/** Re-reads of a page that showed no products yet: after 1.5, 3 and 5 seconds, for the same address only. */
const EMPTY_RETRY_MS = [1500, 3000, 5000];
let emptyRetry = { url: '', n: 0 };
function waitForProducts(url: string): boolean {
  if (emptyRetry.url !== url) emptyRetry = { url, n: 0 };
  const delay = EMPTY_RETRY_MS[emptyRetry.n];
  if (delay === undefined) return false;
  emptyRetry.n++;
  setTimeout(() => { if (lastUrl === url) void refresh(); }, delay);
  return true;
}

let refreshing = false;
let refreshAgain = false;
let lastUrl: string | null = null;

/** Re-render what depends on the kept fields; step 3 keeps the user's choices (it is set when the page changes). */
function renderAll(): void {
  renderStep1();
  renderStep2();
  renderPlan();
  renderResults(lastItems);
}

/** Read the active tab and fill the steps. Re-run on every tab change (sidebar) or Re-generate. */
async function refresh(): Promise<void> {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try {
    $('allow').hidden = true;
    api = await apiUrl();
    const s = await refreshItems();
    if (s.running) { renderProgress(s); if (poll === null) await watchCrawl(); return; }
    let tabInfo: { id: number; url: string };
    try {
      tabInfo = await activeTab();
    } catch (err) {
      $('page').textContent = '';
      page = null;
      setStatus(err instanceof Error ? err.message : String(err), 'err');
      renderAll();
      await afterRead();
      return;
    }
    $('page').textContent = tabInfo.url;
    $('page').title = tabInfo.url;
    setStatus('Reading the page…');
    $('grid1').classList.add('loading');
    let product: ExtractedProduct;
    try {
      product = await askPage<ExtractedProduct>(tabInfo.id, 'extract', messageFor(tabInfo.url));
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      page = null;
      if (/cannot access|host permission|must request permission/i.test(m)) {
        setStatus('Click "Allow this site" once, then the panel reads this and every page of the site.', 'muted');
        $('allow').hidden = false;
        $('allow-btn').onclick = async () => {
          const granted = await chrome.permissions.request({ origins: [`${new URL(tabInfo.url).origin}/*`] });
          if (granted) { void chrome.runtime.sendMessage({ type: 'site-allowed' }); void refresh(); }
        };
      } else setStatus(m, 'err');
      renderAll();
      await afterRead();
      return;
    }
    const changed = tabInfo.url !== lastUrl;
    lastUrl = tabInfo.url;
    // a product page (by its own signals) is always handled as one product; the links on it (recommended items) are never followed.
    // Otherwise look for product cards first: a page with two or more product links is a collection, even if it
    // has a title and pictures (search pages do); only a page with no product links falls back to "one product".
    let listing: ExtractedRecords | null = null;
    let listingError: string | null = null;
    if (!product.isProductPage) {
      try { listing = await askPage<ExtractedRecords>(tabInfo.id, 'records', messageFor(tabInfo.url)); } catch (err) { listingError = err instanceof Error ? err.message : String(err); }
    }
    const isProduct = product.isProductPage || ((listing?.records.length ?? 0) < 2 && Boolean(product.fields.name) && product.images.length > 0);
    if (isProduct) {
      page = { tabId: tabInfo.id, url: tabInfo.url, kind: 'product', product };
      // only guessed from the title and pictures: it may be a listing whose cards a script draws later (Tata CLiQ,
      // Purplle, The Souled Store), so it is shown at once and read again a few times
      if (product.isProductPage || listingError) emptyRetry = { url: '', n: 0 };
      else waitForProducts(tabInfo.url);
      renderProductEdit(product);
      setStatus(product.images.length ? `Product page: ${product.fields.name ?? product.title}` : `Product page: ${product.fields.name ?? product.title} (no images found)`, product.images.length ? 'muted' : 'err');
    } else if (listing && listing.records.length) {
      page = { tabId: tabInfo.id, url: tabInfo.url, kind: 'listing', listing };
      emptyRetry = { url: '', n: 0 };
      setStatus(`Collection page: ${listing.records.length} products found.`);
    } else if (!listingError && waitForProducts(tabInfo.url)) {
      // shops that draw their products with a script after loading (search apps, filters that swap the results
      // without reloading) are read a moment too early: read the same page again before giving up
      page = { tabId: tabInfo.id, url: tabInfo.url, kind: 'none' };
      setStatus('Waiting for this page’s products to appear…');
    } else {
      page = { tabId: tabInfo.id, url: tabInfo.url, kind: 'none' };
      setStatus(listingError ? `Could not read the listing: ${listingError}` : 'No product and no product links found on this page. Open a product or collection page.', 'err');
      // the empty list below says the same; the text stays for the report email
      if (!listingError) status.hidden = true;
    }
    if (changed) renderStep3();
    renderStep1();
    renderStep2();
    renderPlan();
    renderResults(lastItems);
    await afterRead();
  } finally {
    $('grid1').classList.remove('loading');
    refreshing = false;
    if (refreshAgain) { refreshAgain = false; void refresh(); }
  }
}

async function main(): Promise<void> {
  if (WINDOW_MODE) { document.body.classList.add('window'); $('open-window').hidden = true; }
  await loadFields();
  renderFieldsSettings();
  $<HTMLInputElement>('api').value = await apiUrl();
  // the code prefix has a box in step 2 and one in Settings: one setting, both boxes show it
  const prefixInputs = ['code-prefix', 'code-prefix-2'].map((id) => $<HTMLInputElement>(id));
  for (const box of prefixInputs) {
    box.value = codePrefix;
    box.addEventListener('input', () => {
      codePrefix = box.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4);
      for (const b of prefixInputs) if (b.value !== codePrefix) b.value = codePrefix;
      void chrome.storage.sync.set({ codePrefix });
      renderAll();
    });
  }
  $('api').addEventListener('change', () => { void chrome.storage.sync.set({ api: $<HTMLInputElement>('api').value.trim() }); void refresh(); });
  void chrome.storage.sync.get('webhook').then(({ webhook }) => { if (typeof webhook === 'string') $<HTMLInputElement>('webhook').value = webhook; });
  $('webhook-save').addEventListener('click', () => void saveWebhook());
  $('run-download').addEventListener('click', () => showView('download'));
  $('stop').addEventListener('click', () => { $<HTMLButtonElement>('stop').disabled = true; setStatus('Stopping…'); void chrome.runtime.sendMessage({ type: 'crawl-stop' }); });
  $('start').addEventListener('click', () => void start());
  $('list-start').addEventListener('click', () => void startList());
  void ask<Watch[]>({ type: 'schedule-get' }).then(renderWatches);
  $('open-window').addEventListener('click', async () => {
    const t = await activeTab().catch(() => null);
    const url = chrome.runtime.getURL(`sidepanel.html?window=1${t ? `&tab=${t.id}` : ''}`);
    await chrome.windows.create({ url, type: 'popup', width: 1280, height: 860 });
  });
  for (const id of ['send-api', 'concurrency', 'skip-existing', 'scroll-rounds', 'load-more', 'repeat']) $(id).addEventListener('change', renderPlan);
  for (const id of ['delay', 'concurrency']) $(id).addEventListener('input', renderPlan);
  $('auto-speed').addEventListener('change', () => { renderStep3(); renderPlan(); });
  const loadSpeeds = () => void chrome.storage.local.get('speeds').then((r) => { speeds = r.speeds; renderStep3(); renderPlan(); });
  loadSpeeds();
  chrome.storage.onChanged?.addListener((changes, area) => { if (area === 'local' && 'speeds' in changes) loadSpeeds(); });
  // these change how many products a page holds or which pages a product range needs
  for (const id of ['follow', 'how-quick', 'count-max', 'count-range']) $(id).addEventListener('change', () => { renderStep2(); renderPlan(); });
  for (const id of ['page-from', 'page-to']) $(id).addEventListener('input', () => { renderStep2(); renderPlan(); });
  // typing in a box chooses its way of counting
  $('max-products').addEventListener('input', () => { $<HTMLInputElement>('count-max').checked = true; renderStep2(); renderPlan(); });
  for (const id of ['prod-from', 'prod-to']) $(id).addEventListener('input', () => { $<HTMLInputElement>('count-range').checked = true; renderStep2(); renderPlan(); });
  $('pages-this').addEventListener('click', () => setPages('this'));
  $('what-products').addEventListener('click', () => setWhat('products'));
  $('what-reviews').addEventListener('click', () => setWhat('reviews'));
  const reviews3 = () => { renderReviews3(); renderSteps(); renderPreview(); };
  $('rsearch-icon').innerHTML = icon('search');
  $('rsearch').addEventListener('input', () => { rSearch = $<HTMLInputElement>('rsearch').value; reviews3(); });
  for (const b of document.querySelectorAll<HTMLButtonElement>('#rstars button')) b.addEventListener('click', () => {
    rStars = b.dataset.s!;
    for (const o of document.querySelectorAll<HTMLButtonElement>('#rstars button')) o.classList.toggle('on', o === b);
    reviews3();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('#reviews-seg button')) b.addEventListener('click', () => {
    reviewsPer = Number(b.dataset.n);
    for (const o of document.querySelectorAll<HTMLButtonElement>('#reviews-seg button')) o.classList.toggle('on', o === b);
    renderStep2(); renderPlan();
  });
  // the price alert only applies to repeating runs
  $('repeat').addEventListener('change', () => { $('repeat-more').hidden = !$<HTMLSelectElement>('repeat').value; });
  $('continue-run').addEventListener('click', () => void continueRun());
  $('pages-all').addEventListener('click', () => setPages('all'));
  $('pages-choose').addEventListener('click', () => { const f = $<HTMLInputElement>('page-from'); f.focus(); f.select(); });
  $('expand-now').addEventListener('click', () => void expandNow());
  wireSteps();
  wireExports();
  wireViews();
  wireSettings();
  wireWebsite();
  wireProductForm();
  wireViewsNav();
  for (const id of ['mode1', 'mode4']) $(id).addEventListener('click', () => setTableMode(!tableMode));
  setTableMode((await chrome.storage.local.get('gridMode')).gridMode === 'table', false);
  initTeach({ page: () => page, refresh, setStatus, windowMode: WINDOW_MODE });
  if (!PINNED_TAB) chrome.tabs.onActivated.addListener(() => void refresh());
  // A page load ends with status "complete"; a single-page shop only changes the tab's URL (history.pushState),
  // which arrives here as `info.url` and is what the panel has to follow to keep showing the page in front of the user.
  chrome.tabs.onUpdated.addListener((id, info, t) => {
    const mine = PINNED_TAB ? id === PINNED_TAB : t.active;
    if (!mine) return;
    if (info.status === 'complete') void refresh();
    else if (info.url && info.url !== lastUrl) debouncedRefresh();
  });
  // a single-page shop swaps the listing without reloading the tab: the content script reports the new URL
  chrome.runtime.onMessage.addListener((msg: { type?: string; text?: string; done?: boolean; shown?: number; url?: string; added?: Review[]; sofar?: number }, sender) => {
    // a run the panel did not start (a repeating run): follow its progress and the list
    if (msg?.type === 'run-started') { void watchCrawl(); return; }
    if (msg?.type === 'reviews-progress' && msg.added) {
      // a review page read (1.13.0): its reviews join the product in step 3
      if (!liveReviews || liveReviews.from !== msg.url) return;
      liveReviews.item = { ...liveReviews.item, reviews: [...liveReviews.item.reviews!, ...msg.added] };
      liveReviews.pages++;
      showLiveReviews();
      setStatus(`Read ${msg.sofar}${reviewsTotal ? ` of ${reviewsTotal}` : ''} reviews · page ${liveReviews.pages}…`);
      return;
    }
    if (msg?.type === 'reviews-progress') {
      setStatus(`Loaded ${msg.shown} review${msg.shown === 1 ? '' : 's'}${reviewsTotal ? ` of ${reviewsTotal}` : ''}… keep this tab open.`);
      return;
    }
    if (msg?.type === 'ai-note' || msg?.type === 'aid-note') {
      $(msg.type).textContent = msg.text ?? ''; setStatus(msg.text ?? '');
      if (msg.done) void refreshItems().then(() => { listRevision++; renderAll(); });
      return;
    }
    if (msg?.type !== 'page-url-changed') return;
    const fromThisPage = PINNED_TAB ? sender.tab?.id === PINNED_TAB : sender.tab?.active === true;
    if (fromThisPage) debouncedRefresh();
  });
  await refresh();
}

void main();
