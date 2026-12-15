// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The `beside` example printed in docs/document-tree.md (section "beside") is read from the document at test time,
// rendered exactly as printed, and checked: it is accepted, and each note stands below its value without touching it.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { beside, box, group, image, mm, paragraph, spacer, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { resolveAssets } from '../src/render.ts';
import type { Block, DocumentNode } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';
import { encodePng } from './support/png.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** The first `ts` code block of the "beside" section of the docs. */
const exampleOf = (docs: string): string => {
  const start = docs.indexOf('\n### beside\n');
  expect(start).toBeGreaterThan(-1);
  const open = docs.indexOf('```ts\n', start);
  const close = docs.indexOf('\n```', open + 6);
  return docs.slice(open + 6, close);
};

const docs = readFileSync(new URL('../docs/document-tree.md', import.meta.url), 'utf8');

const values = [
  { label: 'Plan', value: 'Standard', note: 'Renews each year on the first of January' },
  { label: 'Seats', value: '12', note: 'Two of them are reserved for guests' },
  { label: 'Region', value: 'Central Europe', note: 'Data stays in the region' },
];

const build = (code: string): Block =>
  new Function('beside', 'box', 'group', 'image', 'mm', 'paragraph', 'spacer', 'table', 'values', `${code}\nreturn details;`)(
    beside, box, group, image, mm, paragraph, spacer, table, values,
  ) as Block;

const layOut = async (block: Block): Promise<TextItem[]> => {
  const png = encodePng({ width: 20, height: 10, colorType: 2, pixel: (x, y) => [x * 12, y * 25, 160] });
  const doc = validateDocument({
    meta: { title: 'Details', author: 'Example Author', lang: 'en', creationDate: '2026-12-12' },
    page: { width: mm(210), height: mm(297), margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 },
    content: [block],
  } as unknown as DocumentNode);
  const laid = await paginate(doc, createLayoutContext(doc, book, { assets: await resolveAssets({ badge: { type: 'png', data: png } }) }));
  return laid.pages.flatMap((page) => page.items.filter((i): i is TextItem => i.kind === 'text'));
};

/**
 * Every note stands with its ink (cap top) below the descender line of its value. Both come from the font itself
 * through the face of each text item: `descent` is the font's hhea descender (fontkit `descent`), `capHeight` its
 * OS/2 cap height, so a note that reaches into the p or g of the value fails.
 */
const gaps = (texts: TextItem[]): number[] =>
  values.map(({ value, note }) => {
    const v = texts.find((t) => t.text === value);
    const n = texts.find((t) => t.text === note);
    expect(v, value).toBeDefined();
    expect(n, note).toBeDefined();
    return n!.baseline - n!.face.capHeight(n!.size) - (v!.baseline + v!.face.descent(v!.size));
  });

describe('the beside example of the docs', () => {
  it('is accepted as printed and no note touches its value', async () => {
    const texts = await layOut(build(exampleOf(docs)));
    for (const gap of gaps(texts)) expect(gap).toBeGreaterThanOrEqual(0);
  });

  it('the test fails on the old example: a line height of 6.5 draws the note over the value', async () => {
    const old = exampleOf(docs)
      .replace('lineHeight: 14, spaceAfter: 2', 'lineHeight: 6.5, spaceAfter: 0.3638')
      .replace('size: 9, lineHeight: 12', 'size: 9, lineHeight: 6.5');
    expect(old).not.toBe(exampleOf(docs));
    const texts = await layOut(build(old));
    expect(Math.min(...gaps(texts))).toBeLessThan(0);
  });

  it('the old example without maxHeight on the image is refused', async () => {
    const old = exampleOf(docs).replace(' maxHeight: mm(20),', '');
    expect(old).not.toBe(exampleOf(docs));
    const error = await layOut(build(old)).then(
      () => undefined,
      (e: unknown) => e as RenderError,
    );
    expect(error).toBeInstanceOf(RenderError);
    expect(error!.code).toBe('DOCUMENT_INVALID');
    expect(error!.details.path).toMatch(/maxHeight$/);
  });
});
