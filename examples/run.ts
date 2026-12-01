// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders the examples to PDF files in the directory given as the first argument and prints one line per
// file: its name, page count and SHA-256. Run it with `npm run examples -- <directory>`.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@inkvero/pdf-renderer';
import { loadFonts } from './files.ts';
import type { Example } from './files.ts';
import { form } from './form.ts';
import { invoice } from './invoice.ts';
import { letter } from './letter.ts';

const directory = process.argv[2];
if (directory === undefined) {
  console.error('usage: npm run examples -- <directory>');
  process.exit(1);
}
mkdirSync(directory, { recursive: true });

const fonts = loadFonts();
const examples: Record<string, () => Example> = { letter, invoice, form };

for (const [name, build] of Object.entries(examples)) {
  const { document, assets } = build();
  const result = await render(document, { fonts, assets });
  const file = join(directory, `${name}.pdf`);
  writeFileSync(file, result.pdf);
  console.log(`${file}  ${result.pageCount} ${result.pageCount === 1 ? 'page' : 'pages'}  sha256 ${result.sha256}`);
}
