// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// An `auto` column with `maxWidth`: it wants its widest cell plus the insets, or its maximum when that is less, and
// is otherwise an auto column. At or above its natural width the maximum changes nothing; below it, where the auto
// columns fit, the column is laid out exactly as a fixed column `{ width: maxWidth }`, and where they do not, it
// shrinks with the others.

import { describe, expect, it, vi } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { grid, group, heading, image, mm, paragraph, render, table } from '../src/index.ts';
import { createLayoutContext, naturalWidth } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { columnGeometry } from '../src/layout/table.ts';
import { resolveAssets } from '../src/render.ts';
import type { Block, Column, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf, need } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { encodePng } from './support/png.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };

const documentOf = (content: Block[], page: Partial<PageSetup> = {}): DocumentNode => ({
  meta: { title: 'Columns', author: 'Example Author', lang: 'en', creationDate: '2026-12-11' },
  page: { ...SMALL, ...page },
  style: STYLE as DocumentNode['style'],
  content,
});

const lay = (content: Block[], page: Partial<PageSetup> = {}): LaidOut => {
  const doc = validateDocument(documentOf(content, page));
  return paginate(doc, createLayoutContext(doc, book));
};

const p = (text: string, style: object = {}): Block => paragraph([text], style);
const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
const right = (t: TextItem): number => t.x + book.measure(t.face, t.text, t.size, t.features);
const find = (page: Page, text: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === text);
  if (!found) throw new Error(`no text item ${JSON.stringify(text)} on the page`);
  return found;
};
const width = (text: string, weight = 400): number => book.measure(book.face('Inter', weight, false), text, 10);
const natural = (block: Block): number => {
  const doc = validateDocument(documentOf([block]));
  return naturalWidth(block, createLayoutContext(doc, book), true);
};

/** The outcome of laying out: the laid-out pages and tags, or the error's code, message and details. */
const outcome = (content: Block[], page: Partial<PageSetup> = {}): unknown => {
  try {
    return lay(content, page);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return { code: error.code, message: error.message, details: error.details };
  }
};

/** A title beside an address block, as at the head of a library card. */
const card = (address: string[], sender: Column): Block =>
  grid({
    columns: [{ fr: 1 }, sender],
    gutter: 10,
    cells: [[p('Reader card renewal', { size: 14, weight: 700, lineHeight: 18 }), group(address.map((line) => p(line)))]],
  });

const SHORT = ['City Library', 'Main Street 12', 'Westbridge'];
const LONG = ['Central Lending and Reference Library of the County of Westbridge', 'Main Street 12', 'Westbridge'];

describe('auto column with maxWidth, where it does not bite', () => {
  it('lays out a column whose widest cell fits as the column without the option', () => {
    const plain = lay([card(SHORT, { auto: true, align: 'right' })]);
    expect(lay([card(SHORT, { auto: true, maxWidth: 120, align: 'right' })])).toEqual(plain);
    // The block sits at the right margin, as wide as its widest line.
    const page = plain.pages[0]!;
    expect(right(find(page, 'Main Street 12'))).toBeCloseTo(280, 9);
    expect(find(page, 'Main Street 12').x).toBeCloseTo(280 - width('Main Street 12'), 9);
  });

  it('is the column without the option at its natural width exactly and above it, and the fixed column just below', () => {
    const grown = natural(group(SHORT.map((line) => p(line))));
    expect(grown).toBe(width('Main Street 12'));
    const plain = lay([card(SHORT, { auto: true, align: 'right' })]);
    for (const maxWidth of [grown, grown + 1e-6, grown + 1e-3]) {
      expect(lay([card(SHORT, { auto: true, maxWidth, align: 'right' })]), `${maxWidth - grown}`).toEqual(plain);
    }
    for (const maxWidth of [grown - 1e-6, grown - 1e-3]) {
      const bounded = lay([card(SHORT, { auto: true, maxWidth, align: 'right' })]);
      expect(bounded, `${maxWidth - grown}`).toEqual(lay([card(SHORT, { width: maxWidth, align: 'right' })]));
    }
    // Within the line-fit tolerance the widest line stays on one line; a thousandth of a point below it does not.
    const page = (maxWidth: number): Page => lay([card(SHORT, { auto: true, maxWidth, align: 'right' })]).pages[0]!;
    expect(find(page(grown - 1e-6), 'Main Street 12').x).toBeCloseTo(280 - grown, 5);
    expect(textsOf(page(grown - 1e-3)).some((t) => t.text === 'Main Street 12')).toBe(false);
  });

  it('shrinks with the other auto columns as the column without the option does', () => {
    const long = (word: string): Block => p(Array.from({ length: 30 }, () => word).join(' '));
    const content = (first: Column): Block[] => [table({ columns: [{ width: 60 }, first, { auto: true }], rows: [[p('Fixed'), long('Alpha'), long('Beta')]] })];
    const plain = lay(content({ auto: true }));
    expect(lay(content({ auto: true, maxWidth: 14_400 }))).toEqual(plain);
    // Shrunk to well below its maximum, which therefore does not bite.
    const grown = natural(long('Alpha')) + 4;
    expect(lay(content({ auto: true, maxWidth: grown }))).toEqual(plain);
    const beta = textsOf(plain.pages[0]!).find((t) => t.text.startsWith('Beta'))!;
    expect(beta.x).toBeLessThan(20 + 60 + grown / 2);
  });
});

describe('auto column with maxWidth, where it bites', () => {
  it('wraps a long address block inside the maximum, its right edge at the margin, and leaves the title its line', () => {
    const wide = { width: 400 };
    const laidOut = lay([card(LONG, { auto: true, maxWidth: 120, align: 'right' })], wide);
    expect(laidOut).toEqual(lay([card(LONG, { width: 120, align: 'right' })], wide));
    const page = laidOut.pages[0]!;
    const address = textsOf(page).filter((t) => t.size === 10);
    // The block is 120 pt wide at the right margin: every line ends there and none starts left of it.
    for (const line of address) {
      expect(right(line)).toBeCloseTo(380, 9);
      expect(line.x).toBeGreaterThanOrEqual(260 - 1e-9);
    }
    // The first line wrapped: more lines than the three of the block.
    expect(new Set(address.map((t) => t.baseline)).size).toBeGreaterThan(3);
    // The title keeps one line in the 230 pt left of the block and its gutter.
    expect(find(page, 'Reader card renewal').x).toBe(20);
    expect(width('Reader card renewal', 700) * 1.4).toBeLessThan(230);
    expect(textsOf(page).filter((t) => t.size === 14)).toHaveLength(1);
  });

  it('measures the maximum with the inset on both sides, as a fixed width', () => {
    const rows = [[p('Item'), p('Returned to the branch of the reading room after the renewal')]];
    const laidOut = lay([table({ columns: [{ auto: true }, { auto: true, maxWidth: 100 }], inset: 5, gutter: 4, rows })]);
    expect(laidOut).toEqual(lay([table({ columns: [{ auto: true }, { width: 100 }], inset: 5, gutter: 4, rows })]));
    const page = laidOut.pages[0]!;
    const left = 20 + width('Item') + 10 + 4;
    const lines = textsOf(page).filter((t) => t.text !== 'Item');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.x).toBeCloseTo(left + 5, 9);
      expect(right(line)).toBeLessThanOrEqual(left + 100 - 5 + 2e-6);
    }
  });

  it('cuts a word wider than the maximum at the line width, as a fixed column', () => {
    const rows = [[p('Interlibrarycirculationreference')]];
    const laidOut = lay([table({ columns: [{ auto: true, maxWidth: 60 }], inset: 0, rows })]);
    expect(laidOut).toEqual(lay([table({ columns: [{ width: 60 }], inset: 0, rows })]));
    for (const piece of textsOf(laidOut.pages[0]!)) expect(right(piece)).toBeLessThanOrEqual(80 + 1e-6);
    expect(textsOf(laidOut.pages[0]!).length).toBeGreaterThan(1);
  });

  it('refuses a glyph wider than the maximum and a maximum of 0 with content, as a fixed column', () => {
    const glyph = (col: Column): unknown => outcome([table({ columns: [{ auto: true }, col], inset: 0, rows: [[p('a'), p('W')]] })]);
    const narrow = glyph({ auto: true, maxWidth: 3 });
    expect(narrow).toMatchObject({ code: 'LAYOUT_IMPOSSIBLE', details: { path: 'content[0].rows[0][1]' } });
    expect(narrow).toEqual(glyph({ width: 3 }));
    const zero = glyph({ auto: true, maxWidth: 0 });
    expect(zero).toMatchObject({ code: 'LAYOUT_IMPOSSIBLE', message: 'column 2 has no room for its content', details: { path: 'content[0]' } });
    expect(zero).toEqual(glyph({ width: 0 }));
    // An empty column with a maximum of 0 is 0 wide, without and with an inset.
    for (const inset of [0, 2]) {
      const empty = (col: Column): unknown => outcome([table({ columns: [col, { auto: true }], inset, rows: [[p(''), p('b')]] })]);
      expect(empty({ auto: true, maxWidth: 0 })).toEqual(empty({ width: 0 }));
    }
  });

  it('lays out a bounded column as a fixed one of its maximum where the auto columns fit, beside an fr column', () => {
    const content = (col: Column): Block[] => [
      table({ columns: [{ width: 40 }, col, { auto: true }, { fr: 1 }], rows: [[p('Fixed'), p('Alpha Alpha Alpha Alpha'), p('Beta'), p('Rest')]] }),
    ];
    const laidOut = lay(content({ auto: true, maxWidth: 50 }));
    expect(laidOut).toEqual(lay(content({ width: 50 })));
    const page = laidOut.pages[0]!;
    expect(find(page, 'Beta').x).toBeCloseTo(20 + 40 + 50 + 2, 9);
    // The fr column gets what the bounded column leaves.
    expect(find(page, 'Rest').x).toBeCloseTo(20 + 40 + 50 + width('Beta') + 4 + 2, 9);
  });

  it('shrinks a bounded column with the other auto columns by one factor, its want being its maximum', () => {
    const long = (word: string, count = 12): Block => p(Array.from({ length: count }, () => word).join(' '));
    const content = (col: Column): Block[] => [
      table({ columns: [{ width: 40 }, col, { auto: true }, { fr: 1 }], rows: [[p('Fixed'), long('Alpha', 10), long('Beta'), p('')]] }),
    ];
    const tall = { height: 400 };
    const page = lay(content({ auto: true, maxWidth: 70 }), tall).pages[0]!;
    const plain = lay(content({ auto: true }), tall).pages[0]!;
    // 220 pt for the two auto columns: the bounded one wants 70, the other its whole line plus the insets.
    const beta = natural(long('Beta')) + 4;
    const factor = 220 / (70 + beta);
    const starting = (on: Page, word: string): TextItem[] => textsOf(on).filter((t) => t.text.startsWith(word));
    for (const line of starting(page, 'Alpha')) expect(line.x).toBeCloseTo(20 + 40 + 2, 9);
    for (const line of starting(page, 'Beta')) expect(line.x).toBeCloseTo(20 + 40 + 70 * factor + 2, 9);
    for (const line of starting(page, 'Beta')) expect(right(line)).toBeLessThanOrEqual(280 - 2 + 2e-6);
    // Narrower than without the maximum, and the other auto column wider.
    expect(starting(page, 'Beta')[0]!.x).toBeLessThan(starting(plain, 'Beta')[0]!.x);
    // Where the fixed columns leave less room than the maximum, the bounded column shrinks into it and renders.
    const over = (col: Column): unknown => outcome([table({ columns: [{ width: 200 }, col], gutter: 10, rows: [[p('a'), long('Gamma')]] })], tall);
    expect(over({ auto: true, maxWidth: 100 })).toHaveProperty('pages');
    expect(over({ auto: true })).toHaveProperty('pages');
  });

  it('keeps the order of 0.6.0 in which an over-wide fixed sum and a line too long to measure are reported', () => {
    const line = 'Zellenwort '.repeat(1_819).slice(0, 20_001);
    for (const content of [
      (col: Column): Block[] => [table({ columns: [{ width: 200 }, { width: 100 }, col], rows: [[p('a'), p('b'), p(line)]] })],
      (col: Column): Block[] => [table({ columns: [{ auto: true }, col], rows: [[p('中'), p(line)]] })],
    ]) {
      const plain = outcome(content({ auto: true }));
      expect(plain).toMatchObject({ code: 'LAYOUT_IMPOSSIBLE' });
      for (const maxWidth of [10, 14_400]) expect(outcome(content({ auto: true, maxWidth }))).toEqual(plain);
    }
  });

  it('enlarges an image in an fr column that a maximum widens: on a low page the row is then refused, as beside a fixed column', async () => {
    // A 20 by 10 image with large maxima fills the width of its column.
    const png = encodePng({ width: 20, height: 10, colorType: 2, pixel: (x, y) => [x * 12, y * 25, 160] });
    const assets = { logo: { type: 'png' as const, data: png } };
    const content = (col: Column): Block[] => [
      table({ inset: 0, columns: [col, { fr: 1 }], rows: [[p('Inspection of the heating and the hot water system'), image({ asset: 'logo', maxWidth: 1000, maxHeight: 1000, alt: 'Logo' })]] }),
    ];
    const laidOut = async (col: Column, height: number): Promise<LaidOut> => {
      const doc = validateDocument(documentOf(content(col), { width: 500, height, margins: { top: 20, right: 20, bottom: 20, left: 20 } }));
      return paginate(doc, createLayoutContext(doc, book, { assets: await resolveAssets(assets) }));
    };
    const drawn = (page: Page): number => page.items.find((item) => item.kind === 'png')!.width;
    // On a tall page all three render; the image beside the bounded column is drawn as beside the fixed one, larger.
    const plain = await laidOut({ auto: true }, 800);
    const bounded = await laidOut({ auto: true, maxWidth: 60 }, 800);
    expect(bounded).toEqual(await laidOut({ width: 60 }, 800));
    expect(drawn(bounded.pages[0]!)).toBeGreaterThan(drawn(plain.pages[0]!));
    // On a page 160 pt high, the row with the larger image no longer fits.
    const refusal = async (col: Column): Promise<unknown> => {
      try {
        return await laidOut(col, 200);
      } catch (error) {
        if (!(error instanceof RenderError)) throw error;
        return { code: error.code, message: error.message, details: error.details };
      }
    };
    expect(await refusal({ auto: true })).toHaveProperty('pages');
    const refused = await refusal({ auto: true, maxWidth: 60 });
    expect(refused).toMatchObject({ code: 'LAYOUT_IMPOSSIBLE' });
    expect(refused).toEqual(await refusal({ width: 60 }));
  });

  it('lays out the title and address example of the documentation as an auto column, or as a fixed column of 70 mm', () => {
    const a4 = { width: 595.28, height: 841.89 };
    const head = (lines: string[], col: Column): Block[] => [
      grid({
        columns: [{ fr: 1 }, col],
        gutter: mm(5),
        cells: [[heading(1, ['Reader card renewal']), group([paragraph([lines[0]!], { weight: 600 }), ...lines.slice(1).map((line) => p(line))])]],
      }),
    ];
    expect(lay(head(SHORT, { auto: true, maxWidth: mm(70), align: 'right' }), a4)).toEqual(lay(head(SHORT, { auto: true, align: 'right' }), a4));
    expect(lay(head(LONG, { auto: true, maxWidth: mm(70), align: 'right' }), a4)).toEqual(lay(head(LONG, { width: mm(70), align: 'right' }), a4));
    expect(lay(head(LONG, { auto: true, maxWidth: mm(70), align: 'right' }), a4)).not.toEqual(lay(head(LONG, { auto: true, align: 'right' }), a4));
  });

  it('gives a grid in an auto column less room with a maximum, as it would with shorter text: the auto-column trap', () => {
    // A label and value grid in an auto column beside a note: the outer auto columns share the body by their
    // natural widths, and the grid's own fixed column needs 100 pt of what it gets.
    const page = { width: 380, height: 600, margins: { top: 40, right: 40, bottom: 40, left: 40 } };
    const note = 'The heating was inspected and the burner cleaned; the valve needs replacing.';
    const outer = (value: Column, address: string, kind: 'grid' | 'table'): Block[] => {
      const card = grid({ columns: [{ width: 100 }, value], cells: [[p('Sender'), p(address)]] });
      return kind === 'grid'
        ? [grid({ columns: [{ auto: true }, { auto: true }], cells: [[card, p(note)]] })]
        : [table({ columns: [{ auto: true }, { auto: true }], rows: [[card, p(note)]] })];
    };
    const short = 'Westbridge';
    expect(width(short)).toBeLessThan(60);
    for (const [kind, path] of [['grid', 'content[0].cells[0][0]'], ['table', 'content[0].rows[0][0]']] as const) {
      // Without a maximum it renders; with one of 60 pt the grid asks for 160 pt, gets less than 100 and fails.
      expect(outcome(outer({ auto: true }, LONG[0]!, kind), page)).toHaveProperty('pages');
      const refused = outcome(outer({ auto: true, maxWidth: 60 }, LONG[0]!, kind), page);
      expect(refused).toEqual({
        code: 'LAYOUT_IMPOSSIBLE',
        message: 'the fixed columns and gutters are wider than the space available',
        details: { path },
      });
      // The same grid without any maximum, with text shorter than 60 pt, fails the same way.
      expect(outcome(outer({ auto: true }, short, kind), page)).toEqual(refused);
      // Given a width, the outer column keeps the grid's room: the maximum then wraps the address.
      const fixedOuter = (value: Column): unknown => {
        const card = grid({ columns: [{ width: 100 }, value], cells: [[p('Sender'), p(LONG[0]!)]] });
        return outcome([grid({ columns: [{ width: 170 }, { auto: true }], cells: [[card, p(note)]] })], page);
      };
      expect(fixedOuter({ auto: true, maxWidth: 60 })).toHaveProperty('pages');
    }
  });

  it('lays out three cases: an address grid in a third of the page, two auto columns over the body, a remark wider than 14,400 pt', () => {
    const a4 = { width: 595.28, height: 841.89, margins: { top: 56.69, right: 56.69, bottom: 56.69, left: 56.69 } };
    // A title beside an address block, in a third of the page.
    const card = (sender: Column): Block[] => [
      grid({
        columns: [{ fr: 1 }, { fr: 1 }, { fr: 1 }],
        gutter: mm(10),
        cells: [[
          grid({
            columns: [{ auto: true }, sender],
            gutter: mm(5),
            cells: [[heading(2, ['Renewal']), group([p(LONG[0]!, { weight: 600 }), p('Main Street 12'), p('Westbridge')])]],
          }),
          p('Middle'),
          p('Right'),
        ]],
      }),
    ];
    const plainCard = lay(card({ auto: true, align: 'right' }), a4);
    const boundedCard = lay(card({ auto: true, maxWidth: mm(70), align: 'right' }), a4);
    const third = 56.69 + (595.28 - 2 * 56.69 - 2 * mm(10)) / 3;
    for (const item of textsOf(boundedCard.pages[0]!).filter((t) => !['Middle', 'Right'].includes(t.text))) {
      expect(right(item)).toBeLessThanOrEqual(third + 2e-6);
    }
    // The title gets more of the third than beside the unbounded block.
    const titleWidth = (laidOut: LaidOut): number =>
      Math.max(...textsOf(laidOut.pages[0]!).filter((t) => t.size > 10).map((t) => right(t) - t.x));
    expect(titleWidth(boundedCard)).toBeGreaterThanOrEqual(titleWidth(plainCard));

    // Two auto columns that overflow the body: the bounded one is no wider than without its maximum.
    const remarks = 'The heating was inspected and the burner cleaned; the pressure valve needs to be replaced before winter.';
    const pair = (col: Column): LaidOut =>
      lay([table({ columns: [{ auto: true }, col], rows: [[p('Inspection of the heating and the hot water system in the cellar'), p(remarks)]] })], a4);
    const secondX = (laidOut: LaidOut): number => Math.min(...textsOf(laidOut.pages[0]!).filter((t) => t.x > 100).map((t) => t.x));
    const plainX = secondX(pair({ auto: true }));
    const boundedX = secondX(pair({ auto: true, maxWidth: 400 }));
    // The table fills the body in both: a column further right is narrower, and the first one is wider.
    expect(boundedX).toBeGreaterThanOrEqual(plainX);
    expect(595.28 - 56.69 - (boundedX - 2)).toBeLessThan(595.28 - 56.69 - (plainX - 2) + 1e-6);

    // A split table with a remark longer than the largest maximum: as without it.
    const essay = Array.from({ length: 1500 }, (_, i) => ['remark', 'heating', 'valve', 'tenant'][i % 4]).join(' ');
    const split = (col: Column): LaidOut => lay([table({ splitRows: true, columns: [{ width: 60 }, col], rows: [[p('Note'), p(essay)]] })], a4);
    const plainSplit = split({ auto: true });
    const boundedSplit = split({ auto: true, maxWidth: 14_400 });
    expect(boundedSplit.pages.length).toBe(plainSplit.pages.length);
    expect(boundedSplit.pages.map(textsOf).flat().map((t) => t.text)).toEqual(plainSplit.pages.map(textsOf).flat().map((t) => t.text));
  });

  it('decides each of several bounded columns by its own content', () => {
    const cells = [[p('Short'), p('Membership of the reading room since the opening'), p('Overdue since the renewal date')]];
    const columns = (a: Column, b: Column, c: Column): Block[] => [grid({ columns: [a, b, c], gutter: 6, cells })];
    const laidOut = lay(columns({ auto: true, maxWidth: 80 }, { auto: true, maxWidth: 90 }, { auto: true, maxWidth: 70, align: 'right' }));
    expect(laidOut).toEqual(lay(columns({ auto: true }, { width: 90 }, { width: 70, align: 'right' })));
    expect(find(laidOut.pages[0]!, 'Short').x).toBe(20);
    expect(find(laidOut.pages[0]!, 'Membership of the').x).toBeCloseTo(20 + width('Short') + 6, 9);
  });

  it('counts a bounded column of a nested grid at the smaller of its widest cell and its maximum', () => {
    const inner = (col: Column): Block =>
      grid({ columns: [col, { auto: true }], gutter: 4, cells: [[p('Membership of the reading room'), p('2026-12-11')]] });
    expect(natural(inner({ auto: true, maxWidth: 50 }))).toBe(50 + 4 + width('2026-12-11'));
    expect(natural(inner({ auto: true, maxWidth: 500 }))).toBe(natural(inner({ auto: true })));
    expect(natural(inner({ auto: true, maxWidth: 50 }))).toBe(natural(inner({ width: 50 })));
    const outer = (col: Column): Block[] => [grid({ columns: [{ fr: 1 }, { auto: true, align: 'right' }], cells: [[p('Title'), inner(col)]] })];
    const laidOut = lay(outer({ auto: true, maxWidth: 50 }));
    expect(laidOut).toEqual(lay(outer({ width: 50 })));
    // The nested grid stands at the right margin, 50 + 4 + the date wide.
    expect(right(find(laidOut.pages[0]!, '2026-12-11'))).toBeCloseTo(280, 9);
    // Its bounded column ends 4 pt left of the date, its text right-aligned as the outer column says.
    expect(right(find(laidOut.pages[0]!, 'room'))).toBeCloseTo(280 - width('2026-12-11') - 4, 9);
    expect(lay(outer({ auto: true, maxWidth: 500 }))).toEqual(lay(outer({ auto: true })));
  });

  it('lays out header rows, split rows, rules, gutters and align as a fixed column, over pages', () => {
    const remark = (i: number): Block => p(`Remark ${i}: ${Array.from({ length: 3 + (i % 4) * 3 }, () => 'returned').join(' ')}`);
    const content = (col: Column, splitRows: boolean): Block[] => [
      table({
        columns: [{ auto: true }, col, { fr: 1 }],
        header: [[p('No.'), p('Remark'), p('Date')]],
        rows: Array.from({ length: 30 }, (_, i) => [p(String(i + 1)), remark(i), p('2026-12-11')]),
        rules: { width: 0.4, color: '#aaaaaa', vertical: true, frame: true },
        inset: 3,
        gutter: 4,
        ...(splitRows ? { splitRows } : {}),
      }),
    ];
    for (const splitRows of [false, true]) {
      const bounded = lay(content({ auto: true, maxWidth: 120, align: 'center' }, splitRows));
      expect(bounded.pages.length).toBeGreaterThan(1);
      expect(bounded).toEqual(lay(content({ width: 120, align: 'center' }, splitRows)));
      // A short column with the same maximum is the auto column.
      const plain = (col: Column): unknown =>
        outcome([table({ columns: [{ auto: true }, col], header: [[p('No.'), p('Remark')]], rows: [[p('1'), p('ok')]], splitRows, inset: 3 })]);
      expect(plain({ auto: true, maxWidth: 120, align: 'center' })).toEqual(plain({ auto: true, align: 'center' }));
    }
  });
});

describe('auto column with maxWidth, the widths around it', () => {
  /** The width of each column of a table or grid laid out in `width`, as the layout works it out. */
  const widthsIn = (block: Block, width: number, path = 'content[0]'): number[] => {
    const doc = validateDocument(documentOf([block]));
    const ctx = { ...createLayoutContext(doc, book), path };
    if (block.type === 'grid') return columnGeometry(block.columns, block.cells, block.cells.map((_, r) => `${path}.cells[${r}]`), width, 0, block.gutter ?? 0, ctx).widths;
    if (block.type !== 'table') throw new Error('no columns');
    const inset = block.inset ?? 2;
    return columnGeometry(block.columns, block.rows, block.rows.map((_, r) => `${path}.rows[${r}]`), width, inset, block.gutter ?? 0, ctx).widths;
  };

  it('may be wider than without its maximum by up to a millionth of a point, with the same bytes', async () => {
    // One long paragraph in a 260 pt body: without the maximum the column shrinks to the body; with a maximum
    // within a millionth of a point above it, the wants fit and the column is the maximum.
    const long = p(Array.from({ length: 40 }, () => 'circulation').join(' '));
    const content = (col: Column): Block[] => [table({ columns: [col], inset: 0, rows: [[long]] })];
    const maxWidth = 260 + 5e-7;
    const [bounded] = widthsIn(content({ auto: true, maxWidth })[0]!, 260);
    const [plain] = widthsIn(content({ auto: true })[0]!, 260);
    expect(plain).toBe(260);
    expect(bounded).toBe(maxWidth);
    expect(bounded! - plain!).toBeLessThanOrEqual(1e-6);
    const tall = { height: 800 };
    const bytes = async (col: Column): Promise<string> => pinnedHash((await render(documentOf(content(col), tall), { fonts })).pdf);
    expect(await bytes({ auto: true, maxWidth })).toBe(await bytes({ auto: true }));
  });

  it('gives an fr column beside it more room, so that its text takes fewer lines', () => {
    const remark = p(Array.from({ length: 30 }, (_, i) => ['the', 'valve', 'was', 'replaced'][i % 4]).join(' '));
    const content = (col: Column): Block[] => [table({ columns: [col, { fr: 1 }], rows: [[p('Central Lending and Reference Library'), remark]] })];
    const tall = { height: 800 };
    const lines = (laidOut: LaidOut): number => new Set(textsOf(laidOut.pages[0]!).filter((t) => t.x > 100).map((t) => t.baseline)).size;
    const before = lines(lay(content({ auto: true }), tall));
    const after = lines(lay(content({ auto: true, maxWidth: 80 }), tall));
    expect(after).toBeLessThan(before);
  });

  it('can give the other columns of a grid in an auto column less room, as shorter text in it does', () => {
    // An outer grid shares 300 pt by natural widths, most of it to a long note; the inner grid has a fixed label
    // column, so a smaller want of its first auto column leaves its second one less of what the inner grid gets.
    const note = p('The heating was inspected and the burner cleaned; the valve needs replacing. '.repeat(2).trim());
    const inner = (col: Column, address: string): Block =>
      grid({ columns: [{ width: 40 }, col, { auto: true }], cells: [[p('Sender'), p(address), p('2026-12-11')]] });
    const outer = (col: Column, address: string): Block => grid({ columns: [{ auto: true }, { auto: true }], cells: [[inner(col, address), note]] });
    const valueWidth = (col: Column, address: string): number => {
      const [first] = widthsIn(outer(col, address), 300);
      return widthsIn(inner(col, address), first!, 'content[0].cells[0][0]')[2]!;
    };
    const plain = valueWidth({ auto: true }, LONG[0]!);
    expect(valueWidth({ auto: true, maxWidth: 60 }, LONG[0]!)).toBeLessThan(plain);
    expect(valueWidth({ auto: true }, 'Westbridge')).toBeLessThan(plain);
  });
});

describe('auto column with maxWidth, work', () => {
  /**
   * The characters handed to the shaper while a document is laid out with a fresh font book, whether it is laid out
   * or refused: the work of measuring and breaking its text, counted instead of timed.
   */
  const shaped = (content: Block[], page: Partial<PageSetup> = {}): number => {
    const proto = Object.getPrototypeOf(book.face('Inter', 400, false)._font) as { layout: (text: string, ...rest: unknown[]) => unknown };
    const layout = proto.layout;
    let chars = 0;
    const spy = vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, text: string, ...rest: unknown[]) {
      chars += text.length;
      return layout.call(this, text, ...rest);
    });
    try {
      const doc = validateDocument(documentOf(content, page));
      paginate(doc, createLayoutContext(doc, new FontBook(fonts)));
    } catch (error) {
      if (!(error instanceof RenderError)) throw error;
    } finally {
      spy.mockRestore();
    }
    return chars;
  };
  const a4 = { width: 595.28, height: 841.89 };

  it('does the work of the plain auto column where the maximum does not bite, and at most that and a fixed column\'s where it does, in a header grid', () => {
    const body = Array.from({ length: 6 }, (_, i) => p(`Paragraph ${i + 1} of the reader card, with the terms of the renewal.`));
    const header = (address: string[], col: Column): Block[] => [card(address, col), ...body];
    expect(shaped(header(SHORT, { auto: true, maxWidth: 200, align: 'right' }), a4)).toBe(shaped(header(SHORT, { auto: true, align: 'right' }), a4));
    const biting = shaped(header(LONG, { auto: true, maxWidth: 200, align: 'right' }), a4);
    const auto = shaped(header(LONG, { auto: true, align: 'right' }), a4);
    const fixed = shaped(header(LONG, { width: 200, align: 'right' }), a4);
    console.info(`header grid, characters shaped: bounded ${biting}, auto ${auto}, fixed ${fixed}`);
    expect(biting).toBeGreaterThan(0);
    expect(biting).toBeLessThanOrEqual(auto + fixed);
  });

  it('does the same in a 300-row table with remarks of 40 to 190 words', { timeout: 300_000 }, () => {
    const REMARK = ['reading', 'room', 'returned', 'after', 'renewal', 'of', 'the', 'membership', 'catalogue', 'reference'];
    const rows = Array.from({ length: 300 }, (_, i) => [
      p(String(i + 1)),
      p(Array.from({ length: 40 + (i % 7) * 25 }, (_, k) => REMARK[(k * 7 + i) % REMARK.length]).join(' ')),
      p(`${(i * 3.5).toFixed(2)}`),
    ]);
    const content = (col: Column): Block[] => [table({ columns: [{ auto: true }, col, { auto: true, align: 'right' }], rows, rules: true })];
    expect(shaped(content({ auto: true, maxWidth: 14_400 }), a4)).toBe(shaped(content({ auto: true }), a4));
    const biting = shaped(content({ auto: true, maxWidth: 250 }), a4);
    const auto = shaped(content({ auto: true }), a4);
    const fixed = shaped(content({ width: 250 }), a4);
    console.info(`300-row table, characters shaped: bounded ${biting}, auto ${auto}, fixed ${fixed}`);
    expect(biting).toBeGreaterThan(0);
    expect(biting).toBeLessThanOrEqual(auto + fixed);
  });
});

describe('render, auto column with maxWidth', () => {
  it('writes a valid PDF with a bounded column in a grid and in a table', { timeout: 120_000 }, async ({ skip }) => {
    const result = await render(
      documentOf(
        [
          card(LONG, { auto: true, maxWidth: 120, align: 'right' }),
          table({
            columns: [{ auto: true }, { auto: true, maxWidth: 90 }, { fr: 1 }],
            header: [[p('No.'), p('Remark'), p('Date')]],
            rows: [[p('1'), p('Returned to the branch after the renewal'), p('2026-12-11')]],
            rules: true,
          }),
        ],
        { width: 595.28, height: 841.89 },
      ),
      { fonts },
    );
    const text = need((await checkPdf(result.pdf)).text, skip, 'pdftotext');
    expect(text).toContain('Reader card renewal');
    expect(text).toContain('Westbridge');
  });
});
