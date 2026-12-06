import { cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const manifest = require.resolve('pdfjs-dist/package.json');
const source = dirname(manifest);
const { version } = require(manifest);
const target = fileURLToPath(new URL(`../public/pdfjs/${version}/`, import.meta.url));

await mkdir(target, { recursive: true });
await Promise.all([
  cp(join(source, 'legacy/build/pdf.worker.min.mjs'), join(target, 'pdf.worker.mjs')),
  cp(join(source, 'LICENSE'), join(target, 'LICENSE')),
  ...['cmaps', 'standard_fonts', 'wasm', 'iccs'].map((name) =>
    cp(join(source, name), join(target, name), { recursive: true })),
]);
