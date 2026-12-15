// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The drop below the baseline and the stroke widths of the square of `checkbox` and `choices`: the bytes without
// the options, the placement and strokes with them, the centred mark, the column, the tags and the refusals.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { grid, mm, paragraph, render, spacer } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { flatten, readPdf } from './support/struct.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type RectItem = Extract<Item, { kind: 'rect' }>;
type LineItem = Extract<Item, { kind: 'line' }>;
type Leading = 'around' | 'between';

const { fonts } = basicFixture();
const book = new FontBook(fonts);

// Plain objects, so that the new keys are written as a user writes them in a document.
const checkboxOf = (opts: Record<string, unknown> = {}): Block => ({ type: 'checkbox', ...opts }) as Block;
const choicesOf = (opts: Record<string, unknown>): Block => ({ type: 'choices', ...opts }) as Block;
const labels = (...values: string[]) => values.map((value, i) => ({ label: [value], checked: i % 2 === 1 }));
const unchecked = (...values: string[]) => values.map((value) => ({ label: [value] }));

const MARGIN = 20;
const pageOf = (bodyWidth: number): PageSetup => ({ width: bodyWidth + 2 * MARGIN, height: 600, margins: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN } });
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
const documentOf = (content: Block[], leading: Leading = 'around', page: PageSetup = pageOf(300)): DocumentNode => ({
  meta: { title: 'Order form', author: 'Example Author', lang: 'en', creationDate: '2026-12-10' },
  page,
  style: { ...STYLE, ...(leading === 'between' ? { leading } : {}) } as DocumentNode['style'],
  content,
});
const lay = (content: Block[], leading: Leading = 'around', page?: PageSetup): Page => {
  const doc = validateDocument(documentOf(content, leading, page));
  return paginate(doc, createLayoutContext(doc, book)).pages[0]!;
};
const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
const rectsOf = (page: Page): RectItem[] => page.items.filter((i): i is RectItem => i.kind === 'rect');
const linesOf = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const find = (page: Page, value: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === value);
  if (!found) throw new Error(`no text item ${JSON.stringify(value)} on the page`);
  return found;
};

/** The height of a block: where a paragraph after it starts, against the same paragraph alone. */
const heightOf = (block: Block, leading: Leading, page?: PageSetup): number => {
  const alone = find(lay([paragraph(['After'])], leading, page), 'After').baseline;
  return find(lay([block, paragraph(['After'])], leading, page), 'After').baseline - alone;
};
/** The first baseline below the top and the height of a label laid out as the label of a square is. */
const labelMetrics = (label: string, leading: Leading, room: number): { baseline: number; height: number } => {
  const block = grid({ columns: [{ width: 1 }, { fr: 1 }], cells: [[spacer(0), paragraph([label])]] });
  const page = pageOf(room + 1);
  return { baseline: find(lay([block], leading, page), label).baseline - MARGIN, height: heightOf(block, leading, page) };
};
/** The placement the plan gives: `drop` is applied to the square, the block grows to hold it. */
const expectedBlock = (size: number, drop: number, baseline: number, labelHeight: number): { squareY: number; labelY: number; height: number } => {
  const squareY = Math.max(0, baseline + drop - size);
  const labelY = Math.max(0, size - drop - baseline);
  return { squareY, labelY, height: Math.max(squareY + size, labelY + labelHeight) };
};

// The user's first template: a 3.5 mm square, stroke 0.6 pt, 0.5 mm (1.417 pt) below the baseline, 1.5 mm to the label.
const T1 = { size: mm(3.5), drop: 1.417, thickness: 0.6, gap: mm(1.5) };
// The second: a 4 mm square, stroke 0.5 pt, on the baseline, 2 mm to the label.
const T2 = { size: mm(4), gap: mm(2) };
const LEADINGS: Leading[] = ['around', 'between'];

describe('without the new keys, and with them at their defaults, the bytes are the release', () => {
  const T2_DEFAULTS = { drop: 0, thickness: 0.5, markThickness: 0.5 };
  const shapes: [string, () => Record<string, unknown>[], Leading][] = [];
  for (const leading of LEADINGS) {
    shapes.push(
      [`a checkbox with a label, ${leading}`, () => [{ ...T2, label: ['Gift wrap'] }], leading],
      [`a checked checkbox with a label, ${leading}`, () => [{ ...T2, checked: true, label: ['Newsletter'] }], leading],
      [`a checkbox without a label, ${leading}`, () => [{ size: 9 }], leading],
      [`a checked checkbox without a label, ${leading}`, () => [{ size: 14, checked: true }], leading],
      [`a checkbox with a wrapped label, ${leading}`, () => [{ size: 9, label: ['Express delivery to a different address, signature on receipt, no leaving with neighbours'] }], leading],
    );
  }
  const items = labels('Paper', 'Email', 'Post', 'Courier', 'Pick up in store');
  const choicesShapes: [string, Record<string, unknown>, Leading][] = [];
  for (const leading of LEADINGS) {
    choicesShapes.push(
      [`choices on one line, ${leading}`, { items: labels('Yes', 'No', 'Maybe') }, leading],
      [`choices wrapped onto rows, ${leading}`, { items, size: mm(3.5), gap: mm(1.5), spacing: 12 }, leading],
      [`choices with a gap between rows, ${leading}`, { items, rowGap: 6 }, leading],
      [`the second template as choices, ${leading}`, { items: unchecked('Small', 'Medium', 'Large'), ...T2 }, leading],
    );
  }
  const narrow = pageOf(150);

  // As version 0.13.0 writes them.
  const PINNED: Record<string, string> = {
    'a checkbox with a label, around': '72c8d8f63e41c313c987ed93f634e18e59958fe950557d8927a0695889d5e5f0',
    'a checked checkbox with a label, around': '3d6ed2b71ea12adea3078dbf1d3b0e97fd9a98ef2936a5f526ae006935e75fc5',
    'a checkbox without a label, around': 'fbc99ed37030b9370cd0bed8e793ef7070d6bd04c99d458370d905adae0f8f8d',
    'a checked checkbox without a label, around': '77f0954392e31de17e90c068db3526e869cfb534905cf970c7216056db4a9464',
    'a checkbox with a wrapped label, around': '3e6f73c8b698070c142040d2ccf71f5245aac1e6e3bf9c28286432bdcd7ee82e',
    'a checkbox with a label, between': '72c8d8f63e41c313c987ed93f634e18e59958fe950557d8927a0695889d5e5f0',
    'a checked checkbox with a label, between': '3d6ed2b71ea12adea3078dbf1d3b0e97fd9a98ef2936a5f526ae006935e75fc5',
    'a checkbox without a label, between': 'fbc99ed37030b9370cd0bed8e793ef7070d6bd04c99d458370d905adae0f8f8d',
    'a checked checkbox without a label, between': '77f0954392e31de17e90c068db3526e869cfb534905cf970c7216056db4a9464',
    'a checkbox with a wrapped label, between': '5067480167e1c4999f40222fba55e7046abc88094ee2b99d49bdc17aca94635c',
    'choices on one line, around': '4f2299326fca8510969605f3cec59a2965d01e084ff6ea5b6d5897780a13953c',
    'choices wrapped onto rows, around': '6b2b343418cb1bbc0e87b370c5db6aff582284d250dc3a31f4a674fe3ba757f9',
    'choices with a gap between rows, around': '6884f561812c410d4c7c47ccd53649d50eea771ad9bb7fbc05c07212d2eb52d4',
    'the second template as choices, around': '048c141c32c8e4f4681c8f8416db916ddd0ca0d634489e025642cd4ea77768ab',
    'choices on one line, between': '4f2299326fca8510969605f3cec59a2965d01e084ff6ea5b6d5897780a13953c',
    'choices wrapped onto rows, between': 'dccc623dca39655a5cd228c082f66f5a493a6fdd82931a68a81bcdd20b0500d6',
    'choices with a gap between rows, between': 'c14e10408c16eb40a801052b2768c724438841d02948725fe8e4d2ba56deddb0',
    'the second template as choices, between': '048c141c32c8e4f4681c8f8416db916ddd0ca0d634489e025642cd4ea77768ab',
  };

  const documents = (): [string, Block[], Leading][] => [
    ...shapes.map(([name, make, leading]): [string, Block[], Leading] => [name, make().map((o) => checkboxOf(o)), leading]),
    ...choicesShapes.map(([name, opts, leading]): [string, Block[], Leading] => [name, [choicesOf(opts)], leading]),
  ];
  const withKeys = (block: Block, keys: Record<string, unknown>): Block => ({ ...block, ...keys }) as Block;

  it.each(documents())('stays as it was: %s', { timeout: 30_000 }, async (name, content, leading) => {
    const { pdf } = await render(documentOf(content, leading, name.startsWith('choices') ? narrow : pageOf(300)), { fonts });
    expect(pinnedHash(pdf)).toBe(PINNED[name]);
  });

  it.each(documents())('is the same with the defaults given: %s', { timeout: 30_000 }, async (name, content, leading) => {
    const page = name.startsWith('choices') ? narrow : pageOf(300);
    const plain = pinnedHash((await render(documentOf(content, leading, page), { fonts })).pdf);
    expect(plain).toBe(PINNED[name]);
    for (const keys of [{ drop: 0, thickness: 0.5 }, T2_DEFAULTS, { drop: 0 }, { thickness: 0.5 }, { markThickness: 0.5 }]) {
      const doc = documentOf(content.map((block) => withKeys(block, keys)), leading, page);
      expect(pinnedHash((await render(doc, { fonts })).pdf), JSON.stringify(keys)).toBe(plain);
    }
  });
});

describe('the first template: a drop of 1.417 pt, a stroke of 0.6 pt', () => {
  const squareSide = mm(3.5);

  /** Every square with the label that belongs to it. */
  const checkLine = (page: Page, squares: RectItem[], values: string[], left: number): void => {
    expect(squares).toHaveLength(values.length);
    squares.forEach((square, i) => {
      const label = find(page, values[i]!);
      expect(square.width).toBeCloseTo(9.9213, 3);
      expect(square.height).toBeCloseTo(9.9213, 3);
      expect(square.stroke?.width).toBe(0.6);
      expect(square.y + square.height - label.baseline).toBeCloseTo(1.417, 2);
      expect(label.x).toBeCloseTo(square.x + squareSide + T1.gap, 6);
    });
    expect(squares[0]!.x).toBeCloseTo(left, 6);
  };

  describe.each(LEADINGS)('with leading %s', (leading) => {
    it('puts a checkbox label 1.417 pt above the bottom of the square and grows the block by the formula', () => {
      const block = checkboxOf({ ...T1, label: ['Newsletter'] });
      const page = lay([block], leading);
      checkLine(page, rectsOf(page), ['Newsletter'], MARGIN);
      const { baseline, height } = labelMetrics('Newsletter', leading, 300 - T1.size - T1.gap);
      const want = expectedBlock(T1.size, T1.drop, baseline, height);
      expect(rectsOf(page)[0]!.y - MARGIN).toBeCloseTo(want.squareY, 6);
      expect(heightOf(block, leading)).toBeCloseTo(want.height, 6);
    });

    it('does the same for a checkbox with a label of several lines, on the first line', () => {
      const long = 'Express delivery to a different address with a signature on receipt and no leaving with neighbours';
      const page = lay([checkboxOf({ ...T1, label: [long] })], leading, pageOf(160));
      const [square] = rectsOf(page);
      const firstBaseline = Math.min(...textsOf(page).map((t) => t.baseline));
      expect(new Set(textsOf(page).map((t) => t.baseline)).size).toBeGreaterThan(1);
      expect(square!.y + square!.height - firstBaseline).toBeCloseTo(1.417, 2);
      expect(textsOf(page)[0]!.x).toBeCloseTo(square!.x + T1.size + T1.gap, 6);
      expect(square!.stroke?.width).toBe(0.6);
    });

    it('does it for every item of a line of choices, all labels on one baseline and all squares on one y', () => {
      const values = ['Paper', 'Email', 'Post'];
      const block = choicesOf({ ...T1, items: unchecked(...values), spacing: 10 });
      const page = lay([block], leading);
      const squares = rectsOf(page);
      checkLine(page, squares, values, MARGIN);
      expect(new Set(values.map((v) => find(page, v).baseline)).size).toBe(1);
      expect(new Set(squares.map((s) => s.y)).size).toBe(1);
      const { baseline, height } = labelMetrics('Paper', leading, 300 - T1.size - T1.gap);
      expect(heightOf(block, leading)).toBeCloseTo(expectedBlock(T1.size, T1.drop, baseline, height).height, 6);
    });

    it.each([0, 6])('does it in wrapped rows of choices, rowGap %s', (rowGap) => {
      const values = ['Paper', 'Email', 'Post', 'Courier', 'Pick up', 'Fax'];
      const block = choicesOf({ ...T1, items: unchecked(...values), spacing: 10, rowGap });
      const narrow = pageOf(110);
      const page = lay([block], leading, narrow);
      const squares = rectsOf(page);
      checkLine(page, squares, values, MARGIN);
      const rows = [...new Set(squares.map((s) => s.y))].sort((a, b) => a - b);
      expect(rows.length).toBeGreaterThan(1);
      for (const y of rows) {
        const onRow = squares.filter((s) => s.y === y);
        const baselines = values.filter((_, i) => squares[i]!.y === y).map((v) => find(page, v).baseline);
        expect(new Set(baselines).size).toBe(1);
        expect(onRow.length).toBeGreaterThan(0);
      }
      const { baseline, height } = labelMetrics('Paper', leading, 110 - T1.size - T1.gap);
      const row = expectedBlock(T1.size, T1.drop, baseline, height).height;
      expect(heightOf(block, leading, narrow)).toBeCloseTo(rows.length * row + (rows.length - 1) * rowGap, 6);
      expect(rows[1]! - rows[0]!).toBeCloseTo(row + rowGap, 6);
    });

    it('keeps the higher of the square and the first line at the block top', () => {
      for (const drop of [0, 1.417, 3, 8, T1.size]) {
        const page = lay([checkboxOf({ ...T1, drop, label: ['Newsletter'] })], leading);
        const [square] = rectsOf(page);
        const label = find(page, 'Newsletter');
        const { baseline } = labelMetrics('Newsletter', leading, 300 - T1.size - T1.gap);
        const labelTop = label.baseline - baseline;
        expect(Math.min(square!.y, labelTop)).toBeCloseTo(MARGIN, 6);
      }
    });

    it('follows the formula for generated sizes, drops, strokes and label sizes', () => {
      for (let i = 0; i < 60; i += 1) {
        const size = 6 + ((i * 7) % 29);
        const drop = (((i * 13) % 17) / 16) * size;
        const thickness = 0.1 + ((i * 3) % 10) * 0.9;
        const labelSize = 6 + ((i * 5) % 19);
        const run = { type: 'text', text: 'Option', size: labelSize };
        const block = checkboxOf({ size, drop, thickness, label: [run] });
        const page = lay([block], leading);
        const [square] = rectsOf(page);
        const label = find(page, 'Option');
        expect(square!.stroke?.width).toBeCloseTo(thickness, 9);
        expect(square!.y + size - label.baseline).toBeCloseTo(drop, 6);
        const alone = lay([{ type: 'paragraph', content: [run] } as Block], leading);
        const base = find(alone, 'Option').baseline - MARGIN;
        const height = heightOf({ type: 'paragraph', content: [run] } as Block, leading);
        const want = expectedBlock(size, drop, base, height);
        expect(square!.y - MARGIN).toBeCloseTo(want.squareY, 6);
        expect(heightOf(block, leading)).toBeCloseTo(want.height, 6);
      }
    });
  });

  it.each(LEADINGS)('measures the block as the formula does at today\'s numbers (no drop), leading %s', (leading) => {
    const block = checkboxOf({ size: T1.size, gap: T1.gap, label: ['Newsletter'] });
    const page = lay([block], leading);
    const { baseline, height } = labelMetrics('Newsletter', leading, 300 - T1.size - T1.gap);
    const want = expectedBlock(T1.size, 0, baseline, height);
    expect(rectsOf(page)[0]!.y - MARGIN).toBeCloseTo(want.squareY, 6);
    expect(heightOf(block, leading)).toBeCloseTo(want.height, 6);
    expect(rectsOf(page)[0]!.y + T1.size - find(page, 'Newsletter').baseline).toBeCloseTo(0, 6);
  });

  it('the second template, with the keys left out, is a 4 mm square with a stroke of 0.5 on the baseline', () => {
    for (const leading of LEADINGS) {
      const page = lay([checkboxOf({ ...T2, label: ['Gift wrap'] })], leading);
      const [square] = rectsOf(page);
      expect(square!.width).toBeCloseTo(mm(4), 9);
      expect(square!.stroke?.width).toBe(0.5);
      expect(square!.y + square!.height - find(page, 'Gift wrap').baseline).toBeCloseTo(0, 9);
      expect(find(page, 'Gift wrap').x).toBeCloseTo(MARGIN + mm(4) + mm(2), 9);
    }
  });
});

describe('the mark stays centred in the square', () => {
  const cases: [string, Record<string, unknown>, number, number][] = [
    ['a mark thicker than the square line', { thickness: 0.6, markThickness: 1.2 }, 0.6, 1.2],
    ['a mark thinner than the square line', { thickness: 2, markThickness: 0.3 }, 2, 0.3],
    ['no markThickness: the mark follows thickness', { thickness: 0.6 }, 0.6, 0.6],
    ['nothing set: today', {}, 0.5, 0.5],
    ['the largest strokes', { thickness: 10, markThickness: 10 }, 10, 10],
  ];
  const blocks = (extra: Record<string, unknown>): [string, Block][] => [
    ['checkbox', checkboxOf({ size: T1.size, gap: T1.gap, ...extra, checked: true, label: ['Newsletter'] })],
    ['choices', choicesOf({ size: T1.size, gap: T1.gap, ...extra, items: [{ label: ['Paper'], checked: true }, { label: ['Email'] }, { label: ['Post'], checked: true }], spacing: 10 })],
  ];

  describe.each(cases)('%s', (_name, extra, squareStroke, markStroke) => {
    it.each(LEADINGS.flatMap((leading) => blocks(extra).map(([kind, block]): [string, Leading, Block] => [kind, leading, block])))('%s, %s', (_kind, leading, block) => {
      const page = lay([block], leading);
      const squares = rectsOf(page);
      const crosses = linesOf(page);
      const checked = squares.filter((_, i) => (block.type === 'checkbox' ? true : i !== 1));
      expect(crosses).toHaveLength(2 * checked.length);
      for (const square of squares) expect(square.stroke?.width).toBe(squareStroke);
      checked.forEach((square, i) => {
        const pair = crosses.filter((l) => Math.min(l.x1, l.x2) >= square.x && Math.max(l.x1, l.x2) <= square.x + square.width);
        expect(pair).toHaveLength(2);
        expect(crosses.slice(2 * i, 2 * i + 2)).toEqual(pair);
        const side = square.width;
        for (const l of pair) {
          expect(l.thickness).toBe(markStroke);
          expect((l.x1 + l.x2) / 2).toBeCloseTo(square.x + side / 2, 6);
          expect((l.y1 + l.y2) / 2).toBeCloseTo(square.y + side / 2, 6);
          expect(Math.min(l.x1, l.x2)).toBeCloseTo(square.x + 0.2 * side, 6);
          expect(Math.max(l.x1, l.x2)).toBeCloseTo(square.x + 0.8 * side, 6);
          expect(Math.min(l.y1, l.y2)).toBeCloseTo(square.y + 0.2 * side, 6);
          expect(Math.max(l.y1, l.y2)).toBeCloseTo(square.y + 0.8 * side, 6);
        }
      });
    });
  });
});

describe('no square outside its column', () => {
  const drops = [0, 1.417, 4, T1.size];
  const bounds = (page: Page, left: number, right: number, top: number, bottom: number, thickness: number): void => {
    for (const square of rectsOf(page)) {
      // The path is inside; the stroke is centred on it and reaches half its width past, as it does today.
      expect(square.x).toBeGreaterThanOrEqual(left - 1e-6);
      expect(square.x + square.width).toBeLessThanOrEqual(right + 1e-6);
      expect(square.y).toBeGreaterThanOrEqual(top - 1e-6);
      expect(square.y + square.height).toBeLessThanOrEqual(bottom + 1e-6);
      expect(square.stroke!.width / 2).toBeLessThanOrEqual(thickness / 2 + 1e-9);
    }
  };

  describe.each(LEADINGS)('with leading %s', (leading) => {
    it.each(drops)('keeps a checkbox in its block, drop %s', (drop) => {
      const block = checkboxOf({ ...T1, drop, thickness: 1, label: ['Newsletter'] });
      const page = lay([block], leading);
      bounds(page, MARGIN, MARGIN + 300, MARGIN, MARGIN + heightOf(block, leading), 1);
    });

    it.each(drops)('keeps the rows of choices apart and in the column, drop %s', (drop) => {
      const values = ['Paper', 'Email', 'Post', 'Courier', 'Pick up', 'Fax'];
      const block = choicesOf({ ...T1, drop, thickness: 1, items: unchecked(...values), spacing: 10 });
      const narrow = pageOf(110);
      const page = lay([block, paragraph(['Next block'])], leading, narrow);
      bounds(page, MARGIN, MARGIN + 110, MARGIN, find(page, 'Next block').baseline, 1);
      const squares = rectsOf(page).sort((a, b) => a.y - b.y);
      for (let i = 1; i < squares.length; i += 1) {
        if (squares[i]!.y !== squares[i - 1]!.y) expect(squares[i]!.y).toBeGreaterThanOrEqual(squares[i - 1]!.y + squares[i - 1]!.height - 1e-6);
      }
      const next = find(page, 'Next block');
      expect(Math.max(...squares.map((s) => s.y + s.height))).toBeLessThanOrEqual(next.baseline + 1e-6);
    });

    it('keeps a square in the cell of a grid', () => {
      const block = grid({ columns: [{ width: 60 }, { fr: 1 }], cells: [[checkboxOf({ ...T1, drop: 4, label: ['Yes'] }), paragraph(['Rest'])]], gutter: 5 });
      const page = lay([block], leading);
      bounds(page, MARGIN, MARGIN + 60, MARGIN, MARGIN + heightOf(block, leading), 0.6);
    });
  });
});

describe('the tags do not change', () => {
  const tagsOf = async (content: Block[], leading: Leading): Promise<unknown> => {
    const { pdf } = await render(documentOf(content, leading), { fonts });
    const read = await readPdf(pdf);
    return {
      tree: flatten(read.root!).map((node) => [node.type, node.children.length]),
      sequences: read.sequences.map((page) => page.map((s) => [s.tag, s.artifactType ?? null, s.operators.length > 0])),
      unmarked: read.unmarked,
    };
  };
  const forms = (extra: Record<string, unknown>): Block[] => [
    paragraph(['Order']),
    checkboxOf({ ...extra, label: ['Gift wrap'], checked: true }),
    choicesOf({ ...extra, items: labels('Paper', 'Email', 'Post'), spacing: 10 }),
    paragraph(['Thanks']),
  ];

  it.each(LEADINGS)('is the same tag tree and artifact marks with the options, leading %s', { timeout: 30_000 }, async (leading) => {
    const options = { ...T1, markThickness: 1.2 };
    expect(await tagsOf(forms(options), leading)).toEqual(await tagsOf(forms({}), leading));
  });
});

describe('validating drop, thickness and markThickness', () => {
  const doc = (block: unknown): unknown => ({ ...documentOf([]), content: [block] });
  const pathOf = (block: unknown): string | undefined => {
    try {
      validateDocument(doc(block));
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
      // The key is known: a refusal of its value, not of its name.
      if (/^content\[0\]\.(drop|thickness|markThickness)$/.test((error as RenderError).details.path as string)) expect((error as RenderError).message).not.toContain('unknown key');
      return (error as RenderError).details.path as string;
    }
    return undefined;
  };
  const blocks: [string, (extra: Record<string, unknown>) => unknown][] = [
    ['checkbox', (extra) => ({ type: 'checkbox', label: ['Yes'], ...extra })],
    ['choices', (extra) => ({ type: 'choices', items: [{ label: ['Yes'] }], ...extra })],
  ];

  describe.each(blocks)('on a %s', (_name, make) => {
    it('accepts the options at their edges', () => {
      expect(pathOf(make({ size: 10, drop: 0 }))).toBeUndefined();
      expect(pathOf(make({ size: 10, drop: 10 }))).toBeUndefined();
      expect(pathOf(make({ drop: mm(4) }))).toBeUndefined();
      expect(pathOf(make({ thickness: 10 }))).toBeUndefined();
      expect(pathOf(make({ thickness: 0.01 }))).toBeUndefined();
      expect(pathOf(make({ markThickness: 10 }))).toBeUndefined();
      expect(pathOf(make({ size: 10, drop: 1.417, thickness: 0.6, markThickness: 1.2 }))).toBeUndefined();
    });

    it('refuses a drop below 0 or above the size, with the path of the key', () => {
      expect(pathOf(make({ drop: -0.001 }))).toBe('content[0].drop');
      expect(pathOf(make({ size: 10, drop: 10.001 }))).toBe('content[0].drop');
      expect(pathOf(make({ drop: mm(4) + 0.001 }))).toBe('content[0].drop');
      expect(pathOf(make({ size: 0, drop: 0.001 }))).toBe('content[0].drop');
    });

    it.each(['thickness', 'markThickness'])('refuses %s of 0, below 0 and above 10', (key) => {
      for (const value of [0, -1, -0.001, 10.0001, 11, 14_400]) expect(pathOf(make({ [key]: value })), String(value)).toBe(`content[0].${key}`);
    });

    it.each(['drop', 'thickness', 'markThickness'])('refuses %s that is not a finite number', (key) => {
      for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', null, true, [1], { value: 1 }]) {
        expect(pathOf(make({ [key]: value })), String(value)).toBe(`content[0].${key}`);
      }
    });

    it('still refuses an unknown key', () => {
      expect(pathOf(make({ stroke: 1 }))).toBe('content[0].stroke');
    });
  });
});
