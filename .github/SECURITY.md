# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**
(a private security advisory). Include the extension version, what you did, what you expected and what happened,
and a saved page or steps that reproduce it.

This is a one-person project, so replies are best effort. You can expect an acknowledgement as soon as the report is
seen, and a fix released through the Chrome Web Store once it is confirmed. Please give me time to ship a fix before
you publish details.

## Supported versions

Only the latest published version of the extension is supported. The current version is in
[`extension/manifest.json`](../extension/manifest.json).

## Scope

In scope: the Chrome extension in `extension/` and the parsing code in `src/` that it bundles.

Out of scope: the websites the extension reads, other people's shops, and the optional AI server (its source is not in
this repository; report problems with it the same way and they will be passed on).

## What the extension does with your data

- Scraped products are kept in Chrome's local storage (`chrome.storage.local`) on your computer.
- Access to a shop is requested one site at a time (`chrome.permissions.request`) when you start a run there. The
  manifest lists `https://*/*` and `http://*/*` only as *optional* host permissions.
- Nothing is sent anywhere unless you set an address of your own (a webhook, or a local import API) or switch on the
  optional AI features, which send the chosen products' names, descriptions and prices (and, for review summaries,
  scrubbed review text) to a server run by the author, and only after you agree once.

See the [Privacy section of the README](../README.md#privacy-and-security) for the full list of permissions.

## Security status

This project has **not** had an independent security audit. The notes above and in the README come from reading the
code, not from a third-party review. Dependencies are checked with `npm audit`; known open advisories are listed in
the README.
