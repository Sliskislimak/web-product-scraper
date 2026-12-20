// Bundles the Second Brain Shopper MV3 extension into extension/dist/
import { build } from 'esbuild';

await build({
  entryPoints: [
    'extension/src/content.ts',
    'extension/src/sidepanel.ts',
    'extension/src/background.ts',
    'extension/src/options.ts',
    'extension/src/picker.ts',
  ],
  outdir: 'extension/dist',
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  platform: 'browser',
  alias: { cheerio: 'cheerio/slim' },
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});
