// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated tables with `splitRows`, each laid out on a small page and on one tall enough to hold it whole.
// The tall page is the reference: splitting may move text to other pages, but never lose, repeat or reorder it.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { group, heading, paragraph, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, Column, DocumentNode } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';

const { fonts } = basicFixture();
const book = new FontBook(fonts);

const TABLES = 2000;
const LINE = 14;
const MARGIN = 20;
const BODY_WIDTH = 720;
const TALL = 14_000;
const EPSILON = 1e-6;

/** A small deterministic generator (mulberry32). */
const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Generated {
  content: Block[];
  bodyHeight: number;
  spaceAfter: number;
  /** For each body row, the words of each cell in reading order. */
  words: string[][][];
  /** The cell (`row:column`) each word of a body row belongs to. */
  cellOf: Map<string, string>;
  /** The cells whose text may start a page after their row does. */
  startsEmpty: Set<string>;
  headerRows: number;
  /**
   * Written apart from the layout: the height of the tallest piece of a body cell that may not be cut (a
   * line with the empty paragraphs or the heading it stays with), and the height of the header rows.
   */
  tallestUnit: number;
  headerHeight: number;
  inset: number;
}

function generate(seed: number): Generated {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  let word = 0;
  const spaceAfter = pick([0, 6]);
  const inset = pick([0, 2, 4]);
  const columnCount = int(1, 6);
  const columns: Column[] = Array.from({ length: columnCount }, () => ({ fr: pick([1, 1, 2]) }));
  const headerRows = pick([0, 0, 1, 2]);
  const withHeading = next() < 0.2;
  // Below a heading the table is kept with it: the page is tall enough there for every piece that may not be cut.
  // So is a table that a block after it is kept with.
  const keptWithNext = next() < 0.2;
  const bodyHeight = withHeading || keptWithNext ? int(300, 800) : int(60, 800);

  const words: string[][][] = [];
  const cellOf = new Map<string, string>();
  const startsEmpty = new Set<string>();
  let tallestUnit = 0;
  const unit = (height: number): void => {
    tallestUnit = Math.max(tallestUnit, height);
  };
  const fresh = (key: string, list: string[]): string => {
    word += 1;
    const text = `w${word.toString(36)}`;
    cellOf.set(text, key);
    list.push(text);
    return text;
  };
  /** A paragraph of `count` lines, one word each. */
  const linesOf = (count: number, key: string, list: string[]): Block =>
    paragraph([Array.from({ length: count }, () => fresh(key, list)).join('\n')]);

  const cellBlock = (key: string, list: string[]): Block => {
    const kind = next();
    if (kind < 0.04) return group([]);
    if (kind < 0.08) {
      unit(LINE);
      return paragraph(['']);
    }
    if (kind < 0.12) {
      // A heading stays with the first line after it.
      const count = int(1, 8);
      unit(2 * LINE + spaceAfter);
      return group([linesOf(int(1, 4), key, list), heading(2, [fresh(key, list)], { size: 10 }), linesOf(count, key, list)]);
    }
    if (kind < 0.12 + 0.08) {
      // Lines of another height: the tallest decides whether the row fits on a page at all.
      const height = withHeading || keptWithNext ? pick([24, 60]) : pick([24, 60, 150, 400]);
      unit(height);
      return paragraph([Array.from({ length: int(1, 3) }, () => fresh(key, list)).join('\n')], { lineHeight: height });
    }
    if (kind < 0.35) {
      unit(LINE);
      return linesOf(int(1, 3), key, list);
    }
    if (kind < 0.5) {
      // Running text that wraps where the column ends.
      unit(LINE);
      const count = next() < 0.3 ? int(200, 900) : int(10, 120);
      return paragraph([Array.from({ length: count }, () => fresh(key, list)).join(' ')]);
    }
    if (kind < 0.62) {
      unit(LINE);
      return linesOf(int(4, 40), key, list);
    }
    if (kind < 0.74) {
      unit(LINE);
      return group([linesOf(int(1, 6), key, list), linesOf(int(1, 6), key, list), linesOf(int(1, 6), key, list)]);
    }
    // Empty paragraphs stay with the line before them, or at the start of a cell with the line after them,
    // unless the row fits on no page that way.
    const blanks = int(1, 2);
    unit(LINE);
    const empty = Array.from({ length: blanks }, () => paragraph(['']));
    if (kind < 0.87) return group([linesOf(int(1, 6), key, list), ...empty, linesOf(int(1, 6), key, list)]);
    if (kind < 0.94) {
      // Only where the empty lines and the first line fit on no page do the empty lines start the cell alone.
      const run = (blanks + 1) * LINE + blanks * spaceAfter;
      if (run > bodyHeight - headerRows * (LINE + 2 * inset) - 2 * inset + EPSILON) startsEmpty.add(key);
      return group([...empty, linesOf(int(1, 6), key, list)]);
    }
    return group([linesOf(int(1, 6), key, list), ...empty]);
  };

  const rowCount = int(1, 6);
  const rows: Block[][] = [];
  for (let r = 0; r < rowCount; r += 1) {
    const row: Block[] = [];
    const rowWords: string[][] = [];
    for (let c = 0; c < columnCount; c += 1) {
      const list: string[] = [];
      row.push(cellBlock(`${r}:${c}`, list));
      rowWords.push(list);
    }
    rows.push(row);
    words.push(rowWords);
  }
  const header = Array.from({ length: headerRows }, (_, r) => columns.map((_, c) => paragraph([`h${r}x${c}`])));
  const rules = pick([
    false,
    true,
    { width: 0.4, color: '#aaaaaa' },
    { width: 0.4, color: '#aaaaaa', vertical: true },
    { width: 0.4, color: '#aaaaaa', frame: true },
    { width: 0.4, color: '#aaaaaa', vertical: true, frame: true },
  ]);
  const tableBlock = table({
    columns,
    ...(headerRows > 0 ? { header } : {}),
    rows,
    rules,
    inset,
    gutter: pick([0, 4]),
    keepLastRows: int(0, 3),
    splitRows: true,
  });
  const before: Block[] = [];
  if (next() < 0.5) before.push(paragraph([Array.from({ length: int(1, 30) }, (_, i) => `v${i}`).join('\n')]));
  if (withHeading) before.push(heading(2, ['Titel']));
  const after: Block[] = keptWithNext || next() < 0.5 ? [paragraph(['danach'])] : [];
  return {
    content: [...before, keptWithNext ? group([tableBlock], { keepWithNext: true }) : tableBlock, ...after],
    bodyHeight,
    spaceAfter,
    words,
    cellOf,
    startsEmpty,
    headerRows,
    tallestUnit,
    headerHeight: headerRows * (LINE + 2 * inset),
    inset,
  };
}

const documentOf = (content: Block[], bodyHeight: number, spaceAfter: number): DocumentNode => ({
  meta: { title: 'Tabellen', author: 'Example Author', lang: 'de', creationDate: '2026-11-30' },
  page: { width: BODY_WIDTH + 2 * MARGIN, height: bodyHeight + 2 * MARGIN, margins: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN } },
  style: { font: 'Inter', size: 10, lineHeight: LINE, spaceAfter, hyphenate: false },
  content,
});

/** The words of the body rows as drawn, page by page, with the page each stands on. */
const drawnWords = (laid: LaidOut, cellOf: Map<string, string>): { word: string; page: number }[] => {
  const out: { word: string; page: number }[] = [];
  laid.pages.forEach((page, index) => {
    for (const item of page.items) {
      if (item.kind !== 'text') continue;
      for (const word of item.text.split(' ')) if (cellOf.has(word)) out.push({ word, page: index });
    }
  });
  return out;
};

/** The vertical extent of an item, for the kinds a table draws. */
const extent = (item: Item): [number, number] | undefined => {
  if (item.kind === 'text') return [item.baseline, item.baseline];
  if (item.kind === 'line') return [Math.min(item.y1, item.y2), Math.max(item.y1, item.y2)];
  if (item.kind === 'rect' || item.kind === 'png') return [item.y, item.y + item.height];
  return undefined;
};

describe('table splitRows, generated tables', () => {
  it(`loses, repeats and misplaces nothing in ${TABLES} tables`, () => {
    const lay = (content: Block[], bodyHeight: number, spaceAfter: number, layoutAllFirst = false): LaidOut => {
      const doc = validateDocument(documentOf(content, bodyHeight, spaceAfter));
      return paginate(doc, createLayoutContext(doc, book), { layoutAllFirst });
    };
    let split = 0;
    let refused = 0;
    for (let seed = 1; seed <= TABLES; seed += 1) {
      const made = generate(seed);
      const at = `seed ${seed}`;
      const tall = lay(made.content, TALL, made.spaceAfter);
      expect(tall.pages, at).toHaveLength(1);
      // Without a split the option changes nothing.
      const unsplit = (block: Block): Block =>
        block.type === 'table' ? { ...block, splitRows: false } : block.type === 'group' ? { ...block, content: block.content.map(unsplit) } : block;
      const off = made.content.map(unsplit);
      expect(tall, at).toEqual(lay(off, TALL, made.spaceAfter));

      const impossible = made.tallestUnit > made.bodyHeight - made.headerHeight - 2 * made.inset + EPSILON;
      let small: LaidOut;
      try {
        small = lay(made.content, made.bodyHeight, made.spaceAfter);
      } catch (error) {
        expect(error, at).toBeInstanceOf(RenderError);
        expect((error as RenderError).code, at).toBe('LAYOUT_IMPOSSIBLE');
        expect(impossible, `${at}: refused though every piece fits (${(error as RenderError).message})`).toBe(true);
        refused += 1;
        continue;
      }
      expect(impossible, `${at}: laid out though a piece fits on no page`).toBe(false);
      if (small.pages.length > 1) split += 1;

      // The same words in the same order within each cell, each once.
      const reference = drawnWords(tall, made.cellOf).map(({ word }) => word);
      const drawn = drawnWords(small, made.cellOf);
      const byCell = (list: string[]): Map<string, string[]> => {
        const cells = new Map<string, string[]>();
        for (const word of list) {
          const key = made.cellOf.get(word)!;
          cells.set(key, [...(cells.get(key) ?? []), word]);
        }
        return cells;
      };
      expect(byCell(drawn.map(({ word }) => word)), at).toEqual(byCell(reference));
      expect(byCell(reference), at).toEqual(new Map(made.words.flatMap((row, r) => row.map((list, c) => [`${r}:${c}`, list] as const)).filter(([, list]) => list.length > 0)));

      // Every cell of a row starts on the same page, and no cell goes back a page.
      const firstPage = new Map<string, number>();
      const lastPage = new Map<string, number>();
      for (const { word, page } of drawn) {
        const key = made.cellOf.get(word)!;
        if (!firstPage.has(key)) firstPage.set(key, page);
        expect(page, at).toBeGreaterThanOrEqual(lastPage.get(key) ?? 0);
        lastPage.set(key, page);
      }
      made.words.forEach((row, r) => {
        const starts = new Set(row.map((_, c) => (made.startsEmpty.has(`${r}:${c}`) ? undefined : firstPage.get(`${r}:${c}`))).filter((page) => page !== undefined));
        expect(starts.size, `${at}: row ${r} starts on pages ${[...starts].join(', ')}`).toBeLessThanOrEqual(1);
      });

      // No page is left without text when every cell of the table has some.
      if (made.words.every((row) => row.every((list) => list.length > 0))) {
        small.pages.forEach((page, index) => {
          expect(page.items.some((item) => item.kind === 'text'), `${at}: page ${index + 1} shows no text`).toBe(true);
        });
      }

      // Nothing above or below the page body.
      for (const page of small.pages) {
        for (const item of page.items) {
          const range = extent(item);
          if (!range) continue;
          // The lines of a row lower than their width (an empty row without inset) reach beyond it, as documented.
          const slack = item.kind === 'line' ? 0.4 : 0;
          expect(range[0], at).toBeGreaterThanOrEqual(MARGIN - slack - EPSILON);
          expect(range[1], at).toBeLessThanOrEqual(MARGIN + made.bodyHeight + slack + EPSILON);
        }
      }

      // One row element per row, however many pieces.
      expect(small.tags.filter((tag) => tag.type === 'TR'), at).toHaveLength(made.headerRows + made.words.length);
      if (seed % 4 === 0) expect(lay(made.content, made.bodyHeight, made.spaceAfter, true).pages, at).toEqual(small.pages);
    }
    // The generator reaches both outcomes often enough to mean something.
    expect(split).toBeGreaterThan(TABLES / 4);
    expect(refused).toBeGreaterThan(10);
  }, 600_000);
});
