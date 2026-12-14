// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `style.leading`: where the extra line distance lies. `'around'` (the default) puts half of it above and half
// below every line; `'between'` puts it only between lines, so that a line's box runs from the cap top of its
// tallest run to its baseline. The numbers below are for Inter at 10 pt with a line height of 13.775 pt: cap
// height 1490 / 2048 em = 7.2754 pt, gap 13.775 - 7.2754 = 6.4996 pt.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { box, checkbox, choices, grid, group, heading, paragraph, placed, render, spacer, table } from '../src/index.ts';
import { createLayoutContext, layoutBlock } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Band, Block, DocumentNode } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { readPdf } from './support/struct.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type RectItem = Extract<Item, { kind: 'rect' }>;
type Leading = 'around' | 'between' | undefined;

const HEBREW = 'Noto Sans Hebrew';
const MONO = 'DejaVu Sans Mono';
const fonts = [
  ...basicFixture().fonts,
  { family: HEBREW, weight: 400 as const, style: 'normal' as const, data: loadFont('NotoSansHebrew-Regular.ttf') },
  { family: MONO, weight: 400 as const, style: 'normal' as const, data: loadFont('DejaVuSansMono.ttf') },
];
const book = new FontBook(fonts);

/** Cap heights from the font files: Inter's OS/2 value, Noto Sans Hebrew's, and the top of DejaVu Sans Mono's `H`. */
const INTER_CAP = 1490 / 2048;
const HEBREW_CAP = 714 / 1000;
const MONO_H_TOP = 1493 / 2048;
const cap = (size: number): number => INTER_CAP * size;
const D = 13.775;
const GAP = D - cap(10);

const TOP = 20;
const LEFT = 20;
const WIDTH = 360;

interface Setup {
  leading?: Leading;
  /** The height of the page body. Default 500. */
  body?: number;
  style?: Record<string, unknown>;
  header?: Band;
  footer?: Band;
}

const documentOf = (content: Block[], setup: Setup = {}): DocumentNode =>
  ({
    meta: { title: 'Zeilenabstand', author: 'Example Author', lang: 'de', creationDate: '2026-12-13' },
    page: {
      width: WIDTH + 2 * LEFT,
      height: TOP + (setup.body ?? 500) + 20,
      margins: { top: TOP, right: LEFT, bottom: 20, left: LEFT },
      ...(setup.header ? { header: setup.header } : {}),
      ...(setup.footer ? { footer: setup.footer } : {}),
    },
    style: { font: 'Inter', size: 10, lineHeight: D, spaceAfter: 11, ...setup.style, ...(setup.leading ? { leading: setup.leading } : {}) },
    content,
  }) as DocumentNode;

const lay = (content: Block[], setup: Setup = {}): LaidOut => {
  const doc = validateDocument(documentOf(content, setup));
  return paginate(doc, createLayoutContext(doc, book));
};

const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
const rectsOf = (page: Page): RectItem[] => page.items.filter((i): i is RectItem => i.kind === 'rect');
/** The distinct baselines of a page from the body top, top to bottom. */
const baselinesOf = (page: Page): number[] => [...new Set(textsOf(page).map((t) => t.baseline - TOP))].sort((a, b) => a - b);
/** The distinct baselines of every page, from the body top. */
const pagesOf = (laid: LaidOut): number[][] => laid.pages.map(baselinesOf);
const find = (page: Page, text: string): TextItem => {
  const found = textsOf(page).find((t) => t.text.trim() === text);
  if (!found) throw new Error(`no text item ${JSON.stringify(text)} on the page`);
  return found;
};

/** The height of a block as the page stacks it: its fragments and the space between them, not after the last. */
const heightOf = (block: Block, setup: Setup = {}): number => {
  const doc = validateDocument(documentOf([block], setup));
  const fragments = layoutBlock(doc.content[0]!, WIDTH, { ...createLayoutContext(doc, book), path: 'content[0]' });
  return fragments.reduce((sum, f, k) => sum + f.height + (k < fragments.length - 1 ? f.spaceAfter : 0), 0);
};

const lines = (n: number, prefix = 'Zeile'): Block => paragraph([Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n')]);
const cell = (n: number): Block => lines(n);
const near = (actual: number, expected: number): boolean => Math.abs(actual - expected) < 0.01;

/**
 * One number of the brief's table: measured with `'between'` it is the wanted value to 0.01 pt; measured with
 * today's model it is not.
 */
const separates = (measure: (leading: Leading) => number, wanted: number): void => {
  const between = measure('between');
  expect(near(between, wanted), `with 'between': ${between}, wanted ${wanted}`).toBe(true);
  const today = measure(undefined);
  expect(near(today, wanted), `without the option: ${today}, should differ from ${wanted}`).toBe(false);
};

/** Pages and baselines as numbers rounded to 0.01 pt. */
const rounded = (pages: number[][]): number[][] => pages.map((p) => p.map((b) => Math.round(b * 100) / 100));

describe('style.leading: validation', () => {
  it("accepts 'around' and 'between' on the document style", () => {
    for (const leading of ['around', 'between'] as const) expect(() => validateDocument(documentOf([lines(1)], { leading }))).not.toThrow();
  });

  it('refuses another value', () => {
    for (const value of ['cap', '', 'Between', 1, true, null, { em: 1 }]) {
      const doc = { ...documentOf([lines(1)]), style: { font: 'Inter', leading: value } };
      try {
        validateDocument(doc);
        throw new Error(`accepted ${JSON.stringify(value)}`);
      } catch (error) {
        expect(error).toBeInstanceOf(RenderError);
        expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
        expect((error as RenderError).message).toContain('style.leading');
        expect((error as RenderError).message).toContain('"around", "between"');
      }
    }
  });

  it('refuses it on a paragraph, a heading, and a paragraph in a header', () => {
    const blocks = [
      { type: 'paragraph', content: ['a'], leading: 'between' },
      { type: 'heading', level: 1, content: ['a'], leading: 'between' },
    ] as unknown as Block[];
    for (const block of blocks) expect(() => validateDocument(documentOf([block]))).toThrow(/content\[0\]/);
    const header = { content: [{ type: 'paragraph', content: ['a'], leading: 'around' }] } as unknown as Band;
    expect(() => validateDocument(documentOf([lines(1)], { header }))).toThrow(/page\.header/);
  });
});

describe("style.leading 'between': the brief's numbers", () => {
  it('a paragraph of 1, 2 and 5 lines is 7.28, 21.05 and 62.38 pt from its first cap top to its last baseline', () => {
    separates((leading) => heightOf(lines(1), { leading }), 7.28);
    separates((leading) => heightOf(lines(2), { leading }), 21.05);
    separates((leading) => heightOf(lines(5), { leading }), 62.38);
  });

  it('puts the first baseline of a page 7.28 pt below the body top', () => {
    separates((leading) => pagesOf(lay([lines(2)], { leading }))[0]![0]!, 7.28);
  });

  it('puts two paragraphs with spacing 11 18.28 pt apart, 25.55 pt from the first cap top to the last baseline', () => {
    separates((leading) => {
      const [a, b] = pagesOf(lay([lines(1), lines(1)], { leading }))[0]!;
      return b! - a!;
    }, 18.28);
    separates((leading) => {
      const page = pagesOf(lay([lines(1), lines(1)], { leading }))[0]!;
      return page[1]! - page[0]! + cap(10);
    }, 25.55);
  });

  it('makes a row of cells of 1, 2 and 5 lines with inset 3 13.28, 27.05 and 68.38 pt high', () => {
    for (const [n, wanted] of [[1, 13.28], [2, 27.05], [5, 68.38]] as const) {
      separates((leading) => heightOf(table({ columns: [{ fr: 1 }], rows: [[cell(n)]], inset: 3 }), { leading }), wanted);
    }
  });

  it("puts the next paragraph's baseline 21.28 pt below the last row's baseline", () => {
    separates((leading) => {
      const page = pagesOf(lay([table({ columns: [{ fr: 1 }], rows: [[cell(1)]], inset: 3 }), lines(1)], { leading }))[0]!;
      return page[1]! - page[0]!;
    }, 21.28);
  });

  it('keeps a line whose baseline is at 179.99 on a body of 180 and moves one at 180.01', () => {
    const at = (baseline: number, leading: Leading): number[][] =>
      pagesOf(lay([spacer(baseline - cap(10), { keep: true }), paragraph(['x'])], { leading, body: 180 }));
    expect(rounded(at(179.99, 'between'))).toEqual([[179.99]]);
    expect(rounded(at(180.01, 'between'))).toEqual([[], [7.28]]);
    // Today the line needs its lower half of the extra distance inside too.
    expect(at(179.99, undefined)[0]).toEqual([]);
  });

  it('keeps a row whose box bottom is at 179.99 and moves one at 180.01', () => {
    const at = (bottom: number, leading: Leading): number[][] =>
      pagesOf(lay([spacer(bottom - (3 + cap(10) + 3), { keep: true }), table({ columns: [{ fr: 1 }], rows: [[cell(1)]], inset: 3 })], { leading, body: 180 }));
    expect(rounded(at(179.99, 'between'))).toEqual([[176.99]]);
    expect(rounded(at(180.01, 'between'))).toEqual([[], [10.28]]);
    expect(at(179.99, undefined)[0]).toEqual([]);
  });

  it('keeps a group of 3 lines kept together whose last baseline is at 179.99 and moves it at 180.01', () => {
    const at = (last: number, leading: Leading): number[][] =>
      pagesOf(lay([spacer(last - (cap(10) + 2 * D), { keep: true }), group([lines(3)], { keepTogether: true })], { leading, body: 180 }));
    expect(rounded(at(179.99, 'between'))).toEqual([[152.44, 166.22, 179.99]]);
    expect(rounded(at(180.01, 'between'))).toEqual([[], [7.28, 21.05, 34.83]]);
    expect(at(179.99, undefined)[0]).toEqual([]);
  });

  it('makes the line with a 14 pt run in a 10 pt paragraph 16.69 pt from the baseline before, the next 13.78', () => {
    const page = (leading: Leading): number[] => pagesOf(lay([paragraph(['eins\nzwei ', { text: 'Groß', size: 14 }, ' zwei\ndrei'])], { leading }))[0]!;
    separates((leading) => page(leading)[1]! - page(leading)[0]!, 16.69);
    separates((leading) => page(leading)[2]! - page(leading)[1]!, 13.78);
  });

  it("puts the next baseline 26.78 pt below a box's last baseline with inset 8.5", () => {
    separates((leading) => {
      const page = pagesOf(lay([box([lines(1)], { inset: 8.5 }), lines(1)], { leading }))[0]!;
      return page[1]! - page[0]!;
    }, 26.78);
  });

  for (const size of [9, 9.5]) {
    const style = { size, lineHeight: { em: 1.45 } };
    const filler = spacer(150, { keep: true });
    const rows = Array.from({ length: 12 }, (_, i) => [lines(1, `Reihe ${i}`)]);

    it(`starts a page with a table row at ${size} pt: the cap top at the body top plus the inset`, () => {
      separates((leading) => {
        const laid = lay([filler, table({ columns: [{ fr: 1 }], rows, inset: 3 })], { leading, body: 200, style });
        return baselinesOf(laid.pages[1]!)[0]!;
      }, 3 + cap(size));
    });

    it(`starts a page with a repeated header row at ${size} pt`, () => {
      separates((leading) => {
        const laid = lay([filler, table({ columns: [{ fr: 1 }], header: [[lines(1, 'Kopf')]], rows, inset: 3 })], { leading, body: 200, style });
        const page = laid.pages[1]!;
        expect(find(page, 'Kopf 1').baseline - TOP).toBe(baselinesOf(page)[0]);
        return baselinesOf(page)[0]!;
      }, 3 + cap(size));
    });

    it(`starts a page with a grid row at ${size} pt`, () => {
      separates((leading) => {
        const laid = lay([filler, grid({ columns: [{ fr: 1 }, { fr: 1 }], cells: rows.map((r) => [...r, lines(1)]) })], { leading, body: 200, style });
        return baselinesOf(laid.pages[1]!)[0]!;
      }, cap(size));
    });
  }

  it('puts the first cap top of two cells of 14 pt and 10 pt side by side at the cell top plus the inset', () => {
    const page = (leading: Leading): Page =>
      lay([table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[paragraph([{ text: 'Titel', size: 14 }]), paragraph(['Text'])]], inset: 3 })], { leading }).pages[0]!;
    separates((leading) => find(page(leading), 'Titel').baseline - TOP, 3 + cap(14));
    separates((leading) => find(page(leading), 'Text').baseline - TOP, 3 + cap(10));
  });
});

describe("style.leading 'between': every construct", () => {
  const between: Setup = { leading: 'between' };

  it('paragraphs: baseline to baseline is the gap plus the cap height of the lower line', () => {
    const page = pagesOf(lay([lines(4)], between))[0]!;
    expect(page[0]).toBeCloseTo(cap(10), 9);
    for (let k = 1; k < 4; k += 1) expect(page[k]! - page[k - 1]!).toBeCloseTo(GAP + cap(10), 9);
  });

  it('headings: the gap from their own size and line height', () => {
    const size = 14;
    const page = pagesOf(lay([heading(1, ['Titel\nZweite']), lines(1)], { ...between, style: { size: 10, lineHeight: { em: 1.4 } } }))[0]!;
    expect(page[0]).toBeCloseTo(cap(size), 9);
    expect(page[1]! - page[0]!).toBeCloseTo(1.4 * size - cap(size) + cap(size), 9);
    // The heading's space after (the document's 11 pt) replaces the gap before the paragraph.
    expect(page[2]! - page[1]!).toBeCloseTo(11 + cap(10), 9);
  });

  it('mixed sizes: a line as tall as its tallest cap, and a line of only a smaller run its own cap tall', () => {
    const page = pagesOf(lay([paragraph(['eins\n', { text: 'klein', size: 6 }, '\n', { text: 'groß', size: 18 }, ' x\nvier'])], between))[0]!;
    expect(page[1]! - page[0]!).toBeCloseTo(GAP + cap(6), 9);
    expect(page[2]! - page[1]!).toBeCloseTo(GAP + cap(18), 9);
    expect(page[3]! - page[2]!).toBeCloseTo(GAP + cap(10), 9);
    // `{ em }` is taken against the paragraph's size, so the gap is the same on every line.
    const em = pagesOf(lay([paragraph(['eins\n', { text: 'groß', size: 18 }, '\ndrei'], { lineHeight: { em: 1.5 } })], between))[0]!;
    expect(em[1]! - em[0]!).toBeCloseTo(15 - cap(10) + cap(18), 9);
    expect(em[2]! - em[1]!).toBeCloseTo(15 - cap(10) + cap(10), 9);
  });

  it('spaceAfter in points and in em of the upper block replaces the gap between blocks; a spacer adds to it', () => {
    const points = pagesOf(lay([paragraph(['a'], { spaceAfter: 4 }), lines(1)], between))[0]!;
    expect(points[1]! - points[0]!).toBeCloseTo(4 + cap(10), 9);
    const em = pagesOf(lay([paragraph(['a'], { size: 12, spaceAfter: { em: 0.5 } }), lines(1)], between))[0]!;
    expect(em[0]).toBeCloseTo(cap(12), 9);
    expect(em[1]! - em[0]!).toBeCloseTo(6 + cap(10), 9);
    const spaced = pagesOf(lay([lines(1), spacer(5), lines(1)], between))[0]!;
    expect(spaced[1]! - spaced[0]!).toBeCloseTo(11 + 5 + cap(10), 9);
  });

  it('table rows and cells with an inset per axis: a row is insetY, its tallest cell, insetY', () => {
    const block = table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[cell(2), cell(1)], [cell(1), cell(1)]], inset: { x: 7, y: 2 } });
    expect(heightOf(block, between)).toBeCloseTo(2 * (2 + cap(10) + 2) + D, 9);
    const page = lay([block], between).pages[0]!;
    const row2 = textsOf(page).filter((t) => t.text === 'Zeile 1').map((t) => t.baseline - TOP);
    expect(row2).toHaveLength(4);
    expect(Math.min(...row2)).toBeCloseTo(2 + cap(10), 9);
    expect(Math.max(...row2)).toBeCloseTo(2 + cap(10) + D + 2 + 2 + cap(10), 9);
    expect(Math.min(...textsOf(page).map((t) => t.x))).toBeCloseTo(LEFT + 7, 9);
  });

  it('splitRows: a piece of a row ends at a baseline plus insetY, and the next starts at insetY plus the cap height', () => {
    const body = 100;
    const block = table({ columns: [{ fr: 1 }], rows: [[cell(12)]], inset: { x: 3, y: 4 }, splitRows: true, rules: true });
    const laid = lay([block], { ...between, body });
    expect(laid.pages.length).toBeGreaterThan(1);
    const first = baselinesOf(laid.pages[0]!);
    // As many lines as have their baseline within the body less the inset below them.
    const fit = Math.floor((body - 4 - 4 - cap(10)) / D) + 1;
    expect(first).toHaveLength(fit);
    expect(first.at(-1)! + 4).toBeLessThanOrEqual(body + 1e-9);
    expect(first.at(-1)! + D + 4).toBeGreaterThan(body);
    expect(baselinesOf(laid.pages[1]!)[0]).toBeCloseTo(4 + cap(10), 9);
  });

  it('repeated header rows: the header row starts the next page at its inset plus the cap height', () => {
    const rows = Array.from({ length: 20 }, (_, i) => [lines(1, `Reihe ${i}`)]);
    const laid = lay([table({ columns: [{ fr: 1 }], header: [[lines(1, 'Kopf')]], rows, inset: { x: 2, y: 5 } })], { ...between, body: 150 });
    expect(laid.pages.length).toBeGreaterThan(1);
    for (const page of laid.pages) expect(find(page, 'Kopf 1').baseline - TOP).toBeCloseTo(5 + cap(10), 9);
  });

  it('boxes: the stroke ends at the last baseline plus the inset', () => {
    const page = lay([box([lines(2)], { inset: { x: 4, y: 6 }, stroke: { width: 1, color: '#336699' } })], between).pages[0]!;
    const [rect] = rectsOf(page);
    const last = baselinesOf(page).at(-1)! + TOP;
    expect(rect!.y + rect!.height).toBeCloseTo(last + 6, 9);
    expect(baselinesOf(page)[0]! + TOP - rect!.y).toBeCloseTo(6 + cap(10), 9);
  });

  it('grids and rowGap: the next row starts its cap top rowGap below the last baseline of the row above', () => {
    const page = pagesOf(lay([grid({ columns: [{ fr: 1 }, { fr: 1 }], cells: [[cell(2), cell(1)], [cell(1), cell(1)]], rowGap: 4 })], between))[0]!;
    expect(page).toHaveLength(3);
    expect(page[2]! - page[1]!).toBeCloseTo(4 + cap(10), 9);
  });

  it("checkbox and choices: the square's bottom stays on the first baseline of the label", () => {
    const check = lay([checkbox({ checked: true, label: ['Ja'] })], between).pages[0]!;
    const [square] = rectsOf(check);
    expect(square!.y + square!.height).toBeCloseTo(find(check, 'Ja').baseline, 9);
    const options = lay([choices({ items: [{ label: ['Eins'] }, { label: [{ text: 'Zwei', size: 14 }] }] })], between).pages[0]!;
    const squares = rectsOf(options);
    expect(squares).toHaveLength(2);
    for (const s of squares) expect(s.y + s.height).toBeCloseTo(find(options, 'Zwei').baseline, 9);
    expect(find(options, 'Eins').baseline).toBeCloseTo(find(options, 'Zwei').baseline, 9);
    // The label's first baseline is its cap height below the line top: the square is taller, so the label moves down.
    const today = lay([checkbox({ checked: true, label: ['Ja'] })]).pages[0]!;
    expect(find(check, 'Ja').baseline).toBeCloseTo(find(today, 'Ja').baseline, 9);
    expect(square!.y).toBeCloseTo(TOP, 9);
  });

  it("keepTogether 'ifFits': the group stays when its last baseline fits", () => {
    const at = (last: number): number[][] =>
      pagesOf(lay([spacer(last - (cap(10) + 2 * D), { keep: true }), group([lines(3)], { keepTogether: 'ifFits' })], { ...between, body: 180 }));
    expect(rounded(at(179.99))).toEqual([[152.44, 166.22, 179.99]]);
    expect(rounded(at(180.01))).toEqual([[], [7.28, 21.05, 34.83]]);
  });

  it('keepWithNext: a heading moves with the first two lines of what follows when they do not fit', () => {
    // A heading of one line (14 pt), its space after (11 pt), then two lines of 10 pt.
    const kept = cap(14) + 11 + cap(10) + D;
    const at = (bottom: number): Page[] => lay([spacer(bottom - kept, { keep: true }), heading(1, ['Titel']), lines(4)], { ...between, body: 180 }).pages;
    expect(textsOf(at(179.99)[0]!).some((t) => t.text === 'Titel')).toBe(true);
    const moved = at(180.01);
    expect(textsOf(moved[0]!)).toHaveLength(0);
    expect(find(moved[1]!, 'Titel').baseline - TOP).toBeCloseTo(cap(14), 9);
  });

  it('keepLastRows: the last rows move together when the bottom of the last row does not fit', () => {
    const rows = [[lines(1, 'A')], [lines(1, 'B')], [lines(1, 'C')]];
    const rowHeight = 3 + cap(10) + 3;
    const at = (bottom: number): Page[] =>
      lay([spacer(bottom - 3 * rowHeight, { keep: true }), table({ columns: [{ fr: 1 }], rows, inset: 3, keepLastRows: 2 })], { ...between, body: 180 }).pages;
    expect(at(179.99)).toHaveLength(1);
    const moved = at(180.01);
    expect(textsOf(moved[0]!).map((t) => t.text)).toEqual(['A 1']);
    expect(textsOf(moved[1]!).map((t) => t.text)).toEqual(['B 1', 'C 1']);
  });

  it('header and footer bands: header text 3.25 pt higher, bottom-anchored footer text 3.25 pt lower', () => {
    const bands = { header: { content: [paragraph(['Kopf'])], offset: 4 }, footer: { content: [paragraph(['Fuß'])], offset: 4 } };
    const page = (leading: Leading): Page => lay([lines(1)], { leading, ...bands }).pages[0]!;
    // Today's first baseline (half the extra distance, then the ascent) less the cap height.
    const inter = book.face('Inter', 400, false);
    const half = (D - inter.ascent(10) - inter.descent(10)) / 2 + inter.ascent(10) - cap(10);
    expect(half).toBeCloseTo(3.25, 2);
    expect(find(page(undefined), 'Kopf').baseline - find(page('between'), 'Kopf').baseline).toBeCloseTo(half, 9);
    expect(find(page('between'), 'Fuß').baseline - find(page(undefined), 'Fuß').baseline).toBeCloseTo(half, 9);
    // The footer's last baseline is its bottom, `offset` above the page edge.
    expect(find(page('between'), 'Fuß').baseline).toBeCloseTo(TOP + 500 + 20 - 4, 9);
    expect(find(page('between'), 'Kopf').baseline).toBeCloseTo(4 + cap(10), 9);
  });

  it('placed blocks: the first cap top at the top of the block', () => {
    const page = (leading: Leading): Page => lay([placed({ x: 10, y: 30, width: 100, height: 40, content: [paragraph(['Stempel'])] }), lines(1)], { leading }).pages[0]!;
    expect(find(page('between'), 'Stempel').baseline).toBeCloseTo(30 + cap(10), 9);
    expect(find(page(undefined), 'Stempel').baseline - find(page('between'), 'Stempel').baseline).toBeCloseTo(3.25, 2);
  });

  it('tagged output: the same structure tree with and without the option', async () => {
    const content = [heading(1, ['Titel']), lines(3), table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[cell(1), cell(2)]], inset: 3 }), checkbox({ label: ['Ja'] })];
    const tags = (leading: Leading) => lay(content, { leading }).tags;
    expect(tags('between')).toEqual(tags(undefined));
    const tree = async (leading: Leading) => (await readPdf((await render(documentOf(content, { leading }), { fonts })).pdf)).root;
    expect(await tree('between')).toEqual(await tree(undefined));
  });

  it('right-to-left paragraphs: the cap height of the Hebrew face', () => {
    const style = { font: HEBREW, size: 10, lineHeight: D };
    const page = pagesOf(lay([paragraph(['שלום עולם\nספר\nקריאה'])], { ...between, style }))[0]!;
    expect(page[0]).toBeCloseTo(HEBREW_CAP * 10, 9);
    expect(page[1]! - page[0]!).toBeCloseTo(D - HEBREW_CAP * 10 + HEBREW_CAP * 10, 9);
    expect(page[2]! - page[1]!).toBeCloseTo(D, 9);
  });

  it('a font without an OS/2 cap height: the top of its H', () => {
    const page = pagesOf(lay([paragraph([{ text: 'Mono\nzwei', font: MONO }])], between))[0]!;
    // The paragraph's face is Inter, so the gap comes from Inter; each line is as tall as the top of DejaVu's H.
    expect(page[0]).toBeCloseTo(MONO_H_TOP * 10, 9);
    expect(page[1]! - page[0]!).toBeCloseTo(GAP + MONO_H_TOP * 10, 9);
    const own = pagesOf(lay([paragraph(['Mono\nzwei'], { font: MONO })], between))[0]!;
    expect(own[1]! - own[0]!).toBeCloseTo(D, 9);
    expect(book.face(MONO, 400, false).capHeight(10)).toBeCloseTo(MONO_H_TOP * 10, 9);
    expect(book.face('Inter', 400, false).capHeight(10)).toBeCloseTo(cap(10), 9);
    expect(book.face(HEBREW, 400, false).capHeight(10)).toBeCloseTo(HEBREW_CAP * 10, 9);
  });

  it('the paragraph height bound fails no paragraph that fits: a placed block exactly as tall as its lines', () => {
    const height = cap(10) + 2 * D;
    const block = (h: number): Block => placed({ x: 0, y: 0, width: 200, height: h, content: [lines(3)] });
    expect(() => lay([block(height)], between)).not.toThrow();
    expect(() => lay([block(height - 0.01)], between)).toThrow(/taller than its height/);
    // Today the same block needs three full lines.
    expect(() => lay([block(height)])).toThrow(/taller than its height/);
  });

  it('the paragraph height bound in the flow counts no gap that a page break drops', async () => {
    // 13 lines fill a body of cap + 12 x 13.775 pt exactly, so 26 lines fill two pages, though their cap tops and
    // baselines stacked with every gap are taller than two bodies.
    const body = cap(10) + 12 * D;
    const document = documentOf([lines(26)], { ...between, body: body + 1e-6 });
    const result = await render(document, { fonts, limits: { maxPages: 2 } });
    expect(result.pageCount).toBe(2);
    await expect(render(documentOf([lines(27)], { ...between, body: body + 1e-6 }), { fonts, limits: { maxPages: 2 } })).rejects.toThrow(RenderError);
  });

  it('an empty paragraph is the cap height of its own size', () => {
    expect(heightOf(paragraph([''], { size: 12 }), between)).toBeCloseTo(cap(12), 9);
  });

  it('a line height below the cap height gives a gap of 0: lines touch', () => {
    const page = pagesOf(lay([paragraph(['a\nb'], { lineHeight: 5 })], between))[0]!;
    expect(page[1]! - page[0]!).toBeCloseTo(cap(10), 9);
  });
});
