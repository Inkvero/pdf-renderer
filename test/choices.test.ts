// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Squares with labels that flow in a line and wrap like words, and the gap of a single checkbox.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { box, checkbox, choices, grid, mm, pageNumber, paragraph, placed, render, table, text } from '../src/index.ts';
import { createLayoutContext, layoutBlock } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { flatten, readPdf, structureText } from './support/struct.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type RectItem = Extract<Item, { kind: 'rect' }>;
type LineItem = Extract<Item, { kind: 'line' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);
const regular = book.face('Inter', 400, false);

/** Size 10 with line height 14 and no space after blocks. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
const pageOf = (bodyWidth: number, extra: Partial<PageSetup> = {}): PageSetup => ({
  width: bodyWidth + 40,
  height: 400,
  margins: { top: 20, right: 20, bottom: 20, left: 20 },
  ...extra,
});

const documentOf = (content: Block[], page: PageSetup = pageOf(260)): DocumentNode => ({
  meta: { title: 'Auswahl', author: 'Example Author', lang: 'de', creationDate: '2026-12-10' },
  page,
  style: STYLE as DocumentNode['style'],
  content,
});

const lay = (content: Block[], page?: PageSetup, limits?: { maxItems?: number }): LaidOut => {
  const doc = validateDocument(documentOf(content, page));
  return paginate(doc, createLayoutContext(doc, book, limits ? { limits } : {}));
};

const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
const rectsOf = (page: Page): RectItem[] => page.items.filter((i): i is RectItem => i.kind === 'rect');
const linesOf = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const find = (page: Page, value: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === value);
  if (!found) throw new Error(`no text item ${JSON.stringify(value)} on the page`);
  return found;
};
const measure = (value: string, size = 10): number => book.measure(regular, value, size);
const labels = (...values: string[]) => values.map((value) => ({ label: [value] }));

const layoutError = (fn: () => unknown): RenderError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

describe('choices on a line', () => {
  // Size 10: gap 5 and spacing 10 by default.
  const item = (value: string): number => 10 + 5 + measure(value);

  it('puts two items on a line and starts a new line for a third that does not fit', () => {
    const width = item('Ja') + 10 + item('Nein') + 5;
    const [page] = lay([choices({ size: 10, items: labels('Ja', 'Nein', 'Vielleicht') })], pageOf(width)).pages;
    const squares = rectsOf(page!);
    expect(squares.map((s) => s.x)).toEqual([20, 20 + item('Ja') + 10, 20]);
    expect(squares[1]!.y).toBe(squares[0]!.y);
    // A line of the labels is 14 pt high: the next line is that much lower.
    expect(squares[2]!.y).toBeCloseTo(squares[0]!.y + 14, 9);
    expect(find(page!, 'Ja').x).toBe(20 + 15);
    expect(find(page!, 'Nein').x).toBeCloseTo(20 + item('Ja') + 10 + 15, 9);
    expect(find(page!, 'Vielleicht').x).toBe(20 + 15);
  });

  it('keeps an item that fits exactly on the line', () => {
    const width = item('Ja') + 10 + item('Nein');
    const [page] = lay([choices({ size: 10, items: labels('Ja', 'Nein') })], pageOf(width)).pages;
    expect(new Set(rectsOf(page!).map((s) => s.y)).size).toBe(1);
  });

  it('gives an item wider than the line a line of its own, its label wrapped right of the square', () => {
    const long = Array.from({ length: 12 }, (_, i) => `Wort${i + 1}`).join(' ');
    const [page] = lay([choices({ size: 10, items: labels('Ja', long, 'Nein') })], pageOf(160)).pages;
    const squares = rectsOf(page!);
    expect(squares.map((s) => s.x)).toEqual([20, 20, 20]);
    const [ja, wide, nein] = squares;
    expect(wide!.y).toBeGreaterThan(ja!.y);
    expect(nein!.y).toBeGreaterThan(wide!.y + 14);
    const wrapped = textsOf(page!).filter((t) => t.text.startsWith('Wort'));
    const baselines = new Set(wrapped.map((t) => t.baseline));
    expect(baselines.size).toBeGreaterThan(2);
    for (const t of wrapped) {
      expect(t.x).toBeGreaterThanOrEqual(35 - 1e-9);
      expect(t.x + measure(t.text)).toBeLessThanOrEqual(180 + 1e-6);
    }
    // The first line of the wrapped label is on the bottom edge of its square, and the next item is below its last line.
    expect(Math.min(...baselines)).toBeCloseTo(wide!.y + 10, 9);
    expect(find(page!, 'Nein').baseline).toBeCloseTo(Math.max(...baselines) + 14, 9);
  });

  it('is LAYOUT_IMPOSSIBLE when a label that must wrap has no room next to its square', () => {
    const error = layoutError(() => lay([choices({ size: 10, gap: 6, items: labels('Text') })], pageOf(16)));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[0]');
  });

  it('moves things by exactly spacing, rowGap, gap and size', () => {
    const at = (opts: { size?: number; gap?: number; spacing?: number; rowGap?: number }) => {
      const width = item('Ja') + 10 + item('Nein') + 30;
      const page = lay([choices({ size: 10, ...opts, items: labels('Ja', 'Nein', 'Weiter') })], pageOf(width)).pages[0]!;
      return { squares: rectsOf(page), ja: find(page, 'Ja'), nein: find(page, 'Nein'), weiter: find(page, 'Weiter') };
    };
    const base = at({});
    const spaced = at({ spacing: 17 });
    expect(spaced.squares[1]!.x - base.squares[1]!.x).toBeCloseTo(7, 9);
    expect(spaced.nein.x - base.nein.x).toBeCloseTo(7, 9);
    const rowed = at({ rowGap: 6.5 });
    expect(rowed.squares[2]!.y - base.squares[2]!.y).toBeCloseTo(6.5, 9);
    expect(rowed.squares[0]!.y).toBe(base.squares[0]!.y);
    const gapped = at({ gap: 9 });
    expect(gapped.ja.x - base.ja.x).toBeCloseTo(4, 9);
    expect(gapped.squares[1]!.x - base.squares[1]!.x).toBeCloseTo(4, 9);
    expect(gapped.nein.x - base.nein.x).toBeCloseTo(8, 9);
    const sized = at({ size: 8, gap: 5, spacing: 10 });
    expect(sized.squares.map((s) => s.width)).toEqual([8, 8, 8]);
    expect(sized.ja.x - base.ja.x).toBeCloseTo(-2, 9);
    expect(sized.squares[1]!.x - base.squares[1]!.x).toBeCloseTo(-2, 9);
  });

  it('defaults to a square of 4 mm, a gap of half of it, spacing of the size and no gap between lines', () => {
    const content = (opts: object): Block[] => [choices({ ...opts, items: labels('Eins', 'Zwei', 'Drei', 'Vier', 'Fünf', 'Sechs') })];
    const defaults = lay(content({}), pageOf(150));
    const explicit = lay(content({ size: mm(4), gap: mm(2), spacing: mm(4), rowGap: 0 }), pageOf(150));
    expect(defaults.pages).toEqual(explicit.pages);
    expect(new Set(rectsOf(defaults.pages[0]!).map((s) => s.y)).size).toBeGreaterThan(1);
    expect(rectsOf(defaults.pages[0]!)[0]!.width).toBe(mm(4));
  });

  it('draws two diagonals inside each checked square only', () => {
    const [page] = lay([choices({ size: 10, items: [{ label: ['Ja'], checked: true }, { label: ['Nein'] }, { label: ['Egal'], checked: true }] })]).pages;
    const squares = rectsOf(page!);
    const marks = linesOf(page!);
    expect(marks).toHaveLength(4);
    const inside = (mark: LineItem, square: RectItem): boolean =>
      [mark.x1, mark.x2].every((x) => x > square.x && x < square.x + 10) && [mark.y1, mark.y2].every((y) => y > square.y && y < square.y + 10);
    expect(marks.slice(0, 2).every((mark) => inside(mark, squares[0]!))).toBe(true);
    expect(marks.slice(2).every((mark) => inside(mark, squares[2]!))).toBe(true);
    for (const item of [...squares, ...marks]) expect(item).toMatchObject({ artifact: 'layout' });
  });

  it('puts the first baselines of a line on one line when the label sizes differ', () => {
    const items = [{ label: [text('Klein', { size: 7 })] }, { label: [text('Gross', { size: 20 })] }, { label: ['Mittel'] }];
    const [page] = lay([choices({ size: 8, items })]).pages;
    const baselines = ['Klein', 'Gross', 'Mittel'].map((value) => find(page!, value).baseline);
    expect(new Set(baselines).size).toBe(1);
    // Every square sits on that baseline.
    for (const square of rectsOf(page!)) expect(square.y + square.height).toBeCloseTo(baselines[0]!, 9);
  });

  it('makes a line as tall as what it holds, with the baselines aligned', () => {
    const items = [{ label: [text('Gross', { size: 20 })] }, { label: ['Klein'] }, { label: ['Unten'] }];
    const width = 8 + 4 + measure('Gross', 20) + 8 + 8 + 4 + measure('Klein') + 5;
    const [page] = lay([choices({ size: 8, items })], pageOf(width)).pages;
    const gross = find(page!, 'Gross');
    const klein = find(page!, 'Klein');
    const unten = find(page!, 'Unten');
    // Both labels are in 14 pt lines. Moved down to the baseline of the 20 pt label, the line of the 10 pt
    // label reaches lowest: the next line starts there, so its baseline is one line of 14 pt lower.
    expect(klein.baseline).toBe(gross.baseline);
    expect(unten.baseline).toBeCloseTo(gross.baseline + 14, 9);
  });

  it('lays an empty label out as its square alone, without a tag', () => {
    const laidOut = lay([choices({ size: 10, items: [{ label: [''] }, { label: ['Ja'] }] })]);
    const page = laidOut.pages[0]!;
    expect(rectsOf(page).map((s) => s.x)).toEqual([20, 40]);
    expect(find(page, 'Ja').x).toBe(55);
    expect(laidOut.tags.filter((tag) => tag.type === 'P')).toHaveLength(1);
  });

  it('draws a page number in a label', () => {
    const [page] = lay([choices({ size: 10, items: [{ label: ['Seite ', pageNumber()] }, { label: ['Ende'] }] })]).pages;
    expect(textsOf(page!).map((t) => t.text)).toEqual(['Seite ', '1', 'Ende']);
  });
});

describe('choices in other blocks', () => {
  const items = labels('Ja', 'Nein', 'Vielleicht');
  // Size 10: three squares with their gaps, two spacings and the labels.
  const oneLine = 3 * (10 + 5) + 2 * 10 + measure('Ja') + measure('Nein') + measure('Vielleicht');

  it('takes all items on one line in an auto column', () => {
    const [page] = lay([grid({ columns: [{ auto: true }, { fr: 1 }], cells: [[choices({ size: 10, items }), paragraph(['Rest'])]] })]).pages;
    expect(new Set(rectsOf(page!).map((s) => s.y)).size).toBe(1);
    expect(find(page!, 'Rest').x).toBeCloseTo(20 + oneLine, 9);
    const [inTable] = lay([table({ columns: [{ auto: true }, { auto: true }], rows: [[choices({ size: 10, items }), paragraph(['Rest'])]], inset: 3 })]).pages;
    expect(new Set(rectsOf(inTable!).map((s) => s.y)).size).toBe(1);
    expect(find(inTable!, 'Rest').x).toBeCloseTo(20 + oneLine + 6 + 3, 9);
  });

  it('is tagged under the cell of a table, and laid out in a box and a placed block', () => {
    const laidOut = lay([
      table({ columns: [{ fr: 1 }], rows: [[choices({ size: 10, items })]] }),
      box([choices({ size: 10, items })], { inset: 5, stroke: { width: 0.5, color: '#000000' } }),
      placed({ x: 100, y: 300, width: 150, height: 40, content: [choices({ size: 10, items: labels('Oben') })] }),
    ]);
    const types = laidOut.tags.map((tag) => tag.type);
    expect(types.slice(0, 5)).toEqual(['Document', 'Table', 'TR', 'TD', 'P']);
    const td = laidOut.tags.findIndex((tag) => tag.type === 'TD');
    expect(laidOut.tags.filter((tag) => tag.parent === td).map((tag) => tag.type)).toEqual(['P', 'P', 'P']);
    const page = laidOut.pages[0]!;
    expect(find(page, 'Oben').x).toBe(100 + 15);
    expect(textsOf(page).filter((t) => t.text === 'Ja')).toHaveLength(2);
    expect(textsOf(page).filter((t) => t.text === 'Ja')[1]!.x).toBe(20 + 5 + 15);
  });

  it('is a pagination artifact in a header', () => {
    const page = pageOf(260, { margins: { top: 60, right: 20, bottom: 20, left: 20 }, header: { offset: 5, content: [choices({ size: 8, items: [{ label: ['Kopf'], checked: true }, { label: ['Zeile'] }] })] } });
    const laidOut = lay([paragraph(['Text'])], page);
    const items = laidOut.pages[0]!.items.filter((item) => !(item.kind === 'text' && item.text === 'Text'));
    expect(items).toHaveLength(6);
    for (const item of items) expect(item).toMatchObject({ artifact: 'pagination' });
    expect(laidOut.tags.map((tag) => tag.type)).toEqual(['Document', 'P']);
  });
});

describe('choices, one piece for pagination', () => {
  it('moves whole to the next page when it does not fit', () => {
    const filler = Array.from({ length: 24 }, (_, i) => paragraph([`Zeile ${i + 1}`]));
    const laidOut = lay([...filler, choices({ size: 10, items: labels('Eins', 'Zwei', 'Drei', 'Vier', 'Fünf', 'Sechs', 'Sieben', 'Acht') })], pageOf(100));
    expect(laidOut.pages).toHaveLength(2);
    expect(textsOf(laidOut.pages[1]!).map((t) => t.text)).toEqual(['Eins', 'Zwei', 'Drei', 'Vier', 'Fünf', 'Sechs', 'Sieben', 'Acht']);
  });

  it('is LAYOUT_IMPOSSIBLE when taller than the page body', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ label: [`Auswahl ${i + 1}`] }));
    const error = layoutError(() => lay([paragraph(['Vorher']), choices({ items: many })], pageOf(60)));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[1]');
  });

  it('charges its labels, squares and marks to maxItems', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ label: [`A${i}`], checked: i % 2 === 0 }));
    // Per item a square, a text and a P; two marks for each checked one: 400 with the document element.
    const ok = lay([choices({ items: many })], pageOf(500), { maxItems: 401 });
    expect(ok.pages).toHaveLength(1);
    const error = layoutError(() => lay([choices({ items: many })], pageOf(500), { maxItems: 399 }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxItems', value: 399 });
  });
});

describe('choices in an auto column, rounding', () => {
  // Blocks whose auto column is exactly their natural width after insets of odd lengths: the last item of
  // the line must still fit it, however the subtractions round.
  const cases: unknown[] = [
    { type: 'table', columns: [{ auto: true, align: 'center' }], rows: [[{ type: 'group', content: [{ type: 'box', content: [{ type: 'group', content: [{ type: 'choices', items: [{ label: ['Nein'] }], gap: 5.501749441027641, spacing: 2.029755383683369 }] }], inset: 6.029037472233176 }] }]], inset: 1.5357707504648714, rules: false },
    { type: 'grid', columns: [{ auto: true }, { auto: true }], cells: [[{ type: 'checkbox', label: ['Feld'] }, { type: 'box', content: [{ type: 'box', content: [{ type: 'box', content: [{ type: 'choices', items: [{ label: ['fi'] }], size: 3.148081580642611, spacing: 6.572063862183132 }], inset: 6.343573141819797, stroke: { width: 0.7, color: '#000000' } }], inset: 1.1001067748758941 }], inset: 0.13205750207416714 }]], gutter: 2.268698360770941 },
    { type: 'grid', columns: [{ auto: true }, { auto: true }], cells: [[{ type: 'checkbox', label: ['Feld'] }, { type: 'box', content: [{ type: 'group', keepTogether: true, content: [{ type: 'box', content: [{ type: 'choices', items: [{ label: [{ text: 'ff Ab­rech­nung', size: 5 }], checked: true }], size: 13.554143560118973, gap: 5.902656444814056 }], inset: 5.230769483093172, stroke: { width: 0.7, color: '#000000' } }] }], inset: 0.6325897047296166 }]], gutter: 1.6143163782544434 },
    { type: 'grid', columns: [{ auto: true }, { auto: true }], cells: [[{ type: 'checkbox', label: ['Feld'] }, { type: 'group', keepTogether: true, content: [{ type: 'box', content: [{ type: 'box', content: [{ type: 'choices', items: [{ label: ['S. ', { pageNumber: true }], checked: true }], size: 7.5603220271877944, gap: 5.996388537832536 }], inset: 4.927498074620962 }], inset: 0.5251616534311324 }] }]], gutter: 2.8171047158539295 },
    { type: 'grid', columns: [{ auto: true }, { fr: 1 }], cells: [[{ type: 'group', keepTogether: true, content: [{ type: 'group', keepTogether: true, content: [{ type: 'box', content: [{ type: 'choices', items: [{ label: [{ text: 'äöüß A ll', size: 13 }] }], size: 4.796326680807397, gap: 5.0884973626118155, spacing: 9.432188915414736 }], inset: 4.875250138877891 }] }] }, { type: 'paragraph', content: ['x'] }]], gutter: 1.9774374591652304 },
    { type: 'grid', columns: [{ auto: true }], cells: [[{ type: 'box', inset: 6.029037472233176, content: [{ type: 'choices', items: labels('Ja', 'Nein', 'Vielleicht', 'Sonstiges'), gap: 5.501749441027641, spacing: 2.029755383683369 }] }]] },
  ];

  it.each(cases.map((block, i) => [i, block]))('keeps every label on one line, case %i', (_, block) => {
    const laidOut = lay([block as Block], pageOf(1_900, { height: 600 }));
    // Only the labels of the choices: a checkbox before them and a paragraph after them have tags of their own.
    const json = JSON.stringify(block);
    const tags = laidOut.tags.filter((tag) => tag.type === 'P').map((tag) => tag.id);
    const own = new Set(tags.slice(json.includes('"checkbox"') ? 1 : 0, json.includes('"paragraph"') ? -1 : undefined));
    const lines = new Map<number, Set<number>>();
    for (const t of textsOf(laidOut.pages[0]!)) {
      if (!('tag' in t) || !own.has(t.tag)) continue;
      lines.set(t.tag, (lines.get(t.tag) ?? new Set()).add(t.baseline));
    }
    expect(own.size).toBeGreaterThan(0);
    expect(lines.size).toBe(own.size);
    // Every label on one line, and all of them on the same one.
    expect(new Set([...lines.values()].flatMap((baselines) => [...baselines])).size).toBe(1);
  });
});

describe('where a label is laid out', () => {
  const long = Array.from({ length: 12 }, (_, i) => `Wort${i + 1}`).join(' ');
  const xs = (page: Page): number[] => ['Ja', 'Nein'].map((value) => find(page, value).x);

  it('puts a label that fits right after its square and gap, whatever the alignment', () => {
    const block = choices({ size: 10, items: labels('Ja', 'Nein', long) });
    const left = xs(lay([block], pageOf(160)).pages[0]!);
    for (const align of ['right', 'center'] as const) {
      const styled = validateDocument({ ...documentOf([block], pageOf(160)), style: { ...STYLE, align } as DocumentNode['style'] });
      expect(xs(paginate(styled, createLayoutContext(styled, book)).pages[0]!)).toEqual(left);
      const column = lay([grid({ columns: [{ fr: 1, align }], cells: [[block]] })], pageOf(160));
      expect(xs(column.pages[0]!)).toEqual(left);
    }
  });

  it('aligns a wrapped label in the width right of its square', () => {
    const block = choices({ size: 10, items: labels('Ja', long) });
    const rightEdges = (align: 'left' | 'right' | 'center'): number[] => {
      const page = lay([grid({ columns: [{ fr: 1, align }], cells: [[block]] })], pageOf(160)).pages[0]!;
      return textsOf(page).filter((t) => t.text.startsWith('Wort')).map((t) => t.x + measure(t.text));
    };
    for (const right of rightEdges('right')) expect(right).toBeCloseTo(180, 6);
    const centred = rightEdges('center');
    const lefts = rightEdges('left');
    expect(centred.some((edge, i) => edge > lefts[i]! + 1)).toBe(true);
    for (const edge of centred) expect(edge).toBeLessThanOrEqual(180 + 1e-6);
  });
});

describe('a square wider than the block', () => {
  it('stands alone without an error when its label is empty', () => {
    const [page] = lay([choices({ size: 50, items: [{ label: [''] }, { label: [''] }] })], pageOf(30)).pages;
    const squares = rectsOf(page!);
    expect(squares.map((s) => s.x)).toEqual([20, 20]);
    expect(squares[1]!.y).toBeGreaterThan(squares[0]!.y);
  });

  it('is LAYOUT_IMPOSSIBLE when its label draws something, as for a checkbox, even with no width of its own', () => {
    for (const label of [['Ja'], ['́'], [' ́ ']]) {
      const asChoice = layoutError(() => lay([choices({ size: 50, items: [{ label }] })], pageOf(30)));
      const asCheckbox = layoutError(() => lay([checkbox({ size: 50, label })], pageOf(30)));
      expect(asChoice.code).toBe('LAYOUT_IMPOSSIBLE');
      expect(asCheckbox.code).toBe('LAYOUT_IMPOSSIBLE');
    }
  });

  it('gives a label that draws a mark of no width its gap, inside the block', () => {
    const [page] = lay([choices({ size: 10, items: [{ label: ['́'] }, { label: ['Ja'] }] })], pageOf(100)).pages;
    const squares = rectsOf(page!);
    // The mark is drawn after its square and gap; the next item follows after that.
    expect(textsOf(page!)[0]!.x).toBe(35);
    expect(squares[1]!.x).toBe(20 + 15 + 10);
  });
});

describe('the checks of a choices block', () => {
  const items = Array.from({ length: 100 }, () => ({ label: [''] }));
  const doc = validateDocument(documentOf([choices({ items })]));

  it('checks once for every item, also when its label is empty', () => {
    let calls = 0;
    const ctx = { ...createLayoutContext(doc, book, { checkpoint: () => (calls += 1) }), path: 'content[0]' };
    layoutBlock(choices({ items }), 260, ctx);
    expect(calls).toBeGreaterThanOrEqual(101);
  });

  it('stops half way through its items at a checkpoint that throws', () => {
    let calls = 0;
    const checkpoint = (): void => {
      calls += 1;
      if (calls > 50) throw new RenderError('TIMEOUT', 'too slow', { timeoutMs: 1 });
    };
    const ctx = { ...createLayoutContext(doc, book, { checkpoint }), path: 'content[0]' };
    const error = layoutError(() => layoutBlock(choices({ items }), 260, ctx));
    expect(error.code).toBe('TIMEOUT');
  });
});

describe('a label longer than a line can hold', () => {
  const HUGE = 'Abrechnung '.repeat(18_182).slice(0, 200_000);

  it('is not measured: an item of 2,049 code units stands alone, one of 2,048 shares the line', () => {
    // At 1 pt, 2,048 letters i fit a line of 1,000 pt; the label of 2,049 is not measured and is put on a line of its own.
    const tiny = (count: number) => ({ label: [text('i'.repeat(count), { size: 1 })] });
    const page = pageOf(1_000, { width: 1_040 });
    const fits = rectsOf(lay([choices({ size: 10, items: [{ label: ['Ja'] }, tiny(2_048)] })], page).pages[0]!);
    expect(fits.map((s) => s.x)).toEqual([20, 20 + 15 + measure('Ja') + 10]);
    const alone = rectsOf(lay([choices({ size: 10, items: [{ label: ['Ja'] }, tiny(2_049), { label: ['Nein'] }] })], page).pages[0]!);
    expect(alone.map((s) => s.x)).toEqual([20, 20, 20]);
    expect(new Set(alone.map((s) => s.y)).size).toBe(3);
  });

  it('is LAYOUT_IMPOSSIBLE in a placed block and in the page body, also with maxShapedCharacters below its length', { timeout: 60_000 }, async () => {
    const tooLong = choices({ items: [{ label: ['Ja'] }, { label: [HUGE] }] });
    const documents = [
      documentOf([placed({ x: 20, y: 20, width: 200, height: 40, content: [tooLong] }), paragraph(['Text'])]),
      documentOf([paragraph(['Vorher']), tooLong]),
    ];
    for (const document of documents) {
      for (const limits of [{}, { maxShapedCharacters: 100_000 }]) {
        const error = await render(document, { fonts, limits }).then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(RenderError);
        expect((error as RenderError).code).toBe('LAYOUT_IMPOSSIBLE');
      }
    }
  });
});

describe('choices in the PDF', () => {
  it('tags each label P in item order, squares as artifacts, and reads back as the labels', { timeout: 120_000 }, async ({ skip }) => {
    const values = ['Verloren', 'Gefunden', 'Haustier', 'Schlüssel', 'Ja', 'Nein', 'Sonstiges'];
    const doc = documentOf([
      paragraph(['Vorher']),
      choices({ items: values.map((value, i) => ({ label: [value], checked: i % 3 === 0 })) }),
      paragraph(['Nachher']),
    ], pageOf(160));
    const { pdf } = await render(doc, { fonts });
    const structure = await readPdf(pdf);
    const nodes = flatten(structure.root!);
    expect(nodes.filter((node) => node.type === 'P')).toHaveLength(values.length + 2);
    const text = await structureText(pdf);
    if (!text) skip('poppler is not installed');
    expect(text!.blocks.map((block) => block.text)).toEqual(['Vorher', ...values, 'Nachher']);
    await checkPdf(pdf);
  });
});

describe('validating choices', () => {
  const doc = (block: unknown): unknown => ({ ...documentOf([]), content: [block] });
  const pathOf = (block: unknown): string | undefined => {
    try {
      validateDocument(doc(block));
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
      return (error as RenderError).details.path as string;
    }
    return undefined;
  };
  const one = [{ label: ['Ja'] }];

  it('accepts 1 to 100 items, every option and an empty label', () => {
    expect(pathOf({ type: 'choices', items: one })).toBeUndefined();
    expect(pathOf({ type: 'choices', items: Array.from({ length: 100 }, () => ({ label: [''], checked: false })), size: 0, gap: 14_400, spacing: 3, rowGap: 0 })).toBeUndefined();
  });

  it('refuses no items and more than 100, with the path of the list', () => {
    expect(pathOf({ type: 'choices', items: [] })).toBe('content[0].items');
    expect(pathOf({ type: 'choices', items: Array.from({ length: 101 }, () => ({ label: ['x'] })) })).toBe('content[0].items');
    expect(() => validateDocument(doc({ type: 'choices', items: [] }))).toThrow('content[0].items: must have 1 to 100 items');
    expect(pathOf({ type: 'choices' })).toBe('content[0].items');
  });

  it('refuses an unknown key in the block and in an item', () => {
    expect(pathOf({ type: 'choices', items: one, colour: '#000000' })).toBe('content[0].colour');
    expect(pathOf({ type: 'choices', items: [{ label: ['Ja'] }, { label: ['Nein'], value: 'n' }] })).toBe('content[0].items[1].value');
    expect(pathOf({ type: 'choices', items: [{ label: ['Ja'], __proto__: null, constructor: 1 }] })).toBe('content[0].items[0].constructor');
  });

  it('refuses wrong types, with the path', () => {
    expect(pathOf({ type: 'choices', items: { label: ['Ja'] } })).toBe('content[0].items');
    expect(pathOf({ type: 'choices', items: ['Ja'] })).toBe('content[0].items[0]');
    expect(pathOf({ type: 'choices', items: [{}] })).toBe('content[0].items[0].label');
    expect(pathOf({ type: 'choices', items: [{ label: 'Ja' }] })).toBe('content[0].items[0].label');
    expect(pathOf({ type: 'choices', items: [{ label: [{ text: 'Ja', lineHeight: 12 }] }] })).toBe('content[0].items[0].label[0].lineHeight');
    expect(pathOf({ type: 'choices', items: [{ label: ['Ja'], checked: 'yes' }] })).toBe('content[0].items[0].checked');
    expect(pathOf({ type: 'choices', items: one, size: '4' })).toBe('content[0].size');
  });

  it('refuses lengths outside 0 to 14,400', () => {
    for (const key of ['size', 'gap', 'spacing', 'rowGap']) {
      expect(pathOf({ type: 'choices', items: one, [key]: -1 })).toBe(`content[0].${key}`);
      expect(pathOf({ type: 'choices', items: one, [key]: 14_401 })).toBe(`content[0].${key}`);
      expect(pathOf({ type: 'choices', items: one, [key]: Number.NaN })).toBe(`content[0].${key}`);
    }
  });

  it('is allowed in cells, boxes, placed blocks and bands, and not in a cell of a table with splitRows', () => {
    const block = { type: 'choices', items: one } as Block;
    expect(pathOf({ type: 'grid', columns: [{ fr: 1 }], cells: [[block]] })).toBeUndefined();
    expect(pathOf({ type: 'box', content: [block] })).toBeUndefined();
    expect(pathOf({ type: 'placed', x: 0, y: 0, width: 10, height: 10, content: [block] })).toBeUndefined();
    expect(() => validateDocument({ ...documentOf([]), page: pageOf(100, { footer: { content: [block] } }) })).not.toThrow();
    expect(pathOf({ type: 'table', columns: [{ fr: 1 }], rows: [[block]], splitRows: true })).toBe('content[0].rows[0][0]');
  });
});

describe('the gap of a checkbox', () => {
  it('moves the label and widens an auto column by exactly the gap', () => {
    const [page] = lay([checkbox({ size: 10, gap: 2, label: ['Ja'] })]).pages;
    expect(find(page!, 'Ja').x).toBe(32);
    const [cell] = lay([grid({ columns: [{ auto: true }, { fr: 1 }], cells: [[checkbox({ size: 10, gap: 8.5, label: ['Ja'] }), paragraph(['Rest'])]] })]).pages;
    expect(find(cell!, 'Rest').x).toBeCloseTo(20 + 10 + 8.5 + measure('Ja'), 9);
  });

  it('is the default half of the size when it is not set, and may be 0', () => {
    const plain = lay([checkbox({ size: 10, label: ['Ja'] })]);
    expect(lay([checkbox({ size: 10, gap: 5, label: ['Ja'] })]).pages).toEqual(plain.pages);
    expect(find(lay([checkbox({ size: 10, gap: 0, label: ['Ja'] })]).pages[0]!, 'Ja').x).toBe(30);
  });

  it('is a length from 0 to 14,400, and LAYOUT_IMPOSSIBLE when it leaves the label no room', () => {
    for (const gap of [-1, 14_401, '2']) {
      expect(() => validateDocument(documentOf([{ type: 'checkbox', gap } as unknown as Block]))).toThrow('content[0].gap');
    }
    const error = layoutError(() => lay([checkbox({ size: 10, gap: 260, label: ['Ja'] })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
  });
});
