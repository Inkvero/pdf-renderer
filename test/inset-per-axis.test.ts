// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `inset` as `{ x, y }` on tables and boxes: `x` left and right, `y` top and bottom.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { box, group, paragraph, render, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';
import { readPdf } from './support/struct.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type LineItem = Extract<Item, { kind: 'line' }>;
type RectItem = Extract<Item, { kind: 'rect' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt from (20, 20): 11 lines of 14 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };
const GREY = '#888888';
const STROKE = { width: 1, color: '#336699' };

const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: 'Abstand', author: 'Example Author', lang: 'de', creationDate: '2026-12-12' },
  page: SMALL,
  style: STYLE as DocumentNode['style'],
  content,
});

const lay = (content: Block[]): LaidOut => {
  const doc = validateDocument(documentOf(content));
  return paginate(doc, createLayoutContext(doc, book));
};

const p = (text: string): Block => paragraph([text]);
const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
const linesOf = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const rectsOf = (page: Page): RectItem[] => page.items.filter((i): i is RectItem => i.kind === 'rect');
const find = (page: Page, text: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === text);
  if (!found) throw new Error(`no text item ${JSON.stringify(text)} on the page`);
  return found;
};
const width = (text: string): number => book.measure(book.face('Inter', 400, false), text, 10);
const right = (t: TextItem): number => t.x + book.measure(t.face, t.text, t.size, t.features);
/** Baseline of a 14 pt line of size 10 whose top is at `top`. */
const baselineAt = (top: number): number => {
  const face = book.face('Inter', 400, false);
  const a = face.ascent(10);
  const d = face.descent(10);
  return top + (14 - a - d) / 2 + a;
};
/** The distinct baselines of a page's text items, top to bottom. */
const baselines = (items: TextItem[]): number[] => [...new Set(items.map((t) => t.baseline))].sort((a, b) => a - b);

const layoutError = (fn: () => unknown): RenderError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** Words of the given text joined until the line is at least `min` points wide. */
const textOfWidth = (min: number): string => {
  let text = 'Wort';
  while (width(text) < min) text += ' Wort';
  return text;
};

describe('inset per axis, tables', () => {
  it('adds the x inset on both sides of an auto column and places the content at it', () => {
    const [page] = lay([table({ columns: [{ auto: true }, { fr: 1 }], inset: { x: 7, y: 1 }, rows: [[p('Kurz'), p('Rest')]] })]).pages;
    expect(find(page!, 'Kurz').x).toBe(27);
    expect(find(page!, 'Rest').x).toBeCloseTo(20 + width('Kurz') + 14 + 7, 9);
    expect(find(page!, 'Kurz').baseline).toBeCloseTo(baselineAt(21), 9);
  });

  it('lays a cell out in the column width less the x inset on both sides', () => {
    const text = textOfWidth(70);
    expect(width(text)).toBeLessThan(96);
    const narrow = textsOf(lay([table({ columns: [{ width: 100 }], inset: { x: 20, y: 0 }, rows: [[p(text)]] })]).pages[0]!);
    const wide = textsOf(lay([table({ columns: [{ width: 100 }], inset: { x: 2, y: 0 }, rows: [[p(text)]] })]).pages[0]!);
    expect(baselines(wide)).toHaveLength(1);
    expect(baselines(narrow).length).toBeGreaterThan(1);
    for (const t of narrow) {
      expect(t.x).toBeGreaterThanOrEqual(40 - 1e-9);
      expect(right(t)).toBeLessThanOrEqual(100 + 1e-6);
    }
  });

  it('refuses a column no wider than the x inset on both sides, whatever the y inset', () => {
    const rows = [[p('a')]];
    const error = layoutError(() => lay([table({ columns: [{ width: 30 }], inset: { x: 15, y: 0 }, rows })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.message).toBe('column 1 has no room for its content');
    expect(() => lay([table({ columns: [{ width: 30 }], inset: 15, rows })])).toThrow('column 1 has no room for its content');
    expect(find(lay([table({ columns: [{ width: 30 }], inset: { x: 2, y: 15 }, rows })]).pages[0]!, 'a').x).toBe(22);
  });

  it('counts the x inset in maxWidth, which stays the whole width of the column', () => {
    const text = 'ab cd ef gh ij kl';
    expect(width(text)).toBeGreaterThan(30);
    const [page] = lay([table({ columns: [{ auto: true, maxWidth: 50 }, { fr: 1 }], inset: { x: 10, y: 0 }, rows: [[p(text), p('Rest')]] })]).pages;
    expect(find(page!, 'Rest').x).toBe(80);
    const cell = textsOf(page!).filter((t) => t.text !== 'Rest');
    expect(baselines(cell).length).toBeGreaterThan(1);
    for (const t of cell) {
      expect(t.x).toBe(30);
      expect(right(t)).toBeLessThanOrEqual(60 + 1e-6);
    }
  });

  it('caps an auto column at maxWidth by its x inset, not its y inset', () => {
    const natural = width('ab cd');
    const columns = [{ auto: true, maxWidth: natural + 10 }, { fr: 1 }] as const;
    const rows = [[p('ab cd'), p('Rest')]];
    // With 10 pt left and right the column wants natural + 20: it is capped at maxWidth and its text wraps.
    const wide = lay([table({ columns: [...columns], inset: { x: 10, y: 0 }, rows })]).pages[0]!;
    expect(find(wide, 'Rest').x).toBeCloseTo(20 + natural + 10 + 10, 9);
    expect(find(wide, 'ab').x).toBe(30);
    expect(find(wide, 'cd').x).toBe(30);
    // With none left and right it wants its natural width, under maxWidth, however tall the y inset.
    const tall = lay([table({ columns: [...columns], inset: { x: 0, y: 10 }, rows })]).pages[0]!;
    expect(find(tall, 'Rest').x).toBeCloseTo(20 + natural, 9);
    expect(find(tall, 'ab cd')).toMatchObject({ x: 20 });
  });

  it('adds the y inset above and below the content of each row', () => {
    const [page] = lay([table({ columns: [{ fr: 1 }], inset: { x: 0, y: 6 }, rules: true, rows: [[p('Eins')], [p('Zwei')]] })]).pages;
    expect(find(page!, 'Eins')).toMatchObject({ x: 20 });
    expect(find(page!, 'Eins').baseline).toBeCloseTo(baselineAt(26), 9);
    expect(find(page!, 'Zwei').baseline).toBeCloseTo(baselineAt(20 + 26 + 6), 9);
    expect(linesOf(page!).map((l) => l.y1)).toEqual([20 + 26 - 0.15, 20 + 52 - 0.15]);
  });

  it('pads both pieces of a cut row with the y inset, as a number inset does', () => {
    const rows = [[group(Array.from({ length: 20 }, (_, i) => p(`Zeile ${i + 1}`)))]];
    const rules = { width: 1, color: GREY, frame: true };
    const perAxis = lay([table({ columns: [{ fr: 1 }], inset: { x: 1, y: 10 }, rules, splitRows: true, rows })]);
    const same = lay([table({ columns: [{ fr: 1 }], inset: 10, rules, splitRows: true, rows })]);
    // 160 pt of page body less 10 above and 10 below: 10 lines on each page.
    expect(perAxis.pages).toHaveLength(2);
    expect(perAxis.pages.map((page) => textsOf(page).length)).toEqual([10, 10]);
    expect(find(perAxis.pages[0]!, 'Zeile 1').baseline).toBeCloseTo(baselineAt(30), 9);
    expect(find(perAxis.pages[1]!, 'Zeile 11').baseline).toBeCloseTo(baselineAt(30), 9);
    // The frame is closed at the cut, 10 pt under the last line.
    expect(linesOf(perAxis.pages[0]!).some((l) => l.y1 === l.y2 && l.y1 === 20 + 10 * 14 + 20 - 0.5)).toBe(true);
    // Everything as with `inset: 10`, the text moved left by the 9 pt the x inset is smaller.
    const moved = (page: Page): Item[] => page.items.map((item) => (item.kind === 'text' ? { ...item, x: item.x - 9 } : item));
    expect(perAxis.pages.map((page) => page.items)).toEqual(same.pages.map(moved));
  });

  it('keeps the rules where they are with no x inset, auto columns with maxWidth, a gutter and vertical lines', () => {
    const text = 'ab cd ef gh ij kl';
    const [page] = lay([
      table({
        columns: [{ auto: true, maxWidth: 40 }, { auto: true }, { fr: 1 }],
        gutter: 10,
        inset: { x: 0, y: 4 },
        rules: { width: 1, color: GREY, vertical: true },
        rows: [[p(text), p('Mitte'), p('Rest')]],
      }),
    ]).pages;
    const cell = textsOf(page!).filter((t) => t.text !== 'Mitte' && t.text !== 'Rest');
    const lines = baselines(cell).length;
    expect(lines).toBeGreaterThan(1);
    for (const t of cell) expect(t.x).toBe(20);
    expect(find(page!, 'Mitte').x).toBe(70);
    expect(find(page!, 'Rest').x).toBeCloseTo(70 + width('Mitte') + 10, 9);
    expect(find(page!, 'Mitte').baseline).toBeCloseTo(baselineAt(24), 9);
    const height = lines * 14 + 8;
    expect(linesOf(page!)).toEqual([
      expect.objectContaining({ x1: 20, x2: 280, y1: 20 + height - 0.5, y2: 20 + height - 0.5 }),
      expect.objectContaining({ x1: 65, x2: 65, y1: 20, y2: 20 + height }),
      expect.objectContaining({ x1: 70 + width('Mitte') + 5, x2: 70 + width('Mitte') + 5, y1: 20, y2: 20 + height }),
    ]);
  });

  it('keeps the frame where it is with no y inset', () => {
    const [page] = lay([
      table({ columns: [{ width: 100 }, { width: 100 }], inset: { x: 4, y: 0 }, rules: { width: 1, color: GREY, vertical: true, frame: true }, rows: [[p('A'), p('B')]] }),
    ]).pages;
    expect(find(page!, 'A').x).toBe(24);
    expect(find(page!, 'B').x).toBe(124);
    expect(find(page!, 'A').baseline).toBeCloseTo(baselineAt(20), 9);
    expect(linesOf(page!).map(({ x1, y1, x2, y2 }) => [x1, y1, x2, y2])).toEqual([
      [20, 20.5, 220, 20.5],
      [20, 33.5, 220, 33.5],
      [120, 20, 120, 34],
      [20.5, 20, 20.5, 34],
      [219.5, 20, 219.5, 34],
    ]);
  });

  it('tags a table with an inset per axis as with a number', async () => {
    const content = (inset: number | { x: number; y: number }): Block[] => [
      table({ columns: [{ auto: true }, { fr: 1 }], inset, header: [[p('Name'), p('Wert')]], rows: [[box([p('Innen')], { inset }), p('Eins')], [p('Zwei'), p('Drei')]] }),
    ];
    const tree = async (inset: number | { x: number; y: number }) => (await readPdf((await render(documentOf(content(inset)), { fonts })).pdf)).root;
    expect(await tree({ x: 3, y: 7 })).toEqual(await tree(5));
  });
});

describe('inset per axis, boxes', () => {
  /** An auto column next to a fr column: the auto column is as wide as its widest cell. */
  const columnWidth = (cell: Block): number => {
    const [page] = lay([table({ columns: [{ auto: true }, { fr: 1 }], inset: 0, rows: [[cell, p('Rest')]] })]).pages;
    return find(page!, 'Rest').x - 20;
  };

  it('is as wide as its widest content and the x inset on both sides', () => {
    expect(columnWidth(box([p('Eine Zeile'), p('Kurz')], { inset: { x: 5, y: 30 } }))).toBeCloseTo(width('Eine Zeile') + 10, 6);
    expect(columnWidth(box([], { inset: { x: 5, y: 30 } }))).toBeCloseTo(10, 9);
  });

  it('lays its content out in the width less the x inset and adds the y inset to its height', () => {
    const text = Array.from({ length: 5 }, () => 'Wortwortwortwortwort').join(' ');
    const [page] = lay([box([p(text)], { stroke: STROKE, inset: { x: 30, y: 1 } })]).pages;
    const items = textsOf(page!);
    expect(items.length).toBeGreaterThan(1);
    for (const t of items) {
      expect(t.x).toBeGreaterThanOrEqual(50 - 1e-9);
      expect(right(t)).toBeLessThanOrEqual(250 + 1e-6);
    }
    expect(rectsOf(page!)[0]!.height).toBe(baselines(items).length * 14 + 2);
  });

  it('draws its frame with a radius around the content and both insets', () => {
    const [page] = lay([box([p('Eins'), p('Zwei')], { stroke: STROKE, radius: 5, inset: { x: 6, y: 2 } }), p('Danach')]).pages;
    expect(rectsOf(page!)).toEqual([expect.objectContaining({ x: 20, y: 20, width: 260, height: 28 + 4, radius: 5, stroke: STROKE })]);
    expect(find(page!, 'Eins').x).toBe(26);
    expect(find(page!, 'Eins').baseline).toBeCloseTo(baselineAt(22), 9);
    expect(find(page!, 'Zwei').baseline).toBeCloseTo(baselineAt(36), 9);
    expect(find(page!, 'Danach').baseline).toBeCloseTo(baselineAt(52), 9);
  });

  it('adds its insets to those of the table cell it stands in', () => {
    const [page] = lay([
      table({
        columns: [{ width: 100 }, { fr: 1 }],
        inset: { x: 4, y: 1 },
        rows: [[box([p('Innen')], { stroke: STROKE, inset: { x: 2, y: 5 } }), p('Rechts')], [p('Zwei'), p('')]],
      }),
    ]).pages;
    expect(rectsOf(page!)[0]).toMatchObject({ x: 24, y: 21, width: 92, height: 24 });
    expect(find(page!, 'Innen').x).toBe(26);
    expect(find(page!, 'Innen').baseline).toBeCloseTo(baselineAt(26), 9);
    expect(find(page!, 'Rechts').x).toBe(124);
    expect(find(page!, 'Rechts').baseline).toBeCloseTo(baselineAt(21), 9);
    // The row is the box and the y inset above and below it: 26 pt.
    expect(find(page!, 'Zwei').baseline).toBeCloseTo(baselineAt(20 + 26 + 1), 9);
  });
});

describe('inset per axis, validation', () => {
  const messageOf = (inset: unknown, where: 'table' | 'box' | 'cell'): string => {
    const block =
      where === 'table'
        ? { type: 'table', columns: [{ fr: 1 }], rows: [[p('a')]], inset }
        : where === 'box'
          ? { type: 'box', content: [p('a')], inset }
          : { type: 'table', columns: [{ fr: 1 }], rows: [[{ type: 'box', content: [p('a')], inset }]] };
    try {
      validateDocument(documentOf([block as Block]));
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
      return `${(error as RenderError).message} @ ${String((error as RenderError).details.path)}`;
    }
    return 'valid';
  };

  const cases: [string, unknown, string][] = [
    ['0', 0, 'valid'],
    ['14400', 14_400, 'valid'],
    ['{ x: 0, y: 14400 }', { x: 0, y: 14_400 }, 'valid'],
    ['{ x: 14400, y: 0 }', { x: 14_400, y: 0 }, 'valid'],
    ['-1', -1, '@: must be from 0 to 14400'],
    ['14400.5', 14_400.5, '@: must be from 0 to 14400'],
    ['NaN', Number.NaN, '@: must be a finite number'],
    ['Infinity', Number.POSITIVE_INFINITY, '@: must be a finite number'],
    ['a string', '4', '@: must be a finite number or { x, y }'],
    ['true', true, '@: must be a finite number or { x, y }'],
    ['null', null, '@: must be a finite number or { x, y }'],
    ['an array', [1, 2], '@: must be a finite number or { x, y }'],
    ['{}', {}, '@.x: is required'],
    ['{ y }', { y: 1 }, '@.x: is required'],
    ['{ x }', { x: 1 }, '@.y: is required'],
    ['{ x: undefined, y }', { x: undefined, y: 1 }, '@.x: is required'],
    ['an unknown key', { x: 1, y: 1, top: 1 }, '@.top: unknown key'],
    ['a key that is not allowed', JSON.parse('{ "x": 1, "y": 1, "constructor": 1 }'), '@.constructor: key is not allowed'],
    ['x a string', { x: '1', y: 1 }, '@.x: must be a finite number'],
    ['y NaN', { x: 1, y: Number.NaN }, '@.y: must be a finite number'],
    ['x below 0', { x: -0.5, y: 1 }, '@.x: must be from 0 to 14400'],
    ['y above 14400', { x: 1, y: 14_401 }, '@.y: must be from 0 to 14400'],
    ['x an object', { x: { em: 1 }, y: 1 }, '@.x: must be a finite number'],
  ];

  for (const [where, path] of [['table', 'content[0].inset'], ['box', 'content[0].inset'], ['cell', 'content[0].rows[0][0].inset']] as const) {
    it.each(cases)(`${where}: %s`, (_, inset, expected) => {
      const [suffix, text] = expected === 'valid' ? ['', 'valid'] : (expected.slice(1).split(': ') as [string, string]);
      const want = expected === 'valid' ? 'valid' : `${path}${suffix}: ${text} @ ${path}${suffix}`;
      expect(messageOf(inset, where)).toBe(want);
    });
  }
});
