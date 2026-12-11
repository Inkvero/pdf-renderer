// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `keepTogether: 'ifFits'`: a group kept on one page when it fits on one, and laid out as if it were not kept
// when it does not.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { grid, group, heading, pageBreak, paragraph, placed, render, section, spacer, table } from '../src/index.ts';
import { createLayoutContext, layoutBlock } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf, need } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type Keep = boolean | 'ifFits';

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page whose body holds exactly 11 lines of 14 pt (160 pt). */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };

const documentOf = (content: Block[], page: Partial<PageSetup> = {}): DocumentNode => ({
  meta: { title: 'Library card', author: 'Example Author', lang: 'en', creationDate: '2026-12-11' },
  page: { ...SMALL, ...page },
  style: STYLE as DocumentNode['style'],
  content,
});

const lay = (content: Block[], page: Partial<PageSetup> = {}, checkpoint?: () => void): LaidOut => {
  const doc = validateDocument(documentOf(content, page));
  return paginate(doc, createLayoutContext(doc, book, checkpoint ? { checkpoint } : {}));
};

const textsOf = (page: Page): TextItem[] => page.items.filter((i): i is TextItem => i.kind === 'text');
/** The text of each line of a page, top to bottom, runs joined. */
const linesOf = (page: Page): string[] => {
  const lines: { baseline: number; text: string }[] = [];
  for (const item of textsOf(page)) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.baseline - item.baseline) < 0.01) last.text += item.text;
    else lines.push({ baseline: item.baseline, text: item.text });
  }
  return lines.map((l) => l.text);
};
const pagesOf = (laidOut: LaidOut): string[][] => laidOut.pages.map(linesOf);
const fillers = (n: number, prefix = 'Line'): Block[] => Array.from({ length: n }, (_, i) => paragraph([`${prefix} ${i + 1}`]));
/** One paragraph of `n` lines. */
const lines = (name: string, n: number): Block => paragraph([Array.from({ length: n }, (_, i) => `${name} ${i + 1}`).join('\n')]);
const names = (name: string, from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `${name} ${from + i}`);

const layoutError = (fn: () => unknown): RenderError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** A field of a form: its label, and its answer as one paragraph of `n` lines, in a group with `keep`. */
const field = (n: number, keep: Keep | undefined, extra: { keepWithNext?: boolean } = {}): Block =>
  group([paragraph(['Label']), lines('Answer', n)], { ...(keep !== undefined ? { keepTogether: keep } : {}), ...extra });

describe("keepTogether: 'ifFits', fits on a page", () => {
  it('keeps a group exactly one page body high together, and moves it whole as true does', () => {
    // Label and 10 answer lines are 11 lines: exactly the body.
    const content = (keep: Keep): Block[] => [...fillers(3), field(10, keep)];
    const laidOut = lay(content('ifFits'));
    expect(pagesOf(laidOut)).toEqual([names('Line', 1, 3), ['Label', ...names('Answer', 1, 10)]]);
    expect(laidOut).toEqual(lay(content(true)));
    // Alone on the first page it stays there.
    expect(pagesOf(lay([field(10, 'ifFits')]))).toEqual([['Label', ...names('Answer', 1, 10)]]);
  });

  it('lays out a group one line taller than the page body as if it were not kept, starting where it stands', () => {
    const content = (keep: Keep | undefined): Block[] => [...fillers(3), field(11, keep)];
    const laidOut = lay(content('ifFits'));
    expect(pagesOf(laidOut)).toEqual([[...names('Line', 1, 3), 'Label', ...names('Answer', 1, 7)], names('Answer', 8, 11)]);
    expect(laidOut).toEqual(lay(content(undefined)));
    expect(laidOut).toEqual(lay(content(false)));
    // `true` refuses it, as before.
    expect(layoutError(() => lay(content(true))).code).toBe('LAYOUT_IMPOSSIBLE');
  });

  it('keeps the label with the first two answer lines when the group breaks, by widow and orphan control', () => {
    // Room for the label and one line: the answer's orphan mark moves the line, and the label goes with it
    // only when the caller keeps it with the answer.
    const kept = (keep: Keep): Block =>
      group([group([paragraph(['Label'])], { keepWithNext: true }), lines('Answer', 20)], { keepTogether: keep });
    expect(pagesOf(lay([...fillers(9), kept('ifFits')]))).toEqual([
      names('Line', 1, 9),
      ['Label', ...names('Answer', 1, 10)],
      names('Answer', 11, 20),
    ]);
  });

  it('treats a group that fits only without its ordinary spacers as true does', () => {
    const content = (keep: Keep): Block[] => [...fillers(2), group([lines('A', 5), spacer(30), lines('B', 6)], { keepTogether: keep })];
    expect(lay(content('ifFits'))).toEqual(lay(content(true)));
    expect(pagesOf(lay(content('ifFits')))).toEqual([names('Line', 1, 2), [...names('A', 1, 5), ...names('B', 1, 6)]]);
  });

  it('counts each part between page breaks on its own, as true keeps them', () => {
    const content = (keep: Keep): Block[] => [...fillers(5), group([lines('A', 8), pageBreak(), lines('B', 8)], { keepTogether: keep })];
    const laidOut = lay(content('ifFits'));
    expect(laidOut).toEqual(lay(content(true)));
    expect(pagesOf(laidOut)).toEqual([names('Line', 1, 5), names('A', 1, 8), names('B', 1, 8)]);
    // A section inside starts a page the same way.
    const sectioned = (keep: Keep): Block[] => [...fillers(5), group([lines('A', 8), section([lines('B', 8)])], { keepTogether: keep })];
    expect(lay(sectioned('ifFits'))).toEqual(lay(sectioned(true)));
  });

  it('decides by the page body, which headers and footers of different heights do not change', () => {
    const band = (n: number) => ({ content: [lines('Head', n)], offset: 2 });
    // Top margin 60: the first page's header has 4 lines, the others 1. The body is 160 pt on every page.
    const page: Partial<PageSetup> = { height: 240, margins: { top: 60, right: 20, bottom: 20, left: 20 }, firstHeader: band(4), header: band(1) };
    const content = (keep: Keep): Block[] => [field(10, keep), ...fillers(2), field(10, keep), field(11, keep)];
    const laidOut = lay(content('ifFits'), page);
    const body = laidOut.pages.map((p) => linesOf(p).filter((l) => !l.startsWith('Head')));
    expect(body).toEqual([
      ['Label', ...names('Answer', 1, 10)],
      names('Line', 1, 2),
      ['Label', ...names('Answer', 1, 10)],
      ['Label', ...names('Answer', 1, 9)],
      ['Answer 10', 'Answer 11'],
    ]);
  });
});

describe("keepTogether: 'ifFits', kept with what stands around it", () => {
  it('moves a group that fits alone but not with the heading before it to the next page, then breaks it there', () => {
    const content = (keep: Keep): Block[] => [...fillers(3), heading(2, ['Title'], { lineHeight: 14 }), field(10, keep)];
    expect(layoutError(() => lay(content(true))).code).toBe('LAYOUT_IMPOSSIBLE');
    expect(pagesOf(lay(content('ifFits')))).toEqual([
      names('Line', 1, 3),
      ['Title', 'Label', ...names('Answer', 1, 8)],
      names('Answer', 9, 10),
    ]);
    // At the top of the document the run is already on its first page.
    expect(pagesOf(lay(content('ifFits').slice(3)))).toEqual([['Title', 'Label', ...names('Answer', 1, 8)], names('Answer', 9, 10)]);
  });

  it('does the same after a block with keepWithNext', () => {
    const content = (keep: Keep): Block[] => [...fillers(3), group([paragraph(['Before'])], { keepWithNext: true }), field(10, keep)];
    expect(layoutError(() => lay(content(true))).code).toBe('LAYOUT_IMPOSSIBLE');
    expect(pagesOf(lay(content('ifFits')))).toEqual([
      names('Line', 1, 3),
      ['Before', 'Label', ...names('Answer', 1, 8)],
      names('Answer', 9, 10),
    ]);
  });

  it('gives up the keep of a group with keepWithNext that fits alone but not with what follows, and keeps its end with it', () => {
    const content = (keep: Keep): Block[] => [...fillers(3), field(10, keep, { keepWithNext: true }), paragraph(['After'])];
    expect(layoutError(() => lay(content(true))).code).toBe('LAYOUT_IMPOSSIBLE');
    expect(pagesOf(lay(content('ifFits')))).toEqual([
      names('Line', 1, 3),
      ['Label', ...names('Answer', 1, 8)],
      ['Answer 9', 'Answer 10', 'After'],
    ]);
  });

  it('cuts a split row kept with the group below it as true does, and gives up the keep where true cannot cut', () => {
    const row = (n: number) => table({ columns: [{ fr: 1 }], rows: [[lines('Row', n)]], inset: 0, splitRows: true });
    const content = (keep: Keep, n: number): Block[] => [field(n, keep, { keepWithNext: true }), row(3)];
    // Room for one line of the row below the group: the row is cut there with both keeps.
    expect(lay(content('ifFits', 8))).toEqual(lay(content(true, 8)));
    expect(pagesOf(lay(content('ifFits', 8)))).toEqual([['Label', ...names('Answer', 1, 8), 'Row 1', 'Row 2'], ['Row 3']]);
    // No room at all below a group of a whole page: true fails, 'ifFits' breaks the group.
    expect(layoutError(() => lay(content(true, 10))).code).toBe('LAYOUT_IMPOSSIBLE');
    expect(pagesOf(lay(content('ifFits', 10)))).toEqual([['Label', ...names('Answer', 1, 8)], ['Answer 9', 'Answer 10', ...names('Row', 1, 3)]]);
  });
});

describe("keepTogether: 'ifFits', spacers of a run whose keep is given up", () => {
  // A body of 140 pt: 10 lines.
  const page: Partial<PageSetup> = { height: 180 };
  const ten = (): Block[] => fillers(10, 'G');
  const keepOf = (keep: Keep | undefined) => (keep === undefined ? {} : { keepTogether: keep });

  it('lays out the content as unkept content when the keep is given up, with the spacers before it', () => {
    const before = (keep: Keep | undefined): Block[] => [heading(2, ['Head'], { lineHeight: 14 }), spacer(30), group(ten(), keepOf(keep))];
    expect(lay(before('ifFits'), page)).toEqual(lay(before(undefined), page));
    expect(pagesOf(lay(before('ifFits'), page))).toEqual([['Head', ...names('G', 1, 6)], names('G', 7, 10)]);
    // Kept with the line before it, the group does not fit and moves with that line first, as documented.
    const kept = (keep: Keep | undefined): Block[] => [group([paragraph(['A0']), spacer(30), paragraph(['A1'])], { keepWithNext: true }), group(ten(), keepOf(keep))];
    expect(pagesOf(lay(kept('ifFits'), page))).toEqual([['A0'], ['A1', ...names('G', 1, 9)], ['G 10']]);
  });

  it('and with the spacers in it', () => {
    const inside = (keep: Keep | undefined): Block[] => [heading(2, ['Head'], { lineHeight: 14 }), group([paragraph(['G 1']), spacer(30), ...fillers(9, 'G').map((_, i) => paragraph([`G ${i + 2}`]))], keepOf(keep))];
    expect(lay(inside('ifFits'), page)).toEqual(lay(inside(undefined), page));
  });
});

describe("keepTogether: 'ifFits' with a part that ends with an ordinary spacer after space", () => {
  // A body of 140 pt: 10 lines. Ten lines with 5 pt of space after the last fit; the spacer after them is dropped
  // from a kept run, but the space before it still counts, so true refuses the group. 'ifFits' moves the group to
  // the next page whole, where its keep is given up.
  const page: Partial<PageSetup> = { height: 180 };
  const ten = (): Block => paragraph([names('A', 1, 10).join('\n')], { spaceAfter: 5 });
  const shapes: [string, (keep: Keep) => Block][] = [
    ['at the end of the group', (keep) => group([ten(), spacer(3)], { keepTogether: keep })],
    ['before an empty kept group', (keep) => group([ten(), spacer(3), group([], { keepTogether: 'ifFits' })], { keepTogether: keep })],
    ['before a page break', (keep) => group([ten(), spacer(3), pageBreak(), paragraph(['B'])], { keepTogether: keep })],
    ['before a section', (keep) => group([ten(), spacer(3), section([paragraph(['B'])])], { keepTogether: keep })],
  ];
  it.each(shapes)('is refused with true and moved whole with ifFits %s', (name, shape) => {
    const content = (keep: Keep): Block[] => [paragraph(['Before']), shape(keep), paragraph(['After'])];
    expect(layoutError(() => lay(content(true), page)).code).toBe('LAYOUT_IMPOSSIBLE');
    const pages = pagesOf(lay(content('ifFits'), page));
    expect(pages[0]).toEqual(['Before']);
    expect(pages[1]).toEqual(names('A', 1, 10));
    expect(pages.slice(2).flat()).toEqual(name === 'at the end of the group' || name === 'before an empty kept group' ? ['After'] : ['B', 'After']);
  });
});

describe("keepTogether: 'ifFits' around parts that lay out to nothing", () => {
  // A body of 140 pt: 10 lines. A line, then a group of 11 lines: too tall, laid out where it stands.
  const page: Partial<PageSetup> = { height: 180 };
  const placedOnly = (): Block => placed({ x: 0, y: 0, width: 40, height: 20, content: [paragraph(['Mark'])] });
  const empties: [string, () => Block][] = [
    ['an empty section', () => section([])],
    ['a section holding an empty kept group', () => section([group([], { keepTogether: 'ifFits' })])],
    ['a section holding a kept group of a placed block', () => section([group([placedOnly()], { keepTogether: 'ifFits' })])],
    ['a kept group of a placed block', () => group([placedOnly()], { keepTogether: 'ifFits' })],
    ['a section of a placed block', () => section([placedOnly()])],
    ['nested empty sections', () => section([section([]), section([group([], { keepTogether: 'ifFits' })])])],
  ];
  const keepOf = (keep: Keep | undefined) => (keep === undefined ? {} : { keepTogether: keep });

  it.each(empties)('lays out a group with %s between its lines where it stands when it is too tall', (_name, empty) => {
    const content = (keep: Keep | undefined): Block[] => [paragraph(['Before']), group([lines('A', 5), empty(), lines('B', 6)], keepOf(keep))];
    expect(lay(content('ifFits'), page)).toEqual(lay(content(undefined), page));
    const text = pagesOf(lay(content('ifFits'), page)).map((lines) => lines.filter((line) => line !== 'Mark'));
    expect(text).toEqual([['Before', ...names('A', 1, 5), ...names('B', 1, 4)], names('B', 5, 6)]);
  });

  it.each(empties)('does so with %s at each level of nesting', (_name, empty) => {
    const shapes = (keep: Keep | undefined): Block[][] => [
      [paragraph(['Before']), group([lines('A', 5), group([empty(), lines('B', 6)])], keepOf(keep))],
      [paragraph(['Before']), group([group([lines('A', 5), empty()]), lines('B', 6)], keepOf(keep))],
      [paragraph(['Before']), group([group([lines('A', 5), group([empty()], { keepTogether: 'ifFits' })], { keepTogether: 'ifFits' }), empty(), lines('B', 6)], keepOf(keep))],
      [paragraph(['Before']), group([lines('A', 5), section([]), empty(), group([empty(), lines('B', 6), empty()])], keepOf(keep))],
    ];
    shapes('ifFits').forEach((content, k) => expect(lay(content, page), `shape ${k}`).toEqual(lay(shapes(undefined)[k]!, page)));
  });
});

describe("keepTogether: 'ifFits' with other keeps", () => {
  it('keeps a true group inside it: too tall, that one fails as before', () => {
    const inner = (n: number): Block => group([lines('Kept', n)], { keepTogether: true });
    const outer = layoutError(() => lay([paragraph(['Before']), group([paragraph(['Label']), inner(12)], { keepTogether: 'ifFits' })]));
    const plain = layoutError(() => lay([paragraph(['Before']), group([paragraph(['Label']), inner(12)])]));
    expect(outer.code).toBe('LAYOUT_IMPOSSIBLE');
    expect([outer.message, outer.details]).toEqual([plain.message, plain.details]);
    // A true group inside a too-tall 'ifFits' group still moves whole.
    const content: Block[] = [group([lines('A', 9), inner(4)], { keepTogether: 'ifFits' })];
    expect(pagesOf(lay(content))).toEqual([names('A', 1, 9), names('Kept', 1, 4)]);
  });

  it('never gives up a true keep around it: the error is the one of true', () => {
    const run = (keep: Keep): Block => group([field(5, keep), field(5, keep)], { keepTogether: true });
    for (const content of [[run('ifFits')], [heading(2, ['Title'], { lineHeight: 14 }), group([field(10, 'ifFits')], { keepTogether: true })]]) {
      const error = layoutError(() => lay(content));
      const hard = layoutError(() => lay(JSON.parse(JSON.stringify(content).replaceAll('"ifFits"', 'true')) as Block[]));
      expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
      expect([error.message, error.details]).toEqual([hard.message, hard.details]);
    }
    // Where it fits, the same pages as true.
    const fits = (keep: Keep): Block[] => [...fillers(4), group([field(3, keep), field(3, keep)], { keepTogether: true })];
    expect(lay(fits('ifFits'))).toEqual(lay(fits(true)));
  });

  it('decides each nested group on its own content', () => {
    // The outer group is too tall: not kept. The inner ones fit: A stays, B moves whole.
    const outer = (a: number, b: number): Block => group([group([lines('A', a)], { keepTogether: 'ifFits' }), group([lines('B', b)], { keepTogether: 'ifFits' })], { keepTogether: 'ifFits' });
    expect(pagesOf(lay([...fillers(3), outer(6, 6)]))).toEqual([[...names('Line', 1, 3), ...names('A', 1, 6)], names('B', 1, 6)]);
    // The outer group fits: it moves as one.
    expect(pagesOf(lay([...fillers(5), outer(4, 4)]))).toEqual([names('Line', 1, 5), [...names('A', 1, 4), ...names('B', 1, 4)]]);
    // It fits alone, not with a heading: the outer keep is given up first, the inner ones still hold.
    expect(pagesOf(lay([...fillers(2), heading(2, ['Title'], { lineHeight: 14 }), outer(5, 6)]))).toEqual([
      names('Line', 1, 2),
      ['Title', ...names('A', 1, 5)],
      names('B', 1, 6),
    ]);
  });

  it('lays out 63 nested groups around one page with a heading, and 2,000 chained groups', { timeout: 60_000 }, () => {
    const title = heading(2, ['Title'], { lineHeight: 14 });
    // Each level holds the label and the same lines: every keep holds each line, and one level is given up per pass.
    let nested: Block = group([paragraph(['Label']), lines('Deep', 10)], { keepTogether: 'ifFits' });
    for (let level = 1; level < 63; level += 1) nested = group([nested], { keepTogether: 'ifFits' });
    expect(pagesOf(lay([title, nested]))).toEqual([['Title', 'Label', ...names('Deep', 1, 8)], names('Deep', 9, 10)]);
    // The inner levels fit and hold where an outer level does not fit.
    let inner: Block = lines('Deep', 10);
    for (let level = 1; level < 63; level += 1) inner = group([inner], { keepTogether: 'ifFits' });
    expect(pagesOf(lay([title, group([paragraph(['Label']), inner], { keepTogether: 'ifFits' })]))).toEqual([['Title', 'Label'], names('Deep', 1, 10)]);

    // Runs of 6 groups of 2 lines, each kept with the next: 12 lines, one more than the page body. With true
    // every run fails; with 'ifFits' each run gives up its keeps and breaks between a label and its item.
    const chained = (keep: Keep): Block[] =>
      Array.from({ length: 2_000 }, (_, i) => group([paragraph([`Label ${i + 1}`]), paragraph([`Item ${i + 1}`])], { keepTogether: keep, keepWithNext: i % 6 !== 5 }));
    expect(layoutError(() => lay(chained(true))).code).toBe('LAYOUT_IMPOSSIBLE');
    const laidOut = lay(chained('ifFits'));
    expect(laidOut.pages.flatMap(linesOf)).toEqual(Array.from({ length: 2_000 }, (_, i) => [`Label ${i + 1}`, `Item ${i + 1}`]).flat());
    expect(laidOut.pages.length).toBeGreaterThan(4_000 / 11);
  });
});

describe("keepTogether: 'ifFits' where nothing is paginated", () => {
  it('changes nothing in a table or grid cell, as true changes nothing there', () => {
    const cell = (keep: Keep | undefined): Block => group([paragraph(['Label']), lines('Answer', 3)], keep === undefined ? {} : { keepTogether: keep });
    const content = (keep: Keep | undefined): Block[] => [
      ...fillers(4),
      table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[cell(keep), paragraph(['Value'])], [paragraph(['Other']), cell(keep)]] }),
      grid({ columns: [{ fr: 1 }], cells: [[cell(keep)]] }),
    ];
    const laidOut = lay(content('ifFits'));
    expect(laidOut).toEqual(lay(content(true)));
    expect(laidOut).toEqual(lay(content(undefined)));
    // A cell taller than the page fails as before.
    const tall = (keep: Keep | undefined): Block[] => [table({ columns: [{ fr: 1 }], rows: [[group([lines('Answer', 12)], keep === undefined ? {} : { keepTogether: keep })]] })];
    const error = layoutError(() => lay(tall('ifFits')));
    const plain = layoutError(() => lay(tall(undefined)));
    expect([error.code, error.message, error.details]).toEqual([plain.code, plain.message, plain.details]);
  });
});

describe("keepTogether: 'ifFits', written", () => {
  it('writes a valid PDF with a field moved whole and one broken over three pages', { timeout: 60_000 }, async ({ skip }) => {
    const document = documentOf([...fillers(6), field(6, 'ifFits'), heading(2, ['Title'], { lineHeight: 14 }), field(25, 'ifFits')]);
    const result = await render(document, { fonts });
    const { text, pageCount } = await checkPdf(result.pdf);
    expect(pageCount).toBe(5);
    const perPage = need(text, skip, 'pdftotext').split('\f');
    expect(perPage[1]).toMatch(/^Label\s+Answer 1\b/);
    expect(perPage[1]).toContain('Title');
    expect(perPage[4]).toContain('Answer 25');
  });
});

describe("keepTogether: 'ifFits', validation", () => {
  it('accepts exactly true, false and ifFits', () => {
    for (const keep of [true, false, 'ifFits'] as const) {
      expect(() => validateDocument(documentOf([group([paragraph(['A'])], { keepTogether: keep })]))).not.toThrow();
    }
  });

  it.each([['yes'], ['IfFits'], ['iffits'], [1], [0], [null], [{}], [['ifFits']], ['']])('refuses %j with the path', (value) => {
    const error = layoutError(() => validateDocument(documentOf([paragraph(['A']), group([paragraph(['B'])], { keepTogether: value as never })])));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: 'content[1].keepTogether' });
    expect(error.message).toContain('must be one of true, false, "ifFits"');
  });

  it('refuses a table with splitRows inside, and the value in a cell of such a table, as for true', () => {
    const split = table({ columns: [{ fr: 1 }], rows: [[paragraph(['A'])]], splitRows: true });
    for (const keep of [true, 'ifFits'] as const) {
      const inside = layoutError(() => validateDocument(documentOf([group([group([split])], { keepTogether: keep })])));
      expect(inside.code).toBe('DOCUMENT_INVALID');
      expect(inside.message).toContain('a table with splitRows may not stand in a group with keepTogether');
      expect(inside.details).toEqual({ path: 'content[0].content[0].content[0]' });
      const inCell = table({ columns: [{ fr: 1 }], rows: [[group([paragraph(['A'])], { keepTogether: keep })]], splitRows: true });
      const cell = layoutError(() => validateDocument(documentOf([inCell])));
      expect(cell.code).toBe('DOCUMENT_INVALID');
      expect(cell.message).toContain('a group in a cell of a table with splitRows may not set keepTogether or keepWithNext');
      expect(cell.details).toEqual({ path: 'content[0].rows[0][0]' });
    }
  });
});

describe("keepTogether: 'ifFits', time limit, abort and work", () => {
  it('checks the time once per piece while it decides whether a group fits', { timeout: 60_000 }, () => {
    // Kept spacers of no height never fill a page: the decision looks at every one of them.
    const count = (keep: Keep | undefined): number => {
      let calls = 0;
      const content = [group(Array.from({ length: 30_000 }, () => spacer(0, { keep: true })), keep === undefined ? {} : { keepTogether: keep })];
      lay(content, {}, () => (calls += 1));
      return calls;
    };
    expect(count('ifFits') - count(undefined)).toBeGreaterThanOrEqual(30_000);
  });

  it('stops with the error a checkpoint throws at any point of the passes that give up keeps', { timeout: 60_000 }, () => {
    // A heading before 20 nested groups of exactly one page, and a group kept with a split row: every keep is
    // given up one level per pass, and the split row fails to be cut once.
    let nested: Block = field(10, 'ifFits');
    for (let level = 0; level < 20; level += 1) nested = group([nested], { keepTogether: 'ifFits' });
    const row = table({ columns: [{ fr: 1 }], rows: [[lines('Row', 3)]], inset: 0, splitRows: true });
    const content: Block[] = [heading(2, ['Title'], { lineHeight: 14 }), nested, field(10, 'ifFits', { keepWithNext: true }), row];
    let total = 0;
    lay(content, {}, () => (total += 1));
    const stop = new RenderError('TIMEOUT', 'too slow');
    for (let at = 1; at <= total; at += Math.max(1, Math.floor(total / 400))) {
      let calls = 0;
      expect(() =>
        lay(content, {}, () => {
          calls += 1;
          if (calls === at) throw stop;
        }),
      ).toThrow(stop);
    }
  });

  /** Checkpoints of a layout: one per block, per piece placed and per page, and one per piece looked at to decide a fit. */
  const checks = (content: Block[]): number => {
    let calls = 0;
    lay(content, {}, () => (calls += 1));
    return calls;
  };
  const title = heading(2, ['Title'], { lineHeight: 14 });
  /** `levels` groups around one: each holds the same pieces, so every level keeps each piece but the first. */
  const nested = (inner: Block[], levels: number, keep: Keep): Block => {
    let block: Block = group(inner, { keepTogether: keep });
    for (let level = 1; level < levels; level += 1) block = group([block], { keepTogether: keep });
    return block;
  };

  it('looks at the pieces of nested groups once to decide, and lays a page out again once for all levels that change nothing', { timeout: 60_000 }, () => {
    for (const levels of [1, 2, 8, 32, 63]) {
      for (const spacers of [0, 30_000]) {
        const inner = [paragraph(['Label']), ...Array.from({ length: spacers }, () => spacer(0, { keep: true })), lines('Deep', 10)];
        const extra = checks([title, nested(inner, levels, 'ifFits')]) - checks([title, nested(inner, levels, false)]);
        // The innermost decision looks at each of its blocks and pieces once; each level around it at its one
        // block. Every level keeps the same pieces, so they are all given up in one pass, which looks at each piece
        // of the page once and places them again from the first one that changed. Linear in the pieces: the levels
        // add a few checks each, not a look at every piece.
        const pieces = 11 + spacers;
        expect(extra, `${levels} levels, ${spacers} spacers`).toBeLessThanOrEqual(4 * pieces + 2 * levels + 30);
      }
    }
  });

  it('lays a page out again at most once per level of nesting, plus once, when each level keeps other pieces', { timeout: 60_000 }, () => {
    for (const levels of [1, 2, 8, 32, 63]) {
      // Each level adds a line before the levels inside it: the outermost keep holds the fewest lines.
      const stairs = (keep: Keep): Block => {
        let block: Block = group([lines('Deep', 10 - Math.min(levels, 9))], { keepTogether: keep });
        for (let level = 1; level < levels; level += 1) block = group([paragraph([`Step ${level}`]), block], { keepTogether: keep });
        return block;
      };
      const extra = checks([title, stairs('ifFits')]) - checks([title, stairs(false)]);
      expect(pagesOf(lay([title, stairs('ifFits')])).flat()).toEqual(pagesOf(lay([title, stairs(false)])).flat());
      const pieces = levels + 10;
      expect(extra, `${levels} levels`).toBeLessThanOrEqual(pieces + 2 * levels + 2 * (levels + 1) * (pieces + 2));
    }
  });

  it('saves at most one earlier state per piece, however deep the groups', () => {
    const doc = validateDocument(documentOf([]));
    const ctx = { ...createLayoutContext(doc, book), pageBody: 160, path: 'content[0]' };
    for (const levels of [1, 8, 63]) {
      const inner = [paragraph(['Label']), ...Array.from({ length: 1_000 }, () => spacer(0, { keep: true })), lines('Deep', 10)];
      const fragments = layoutBlock(nested(inner, levels, 'ifFits'), 260, ctx);
      const saved = fragments.reduce((sum, fragment) => {
        const held = (fragment as { ifFits?: unknown }).ifFits;
        return sum + (Array.isArray(held) ? held.length : held ? 1 : 0);
      }, 0);
      expect(saved, `${levels} levels`).toBeLessThanOrEqual(fragments.length);
      expect(saved).toBeGreaterThan(0);
    }
  });
});

describe("keepTogether: 'ifFits', cost", () => {
  // Counted, not timed: the checkpoints of a layout, one per block, per piece placed, per page, and one per block
  // and piece looked at to decide whether a group fits or to give up its keep. Time ratios on a shared machine
  // fail by chance; the counts are the same on every run.
  const checks = (content: Block[], page: Partial<PageSetup> = {}, maxPages = Infinity): { count: number; error?: string } => {
    const doc = validateDocument(documentOf(content, page));
    let count = 0;
    try {
      paginate(doc, createLayoutContext(doc, book, { checkpoint: () => (count += 1) }), { maxPages });
    } catch (error) {
      return { count, error: (error as RenderError).code };
    }
    return { count };
  };
  const keepOf = (keep: Keep | undefined) => (keep === undefined ? {} : { keepTogether: keep });
  /** `pieces` kept spacers of no height and 10 lines: exactly one page body of 10 lines. */
  const inner = (pieces: number, keep: Keep | undefined): Block =>
    group([...Array.from({ length: pieces }, () => spacer(0, { keep: true })), ...fillers(10, 'Deep')], keepOf(keep));

  it('stops a group of 100,000 lines at the page limit with exactly the work of the same content unkept', { timeout: 30_000 }, () => {
    const answer = paragraph([Array.from({ length: 100_000 }, (_, i) => `w${i}`).join('\n')]);
    const content = (keep: Keep | undefined): Block[] => [group([paragraph(['Label']), answer], keepOf(keep))];
    const kept = checks(content('ifFits'), { height: 842 }, 200);
    expect(kept.error).toBe('LIMIT_EXCEEDED');
    // Line breaking stops at the page limit before any group is decided: not one check more.
    expect(kept).toEqual(checks(content(undefined), { height: 842 }, 200));
  });

  it("lays out a long form of kept fields with 'ifFits' with at most two checks more per block and piece than true, and the same bytes", { timeout: 120_000 }, async () => {
    const form = (keep: Keep): Block[] =>
      Array.from({ length: 400 }, (_, i) =>
        group([group([paragraph([`Field ${i + 1}`], { weight: 700 })], { keepWithNext: true }), lines(`Answer ${i + 1}.`, 1 + (i % 7)), spacer(6)], { keepTogether: keep }),
      );
    const page = { height: 842, width: 595 };
    // Each field is a label, its answer lines and a spacer: the decision of each group looks at each of its blocks
    // and pieces once.
    const pieces = Array.from({ length: 400 }, (_, i) => 3 + (i % 7)).reduce((sum, n) => sum + n, 0);
    const extra = checks(form('ifFits'), page).count - checks(form(true), page).count;
    expect(extra).toBeGreaterThan(0);
    expect(extra).toBeLessThanOrEqual(2 * pieces);
    expect((await render(documentOf(form('ifFits'), page), { fonts })).pdf).toEqual((await render(documentOf(form(true), page), { fonts })).pdf);
  });

  it('decides 31 and 62 nested groups around 10,000 and 30,000 pieces of no height with work linear in the pieces, not in the levels', { timeout: 20_000 }, () => {
    const content = (levels: number, pieces: number, keep: Keep | undefined): Block[] => {
      let block = inner(pieces, undefined);
      for (let level = 0; level < levels; level += 1) block = group([block], keepOf(keep));
      return [paragraph(['Before']), heading(2, ['Title'], { lineHeight: 14 }), block];
    };
    const extra = (levels: number, pieces: number): number => checks(content(levels, pieces, 'ifFits'), { height: 180 }).count - checks(content(levels, pieces, undefined), { height: 180 }).count;
    for (const levels of [31, 62]) {
      for (const pieces of [10_000, 30_000]) {
        // Every level holds the same blocks: the innermost decision looks at each block and piece once, each level
        // around it at its one block; the release looks at each piece once and lays the page out once more.
        // At most five checks per piece, a few per level, and a constant.
        expect(extra(levels, pieces), `${levels} levels, ${pieces} pieces`).toBeLessThanOrEqual(5 * (pieces + 10) + 4 * levels + 200);
      }
    }
    // The same work for 31 and 62 levels, three times the work for three times the pieces.
    expect(extra(62, 30_000) - extra(31, 30_000)).toBeLessThanOrEqual(4 * 31);
    expect(extra(62, 30_000)).toBeLessThanOrEqual(3.05 * extra(62, 10_000));
  });

  it('walks each of 31 and 62 nested groups at the edge of the page body once, around 10,000 and 30,000 pieces', { timeout: 15_000 }, () => {
    // Each level adds a kept spacer of 1e-7 pt before the levels inside it, and the content is exactly one page
    // body high: no level is clear from its stack, so every level walks its own fragments, once.
    const content = (levels: number, pieces: number, keep: Keep | undefined): Block[] => {
      let block = inner(pieces, keep);
      for (let level = 0; level < levels; level += 1) block = group([spacer(1e-7, { keep: true }), block], keepOf(keep));
      return [paragraph(['Before']), block];
    };
    const extra = (levels: number, pieces: number): number => checks(content(levels, pieces, 'ifFits'), { height: 180 }).count - checks(content(levels, pieces, undefined), { height: 180 }).count;
    const counted = new Map<string, number>();
    for (const levels of [31, 62]) {
      for (const pieces of [10_000, 30_000]) {
        const work = extra(levels, pieces);
        counted.set(`${levels}:${pieces}`, work);
        // The levels + 1 groups walk once each: a group's walk checks each of its pieces, each of its blocks and
        // each part, at most pieces + 2 * levels + 30 checks. On top come at most five passes over the pieces: the
        // innermost stack looks at each block and each piece, the keeps are marked, given up, and the page is laid
        // out again.
        expect(work, `${levels} levels, ${pieces} pieces`).toBeLessThanOrEqual((levels + 6) * (pieces + 2 * levels + 30));
        // And every level does walk: no fewer than one check per piece and level.
        expect(work).toBeGreaterThanOrEqual(levels * pieces);
      }
    }
    // Linear in the pieces at a given depth, and in the levels at a given number of pieces.
    expect(counted.get('62:30000')!).toBeLessThanOrEqual(3.05 * counted.get('62:10000')!);
    expect(counted.get('31:30000')!).toBeLessThanOrEqual(3.05 * counted.get('31:10000')!);
    expect(counted.get('62:30000')!).toBeLessThanOrEqual((68 / 37) * 1.02 * counted.get('31:30000')!);
  });

  it('stops a render with many groups at its time limit and on an abort', { timeout: 60_000 }, async () => {
    const content = Array.from({ length: 3_000 }, (_, i) => field(1 + (i % 12), 'ifFits', { keepWithNext: i % 3 === 0 }));
    const document = documentOf([heading(2, ['Title']), ...content]);
    const limits = { maxPages: 100_000, maxItems: 1_000_000 };
    let started = performance.now();
    await expect(render(document, { fonts, timeoutMs: 50, limits })).rejects.toMatchObject({ code: 'TIMEOUT' });
    // Generous, so a loaded machine does not fail it.
    expect(performance.now() - started).toBeLessThan(50 + 5_000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20);
    try {
      started = performance.now();
      await expect(render(document, { fonts, signal: controller.signal, limits })).rejects.toMatchObject({ code: 'ABORTED' });
      expect(performance.now() - started).toBeLessThan(20 + 5_000);
    } finally {
      clearTimeout(timer);
    }
  });
});
