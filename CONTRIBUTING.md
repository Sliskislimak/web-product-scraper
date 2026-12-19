# Contributing

Thanks for helping. Bug reports, fixes for shops that are read wrong, and new platform readers are all welcome.

## Set up

You need Node.js 20 or newer (CI uses 22).

```bash
npm ci
npm test
npm run build:extension
```

Load the `extension/` folder unpacked in Chrome (`chrome://extensions`, Developer mode, Load unpacked).

## Before you open a pull request

Run the same four checks CI runs:

```bash
npm test
npm run typecheck
npm run typecheck:extension
npm run build:extension
```

`npm run e2e` drives a real Chrome with the built extension (it needs Playwright's browser and is not run in CI).

## Fixing a shop that is read wrong

1. Save the page's HTML under `test/fixtures/` (remove personal data, logins and cookies from it).
2. Add a test in `test/` that reads it and checks the fields that were wrong. It should fail before your fix.
3. Fix the reader. Keep the change small.

## Adding a platform

Add an adapter in `src/parse/adapters/`, register it in `src/parse/adapters/index.ts`, and add a fixture and a test.

## Code notes

- Code in `src/` that the extension bundles must not import Node-only modules (`node:*`).
- A new permission, network request or dependency needs a reason in the pull request.
- Keep changes focused: one fix or feature per pull request.

## Security problems

Do not open a public issue. See [`.github/SECURITY.md`](.github/SECURITY.md).

## License

By contributing you agree that your work is released under the MIT license in [`LICENSE`](LICENSE).
