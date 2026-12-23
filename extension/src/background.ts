// Service Worker for Second Brain Shopper (MV3).
// Owns: Side Panel per tab, anti-DataDome sequential Allegro queue, CAPTCHA pause/resume,
// and ALL REST calls to Unified Second Brain (`SecondBrainClient`).

import { isAllegroUrl, type CartOfferSeed } from './allegro_cart.js';
import { SecondBrainClient, type BatchIngestPayload, type IngestOfferPayload } from './api_client.js';
import { faster, slower, speedFor, type Speed } from './speed.js';
import { extractProductSpecs, type ExtractedOfferSpecs } from './specs_extractor.js';

export interface ShopperSettings {
  secondBrainUrl: string;
  authToken: string;
  openWebuiUrl: string;
  openWebuiFolderId: string;
}

export const DEFAULT_SETTINGS: ShopperSettings = {
  secondBrainUrl: 'http://127.0.0.1:18765',
  authToken: '',
  openWebuiUrl: 'https://second-brain-hub.tailbdc6f9.ts.net:8448',
  openWebuiFolderId: '',
};

const SETTINGS_KEY = 'sb_shopper_settings';
const LAST_RESULT_KEY = 'sb_shopper_last_result';
const PANEL_PATH = 'sidepanel.html';
const PAGE_LOAD_TIMEOUT_MS = 45_000;

export interface RunState {
  status: 'idle' | 'running' | 'paused_captcha' | 'submitting' | 'done' | 'error' | 'stopped';
  total: number;
  done: number;
  currentUrl: string | null;
  lastDelayMs: number;
  message: string;
  collectedItems: IngestOfferPayload[];
  remainingSeeds: CartOfferSeed[];
  pendingContext: RunStartContext | null;
  lastResult: Record<string, any> | null;
}

export interface RunStartContext {
  tabId: number;
  scope: 'cart' | 'single';
  title: string;
  source_site: string;
  category: string;
  mission_prompt: string;
  execution_mode: 'sieve_only' | 'antigravity_mission' | 'open_webui';
  profile_id: number | null;
  new_profile_text: string | null;
  new_profile_name: string | null;
  save_new_profile: boolean;
  image_scan_mode?: 'none' | 'ocr_only' | 'ocr_then_vision';
}

let runState: RunState = {
  status: 'idle',
  total: 0,
  done: 0,
  currentUrl: null,
  lastDelayMs: 0,
  message: '',
  collectedItems: [],
  remainingSeeds: [],
  pendingContext: null,
  lastResult: null,
};

let stopRequested = false;
let stopWaiters: Array<() => void> = [];

function requestStop(): void {
  stopRequested = true;
  for (const w of stopWaiters) w();
  stopWaiters = [];
}

const untilStop = () => new Promise<void>((resolve) => (stopRequested ? resolve() : stopWaiters.push(resolve)));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function pauseInterruptible(ms: number): Promise<boolean> {
  if (ms <= 0) return !stopRequested;
  await Promise.race([sleep(ms), untilStop()]);
  return !stopRequested;
}

function randomAllegroJitterMs(minMs = 2500, maxMs = 4500): number {
  return Math.floor(minMs + Math.random() * (maxMs - minMs));
}

async function getSettings(): Promise<ShopperSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
}

async function getClient(): Promise<{ client: SecondBrainClient; settings: ShopperSettings }> {
  const settings = await getSettings();
  return { client: new SecondBrainClient(settings.secondBrainUrl, settings.authToken), settings };
}

// ---- Side Panel per-tab activation ----
chrome.action.onClicked.addListener((tab) => {
  const tabId = tab.id;
  if (tabId === undefined) return;
  void chrome.sidePanel.setOptions({ tabId, path: PANEL_PATH, enabled: true }).catch(() => undefined);
  void chrome.sidePanel.open({ tabId }).catch(() => undefined);
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
});

// ---- Tab extraction helpers ----
function isScriptableUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  return /^https?:\/\//i.test(rawUrl);
}

function originPatternForUrl(rawUrl: string): string | null {
  if (!isScriptableUrl(rawUrl)) return null;
  try {
    const u = new URL(rawUrl);
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

async function askTab<T>(tabId: number, msg: Record<string, unknown>): Promise<T> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['dist/content.js'] });
  const res = (await chrome.tabs.sendMessage(tabId, msg)) as T | undefined;
  if (res === undefined) throw new Error('Brak odpowiedzi z karty przeglądarki.');
  return res;
}

async function fetchOfferHtmlWithoutTab(seed: CartOfferSeed): Promise<ExtractedOfferSpecs | null> {
  try {
    const res = await fetch(seed.url, { credentials: 'include', redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!/html/i.test(ct)) return null;
    const html = await res.text();
    const specs = await extractProductSpecs(res.url || seed.url, html, {
      fetchImpl: fetch.bind(globalThis),
      selectedVariant: seed.selected_variant,
    });
    if (specs.is_blocked_captcha) return specs;
    // If SSR HTML has neither price nor attributes, signal fallback to hidden tab
    if (specs.price_pln === null && Object.keys(specs.attributes).length === 0) {
      return null;
    }
    return specs;
  } catch {
    return null;
  }
}

async function extractOfferInHiddenTab(seed: CartOfferSeed, groupRef: { id?: number }): Promise<ExtractedOfferSpecs> {
  const tab = await chrome.tabs.create({ url: seed.url, active: false });
  const tabId = tab.id!;
  try {
    try {
      if (groupRef.id === undefined) {
        groupRef.id = await chrome.tabs.group({ tabIds: [tabId] });
        await chrome.tabGroups.update(groupRef.id, { title: 'SB Shopper', color: 'blue', collapsed: true });
      } else {
        await chrome.tabs.group({ tabIds: [tabId], groupId: groupRef.id });
      }
    } catch {
      /* cosmetic */
    }

    const loaded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(onUpdated);
        reject(new Error('Przekroczono czas ładowania karty oferty (45s).'));
      }, PAGE_LOAD_TIMEOUT_MS);
      function onUpdated(id: number, info: { status?: string }): void {
        if (id !== tabId || info.status !== 'complete') return;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.get(tabId).then((t) => {
        if (t.status === 'complete') onUpdated(tabId, { status: 'complete' });
      }).catch(() => undefined);
    });

    await Promise.race([loaded, untilStop()]);
    if (stopRequested) throw new Error('Zatrzymano przez użytkownika.');
    await pauseInterruptible(900);
    if (stopRequested) throw new Error('Zatrzymano przez użytkownika.');

    const resp = await askTab<{ ok: boolean; specs?: ExtractedOfferSpecs; error?: string }>(tabId, {
      type: 'extract-specs',
      selectedVariant: seed.selected_variant,
    });
    if (!resp.ok || !resp.specs) {
      throw new Error(resp.error || 'Nie udało się odczytać oferty w karcie.');
    }
    return resp.specs;
  } finally {
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }
}

function mergeSeedAndSpecs(seed: CartOfferSeed, specs: ExtractedOfferSpecs): IngestOfferPayload {
  return {
    url: specs.url || seed.url,
    title: specs.title && specs.title !== seed.url ? specs.title : seed.title,
    price_pln: specs.price_pln ?? seed.price_pln,
    currency: specs.currency || 'PLN',
    selected_variant: specs.selected_variant ?? seed.selected_variant,
    seller: specs.seller ?? seed.seller,
    free_return: specs.free_return,
    attributes: specs.attributes || {},
    raw_description: specs.raw_description || '',
    image_urls: specs.image_urls || [],
  };
}

async function submitCollectedBatch(ctx: RunStartContext, items: IngestOfferPayload[]): Promise<Record<string, any>> {
  runState.status = 'submitting';
  runState.message = `Wysyłanie ${items.length} ofert do Sita Second Brain...`;
  const { client } = await getClient();
  const payload: BatchIngestPayload = {
    title: ctx.title,
    source_site: ctx.source_site,
    category: ctx.category,
    mission_prompt: ctx.mission_prompt,
    execution_mode: ctx.execution_mode,
    profile_id: ctx.profile_id,
    new_profile_text: ctx.new_profile_text,
    new_profile_name: ctx.new_profile_name,
    save_new_profile: ctx.save_new_profile,
    items,
  };
  const res = await client.ingestBatch(payload);
  if (ctx.image_scan_mode && ctx.image_scan_mode !== 'none' && res?.batch_id) {
    runState.message =
      ctx.image_scan_mode === 'ocr_only'
        ? 'Skanowanie metek lokalnie (OCR CPU — 0 tokenów)...'
        : 'Skanowanie metek i miarki (OCR → darmowe Vision)...';
    try {
      const scanRes = await client.scanBatchImages(Number(res.batch_id), ctx.image_scan_mode);
      if (scanRes?.open_webui_prompt) res.open_webui_prompt = scanRes.open_webui_prompt;
      if (scanRes?.antigravity_mission_md) res.antigravity_mission_md = scanRes.antigravity_mission_md;
      res.image_scan_summary = scanRes;
    } catch (err) {
      res.image_scan_error = err instanceof Error ? err.message : String(err);
    }
  }
  runState.lastResult = res;
  await chrome.storage.local.set({ [LAST_RESULT_KEY]: res }).catch(() => undefined);
  return res;
}

async function executeRunQueue(ctx: RunStartContext, resuming: boolean): Promise<void> {
  stopRequested = false;
  stopWaiters = [];

  try {
    if (ctx.scope === 'single') {
      runState = {
        status: 'running',
        total: 1,
        done: 0,
        currentUrl: null,
        lastDelayMs: 0,
        message: 'Pobieranie danych z bieżącej karty (0 LLM)...',
        collectedItems: [],
        remainingSeeds: [],
        pendingContext: ctx,
        lastResult: runState.lastResult,
      };
      const tab = await chrome.tabs.get(ctx.tabId);
      runState.currentUrl = tab.url || null;
      const resp = await askTab<{ ok: boolean; specs?: ExtractedOfferSpecs; error?: string }>(ctx.tabId, {
        type: 'extract-specs',
      });
      if (!resp.ok || !resp.specs) {
        throw new Error(resp.error || 'Błąd ekstrakcji strony.');
      }
      if (resp.specs.is_blocked_captcha) {
        runState.status = 'paused_captcha';
        runState.message = 'Wykryto weryfikację Allegro (CAPTCHA) — odklikaj ją w karcie i kliknij Wznów.';
        return;
      }
      const item: IngestOfferPayload = {
        url: resp.specs.url,
        title: resp.specs.title,
        price_pln: resp.specs.price_pln,
        currency: resp.specs.currency,
        selected_variant: resp.specs.selected_variant,
        seller: resp.specs.seller,
        free_return: resp.specs.free_return,
        attributes: resp.specs.attributes,
        raw_description: resp.specs.raw_description,
        image_urls: resp.specs.image_urls || [],
      };
      runState.collectedItems = [item];
      runState.done = 1;
      await submitCollectedBatch(ctx, runState.collectedItems);
      runState.status = 'done';
      runState.message = `Zakończono: ✅ ${runState.lastResult?.pass_count ?? 0} | 🔍 ${runState.lastResult?.needs_ai_count ?? 0} | ❌ ${runState.lastResult?.rejected_count ?? 0}`;
      return;
    }

    // Allegro Cart sequential queue
    if (!resuming) {
      runState = {
        status: 'running',
        total: 0,
        done: 0,
        currentUrl: null,
        lastDelayMs: 0,
        message: 'Czytanie koszyka Allegro (0 żądań HTTP)...',
        collectedItems: [],
        remainingSeeds: [],
        pendingContext: ctx,
        lastResult: runState.lastResult,
      };
      const cartResp = await askTab<{ ok: boolean; items?: CartOfferSeed[]; error?: string }>(ctx.tabId, {
        type: 'extract-cart',
      });
      if (!cartResp.ok || !cartResp.items || cartResp.items.length === 0) {
        throw new Error(cartResp.error || 'Nie znaleziono ofert w koszyku Allegro.');
      }
      runState.remainingSeeds = [...cartResp.items];
      runState.total = cartResp.items.length;
    } else {
      runState.status = 'running';
      runState.message = `Wznawianie kolejki (${runState.done}/${runState.total})...`;
    }

    const groupRef: { id?: number } = {};
    const { speeds } = await chrome.storage.local.get('speeds');
    const hostKey = ctx.source_site || 'allegro.pl';
    let hostSpeed: Speed = speedFor(speeds, hostKey);

    while (runState.remainingSeeds.length > 0 && !stopRequested) {
      const seed = runState.remainingSeeds[0]!;
      runState.currentUrl = seed.url;
      runState.message = `Pobieranie ${runState.done + 1}/${runState.total}: ${seed.title.slice(0, 42)}...`;

      let specs = await fetchOfferHtmlWithoutTab(seed);
      if (stopRequested) break;

      if (specs && specs.is_blocked_captcha) {
        hostSpeed = slower(hostSpeed);
        await chrome.storage.local.set({ speeds: { ...(speeds || {}), [hostKey]: hostSpeed } }).catch(() => undefined);
        runState.status = 'paused_captcha';
        runState.message = 'Wykryto weryfikację Allegro (CAPTCHA) — odklikaj ją w karcie i kliknij Wznów.';
        return;
      }

      if (!specs) {
        try {
          specs = await extractOfferInHiddenTab(seed, groupRef);
        } catch (err) {
          if (stopRequested) break;
          // Non-captcha fetch/tab failure: keep minimal cart seed so batch doesn't lose the item
          runState.collectedItems.push({
            url: seed.url,
            title: seed.title,
            price_pln: seed.price_pln,
            currency: 'PLN',
            selected_variant: seed.selected_variant,
            seller: seed.seller,
            free_return: null,
            attributes: {},
            raw_description: `Błąd pobrania strony oferty: ${err instanceof Error ? err.message : String(err)}`,
            image_urls: [],
          });
          runState.remainingSeeds.shift();
          runState.done++;
          continue;
        }
      }

      if (specs.is_blocked_captcha) {
        hostSpeed = slower(hostSpeed);
        await chrome.storage.local.set({ speeds: { ...(speeds || {}), [hostKey]: hostSpeed } }).catch(() => undefined);
        runState.status = 'paused_captcha';
        runState.message = 'Wykryto weryfikację Allegro (CAPTCHA) — odklikaj ją w karcie i kliknij Wznów.';
        return;
      }

      runState.collectedItems.push(mergeSeedAndSpecs(seed, specs));
      runState.remainingSeeds.shift();
      runState.done++;

      if (runState.remainingSeeds.length > 0 && !stopRequested) {
        const isAllegro = isAllegroUrl(seed.url);
        const delayMs = isAllegro
          ? Math.max(randomAllegroJitterMs(2500, 4500), hostSpeed.delayMs >= 2500 ? hostSpeed.delayMs : 0)
          : hostSpeed.delayMs;
        runState.lastDelayMs = delayMs;
        runState.message = `Pobieranie ${runState.done}/${runState.total} · pauza ${(delayMs / 1000).toFixed(1)} s...`;
        const ok = await pauseInterruptible(delayMs);
        if (!ok) break;
      }
    }

    if (stopRequested) {
      runState.status = 'stopped';
      runState.message = `Zatrzymano (${runState.done}/${runState.total}).`;
      return;
    }

    hostSpeed = faster(hostSpeed);
    await chrome.storage.local.set({ speeds: { ...(speeds || {}), [hostKey]: hostSpeed } }).catch(() => undefined);

    await submitCollectedBatch(ctx, runState.collectedItems);
    runState.status = 'done';
    runState.message = `Zakończono: ✅ ${runState.lastResult?.pass_count ?? 0} | 🔍 ${runState.lastResult?.needs_ai_count ?? 0} | ❌ ${runState.lastResult?.rejected_count ?? 0}`;
  } catch (err) {
    runState.status = 'error';
    runState.message = err instanceof Error ? err.message : String(err);
  }
}

// ---- Message router ----
chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'shop-get-settings': {
        sendResponse({ ok: true, settings: await getSettings() });
        return;
      }
      case 'shop-save-settings': {
        const prev = await getSettings();
        const next: ShopperSettings = { ...prev, ...(msg.settings || {}) };
        await chrome.storage.local.set({ [SETTINGS_KEY]: next });
        sendResponse({ ok: true, settings: next });
        return;
      }
      case 'shop-login': {
        const baseUrl = String(msg.baseUrl || '').trim();
        const client = new SecondBrainClient(baseUrl, '');
        const res = await client.login(String(msg.username || ''), String(msg.password || ''));
        const prev = await getSettings();
        const next: ShopperSettings = { ...prev, secondBrainUrl: client.baseUrl, authToken: res.token };
        await chrome.storage.local.set({ [SETTINGS_KEY]: next });
        sendResponse({ ok: true, user: res.user, settings: next });
        return;
      }
      case 'shop-test-connection': {
        const baseUrl = String(msg.baseUrl || '').trim();
        const token = String(msg.token || '').trim();
        const client = new SecondBrainClient(baseUrl, token);
        const health = await client.health();
        const profiles = await client.listProfiles();
        sendResponse({ ok: true, health, profileCount: profiles.length });
        return;
      }
      case 'shop-list-profiles': {
        const { client } = await getClient();
        const profiles = await client.listProfiles(msg.category);
        sendResponse({ ok: true, profiles });
        return;
      }
      case 'shop-inspect-tab': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id || !isScriptableUrl(tab.url)) {
          sendResponse({
            ok: true,
            tabId: null,
            url: tab?.url ?? '',
            isAllegroCart: false,
            cartCount: 0,
            totalInCart: 0,
            checkedCount: 0,
            usingCheckedOnly: false,
            needsPermission: false,
          });
          return;
        }
        const pattern = originPatternForUrl(tab.url!);
        const hasPerm = pattern ? await chrome.permissions.contains({ origins: [pattern] }) : false;
        if (!hasPerm) {
          sendResponse({
            ok: true,
            tabId: tab.id,
            url: tab.url,
            title: tab.title || '',
            isAllegroCart: false,
            cartCount: 0,
            totalInCart: 0,
            checkedCount: 0,
            usingCheckedOnly: false,
            needsPermission: true,
            originPattern: pattern,
          });
          return;
        }
        try {
          const info = await askTab<{
            url: string;
            title: string;
            isAllegroCart: boolean;
            cartCount: number;
            totalInCart: number;
            checkedCount: number;
            usingCheckedOnly: boolean;
          }>(tab.id, { type: 'inspect-tab' });
          sendResponse({ ok: true, tabId: tab.id, needsPermission: false, ...info });
        } catch {
          sendResponse({
            ok: true,
            tabId: tab.id,
            url: tab.url,
            title: tab.title || '',
            isAllegroCart: false,
            cartCount: 0,
            totalInCart: 0,
            checkedCount: 0,
            usingCheckedOnly: false,
            needsPermission: false,
          });
        }
        return;
      }
      case 'shop-run-start': {
        if (runState.status === 'running' || runState.status === 'submitting') {
          sendResponse({ ok: false, error: 'Kolejka już działa.' });
          return;
        }
        void executeRunQueue(msg.context as RunStartContext, false);
        sendResponse({ ok: true });
        return;
      }
      case 'shop-run-resume': {
        if (runState.status !== 'paused_captcha' || !runState.pendingContext) {
          sendResponse({ ok: false, error: 'Brak wstrzymanej kolejki do wznowienia.' });
          return;
        }
        void executeRunQueue(runState.pendingContext, true);
        sendResponse({ ok: true });
        return;
      }
      case 'shop-run-stop': {
        requestStop();
        sendResponse({ ok: true });
        return;
      }
      case 'shop-run-status': {
        if (!runState.lastResult) {
          const stored = await chrome.storage.local.get(LAST_RESULT_KEY);
          if (stored[LAST_RESULT_KEY]) runState.lastResult = stored[LAST_RESULT_KEY];
        }
        sendResponse({ ok: true, state: runState });
        return;
      }
      default:
        sendResponse({ ok: false, error: 'Nieznana akcja.' });
    }
  })().catch((err: unknown) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
  return true;
});
