// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders one PNG, read from the file named on the command line, as an image block with the default limits
// and prints, as JSON, the peak resident memory of this process in bytes and the time the render took. Run
// in a new process by the limits test, so that the peak belongs to this render alone.
import { readFileSync } from 'node:fs';
import { image, render } from '../../src/index.ts';
import type { DocumentNode } from '../../src/index.ts';
import { basicFixture } from './fixtures.ts';

const file = process.argv[2];
if (!file) throw new Error('usage: png-memory.ts <file.png>');
const data = new Uint8Array(readFileSync(file));
const { fonts } = basicFixture();
const document = {
  meta: { title: 'Logo', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
  page: { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
  style: { font: 'Inter', size: 10 },
  content: [image({ asset: 'logo', maxWidth: 400, maxHeight: 400, alt: 'Logo' })],
} as DocumentNode;
const started = performance.now();
const result = await render(document, { fonts, assets: { logo: { type: 'png', data } } });
const ms = performance.now() - started;
// maxRSS is in kilobytes.
console.log(JSON.stringify({ peak: process.resourceUsage().maxRSS * 1024, ms, bytes: result.pdf.length }));
