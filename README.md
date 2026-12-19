# Web Product Scraper

A free Chrome extension that turns an online shop's product pages into a spreadsheet and a folder of photos.

Open a category, search or product page and the side panel lists its products as a table, with name, price and list price as numbers, SKU, brand, stock, description, and every image and video. Download it as Excel, CSV or JSON, as a Shopify or WooCommerce import file, as a ZIP with a folder of full-size photos for each product, or as a PDF catalogue with a WhatsApp button on every product.

- Chrome Web Store: https://chromewebstore.google.com/detail/web-product-scraper/kadmncbolnfbdlklpnghcgagelbljjhn
- Website and guides: https://webproductscraper.com/

There is no account and no paid tier, and everything stays in your browser.

## What it does

- **Reads the page you are on.** Shopify, WooCommerce, Magento 2 and BigCommerce stores each have their own reader. Other shops are read from the product data they publish (JSON-LD, Open Graph, embedded theme data).
- **Scrapes many pages in one run.** Up to 500 listing pages per run, read quick from the list cards or full from each product page. A run can also read a pasted list of links.
- **Repeats and watches prices.** A page can be read again every day or week, with a notification when a price drops. Price changes are marked as up, down or new in your list.
- **Exports what you need.** Excel, CSV, JSON, a shop import file, a photo and video ZIP, or a PDF catalogue. Search, filter and tick rows first, and the export holds exactly those rows.
- **Learns odd shops.** If a shop is read wrong, Teach this site lets you click the right value once, and every page of that shop is read correctly from then on.

## Screenshots

Taken on a made-up sample shop (captured with version 1.13.0).

![A shop page and the Excel file it becomes](assets/screenshots/shop-to-excel.png)
![A PDF catalogue with a WhatsApp button on every product](assets/screenshots/pdf-catalogue.png)
![Price-drop notification and the list with changes marked](assets/screenshots/price-drops.png)

## Supported platforms

Each of these has its own reader in `src/parse/adapters/`: Shopify, WooCommerce, Magento 2, BigCommerce, OpenCart, PrestaShop, HikaShop and VirtueMart, plus readers for a few large Indian marketplaces. Every other shop is read from the structured data its pages publish (JSON-LD, Open Graph, embedded theme data), and **Teach this site** covers shops that are still read wrong. How well a given shop reads depends on how it publishes its data; the saved pages in `test/fixtures/` show what is covered by tests.

## Install

- **From the Chrome Web Store** (recommended): see the link above.
- **From source**: see [Run it from source](#run-it-from-source).

## Architecture

- `src/parse/` is the shared parsing engine: platform adapters, structured-data readers, variants, stock, images and reviews. It is built on [cheerio](https://cheerio.js.org/) and is pure code that runs the same in Node (tests) and in the browser (extension bundle).
- `extension/src/` is the Chrome extension (Manifest V3): a side panel (`sidepanel.ts`), a background service worker that runs and schedules scrapes (`background.ts`), and a content script (`content.ts`) injected into the page being read. A picker (`picker.ts`) is injected only when you use Teach this site.
- `extension/build.mjs` bundles each entry point with esbuild into `extension/dist/`.
- `src/index.ts` and the rest of `src/` outside `parse/` also contain a command-line crawler that predates the extension. It is not part of the extension build.

## Privacy and security

- The scraped list lives in Chrome's local storage (`chrome.storage.local`). There is no account and no analytics code.
- The extension sends nothing anywhere unless you type the address of your own tool (a webhook or import address) in its settings, or switch on the optional AI features (off by default). These send the chosen products' names, descriptions and prices, and for review summaries the review text with links, emails and phone numbers removed, to a server run by the author, and only after you agree once. The server's source is not in this repository.
- On install the extension opens its guide page on webproductscraper.com, and when it is uninstalled Chrome opens a page there whose address includes the extension version. These are plain page visits; no scraped data is attached.
- Access to a shop is requested one site at a time, when you start a run there. The extension opens only a few tabs at once, waits between page loads, and stops by itself if a site starts refusing. Please respect each site's terms of use.

Permissions in `extension/manifest.json` and what they are used for:

| Permission | Used for |
|---|---|
| `activeTab`, `scripting` | Reading the page you are on; injecting the content script |
| `storage`, `unlimitedStorage` | Keeping the list and settings on your computer |
| `sidePanel` | The side panel interface |
| `tabs`, `tabGroups` | Opening the few tabs a run reads, and grouping them |
| `downloads` | Saving Excel, CSV, JSON, ZIP and PDF files |
| `notifications`, `alarms` | Price-drop alerts and repeated runs |
| `http://127.0.0.1/*`, `http://localhost/*` | Optional hand-off to a tool you run on your own computer |
| optional `https://*/*`, `http://*/*` | Shops, requested one site at a time |

This project has not had an independent security audit. To report a vulnerability, see [`.github/SECURITY.md`](.github/SECURITY.md).

Known limits: `npm audit` reports 4 moderate advisories in `css-what`, reached through `cheerio`; the fix is a breaking major upgrade and is not applied yet. The extension runs `cheerio` on pages you choose to read.

## Run it from source

You need Node.js 20 or newer.

```bash
npm install
npm run build:extension
```

Then in Chrome open `chrome://extensions`, turn on Developer mode, choose Load unpacked, and select the `extension/` folder.

## Develop

CI (`.github/workflows/ci.yml`) runs the first four commands below on every push and pull request.

| Command | What it does |
|---|---|
| `npm test` | Runs the unit tests (Vitest) against the saved shop pages in `test/fixtures/` |
| `npm run typecheck` | Type-checks the shared parsing code in `src/` |
| `npm run typecheck:extension` | Type-checks the extension |
| `npm run build:extension` | Bundles the extension into `extension/dist/` |
| `npm run e2e` | Drives a real Chrome with the built extension (needs Playwright; not run in CI) |

## Layout

```
extension/            the Chrome extension (manifest, side panel, background worker, content script, e2e scripts)
src/parse/            product readers: one adapter per platform, plus structured data, variants, stock, images, reviews
src/                  shared code the extension imports (profiles, pagination, URL handling)
configs/              bundled settings for specific shops
test/                 unit tests and saved shop pages used as fixtures
```

Adding a platform means adding an adapter in `src/parse/adapters/`, registering it in `src/parse/adapters/index.ts`, and adding a fixture and a test.

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

MIT, see [LICENSE](LICENSE).

## Author

Made by Ashutosh Gaikwad, an independent developer.
