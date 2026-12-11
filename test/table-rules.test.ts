// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { paragraph, render, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, Column, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type LineItem = Extract<Item, { kind: 'line' }>;
type Rules = Extract<Block, { type: 'table' }>['rules'];

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt, from (20, 20): 11 lines of 14 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };
const GREY = '#aaaaaa';

const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: 'Tabellen', author: 'Example Author', lang: 'de', creationDate: '2026-11-30' },
  page: SMALL,
  style: STYLE as DocumentNode['style'],
  content,
});

const lay = (content: Block[], limits?: { maxItems: number }): LaidOut => {
  const doc = validateDocument(documentOf(content));
  return paginate(doc, createLayoutContext(doc, book, limits ? { limits } : undefined));
};

const p = (text: string): Block => paragraph([text]);
const lines = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const horizontal = (page: Page): LineItem[] => lines(page).filter((l) => l.y1 === l.y2).sort((a, b) => a.y1 - b.y1);
const vertical = (page: Page): LineItem[] => lines(page).filter((l) => l.x1 === l.x2).sort((a, b) => a.x1 - b.x1 || a.y1 - b.y1);
const rowTexts = (page: Page): string[] => page.items.filter((i): i is TextItem => i.kind === 'text').map((t) => t.text);
const body = (n: number): Block[][] => Array.from({ length: n }, (_, i) => [p(`Posten ${i + 1}`), p(`${i + 1}`)]);
const COLUMNS: Column[] = [{ width: 100 }, { fr: 1 }];

const invalidPath = (rules: unknown): string => {
  try {
    validateDocument(documentOf([{ type: 'table', columns: [{ fr: 1 }], rows: [[p('a')]], rules } as unknown as Block]));
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
    return (error as RenderError).details.path as string;
  }
  throw new Error('expected validateDocument to throw');
};

describe('table rules, validation', () => {
  it('accepts true, false and the object form with or without its flags', () => {
    for (const rules of [true, false, { width: 0.4, color: GREY }, { width: 10, color: GREY, vertical: true, frame: true }, { width: 0.4, color: GREY, vertical: false, frame: false }]) {
      expect(() => lay([table({ columns: [{ fr: 1 }], rows: [[p('a')]], rules: rules as Rules })])).not.toThrow();
    }
  });

  it('refuses everything else, naming the path', () => {
    const at = 'content[0].rules';
    expect(invalidPath('yes')).toBe(at);
    expect(invalidPath(null)).toBe(at);
    expect(invalidPath([])).toBe(at);
    expect(invalidPath({ color: GREY })).toBe(`${at}.width`);
    expect(invalidPath({ width: 0.4 })).toBe(`${at}.color`);
    expect(invalidPath({ width: 0, color: GREY })).toBe(`${at}.width`);
    expect(invalidPath({ width: -1, color: GREY })).toBe(`${at}.width`);
    expect(invalidPath({ width: 10.01, color: GREY })).toBe(`${at}.width`);
    expect(invalidPath({ width: Number.NaN, color: GREY })).toBe(`${at}.width`);
    expect(invalidPath({ width: '0.4', color: GREY })).toBe(`${at}.width`);
    expect(invalidPath({ width: 0.4, color: 'grey' })).toBe(`${at}.color`);
    expect(invalidPath({ width: 0.4, color: '#aaa' })).toBe(`${at}.color`);
    expect(invalidPath({ width: 0.4, color: GREY, vertical: 1 })).toBe(`${at}.vertical`);
    expect(invalidPath({ width: 0.4, color: GREY, frame: 'true' })).toBe(`${at}.frame`);
    expect(invalidPath({ width: 0.4, color: GREY, dash: [1, 1] })).toBe(`${at}.dash`);
  });
});

describe('table rules, lines', () => {
  it('keeps the boolean form as it was: 0.3 pt black under the last header row and every row', () => {
    const page = lay([table({ columns: COLUMNS, inset: 0, rules: true, header: [[p('A'), p('B')], [p('C'), p('D')]], rows: body(2) })]).pages[0]!;
    expect(vertical(page)).toHaveLength(0);
    expect(horizontal(page).map((l) => l.y1)).toEqual([20 + 28 - 0.15, 20 + 42 - 0.15, 20 + 56 - 0.15]);
    for (const l of lines(page)) expect(l).toMatchObject({ x1: 20, x2: 280, thickness: 0.3, color: '#000000', artifact: 'layout' });
  });

  it('draws a line of the given width and colour inside the bottom of every row, header rows too', () => {
    const page = lay([
      table({ columns: COLUMNS, inset: 0, rules: { width: 1, color: GREY }, header: [[p('A'), p('B')], [p('C'), p('D')]], rows: body(2) }),
    ]).pages[0]!;
    expect(vertical(page)).toHaveLength(0);
    const h = horizontal(page);
    expect(h.map((l) => l.y1)).toEqual([14, 28, 42, 56].map((bottom) => 20 + bottom - 0.5));
    for (const l of h) expect(l).toMatchObject({ x1: 20, x2: 280, thickness: 1, color: GREY, artifact: 'layout' });
    for (const l of h) expect('tag' in l).toBe(false);
  });

  it('adds the lines between columns with vertical, from the top to the bottom of each row', () => {
    const page = lay([table({ columns: [{ width: 60 }, { width: 80 }, { fr: 1 }], inset: 0, rules: { width: 1, color: GREY, vertical: true }, rows: [[p('a'), p('b'), p('c')], [p('d'), p('e'), p('f')]] })]).pages[0]!;
    const v = vertical(page);
    expect(v.map((l) => [l.x1, l.y1, l.y2])).toEqual([
      [80, 20, 34], [80, 34, 48],
      [160, 20, 34], [160, 34, 48],
    ]);
    for (const l of v) expect(l).toMatchObject({ thickness: 1, color: GREY, artifact: 'layout' });
    // No frame: no line at the top, none at the sides.
    expect(horizontal(page).map((l) => l.y1)).toEqual([33.5, 47.5]);
  });

  it('puts a vertical line in the middle of the gutter', () => {
    const page = lay([table({ columns: [{ width: 60 }, { width: 80 }], inset: 0, gutter: 10, rules: { width: 1, color: GREY, vertical: true }, rows: [[p('a'), p('b')]] })]).pages[0]!;
    expect(vertical(page).map((l) => l.x1)).toEqual([20 + 60 + 5]);
    expect(horizontal(page)[0]).toMatchObject({ x1: 20, x2: 20 + 150 });
  });

  it('adds a top line and the two side lines with frame, all inside the width of the table', () => {
    const page = lay([table({ columns: COLUMNS, inset: 0, rules: { width: 2, color: GREY, frame: true }, header: [[p('A'), p('B')]], rows: body(2) })]).pages[0]!;
    expect(horizontal(page).map((l) => l.y1)).toEqual([21, 33, 47, 61]);
    for (const l of horizontal(page)) expect(l).toMatchObject({ x1: 20, x2: 280, thickness: 2, color: GREY, artifact: 'layout' });
    expect(vertical(page).map((l) => [l.x1, l.y1, l.y2])).toEqual([
      [21, 20, 34], [21, 34, 48], [21, 48, 62],
      [279, 20, 34], [279, 34, 48], [279, 48, 62],
    ]);
  });

  it('draws the full grid with vertical and frame: every cell closed on all four sides', () => {
    const page = lay([table({ columns: COLUMNS, inset: 4, rules: { width: 0.4, color: GREY, vertical: true, frame: true }, header: [[p('A'), p('B')]], rows: body(3) })]).pages[0]!;
    // Four rows of 14 + 8 pt: a top line and four row lines; left, middle and right lines in each row.
    expect(horizontal(page)).toHaveLength(5);
    expect(vertical(page)).toHaveLength(12);
    expect([...new Set(vertical(page).map((l) => l.x1))]).toEqual([20.2, 120, 279.8]);
    expect(horizontal(page)[0]!.y1).toBeCloseTo(20.2, 9);
    expect(horizontal(page)[4]!.y1).toBeCloseTo(20 + 88 - 0.2, 9);
  });

  it('does not change where the cells or the rows are', () => {
    const make = (rules: Rules): LaidOut => lay([table({ columns: COLUMNS, rules, header: [[p('A'), p('B')]], rows: body(40) }), p('Danach')]);
    const plain = make(false);
    const ruled = make({ width: 3, color: GREY, vertical: true, frame: true });
    const texts = (laid: LaidOut): unknown[] => laid.pages.map((page) => page.items.filter((i): i is TextItem => i.kind === 'text').map((t) => [t.text, t.x, t.baseline]));
    expect(texts(ruled)).toEqual(texts(plain));
  });
});

describe('table rules, pages', () => {
  const full = { width: 1, color: GREY, vertical: true, frame: true } as const;

  it('closes every page piece of a table with a header: top line above the repeated header, a line under the last row', () => {
    const laidOut = lay([table({ columns: COLUMNS, inset: 0, rules: full, header: [[p('Posten'), p('Nr.')]], rows: body(35) })]);
    // Header plus 10 rows on each page.
    expect(laidOut.pages).toHaveLength(4);
    laidOut.pages.forEach((page, index) => {
      const rows = index < 3 ? 11 : 6;
      const h = horizontal(page);
      expect(h).toHaveLength(rows + 1);
      expect(h[0]!.y1).toBeCloseTo(20.5, 9);
      expect(h[rows]!.y1).toBeCloseTo(20 + rows * 14 - 0.5, 9);
      expect(vertical(page)).toHaveLength(rows * 3);
      for (const l of lines(page)) expect(l).toMatchObject({ thickness: 1, color: GREY, artifact: 'layout' });
    });
  });

  it('closes every page piece of a table without a header, and breaks where the plain table breaks', () => {
    const make = (rules: Rules): LaidOut => lay([p('Davor'), table({ columns: COLUMNS, inset: 0, rules, rows: body(30) }), p('Danach')]);
    const plain = make(false);
    const laidOut = make(full);
    expect(laidOut.pages.map(rowTexts)).toEqual(plain.pages.map(rowTexts));
    expect(laidOut.pages).toHaveLength(3);
    // Page 1: a paragraph, then 10 rows. Pages 2 and 3 start with a row.
    expect(horizontal(laidOut.pages[0]!)[0]!.y1).toBeCloseTo(20 + 14 + 0.5, 9);
    expect(horizontal(laidOut.pages[0]!)).toHaveLength(11);
    expect(horizontal(laidOut.pages[1]!)[0]!.y1).toBeCloseTo(20.5, 9);
    expect(horizontal(laidOut.pages[1]!)).toHaveLength(12);
    expect(horizontal(laidOut.pages[2]!)[0]!.y1).toBeCloseTo(20.5, 9);
    expect(horizontal(laidOut.pages[2]!)).toHaveLength(10);
    for (const page of laidOut.pages) for (const l of lines(page)) expect(l).toMatchObject({ artifact: 'layout' });
  });

  it('draws one top line only when a table without a header starts a page on its own', () => {
    const laidOut = lay([table({ columns: COLUMNS, inset: 0, rules: full, rows: body(3) })]);
    expect(horizontal(laidOut.pages[0]!).map((l) => l.y1)).toEqual([20.5, 33.5, 47.5, 61.5]);
  });

  it('adds no top line at a page break without frame', () => {
    const laidOut = lay([table({ columns: COLUMNS, inset: 0, rules: { width: 1, color: GREY, vertical: true }, rows: body(15) })]);
    expect(horizontal(laidOut.pages[1]!).map((l) => l.y1)).toEqual([33.5, 47.5, 61.5, 75.5]);
  });

  it('names the same row as the plain table when the last rows kept together fit on no page', () => {
    const pathOf = (rules: Rules): unknown => {
      try {
        lay([table({ columns: COLUMNS, inset: 0, rules, rows: body(30), keepLastRows: 20 })]);
      } catch (error) {
        expect(error).toMatchObject({ code: 'LAYOUT_IMPOSSIBLE' });
        return (error as RenderError).details.path;
      }
      throw new Error('expected a RenderError');
    };
    expect(pathOf(false)).toBe('content[0].rows[10]');
    expect(pathOf(full)).toBe('content[0].rows[10]');
  });

  it('adds no tags for the lines', () => {
    const tags = (rules: Rules): string[] => lay([table({ columns: COLUMNS, rules, header: [[p('A'), p('B')]], rows: body(25) })]).tags.map((t) => t.type);
    expect(tags(full)).toEqual(tags(false));
  });
});

describe('table rules, cost', () => {
  const count = (rules: Rules, rows: number, header: boolean): number => {
    // The smallest maxItems the table lays out with.
    let low = 1;
    let high = 100_000;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      try {
        lay([table({ columns: COLUMNS, inset: 0, rules, ...(header ? { header: [[p('A'), p('B')]] } : {}), rows: body(rows) })], { maxItems: mid });
        high = mid;
      } catch (error) {
        if (!(error instanceof RenderError) || error.code !== 'LIMIT_EXCEEDED') throw error;
        low = mid + 1;
      }
    }
    return low;
  };

  it('charges every line it draws against maxItems, on one page', () => {
    const plain = count(false, 5, false);
    expect(count(true, 5, false) - plain).toBe(5);
    expect(count({ width: 1, color: GREY }, 5, false) - plain).toBe(5);
    expect(count({ width: 1, color: GREY, vertical: true }, 5, false) - plain).toBe(10);
    // A row line and two side lines for each row, and one top line.
    expect(count({ width: 1, color: GREY, frame: true }, 5, false) - plain).toBe(16);
    expect(count({ width: 1, color: GREY, vertical: true, frame: true }, 5, false) - plain).toBe(21);
  });

  it('charges the lines drawn again on continuation pages', () => {
    const full = { width: 1, color: GREY, vertical: true, frame: true } as const;
    // 25 rows without a header: 11, 11 and 3 rows; a top line on each of the three pages.
    expect(count(full, 25, false) - count(false, 25, false)).toBe(25 * 4 + 3);
    // With a header: 10, 10 and 5 rows; the header row's five lines on each of the three pages, and once
    // more for the copy the table keeps to repeat, as for everything else in a header row.
    expect(count(full, 25, true) - count(false, 25, true)).toBe(25 * 4 + 3 * 5 + 5);
  });

  it('refuses a 2,000 by 20 full grid at the default limit, and lays it out in work that follows its items', { timeout: 60_000 }, () => {
    const columns: Column[] = Array.from({ length: 20 }, () => ({ fr: 1 }));
    const rows = Array.from({ length: 2_000 }, () => Array.from({ length: 20 }, () => p('x')));
    /** The checkpoints of the layout (one per block, per line, per piece placed and per page), the items drawn, and the time. */
    const run = (rules: Rules): { checks: number; items: number; ms: number } => {
      const doc = validateDocument({ ...documentOf([table({ columns, inset: 0, rules, rows })]), page: { width: 1_000, height: 1_000, margins: SMALL.margins } });
      let checks = 0;
      const started = performance.now();
      const laid = paginate(doc, createLayoutContext(doc, book, { limits: { maxItems: 10_000_000 }, checkpoint: () => (checks += 1) }), { maxPages: Infinity });
      return { checks, items: laid.pages.reduce((n, page) => n + page.items.length, 0), ms: performance.now() - started };
    };
    const plain = run(true);
    const full = run({ width: 0.4, color: GREY, vertical: true, frame: true });
    console.info(`2,000 by 20 grid: plain ${JSON.stringify(plain)}, full ${JSON.stringify(full)}`);
    // 84,000 items against 42,000: the side lines double them. The checks of the layout follow the items at most.
    expect(full.items).toBeGreaterThan(plain.items);
    expect(full.checks).toBeLessThanOrEqual(plain.checks * (full.items / plain.items));
    // The lines themselves are made without a checkpoint of their own, so their work is bounded by a fixed time:
    // about 0.2 s when this was written, the bound far above a machine ten times slower and under load.
    expect(full.ms).toBeLessThan(30_000);

    const doc = validateDocument(documentOf([table({ columns, inset: 0, rules: { width: 0.4, color: GREY, vertical: true, frame: true }, rows })]));
    expect(() => paginate(doc, createLayoutContext(doc, book, { limits: { maxItems: 30_000 } }), { maxPages: Infinity })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED', details: { limit: 'maxItems', value: 30_000 } }) as Error,
    );
  });
});

describe('render, table rules', () => {
  it('writes the same valid PDF twice for a framed table over several pages', { timeout: 60_000 }, async () => {
    const make = (): Promise<{ pdf: Uint8Array; sha256: string; pageCount: number }> =>
      render(
        documentOf([
          table({ columns: COLUMNS, rules: { width: 0.4, color: GREY, vertical: true, frame: true }, header: [[p('Posten'), p('Nr.')]], rows: body(30) }),
          table({ columns: COLUMNS, rules: { width: 0.4, color: GREY, vertical: true, frame: true }, rows: body(30) }),
        ]),
        { fonts },
      );
    const first = await make();
    const second = await make();
    expect(first.pageCount).toBeGreaterThan(4);
    expect(second.sha256).toBe(first.sha256);
    expect((await checkPdf(first.pdf)).pageCount).toBe(first.pageCount);
  });
});
