// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders the fixture documents and the examples with the built package and prints one `name sha256` line
// each, then `count N` with the number of documents, so a truncated or empty output can be told apart.
// CI runs it on every Node version and fails when the outputs differ. Run `npm run build` first.
// The examples are TypeScript, which Node runs directly from 22.18 on; they import the package by its
// name, which inside this repository is the built package as well.
import { readFileSync } from 'node:fs';
import { render } from '../dist/index.mjs';
import { loadFonts } from '../examples/files.ts';

const FIXTURES = ['basic'];
const EXAMPLES = ['letter', 'invoice', 'form'];

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

for (const name of FIXTURES) {
  const { document, fonts } = JSON.parse(read(`test/fixtures/${name}.json`).toString('utf8'));
  const inputs = fonts.map(({ file, ...font }) => ({ ...font, data: new Uint8Array(read(`test/fonts/${file}`)) }));
  const { sha256 } = await render(document, { fonts: inputs });
  console.log(`${name} ${sha256}`);
}

const fonts = loadFonts();
for (const name of EXAMPLES) {
  const build = (await import(`../examples/${name}.ts`))[name];
  const { document, assets } = build();
  const { sha256 } = await render(document, { fonts, assets });
  console.log(`example-${name} ${sha256}`);
}
console.log(`count ${FIXTURES.length + EXAMPLES.length}`);
