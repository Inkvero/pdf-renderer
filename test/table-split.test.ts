// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { box, group, heading, paragraph, render, spacer, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { PaginateOptions } from '../src/layout/paginate.ts';
import type { Block, Column, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type LineItem = Extract<Item, { kind: 'line' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt, from (20, 20): 11 lines of 14 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };
const GREY = '#aaaaaa';
const ONE: Column[] = [{ fr: 1 }];

const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: 'Tabellen', author: 'Example Author', lang: 'de', creationDate: '2026-11-30' },
  page: SMALL,
  style: STYLE as DocumentNode['style'],
  content,
});

const lay = (content: Block[], options?: PaginateOptions): LaidOut => {
  const doc = validateDocument(documentOf(content));
  return paginate(doc, createLayoutContext(doc, book), options);
};

const p = (text: string): Block => paragraph([text]);
/** `n` one-word lines: `Z1` to `Zn`. */
const names = (n: number, prefix = 'Z', from = 1): string[] => Array.from({ length: n }, (_, i) => `${prefix}${from + i}`);
/** One paragraph of `n` lines of 14 pt. */
const cell = (n: number, prefix = 'Z'): Block => p(names(n, prefix).join('\n'));
const texts = (page: Page): string[] => page.items.filter((i): i is TextItem => i.kind === 'text').map((t) => t.text);
const lines = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const horizontal = (page: Page): LineItem[] => lines(page).filter((l) => l.y1 === l.y2).sort((a, b) => a.y1 - b.y1);
const vertical = (page: Page): LineItem[] => lines(page).filter((l) => l.x1 === l.x2).sort((a, b) => a.x1 - b.x1);

const failure = (run: () => unknown): RenderError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected an error');
};

describe('table splitRows, validation', () => {
  it('accepts true and false', () => {
    for (const splitRows of [true, false]) {
      expect(() => lay([table({ columns: ONE, rows: [[p('a')]], splitRows })])).not.toThrow();
    }
  });

  it('refuses everything else, naming the path', () => {
    for (const splitRows of ['yes', 1, null, {}]) {
      const error = failure(() => validateDocument(documentOf([{ type: 'table', columns: ONE, rows: [[p('a')]], splitRows } as unknown as Block])));
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details.path).toBe('content[0].splitRows');
    }
  });
});

describe('table splitRows, where a row is cut', () => {
  it('without the option a row taller than the page body is refused, as before', () => {
    const error = failure(() => lay([table({ columns: ONE, rows: [[cell(20)]] })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(failure(() => lay([table({ columns: ONE, rows: [[cell(20)]], splitRows: false })])).code).toBe('LAYOUT_IMPOSSIBLE');
  });

  it('continues a row taller than the page body on the next page, line by line', () => {
    const { pages } = lay([table({ columns: ONE, rows: [[cell(20)]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([names(11), names(9, 'Z', 12)]);
  });

  it('never carries a single last line of a paragraph to the next page', () => {
    const { pages } = lay([table({ columns: ONE, rows: [[cell(12)]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([names(10), names(2, 'Z', 11)]);
  });

  it('splits a row in the space left on the page', () => {
    const { pages } = lay([cell(8, 'A'), table({ columns: ONE, rows: [[cell(10)]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([[...names(8, 'A'), ...names(3)], names(7, 'Z', 4)]);
  });

  it('moves the row whole when only a single first line would fit', () => {
    const { pages } = lay([cell(10, 'A'), table({ columns: ONE, rows: [[cell(10)]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([names(10, 'A'), names(10)]);
  });

  it('starts every cell of a row on the same page', () => {
    // The box of 6 lines does not fit the 76 pt left below the paragraph, though 5 lines of the text would.
    const row = [cell(12), box([cell(6, 'B')])];
    const { pages } = lay([cell(6, 'A'), table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [row], splitRows: true })]);
    expect(pages.map(texts)).toEqual([names(6, 'A'), [...names(10), ...names(6, 'B')], names(2, 'Z', 11)]);
  });

  it('keeps a group that is kept together in one piece', () => {
    const kept = group([cell(3, 'G'), cell(2, 'H')], { keepTogether: true });
    const { pages } = lay([cell(8, 'A'), table({ columns: ONE, rows: [[kept]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([names(8, 'A'), [...names(3, 'G'), ...names(2, 'H')]]);
  });

  it('places the row after a split row below its last piece', () => {
    const { pages } = lay([table({ columns: ONE, rows: [[cell(20)], [p('Ende')]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([names(11), [...names(9, 'Z', 12), 'Ende']]);
  });

  it('repeats the header rows above every piece', () => {
    const { pages } = lay([table({ columns: ONE, header: [[p('Kopf')]], rows: [[cell(20)]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([
      ['Kopf', ...names(9)],
      ['Kopf', ...names(9, 'Z', 10)],
      ['Kopf', ...names(2, 'Z', 19)],
    ]);
  });

  it('makes the row and its cells once in the tag tree', () => {
    const { tags } = lay([table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[cell(30), p('b')]], splitRows: true })]);
    expect(tags.filter((t) => t.type === 'TR')).toHaveLength(1);
    expect(tags.filter((t) => t.type === 'TD')).toHaveLength(2);
    expect(tags.filter((t) => t.type === 'P')).toHaveLength(2);
  });

  it('gives the same pages whether blocks are laid out when needed or all first', () => {
    const content = [cell(8, 'A'), table({ columns: ONE, header: [[p('Kopf')]], rows: [[cell(30)], [cell(4, 'Y')]], splitRows: true, keepLastRows: 2 }), p('nach')];
    expect(lay(content).pages).toEqual(lay(content, { layoutAllFirst: true }).pages);
  });

  it('changes nothing when every row fits, and nothing when the option is false', () => {
    const rows = Array.from({ length: 30 }, (_, i) => [p(`Posten ${i + 1}`)]);
    const rules = { width: 0.4, color: GREY, vertical: true, frame: true };
    const off = lay([table({ columns: ONE, rows, rules })]);
    expect(lay([table({ columns: ONE, rows, rules, splitRows: true })])).toEqual(off);
    expect(lay([table({ columns: ONE, rows, rules, splitRows: false })])).toEqual(off);
  });
});

describe('table splitRows, keeps', () => {
  it('gives up keepLastRows where a kept row can be cut nowhere below the row before it', () => {
    // Two kept rows: the second is a box of 8 lines, which fits a page but not below the 6 lines before it.
    const rows = [[cell(6, 'Y')], [box([cell(8)])]];
    const { pages } = lay([table({ columns: ONE, rows, splitRows: true, keepLastRows: 2 })]);
    expect(pages.map(texts)).toEqual([names(6, 'Y'), names(8)]);
  });

  it('cuts a kept row below the row it is kept with', () => {
    const rows = [[cell(6, 'Y')], [cell(8)]];
    const { pages } = lay([table({ columns: ONE, rows, splitRows: true, keepLastRows: 2 })]);
    // 160 pt less the first row (88) leaves 72: four lines and the inset twice.
    expect(pages.map(texts)).toEqual([[...names(6, 'Y'), ...names(4)], names(4, 'Z', 5)]);
  });
});

describe('table splitRows, the rules of a page inside a cell', () => {
  const baselines = (page: Page): number[] => page.items.filter((i): i is TextItem => i.kind === 'text').map((t) => t.baseline);

  it('keeps a heading in a cell with what follows it', () => {
    const inCell = group([cell(2, 'B'), heading(2, ['Head']), cell(6)]);
    const { pages } = lay([cell(7, 'A'), table({ columns: ONE, rows: [[inCell]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([[...names(7, 'A'), ...names(2, 'B')], ['Head', ...names(6)]]);
  });

  it('keeps a group with keepWithNext in a cell with the next block', () => {
    const inCell = group([cell(2, 'B'), group([p('Vor')], { keepWithNext: true }), cell(6)]);
    const { pages } = lay([cell(7, 'A'), table({ columns: ONE, rows: [[inCell]], splitRows: true })]);
    expect(pages.map(texts)).toEqual([[...names(7, 'A'), ...names(2, 'B')], ['Vor', ...names(6)]]);
  });

  it('does not count a spacer as the start of a cell', () => {
    const row = [cell(12), group([spacer(10), box([cell(6, 'B')])])];
    const { pages } = lay([cell(6, 'A'), table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [row], splitRows: true })]);
    expect(pages.map(texts)).toEqual([names(6, 'A'), [...names(10), ...names(6, 'B')], names(2, 'Z', 11)]);
  });

  it('drops a spacer at the cut, and keeps one with `keep`', () => {
    const cut = (keep: boolean): Page[] =>
      lay([cell(6, 'A'), table({ columns: ONE, rows: [[group([cell(3, 'G'), spacer(40, { keep }), cell(6, 'H')])]], splitRows: true })]).pages;
    const dropped = cut(false);
    expect(dropped.map(texts)).toEqual([[...names(6, 'A'), ...names(3, 'G')], names(6, 'H')]);
    // The rest starts at the top of the page body, below the inset.
    expect(baselines(dropped[1]!)[0]!).toBeLessThan(20 + 2 + 14);
    const kept = cut(true);
    expect(kept.map(texts)).toEqual(dropped.map(texts));
    expect(baselines(kept[1]!)[0]! - baselines(dropped[1]!)[0]!).toBeCloseTo(40, 6);
  });

  it('refuses a row without content that does not fit below the header rows, as without the option', () => {
    const rows = [[group([])]];
    const header = [[cell(6, 'K')]];
    const off = failure(() => lay([table({ columns: ONE, inset: 20, header, rows })]));
    const on = failure(() => lay([table({ columns: ONE, inset: 20, header, rows, splitRows: true })]));
    expect(on.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(on.message).toBe(off.message);
    expect(on.details).toEqual(off.details);
  });

  it('charges the top line of a framed table once when its first row is cut', () => {
    const rules = { width: 0.4, color: GREY, frame: true };
    const count = (rows: Block[][]): number => {
      const doc = validateDocument(documentOf([table({ columns: ONE, rows, rules, splitRows: true })]));
      const ctx = createLayoutContext(doc, book);
      const laid = paginate(doc, ctx);
      const drawn = laid.pages.reduce((n, page) => n + page.items.length, 0);
      return ctx.budget.items - drawn - laid.tags.length;
    };
    // What is charged is what is drawn and tagged, cut or not (the Document element is not charged).
    expect(count([[cell(20)]])).toBe(count([[cell(5)]]));
  });
});

describe('table splitRows, hostile input', () => {
  const A4: PageSetup = { width: 595, height: 842, margins: { top: 60, right: 60, bottom: 60, left: 60 } };
  const layA4 = (content: Block[]): LaidOut => {
    const doc = validateDocument({ ...documentOf(content), page: A4 });
    return paginate(doc, createLayoutContext(doc, book));
  };
  const fastest = (run: () => unknown): number => {
    let best = Infinity;
    for (let k = 0; k < 3; k += 1) {
      const start = performance.now();
      run();
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };

  it('lays out a cell of 30,000 lines in at most twice the time of the same text as a paragraph', () => {
    const text = cell(30_000);
    const plain = fastest(() => layA4([text]));
    const split = fastest(() => layA4([table({ columns: ONE, rows: [[text]], splitRows: true })]));
    console.info(`30,000 lines: paragraph ${plain.toFixed(0)} ms, split row ${split.toFixed(0)} ms`);
    expect(split).toBeLessThanOrEqual(2 * plain + 500);
  }, 120_000);

  it('stops a long split row on the time limit', async () => {
    const doc = { ...documentOf([table({ columns: ONE, rows: [[cell(30_000)]], splitRows: true })]), page: A4 };
    const start = performance.now();
    const error = await render(doc, { fonts, timeoutMs: 50, limits: { maxItems: 1_000_000, maxPages: 10_000 } }).then(
      () => undefined,
      (caught: unknown) => caught as RenderError,
    );
    const took = performance.now() - start;
    console.info(`time limit of 50 ms: stopped after ${took.toFixed(0)} ms`);
    expect(error?.code).toBe('TIMEOUT');
    expect(took).toBeLessThan(250);
  }, 120_000);

  it('stops at the default maxPages before the rest of the row is placed', async () => {
    const doc = { ...documentOf([table({ columns: ONE, rows: [[cell(30_000)]], splitRows: true })]), page: A4 };
    const error = await render(doc, { fonts, limits: { maxItems: 1_000_000 } }).then(
      () => undefined,
      (caught: unknown) => caught as RenderError,
    );
    expect(error?.code).toBe('LIMIT_EXCEEDED');
    expect(error?.details).toMatchObject({ limit: 'maxPages', value: 200 });
  }, 120_000);
});

describe('table splitRows, what is refused', () => {
  it('names the cell whose unbreakable block is taller than the page body', () => {
    const error = failure(() => lay([table({ columns: ONE, rows: [[box([cell(12)])]], splitRows: true })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[0].rows[0][0]');
  });

  it('names the cell whose unbreakable block does not fit below the header rows', () => {
    const error = failure(() => lay([table({ columns: ONE, header: [[p('Kopf')]], rows: [[box([cell(11)])]], splitRows: true })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[0].rows[0][0]');
  });

  it('stops at maxPages', () => {
    const error = failure(() => lay([table({ columns: ONE, rows: [[cell(40)]], splitRows: true })], { maxPages: 2 }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details.limit).toBe('maxPages');
  });
});

describe('table splitRows, lines at the cut', () => {
  it('draws the line of `rules: true` under the last piece only', () => {
    const { pages } = lay([table({ columns: ONE, rows: [[cell(20)]], rules: true, splitRows: true })]);
    expect(horizontal(pages[0]!)).toHaveLength(0);
    const under = horizontal(pages[1]!);
    expect(under).toHaveLength(1);
    expect(under[0]!.y1).toBeCloseTo(20 + 9 * 14 + 4 - 0.15, 6);
  });

  it('closes a framed table at the cut and opens it again on the next page', () => {
    const rules = { width: 0.4, color: GREY, vertical: true, frame: true };
    const { pages } = lay([table({ columns: [{ width: 100 }, { fr: 1 }], rows: [[p('a'), cell(20)]], rules, splitRows: true })]);
    // The first piece is 11 lines and the inset twice: 158 pt.
    expect(horizontal(pages[0]!).map((l) => l.y1)).toEqual([expect.closeTo(20.2, 6), expect.closeTo(20 + 158 - 0.2, 6)]);
    expect(horizontal(pages[1]!).map((l) => l.y1)).toEqual([expect.closeTo(20.2, 6), expect.closeTo(20 + 130 - 0.2, 6)]);
    for (const [page, height] of [[pages[0]!, 158], [pages[1]!, 130]] as const) {
      const ups = vertical(page);
      expect(ups).toHaveLength(3);
      for (const up of ups) {
        expect(Math.min(up.y1, up.y2)).toBeCloseTo(20, 6);
        expect(Math.max(up.y1, up.y2)).toBeCloseTo(20 + height, 6);
      }
    }
    expect(texts(pages[0]!)).toContain('a');
    expect(texts(pages[1]!)).not.toContain('a');
  });

  it('leaves the cut open without a frame', () => {
    const rules = { width: 0.4, color: GREY, vertical: true };
    const { pages } = lay([table({ columns: [{ width: 100 }, { fr: 1 }], rows: [[p('a'), cell(20)]], rules, splitRows: true })]);
    expect(horizontal(pages[0]!)).toHaveLength(0);
    expect(horizontal(pages[1]!)).toHaveLength(1);
    expect(vertical(pages[0]!)).toHaveLength(1);
    expect(vertical(pages[1]!)).toHaveLength(1);
  });
});

describe('table splitRows, rendered', () => {
  it('writes a valid, deterministic PDF for a row over three pages', async () => {
    const rules = { width: 0.4, color: GREY, vertical: true, frame: true };
    const doc = documentOf([
      table({ columns: [{ width: 60 }, { fr: 1 }], header: [[p('Nr.'), p('Beschreibung')]], rows: [[p('1'), cell(25)], [p('2'), p('kurz')]], rules, splitRows: true }),
    ]);
    const first = await render(doc, { fonts });
    const second = await render(doc, { fonts });
    expect(first.pageCount).toBe(3);
    expect(Buffer.from(first.pdf).equals(Buffer.from(second.pdf))).toBe(true);
    await checkPdf(first.pdf);
  }, 120_000);
});
