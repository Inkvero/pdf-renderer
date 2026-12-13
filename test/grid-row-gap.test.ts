// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The gap between the rows of a grid: where it goes, what it moves, and how it is validated.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { grid, group, paragraph, render, table } from '../src/index.ts';
import type { Block, DocumentNode, PageSetup } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type LineItem = Extract<Item, { kind: 'line' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks: a line of text is a row 14 pt high. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
const pageOf = (height = 400): PageSetup => ({ width: 300, height, margins: { top: 20, right: 20, bottom: 20, left: 20 } });

const documentOf = (content: Block[], page: PageSetup = pageOf()): DocumentNode => ({
  meta: { title: 'Rows', author: 'Example Author', lang: 'en', creationDate: '2026-12-12' },
  page,
  style: STYLE as DocumentNode['style'],
  content,
});

const lay = (content: Block[], page?: PageSetup): LaidOut => {
  const doc = validateDocument(documentOf(content, page));
  return paginate(doc, createLayoutContext(doc, book));
};

const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
const linesOf = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const find = (page: Page, value: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === value);
  if (!found) throw new Error(`no text item ${JSON.stringify(value)} on the page`);
  return found;
};
/** The index of the page that holds `value`. */
const pageWith = (laid: LaidOut, value: string): number => laid.pages.findIndex((page) => textsOf(page).some((t) => t.text === value));

const layoutError = (fn: () => unknown): RenderError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const p = (value: string): Block => paragraph([value]);
/** A grid of one column with a row per value. */
const rowsOf = (values: string[], opts: { rowGap?: number; gutter?: number } = {}): Block =>
  grid({ columns: [{ fr: 1 }], cells: values.map((value) => [p(value)]), ...opts });

describe('the gap between the rows of a grid', () => {
  it('lies between adjacent rows only: none before the first row or after the last', () => {
    const [plain] = lay([rowsOf(['One', 'Two', 'Three']), p('After')]).pages;
    const [gapped] = lay([rowsOf(['One', 'Two', 'Three'], { rowGap: 7.25 }), p('After')]).pages;
    expect(find(gapped!, 'One').baseline).toBe(find(plain!, 'One').baseline);
    expect(find(gapped!, 'Two').baseline).toBeCloseTo(find(plain!, 'Two').baseline + 7.25, 9);
    expect(find(gapped!, 'Three').baseline).toBeCloseTo(find(plain!, 'Three').baseline + 2 * 7.25, 9);
    // The block after the grid moves by the two gaps, not three: nothing after the last row.
    expect(find(gapped!, 'After').baseline).toBeCloseTo(find(plain!, 'After').baseline + 2 * 7.25, 9);
  });

  it('adds nothing to a grid of one row', async () => {
    const plain = await render(documentOf([rowsOf(['Only']), p('After')]), { fonts });
    const gapped = await render(documentOf([rowsOf(['Only'], { rowGap: 30 }), p('After')]), { fonts });
    expect(gapped.sha256).toBe(plain.sha256);
  });

  it('lies between rows of height 0 too, as the rowGap of choices does', () => {
    const empty = (): Block[] => [group([])];
    const [plain] = lay([grid({ columns: [{ fr: 1 }], cells: [empty(), empty(), [p('Last')]] }), p('After')]).pages;
    const [gapped] = lay([grid({ columns: [{ fr: 1 }], cells: [empty(), empty(), [p('Last')]], rowGap: 5 }), p('After')]).pages;
    expect(find(gapped!, 'Last').baseline).toBeCloseTo(find(plain!, 'Last').baseline + 2 * 5, 9);
    expect(find(gapped!, 'After').baseline).toBeCloseTo(find(plain!, 'After').baseline + 2 * 5, 9);
  });

  it('makes the row of a table taller by the gaps of a grid in its cell', () => {
    const tableOf = (rowGap?: number): Block =>
      table({
        columns: [{ fr: 1 }, { fr: 1 }],
        rows: [
          [rowsOf(['a', 'b', 'c'], rowGap === undefined ? {} : { rowGap }), p('Beside')],
          [p('Next'), p('Row')],
        ],
        rules: true,
      });
    const [plain] = lay([tableOf()]).pages;
    const [gapped] = lay([tableOf(4)]).pages;
    // The next row starts lower by the two gaps; the cell beside the grid stays at the top of its row.
    expect(find(gapped!, 'Beside').baseline).toBe(find(plain!, 'Beside').baseline);
    expect(find(gapped!, 'Next').baseline).toBeCloseTo(find(plain!, 'Next').baseline + 2 * 4, 9);
    // The rule under the first row moves with it.
    const under = (page: Page): number => Math.min(...linesOf(page).map((line) => line.y1).filter((y) => y > find(page, 'c').baseline));
    expect(under(gapped!)).toBeCloseTo(under(plain!) + 2 * 4, 9);
  });

  it('is seen by keepTogether: a kept group that fits without the gaps moves to the next page with them', () => {
    // A body of 100 pt: 2 lines of filler (28 pt), then a kept group of a heading line and a grid of 4 rows
    // (5 lines, 70 pt) fits; with gaps of 1 pt (3 pt more) it does not.
    const page = pageOf(140);
    const content = (rowGap?: number): Block[] => [
      p('Filler one'),
      p('Filler two'),
      group([p('Heading'), rowsOf(['1', '2', '3', '4'], rowGap === undefined ? {} : { rowGap })], { keepTogether: true }),
    ];
    expect(pageWith(lay(content(), page), 'Heading')).toBe(0);
    expect(pageWith(lay(content(1), page), 'Heading')).toBe(1);
    expect(pageWith(lay(content(1), page), '4')).toBe(1);
  });

  it('moves a whole grid to the next page when the gaps make it too tall for the space left', () => {
    const page = pageOf(140);
    const content = (rowGap?: number): Block[] => [p('Filler one'), p('Filler two'), rowsOf(['1', '2', '3', '4', '5'], rowGap === undefined ? {} : { rowGap })];
    const plain = lay(content(), page);
    expect(pageWith(plain, '1')).toBe(0);
    expect(pageWith(plain, '5')).toBe(0);
    const gapped = lay(content(1), page);
    expect(pageWith(gapped, '1')).toBe(1);
    expect(pageWith(gapped, '5')).toBe(1);
  });

  it('refuses a grid that the gaps make taller than the page body, as any grid taller than it', () => {
    // A body of 100 pt: 7 rows of 14 pt (98 pt) fit; with gaps of 1 pt (6 pt more) they do not.
    const page = pageOf(140);
    const values = ['1', '2', '3', '4', '5', '6', '7'];
    expect(lay([rowsOf(values)], page).pages).toHaveLength(1);
    const error = layoutError(() => lay([rowsOf(values, { rowGap: 1 })], page));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.message).toBe('a part of the content is taller than the page body');
    expect(error.details).toEqual({ path: 'content[0]' });
  });

  it('leaves the natural width of a grid unchanged: an auto column around it is as wide', () => {
    const outer = (rowGap?: number): Block =>
      grid({
        columns: [{ auto: true }, { fr: 1 }],
        cells: [[grid({ columns: [{ auto: true }, { auto: true }], cells: [[p('Name'), p('Date')], [p('Signature'), p('Place')]], gutter: 6, ...(rowGap === undefined ? {} : { rowGap }) }), p('Beside')]],
      });
    const [plain] = lay([outer()]).pages;
    const [gapped] = lay([outer(9)]).pages;
    expect(find(gapped!, 'Beside').x).toBe(find(plain!, 'Beside').x);
    expect(find(gapped!, 'Place').x).toBe(find(plain!, 'Place').x);
  });

  it('gives with 0 the bytes of no gap', async () => {
    const content = (rowGap?: number): Block[] => [
      grid({ columns: [{ auto: true }, { fr: 1 }], cells: [[p('Name'), p('Date')], [group([]), group([])], [p('Signature'), p('Place')]], gutter: 4, ...(rowGap === undefined ? {} : { rowGap }) }),
    ];
    expect((await render(documentOf(content(0)), { fonts })).sha256).toBe((await render(documentOf(content()), { fonts })).sha256);
  });
});

describe('validating the gap between the rows of a grid', () => {
  const block = (extra: Record<string, unknown>): Record<string, unknown> => ({ type: 'grid', columns: [{ fr: 1 }], cells: [[p('x')]], ...extra });
  const messageOf = (value: unknown): string | undefined => {
    try {
      validateDocument({ ...documentOf([]), content: [value] } as unknown as DocumentNode);
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
      return `${(error as RenderError).message} ${JSON.stringify((error as RenderError).details)}`;
    }
    return undefined;
  };

  it('accepts 0 to 14,400 points', () => {
    for (const rowGap of [0, -0, 0.5, 14_400]) expect(messageOf(block({ rowGap })), String(rowGap)).toBeUndefined();
    expect(messageOf(block({ rowGap: undefined }))).toBeUndefined();
  });

  it('refuses what gutter refuses, with the same messages', () => {
    const wrong: unknown[] = [-1, -0.001, 14_400.5, 14_401, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '4', null, true, [4], { x: 4 }];
    for (const value of wrong) {
      const got = messageOf(block({ rowGap: value }));
      expect(got, String(value)).toBe(messageOf(block({ gutter: value }))!.replaceAll('content[0].gutter', 'content[0].rowGap'));
    }
    expect(messageOf(block({ rowGap: -1 }))).toBe('content[0].rowGap: must be from 0 to 14400 {"path":"content[0].rowGap"}');
    expect(messageOf(block({ rowGap: '4' }))).toBe('content[0].rowGap: must be a finite number {"path":"content[0].rowGap"}');
    expect(messageOf(block({ rowGap: Number.NaN }))).toBe('content[0].rowGap: must be a finite number {"path":"content[0].rowGap"}');
  });

  it('refuses a wrong rowGap in a grid in a cell, with its path', () => {
    const nested = table({ columns: [{ fr: 1 }], rows: [[block({ rowGap: 14_401 }) as unknown as Block]] });
    expect(messageOf(nested)).toBe('content[0].rows[0][0].rowGap: must be from 0 to 14400 {"path":"content[0].rows[0][0].rowGap"}');
  });

  it('refuses rowGap on a table as an unknown key', () => {
    expect(messageOf({ type: 'table', columns: [{ fr: 1 }], rows: [[p('x')]], rowGap: 4 })).toBe('content[0].rowGap: unknown key {"path":"content[0].rowGap"}');
  });
});
