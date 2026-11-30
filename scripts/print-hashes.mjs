// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders the fixture documents with the built package and prints one `name sha256` line each,
// then `count N` with the number of fixtures, so a truncated or empty output can be told apart.
// CI runs it on every Node version and fails when the outputs differ. Run `npm run build` first.
import { readFileSync } from 'node:fs';
import { render } from '../dist/index.mjs';

const FIXTURES = ['basic'];

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

for (const name of FIXTURES) {
  const { document, fonts } = JSON.parse(read(`test/fixtures/${name}.json`).toString('utf8'));
  const inputs = fonts.map(({ file, ...font }) => ({ ...font, data: new Uint8Array(read(`test/fonts/${file}`)) }));
  const { sha256 } = await render(document, { fonts: inputs });
  console.log(`${name} ${sha256}`);
}
console.log(`count ${FIXTURES.length}`);
