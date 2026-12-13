// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook, MAX_SHAPED } from '../src/fonts.ts';
import { grid, group, pageCount, pageNumber, paragraph, render, section, table } from '../src/index.ts';
import { createLayoutContext, naturalWidth } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, Column, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf, need } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type LineItem = Extract<Item, { kind: 'line' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt: 11 lines of 14 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };
const A4: PageSetup = { width: 595.28, height: 841.89, margins: { top: 50, right: 50, bottom: 50, left: 50 } };

const documentOf = (content: Block[], page: Partial<PageSetup> = {}, style: object = STYLE): DocumentNode => ({
  meta: { title: 'Tabellen', author: 'Example Author', lang: 'de', creationDate: '2026-11-30' },
  page: { ...SMALL, ...page },
  style: style as DocumentNode['style'],
  content,
});

const lay = (content: Block[], page: Partial<PageSetup> = {}, style: object = STYLE): LaidOut => {
  const doc = validateDocument(documentOf(content, page, style));
  return paginate(doc, createLayoutContext(doc, book));
};

const p = (text: string, style: object = {}): Block => paragraph([text], style);
const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
const linesOfPage = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const right = (t: TextItem): number => t.x + book.measure(t.face, t.text, t.size, t.features, t.shaping, t.script);
const find = (page: Page, text: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === text);
  if (!found) throw new Error(`no text item ${JSON.stringify(text)} on the page`);
  return found;
};
const width = (text: string): number => book.measure(book.face('Inter', 400, false), text, 10);
/** Baseline of a 14 pt line of size 10 whose top is at `top`. */
const baselineAt = (top: number): number => {
  const face = book.face('Inter', 400, false);
  const a = face.ascent(10);
  const d = face.descent(10);
  return top + (14 - a - d) / 2 + a;
};

const layoutError = (fn: () => unknown): RenderError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const bodyRows = (n: number): Block[][] =>
  Array.from({ length: n }, (_, i) => [p(`Posten ${i + 1}`), p(`${(i + 1) * 10},00 €`, {})]);

describe('table, columns', () => {
  it('places every money cell of a right-aligned auto column at the same right edge', () => {
    const columns: Column[] = [{ auto: true }, { fr: 1 }, { auto: true, align: 'right' }];
    const amounts = ['1,00 €', '12.345,67 €', '89,10 €', '0,50 €'];
    const laidOut = lay([
      table({
        columns,
        header: [[p('Nr.'), p('Leistung'), p('Betrag')]],
        rows: amounts.map((amount, i) => [p(String(i + 1)), p(`Leistung ${i + 1}`), p(amount)]),
      }),
    ]);
    const page = laidOut.pages[0]!;
    const edges = amounts.map((amount) => right(find(page, amount)));
    for (const edge of edges) expect(edge).toBeCloseTo(edges[0]!, 9);
    // With an fr column the table fills the body; the default inset is 2 pt.
    expect(edges[0]).toBeCloseTo(280 - 2, 9);
    // The header cell of the right-aligned column is right-aligned too.
    expect(right(find(page, 'Betrag'))).toBeCloseTo(280 - 2, 9);
    // The first auto column is as wide as its widest cell plus the inset on both sides.
    const widest = Math.max(width('Nr.'), ...['1', '2', '3', '4'].map(width));
    expect(find(page, 'Leistung').x).toBeCloseTo(20 + widest + 4 + 2, 9);
  });

  it('applies gutter between columns and inset inside every cell', () => {
    const laidOut = lay([
      table({ columns: [{ width: 100 }, { width: 50 }], gutter: 10, inset: 3, rules: true, rows: [[p('Links'), p('Rechts')]] }),
      p('Danach'),
    ]);
    const page = laidOut.pages[0]!;
    expect(find(page, 'Links').x).toBeCloseTo(23, 9);
    expect(find(page, 'Rechts').x).toBeCloseTo(20 + 100 + 10 + 3, 9);
    expect(find(page, 'Links').baseline).toBeCloseTo(baselineAt(23), 9);
    // Row height: one line plus the inset above and below; without fr the table is only as wide as its columns.
    expect(find(page, 'Danach').baseline).toBeCloseTo(baselineAt(20 + 14 + 6), 9);
    const [rule] = linesOfPage(page);
    expect(rule).toMatchObject({ x1: 20, x2: 20 + 160, thickness: 0.3, color: '#000000', artifact: 'layout' });
    expect(rule!.y1).toBe(rule!.y2);
    expect(rule!.y1).toBeLessThanOrEqual(20 + 20);
    expect(rule!.y1).toBeGreaterThan(20 + 17);
  });

  it('takes a column’s align as the default for its cells, unless a cell sets its own', () => {
    const laidOut = lay([
      table({
        columns: [{ width: 120, align: 'center' }, { width: 100 }],
        inset: 0,
        rows: [[p('Mitte'), p('Links')], [p('Rechts', { align: 'right' }), p('Auch links')]],
      }),
    ]);
    const page = laidOut.pages[0]!;
    expect(find(page, 'Mitte').x).toBeCloseTo(20 + (120 - width('Mitte')) / 2, 9);
    expect(right(find(page, 'Rechts'))).toBeCloseTo(20 + 120, 9);
    expect(find(page, 'Links').x).toBeCloseTo(140, 9);
    expect(find(page, 'Auch links').x).toBeCloseTo(140, 9);
  });

  it('shrinks auto columns that need 900 pt to fit an A4 body, wrapping their cells, never drawing beyond it', () => {
    const long = (word: string): Block => p(Array.from({ length: 30 }, () => word).join(' '));
    const laidOut = lay(
      [
        table({
          columns: [{ width: 80 }, { auto: true }, { auto: true }],
          header: [[p('Fest'), p('Erste'), p('Zweite')]],
          rows: [[p('Wert'), long('Alpha'), long('Beta')]],
        }),
      ],
      A4,
    );
    const page = laidOut.pages[0]!;
    const limit = A4.width - A4.margins.right;
    for (const item of page.items) {
      if (item.kind === 'text') expect(right(item)).toBeLessThanOrEqual(limit + 1e-6);
      if (item.kind === 'line') expect(Math.max(item.x1, item.x2)).toBeLessThanOrEqual(limit + 1e-6);
    }
    // The cells wrapped onto several lines.
    const alphaLines = new Set(textsOf(page).filter((t) => t.text.startsWith('Alpha')).map((t) => t.baseline));
    expect(alphaLines.size).toBeGreaterThan(1);
    // The fixed column keeps its width.
    expect(find(page, 'Erste').x).toBeCloseTo(50 + 80 + 2, 9);
  });

  /** A single line of exactly `length` characters made of one recognisable word. */
  const longLine = (length: number): string => 'Zellenwort '.repeat(Math.ceil(length / 11)).slice(0, length - 1) + 'x';

  it('refuses a cell line over 20,000 characters in an auto column before shaping any of it', () => {
    const proto = Object.getPrototypeOf(book.face('Inter', 400, false)._font) as { layout: (text: string, ...rest: unknown[]) => unknown };
    const layout = proto.layout;
    const shaped: string[] = [];
    const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, text: string, ...rest: unknown[]) {
      shaped.push(text);
      return layout.call(this, text, ...rest);
    });
    const cell = paragraph(['Kurz\n', longLine(20_001)]);
    const error = layoutError(() => lay([table({ columns: [{ width: 80 }, { auto: true }], header: [[p('A'), p('B')]], rows: [[p('Wert'), cell]] })]));
    spy.mockRestore();
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toEqual({ path: 'content[0].rows[0][1]' });
    expect(error.message).toMatch(/fixed or fractional width/);
    expect(shaped.some((text) => text.includes('Zellenwort'))).toBe(false);
  });

  /** A single line of `length` code units: words of random letters, so that no part repeats. */
  const wordsLine = (length: number, seed = 1): string => {
    let state = seed;
    const next = (): number => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
    let out = '';
    while (out.length < length) {
      const word = Array.from({ length: 3 + Math.floor(next() * 8) }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join('');
      out += out === '' ? word : ` ${word}`;
    }
    return out.slice(0, length - 1) + 'x';
  };
  /** The width of the whole text shaped at once, with fontkit directly (the font book refuses long texts). */
  const wholeWidth = (text: string, size: number): number => {
    const font = book.face('Inter', 400, false)._font as { layout: (t: string) => { positions: { xAdvance: number }[] }; unitsPerEm: number };
    const units = font.layout(text).positions.reduce((sum, position) => sum + position.xAdvance, 0);
    return (units / font.unitsPerEm) * size;
  };

  it('gives the exact width of a line of up to 2,048 code units, and within 0.5 % of it above', { timeout: 20_000 }, () => {
    const doc = validateDocument(documentOf([]));
    const ctx = { ...createLayoutContext(doc, book), path: 'content[0].rows[0][1]' };
    for (const length of [1_500, 2_047, 2_048, 2_049, 3_000, 20_000]) {
      const line = wordsLine(length);
      const natural = naturalWidth(paragraph([line, '\nKurz']), ctx, true);
      const whole = wholeWidth(line, 10);
      if (length <= 2_048) expect(natural, `${length} code units`).toBe(book.measure(book.face('Inter', 400, false), line, 10));
      else expect(Math.abs(natural - whole) / whole, `${length} code units`).toBeLessThan(0.005);
    }
  });

  it('shares an A4 body between two auto columns of a 3,000- and a 1,500-unit line by their widths', () => {
    const [long, short] = [wordsLine(3_000, 2), wordsLine(1_500, 3)];
    const style = { font: 'Inter', size: 6, lineHeight: 7, spaceAfter: 0 };
    const laidOut = lay([table({ columns: [{ auto: true }, { auto: true }], rows: [[p(long), p(short)]] })], A4, style);
    const inset = 2;
    const room = A4.width - A4.margins.left - A4.margins.right;
    const [n1, n2] = [wholeWidth(long, 6), wholeWidth(short, 6)];
    const shrink = room / (n1 + 2 * inset + n2 + 2 * inset);
    const first = (n1 + 2 * inset) * shrink;
    // The second column starts where the first ends, its text one inset further.
    const second = Math.min(...textsOf(laidOut.pages[0]!).filter((t) => t.x > A4.margins.left + 10).map((t) => t.x));
    expect(Math.abs(second - (A4.margins.left + first + inset)) / first).toBeLessThan(0.005);
  });

  it('measures a huge single-line cell in an auto column in calls of bounded size, each character about once', () => {
    const proto = Object.getPrototypeOf(book.face('Inter', 400, false)._font) as { layout: (text: string, ...rest: unknown[]) => unknown };
    const layout = proto.layout;
    let largest = 0;
    let chars = 0;
    const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, text: string, ...rest: unknown[]) {
      largest = Math.max(largest, text.length);
      chars += text.length;
      return layout.call(this, text, ...rest);
    });
    const cell = Array.from({ length: 10_000 }, (_, i) => `wort${i}`).join('');
    const error = layoutError(() => lay([table({ columns: [{ width: 80 }, { auto: true }], rows: [[p('Wert'), p(cell)]] })]));
    spy.mockRestore();
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(largest).toBeLessThanOrEqual(MAX_SHAPED);
    expect(chars).toBeLessThanOrEqual(3 * cell.length);
  });

  it('throws LAYOUT_IMPOSSIBLE with the table path when fixed columns alone are too wide', () => {
    const error = layoutError(() =>
      lay([p('Vorher'), table({ columns: [{ width: 200 }, { width: 50 }], gutter: 20, rows: [[p('a'), p('b')]] })]),
    );
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[1]' });
  });

  it('throws LAYOUT_IMPOSSIBLE when a column left with no room has content', () => {
    // The fixed column takes the whole body: the fr column gets width 0.
    const error = layoutError(() => lay([table({ columns: [{ width: 260 }, { fr: 1 }], rows: [[p('a'), p('b')]] })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[0]' });
    // An empty cell in it is fine.
    expect(() => lay([table({ columns: [{ width: 256 }, { fr: 1 }], rows: [[p('a'), p('')]] })])).not.toThrow();
  });

  it('throws LAYOUT_IMPOSSIBLE when a cell holds a glyph wider than its column', () => {
    const error = layoutError(() =>
      lay([table({ columns: [{ width: 255 }, { auto: true }], inset: 0, rows: [[p('a'), p('WWWWWW')]] })]),
    );
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[0].rows[0][1]' });
  });

  it('cuts a word between characters down to one glyph a line, and refuses a column narrower than that glyph', () => {
    const w = width('W');
    const cellOf = (column: number): Block =>
      table({ columns: [{ width: 260 - column }, { auto: true }], inset: 0, rows: [[p('a'), p('WWW')]] });
    const cut = textsOf(lay([cellOf(w)]).pages[0]!).filter((t) => t.text.startsWith('W'));
    expect(cut.map((t) => t.text)).toEqual(['W', 'W', 'W']);
    for (const t of cut) expect(right(t)).toBeCloseTo(260 + 20, 6);
    const error = layoutError(() => lay([cellOf(w - 0.01)]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.message).toBe('the content of a cell is wider than its column');
    expect(error.details).toMatchObject({ path: 'content[0].rows[0][1]' });
  });
});

describe('table, pages', () => {
  it('spreads 200 rows over pages and draws the header again, as artifacts, on every page', () => {
    const laidOut = lay([
      table({ columns: [{ fr: 1 }, { auto: true, align: 'right' }], inset: 0, header: [[p('Posten'), p('Betrag')]], rows: bodyRows(200) }),
    ]);
    // Header plus 10 rows per page of 11 lines: 20 pages.
    expect(laidOut.pages).toHaveLength(20);
    laidOut.pages.forEach((page, index) => {
      const headers = textsOf(page).filter((t) => t.text === 'Posten' || t.text === 'Betrag');
      expect(headers).toHaveLength(2);
      for (const h of headers) expect(h.baseline).toBeCloseTo(baselineAt(20), 9);
      if (index === 0) for (const h of headers) expect('tag' in h).toBe(true);
      else for (const h of headers) expect(h).toMatchObject({ artifact: 'layout' });
    });
    const rows = laidOut.pages.flatMap((page) => textsOf(page).filter((t) => t.text.startsWith('Posten ')));
    expect(rows).toHaveLength(200);
    // The tag tree holds each header cell once.
    const types = laidOut.tags.map((t) => t.type);
    expect(types.filter((t) => t === 'TH')).toHaveLength(2);
    expect(types.filter((t) => t === 'TD')).toHaveLength(400);
    expect(types.filter((t) => t === 'TR')).toHaveLength(201);
    expect(types.filter((t) => t === 'Table')).toHaveLength(1);
  });

  it('never leaves the header alone at the bottom of a page', () => {
    const filler = Array.from({ length: 10 }, (_, i) => p(`Zeile ${i + 1}`));
    const laidOut = lay([...filler, table({ columns: [{ fr: 1 }], inset: 0, header: [[p('Kopf')]], rows: [[p('Eins')], [p('Zwei')]] })]);
    expect(textsOf(laidOut.pages[0]!).map((t) => t.text)).toEqual(filler.map((_, i) => `Zeile ${i + 1}`));
    expect(textsOf(laidOut.pages[1]!).map((t) => t.text)).toEqual(['Kopf', 'Eins', 'Zwei']);
    for (const t of textsOf(laidOut.pages[1]!)) expect('tag' in t).toBe(true);
  });

  it('keeps the last rows together with keepLastRows', () => {
    const columns: Column[] = [{ fr: 1 }, { auto: true }];
    const header = [[p('Posten'), p('Betrag')]];
    const count = (laidOut: LaidOut): number[] =>
      laidOut.pages.map((page) => textsOf(page).filter((t) => t.text.startsWith('Posten ')).length);
    expect(count(lay([table({ columns, inset: 0, header, rows: bodyRows(11) })]))).toEqual([10, 1]);
    expect(count(lay([table({ columns, inset: 0, header, rows: bodyRows(11), keepLastRows: 3 })]))).toEqual([8, 3]);
  });

  it('throws LAYOUT_IMPOSSIBLE with the row path for a row taller than the page body', () => {
    const tall = p(Array.from({ length: 12 }, (_, i) => `Zeile ${i + 1}`).join('\n'));
    let error = layoutError(() => lay([table({ columns: [{ fr: 1 }], rows: [[p('kurz')], [tall]] })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[0].rows[1]' });
    error = layoutError(() => lay([p('Vorher'), table({ columns: [{ fr: 1 }], header: [[tall]], rows: [] })]));
    expect(error.details).toMatchObject({ path: 'content[1].header[0]' });
    // Also on a continuation page, where the header would be drawn above it.
    error = layoutError(() => lay([table({ columns: [{ fr: 1 }], header: [[p('Kopf')]], rows: [[p('kurz')], [tall]] })]));
    expect(error.details).toMatchObject({ path: 'content[0].rows[1]' });
    // The first row, kept with the header above it.
    error = layoutError(() => lay([table({ columns: [{ fr: 1 }], header: [[p('Kopf')]], rows: [[tall]] })]));
    expect(error.details).toMatchObject({ path: 'content[0].rows[0]' });
  });

  it('throws LAYOUT_IMPOSSIBLE with the table path when the header and the first row never fit on one page', () => {
    // Each fits alone (56 and 112 pt of 160), together they do not.
    const header = [[p('Kopf 1\nKopf 2\nKopf 3\nKopf 4')]];
    const rows = [[p(Array.from({ length: 8 }, (_, i) => `Zeile ${i + 1}`).join('\n'))]];
    const error = layoutError(() => lay([p('Vorher'), table({ columns: [{ fr: 1 }], inset: 0, header, rows })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[1]' });
  });

  it('throws LAYOUT_IMPOSSIBLE with the table path when the header and a row never fit on one page', () => {
    const rows = [[p('Eins')], [p(Array.from({ length: 8 }, (_, i) => `Zeile ${i + 1}`).join('\n'))]];
    const header = [[p('Kopf 1\nKopf 2\nKopf 3\nKopf 4')]];
    const error = layoutError(() => lay([table({ columns: [{ fr: 1 }], inset: 0, header, rows })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[0]' });
  });

  it('adds the document’s space after below a table', () => {
    const laidOut = lay([table({ columns: [{ fr: 1 }], inset: 0, rows: [[p('Zelle')]] }), p('Danach')], {}, { ...STYLE, spaceAfter: 6 });
    expect(find(laidOut.pages[0]!, 'Danach').baseline).toBeCloseTo(baselineAt(20 + 14 + 6), 9);
  });

  it('draws rules under the last header row and under every row, as layout artifacts', () => {
    const laidOut = lay([
      table({ columns: [{ fr: 1 }], inset: 0, rules: true, header: [[p('Kopf A')], [p('Kopf B')]], rows: [[p('Eins')], [p('Zwei')]] }),
    ]);
    const rules = linesOfPage(laidOut.pages[0]!);
    expect(rules).toHaveLength(3);
    // Each rule lies inside the bottom of its row.
    [28, 42, 56].forEach((bottom, k) => {
      expect(rules[k]!.y1).toBeCloseTo(20 + bottom - 0.15, 9);
      expect(rules[k]!.y2).toBe(rules[k]!.y1);
    });
    for (const rule of rules) expect(rule).toMatchObject({ x1: 20, x2: 280, thickness: 0.3, artifact: 'layout' });
  });
});

describe('table, tags', () => {
  it('tags Table > TR > TH or TD > content, keeping an empty cell', () => {
    const laidOut = lay([
      section([table({ columns: [{ fr: 1 }, { fr: 1 }], header: [[p('A'), p('B')]], rows: [[p('1'), p('')]] })]),
    ]);
    expect(laidOut.tags).toEqual([
      { id: 0, type: 'Document', parent: null, lang: 'de' },
      { id: 1, type: 'Sect', parent: 0 },
      { id: 2, type: 'Table', parent: 1 },
      { id: 3, type: 'TR', parent: 2 },
      { id: 4, type: 'TH', parent: 3 },
      { id: 5, type: 'P', parent: 4 },
      { id: 6, type: 'TH', parent: 3 },
      { id: 7, type: 'P', parent: 6 },
      { id: 8, type: 'TR', parent: 2 },
      { id: 9, type: 'TD', parent: 8 },
      { id: 10, type: 'P', parent: 9 },
      { id: 11, type: 'TD', parent: 8 },
    ]);
  });

  it('gives no fragments and no tags for a table without header and rows', () => {
    const laidOut = lay([table({ columns: [{ fr: 1 }], rows: [] })]);
    expect(laidOut.pages[0]!.items).toEqual([]);
    expect(laidOut.tags).toHaveLength(1);
  });

  it('reports a missing glyph inside a table cell and inside a grid cell', async () => {
    for (const content of [
      [table({ columns: [{ fr: 1 }], rows: [[p('日本')]] })],
      [grid({ columns: [{ fr: 1 }], cells: [[group([p('日本')])]] })],
    ] as Block[][]) {
      const error = await render(documentOf(content), { fonts }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('MISSING_GLYPH');
    }
  });
});

describe('grid', () => {
  it('puts the second cell of [{ fr: 1 }, { width: 100 }] 100 pt wide at the right margin', () => {
    const laidOut = lay([
      grid({ columns: [{ fr: 1 }, { width: 100 }], cells: [[p('Links'), p('Rechts')], [p('Unten'), p('Ende', { align: 'right' })]] }),
    ]);
    const page = laidOut.pages[0]!;
    expect(find(page, 'Links').x).toBe(20);
    expect(find(page, 'Rechts').x).toBeCloseTo(180, 9);
    expect(right(find(page, 'Ende'))).toBeCloseTo(280, 9);
    expect(find(page, 'Unten').baseline).toBeCloseTo(baselineAt(34), 9);
    // No table tags: the cells' paragraphs sit under the document, in row order.
    expect(laidOut.tags.map((t) => [t.type, t.parent])).toEqual([['Document', null], ['P', 0], ['P', 0], ['P', 0], ['P', 0]]);
    expect(linesOfPage(page)).toEqual([]);
  });

  it('fills missing trailing cells of a row with nothing and uses the tallest cell for the row height', () => {
    const laidOut = lay([
      grid({ columns: [{ width: 60 }, { width: 60 }], gutter: 5, cells: [[p('Eins\nZwei'), p('Drei')], [p('Vier')]] }),
      p('Danach'),
    ]);
    const page = laidOut.pages[0]!;
    expect(find(page, 'Drei').x).toBeCloseTo(85, 9);
    expect(find(page, 'Vier').baseline).toBeCloseTo(baselineAt(48), 9);
    expect(find(page, 'Danach').baseline).toBeCloseTo(baselineAt(62), 9);
  });

  it('moves a grid as a whole and refuses one taller than the page body with its path', () => {
    const filler = Array.from({ length: 10 }, (_, i) => p(`Zeile ${i + 1}`));
    const laidOut = lay([...filler, grid({ columns: [{ fr: 1 }], cells: [[p('Eins')], [p('Zwei')]] })]);
    expect(textsOf(laidOut.pages[1]!).map((t) => t.text)).toEqual(['Eins', 'Zwei']);
    const cells = Array.from({ length: 12 }, (_, i) => [p(`Zeile ${i + 1}`)]);
    const error = layoutError(() => lay([p('Vorher'), grid({ columns: [{ fr: 1 }], cells })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details).toMatchObject({ path: 'content[1]' });
  });

  it('lays out a grid inside a table cell, its content tagged under the TD', () => {
    const inner = grid({ columns: [{ auto: true }, { auto: true }], gutter: 4, cells: [[p('Menge'), p('3')]] });
    const laidOut = lay([table({ columns: [{ auto: true }, { fr: 1 }], inset: 2, rows: [[inner, p('Rest')]] })]);
    const page = laidOut.pages[0]!;
    expect(find(page, 'Menge').x).toBeCloseTo(22, 9);
    expect(find(page, '3').x).toBeCloseTo(22 + width('Menge') + 4, 9);
    // The auto column holds the grid at its natural width.
    expect(find(page, 'Rest').x).toBeCloseTo(20 + width('Menge') + 4 + width('3') + 4 + 2, 9);
    const td = laidOut.tags.find((t) => t.type === 'TD')!;
    expect(laidOut.tags.filter((t) => t.type === 'P' && t.parent === td.id)).toHaveLength(2);
  });

  it('places page tokens in a right-aligned grid cell of a footer for the real numbers', () => {
    const footer = {
      offset: 2,
      content: [
        grid({
          columns: [{ fr: 1 }, { auto: true }],
          cells: [[p('Muster GmbH'), paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { align: 'right' })]],
        }),
      ],
    };
    const filler = Array.from({ length: 23 }, (_, i) => p(`Zeile ${i + 1}`));
    const laidOut = lay(filler, { footer });
    expect(laidOut.pages).toHaveLength(3);
    const texts = textsOf(laidOut.pages[1]!).filter((t) => 'artifact' in t && t.text !== 'Muster GmbH');
    expect(texts.map((t) => t.text).join('')).toBe('Seite 2 von 3');
    for (const t of texts) expect(t).toMatchObject({ artifact: 'pagination' });
    expect(right(texts.at(-1)!)).toBeCloseTo(280, 9);
    for (let i = 1; i < texts.length; i += 1) expect(texts[i]!.x).toBeCloseTo(right(texts[i - 1]!), 9);
  });
});

describe('render, tables', () => {
  it('writes a valid PDF for a table with a header, an empty header cell and no rows', { timeout: 60_000 }, async ({ skip }) => {
    const result = await render(
      documentOf([table({ columns: [{ auto: true }, { fr: 1 }], header: [[p('Bezeichnung'), p('')]], rows: [] })]),
      { fonts },
    );
    expect(result.pageCount).toBe(1);
    expect(need((await checkPdf(result.pdf)).text, skip, 'pdftotext')).toContain('Bezeichnung');
  });

  it('writes a valid multi-page PDF with a ruled table, an empty cell and a grid', { timeout: 60_000 }, async ({ skip }) => {
    const rows = bodyRows(30);
    rows[4] = [p('Posten 5'), p('')];
    const result = await render(
      documentOf([
        grid({ columns: [{ fr: 1 }, { width: 100 }], cells: [[p('Muster GmbH\nBeispielweg 1'), p('Rechnung', { align: 'right' })]] }),
        table({ columns: [{ fr: 1 }, { auto: true, align: 'right' }], rules: true, header: [[p('Posten'), p('Betrag')]], rows, keepLastRows: 2 }),
        p('Vielen Dank.'),
      ]),
      { fonts },
    );
    expect(result.pageCount).toBeGreaterThan(2);
    const { text, pageCount: pages } = await checkPdf(result.pdf);
    expect(pages).toBe(result.pageCount);
    const extracted = need(text, skip, 'pdftotext');
    const perPage = extracted.split('\f').slice(0, pages);
    for (const page of perPage) expect(page.match(/Posten\s+Betrag/g)).toHaveLength(1);
    expect(extracted).toContain('Rechnung');
  });

  it('writes a valid PDF with a grid inside a table cell and a grid in the footer', { timeout: 60_000 }, async ({ skip }) => {
    const footer = {
      offset: 4,
      content: [
        grid({
          columns: [{ fr: 1 }, { auto: true }],
          cells: [[p('Muster GmbH'), paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { align: 'right' })]],
        }),
      ],
    };
    const inner = grid({ columns: [{ auto: true }, { auto: true }], gutter: 4, cells: [[p('Menge'), p('3')], [p('Preis'), p('4,00 €')]] });
    const result = await render(
      documentOf([table({ columns: [{ auto: true }, { fr: 1 }], header: [[p('Angaben'), p('Hinweis')]], rows: [[inner, p('Lieferung im Dezember.')]] })], { footer }),
      { fonts },
    );
    const text = need((await checkPdf(result.pdf)).text, skip, 'pdftotext');
    expect(text).toContain('Seite 1 von 1');
    expect(text).toContain('Menge');
  });
});
