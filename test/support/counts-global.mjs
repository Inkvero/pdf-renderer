// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders a letter with a built copy of this package and prints, as JSON, the SHA-256 of the PDF and the error of a
// render with the font in `font` (or `null`), first with no `__fontCounts` anywhere, then with an object set as
// `globalThis.__fontCounts`, then with one on `Object.prototype`; and what was written into those objects. Run in a
// new process by the test of the published build: node counts-global.mjs <built index.mjs> <font file>

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [built, fontFile] = process.argv.slice(2);
const { render } = await import(pathToFileURL(built).href);
const inter = new Uint8Array(readFileSync(new URL('../fonts/Inter-Regular.ttf', import.meta.url)));
const other = new Uint8Array(readFileSync(fontFile));
const document = {
  meta: { title: 'Note', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [{ type: 'paragraph', content: ['Seeds and bulbs, ready to plant.'] }],
};
const options = (data) => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], rememberFonts: false, timeoutMs: 5_000 });
const once = async () => {
  const { pdf } = await render(document, options(inter));
  const error = await render(document, options(other)).then(() => null, (caught) => `${caught?.code}: ${caught?.message}`);
  return { sha256: createHash('sha256').update(pdf).digest('hex'), error };
};

const results = [await once()];
const own = {};
globalThis.__fontCounts = own;
results.push(await once());
delete globalThis.__fontCounts;
const inherited = {};
Object.defineProperty(Object.prototype, '__fontCounts', { value: inherited, configurable: true, enumerable: false, writable: true });
results.push(await once());
delete Object.prototype.__fontCounts;
console.log(JSON.stringify({ results, written: [Object.keys(own).length, Object.keys(inherited).length] }));
