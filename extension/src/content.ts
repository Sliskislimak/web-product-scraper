// Content script: runs deterministic extractors on the active tab or background scrape tabs (0 LLM).
import { extractAllegroCartFromDocument, isAllegroCartUrl } from './allegro_cart.js';
import { extractProductSpecs } from './specs_extractor.js';

declare global {
  interface Window {
    __sbShopperLoaded?: boolean;
  }
}

if (!window.__sbShopperLoaded) {
  window.__sbShopperLoaded = true;

  chrome.runtime.onMessage.addListener((msg: { type?: string; selectedVariant?: string | null }, _sender, sendResponse) => {
    if (msg?.type === 'inspect-tab') {
      const isCart = isAllegroCartUrl(location.href);
      const cartItems = isCart ? extractAllegroCartFromDocument(document, location.href) : [];
      sendResponse({
        url: location.href,
        title: document.title,
        isAllegroCart: isCart,
        cartCount: cartItems.length,
      });
      return false;
    }

    if (msg?.type === 'extract-cart') {
      try {
        const items = extractAllegroCartFromDocument(document, location.href);
        sendResponse({ ok: true, items, url: location.href });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return false;
    }

    if (msg?.type === 'extract-specs') {
      extractProductSpecs(location.href, document.documentElement.outerHTML, {
        fetchImpl: fetch.bind(window),
        selectedVariant: msg.selectedVariant ?? null,
      })
        .then((specs) => sendResponse({ ok: true, specs }))
        .catch((err: unknown) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
      return true;
    }

    return false;
  });

  const announce = (): void => {
    try {
      void chrome.runtime.sendMessage({ type: 'page-url-changed', url: location.href });
    } catch {
      /* panel closed */
    }
  };
  window.addEventListener('popstate', () => setTimeout(announce, 0));
  window.addEventListener('hashchange', announce);
}
