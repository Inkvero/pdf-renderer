// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadFonts } from '../examples/files.ts';
import { form } from '../examples/form.ts';
import { invoice } from '../examples/invoice.ts';
import { letter } from '../examples/letter.ts';
import type { Example } from '../examples/files.ts';
import { render } from '../src/index.ts';
import type { Block, RenderResult } from '../src/index.ts';
import { checkPdf, rasterize } from './support/checks.ts';
import { flatten, readPdf } from './support/struct.ts';

const fonts = loadFonts();

interface Case {
  name: string;
  build: () => Example;
  pages: number;
  heading: string;
  /** The cells of the last table row (for the form: its last line), in order on one line of text. */
  last: string[];
  /** The page with the QR code, when the example has one. */
  qrPage?: number;
}

const CASES: Case[] = [
  { name: 'letter', build: letter, pages: 2, heading: 'Betriebskostenabrechnung 2026', last: ['Guthaben', '86,40 €'], qrPage: 1 },
  { name: 'invoice', build: invoice, pages: 3, heading: 'Rechnung 2026-0193', last: ['30.12.2026', 'Kontrolle der Notbeleuchtung', '1', '48,00', '48,00'], qrPage: 3 },
  { name: 'form', build: form, pages: 1, heading: 'Meldung eines Schadens', last: ['Ort, Datum', 'Unterschrift der Mieterin oder des Mieters'] },
];

/** The QR blocks of a list of blocks, in document order, wherever they are nested. */
const qrBlocks = (blocks: Block[]): Extract<Block, { type: 'qr' }>[] =>
  blocks.flatMap((block): Extract<Block, { type: 'qr' }>[] => {
    if (block.type === 'qr') return [block];
    if ('content' in block && Array.isArray(block.content) && block.type !== 'heading' && block.type !== 'paragraph') {
      return qrBlocks(block.content as Block[]);
    }
    if (block.type === 'grid') return block.cells.flatMap(qrBlocks);
    if (block.type === 'table') return [...(block.header ?? []), ...block.rows].flatMap(qrBlocks);
    return [];
  });

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Decodes the QR codes on one page rasterised at 150 dpi, or `null` without poppler outside CI. */
const readQr = async (pdf: Uint8Array, page: number): Promise<string | null> => {
  const png = await rasterize(pdf, 150, page);
  if (png === null) return null;
  const { width, height, data } = PNG.sync.read(Buffer.from(png));
  const code = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height);
  expect(code, 'no QR code found on the page').not.toBeNull();
  return new TextDecoder().decode(Uint8Array.from(code!.binaryData));
};

describe.each(CASES)('example $name', { timeout: 120_000 }, (c) => {
  let example: Example;
  let result: RenderResult;
  let text: string;

  beforeAll(async () => {
    example = c.build();
    // The default options: no example may depend on a raised limit.
    result = await render(example.document, { fonts, assets: example.assets });
    ({ text } = await checkPdf(result.pdf));
  }, 120_000);

  it('is valid PDF/A-2a with the expected number of pages', () => {
    expect(result.pageCount).toBe(c.pages);
  });

  it('gives the same bytes when rendered again', async () => {
    const again = c.build();
    const second = await render(again.document, { fonts, assets: again.assets });
    expect(second.sha256).toBe(result.sha256);
    expect(Buffer.from(second.pdf).equals(Buffer.from(result.pdf))).toBe(true);
  });

  it('holds its heading and the last row in the extracted text', () => {
    // Empty only when poppler is missing outside CI.
    if (text === '') return;
    expect(text).toContain(c.heading);
    expect(text).toMatch(new RegExp(c.last.map(escape).join('[ \\t]+')));
  });

  const { qrPage } = c;
  if (qrPage !== undefined) {
    it('has a QR code that reads back as its payload', async () => {
      const [block] = qrBlocks(example.document.content);
      expect(block).toBeDefined();
      const read = await readQr(result.pdf, qrPage);
      if (read !== null) expect(read).toBe(block!.payload);
    });
  }
});

describe('example letter, structure', () => {
  it('has a section in English in its tag tree', { timeout: 60_000 }, async () => {
    const { document, assets } = letter();
    const { pdf } = await render(document, { fonts, assets });
    const { root } = await readPdf(pdf);
    const sections = flatten(root!).filter((node) => node.type === 'Sect');
    expect(sections.map((node) => node.lang)).toEqual(['en']);
  });
});
