// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Fills the text memory (`rememberText`) with the texts of generated letters until it is past its bound, then empties
// it with `clearMemory({ fonts: false })`, and prints, as JSON, what the memory counted and the memory in use before
// and after (heap and array buffers, after full garbage collections), with the font memory still holding its fonts.
// Run with `--expose-gc` in a new process by the text memory test, so that the numbers belong to these renders alone.

import { A4, clearMemory, paragraph, render, text } from '../../src/index.ts';
import type { Block, DocumentNode } from '../../src/index.ts';
import { fontMemory, textMemory } from '../../src/fonts.ts';
import { formFonts, formWords } from './form.ts';
import { random } from './generated-text.ts';

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('run with --expose-gc');

/** A letter of many distinct words: each text is new to the memory. */
const letter = (seed: number): DocumentNode => {
  const next = random(seed);
  const content: Block[] = [];
  for (let i = 0; i < 12; i += 1) {
    content.push(paragraph([`${seed}.${i} ${formWords(40, next)} `, text(`${(seed * 31 + i).toFixed(2)} EUR`, { features: ['tnum'] })]));
  }
  return {
    meta: { title: `Letter ${seed}`, author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
    page: { ...A4, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
    style: { font: 'Inter', size: 10 },
    content,
  };
};

const settle = async (): Promise<{ heap: number; buffers: number }> => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    gc();
    gc();
  }
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return { heap: heapUsed, buffers: arrayBuffers };
};

const fonts = formFonts();
// The fonts parsed and their tables read, before anything is counted.
await render(letter(0), { fonts });
const before = await settle();
let renders = 0;
let most = 0;
while (textMemory.bytes < textMemory.maxBytes * 0.75 && renders < 400) {
  renders += 1;
  await render(letter(renders), { fonts, rememberText: true });
  most = Math.max(most, textMemory.bytes);
}
const full = await settle();
const counted = textMemory.bytes;
const entries = textMemory.size;
clearMemory({ fonts: false });
const emptied = await settle();
console.log(
  JSON.stringify({
    renders,
    entries,
    counted,
    most,
    maxBytes: textMemory.maxBytes,
    entriesAfter: textMemory.size,
    bytesAfter: textMemory.bytes,
    fontsKept: fontMemory.size,
    before,
    full,
    emptied,
  }),
);
