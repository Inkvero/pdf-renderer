// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders one letter with a built copy of this package and prints, as JSON, how many font objects the render laid
// text out with, on how many of them the faster lookups were put, what the package's `fontLookups()` answers after
// the render (and before it, with `first`), and the SHA-256 of the PDF. With `off`, two of the fontkit functions they
// check are first replaced by wrappers, as another fontkit would have them. Run in a new process by the test of the
// built package: node built-lookups.mjs <directory of the package> [off] [first]

import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [directory, ...flags] = process.argv.slice(2);
// fontkit as the package finds it: from the package's own place on disk, through any links.
const found = createRequire(join(realpathSync(directory), 'package.json')).resolve('fontkit');
const fontkit = await import(pathToFileURL(found).href);
const font = (file) => new Uint8Array(readFileSync(new URL(`../fonts/${file}`, import.meta.url)));

const probe = fontkit.create(font('Inter-Regular.ttf'));
probe.layout('Office');
const fontClass = Object.getPrototypeOf(probe);
const layout = fontClass.layout;
const laidOut = new Set();
fontClass.layout = function (...args) {
  laidOut.add(this);
  return layout.apply(this, args);
};
if (flags.includes('off')) {
  const processorClass = Object.getPrototypeOf(Object.getPrototypeOf(probe._layoutEngine.engine.GSUBProcessor));
  const applyLookups = processorClass.applyLookups;
  processorClass.applyLookups = function (...args) {
    return applyLookups.apply(this, args);
  };
  const cmapClass = Object.getPrototypeOf(probe._cmapProcessor);
  const lookup = cmapClass.lookup;
  cmapClass.lookup = function (...args) {
    return lookup.apply(this, args);
  };
}

const { fontLookups, render } = await import(pathToFileURL(join(directory, 'dist/index.mjs')).href);
const before = flags.includes('first') ? fontLookups() : undefined;
const lines = ['Thank you for your order of 12 boxes of envelopes, office paper and ink.', 'AVATAR To Wa: 1,234.50 EUR, delivered on 3 March.'];
const document = {
  meta: { title: 'Order confirmation', author: 'Example Paper Shop', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [
    { type: 'heading', level: 1, content: ['Order confirmation'] },
    ...lines.map((line) => ({ type: 'paragraph', content: [line] })),
    { type: 'paragraph', content: [{ text: 'Kind regards', weight: 700 }] },
  ],
};
const result = await render(document, {
  fonts: [
    { family: 'Inter', weight: 400, style: 'normal', data: font('Inter-Regular.ttf') },
    { family: 'Inter', weight: 700, style: 'normal', data: font('Inter-Bold.ttf') },
  ],
});
fontClass.layout = layout;
const after = fontLookups();

const has = (object, name) => object !== null && typeof object === 'object' && Object.hasOwn(object, name);
let installed = 0;
for (const laid of laidOut) {
  const engine = laid._layoutEngine.engine;
  if (has(engine.GSUBProcessor, 'applyLookups') && has(engine.GPOSProcessor, 'applyLookups') && has(laid._cmapProcessor, 'lookup')) installed += 1;
}
console.log(JSON.stringify({ fontkit: found, fonts: laidOut.size, installed, before, after, sha256: createHash('sha256').update(result.pdf).digest('hex') }));
