// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A body row of a table with `splitRows` that does not fit the rest of the page is cut where it stands, also when it is
// kept with what stands before it: the header rows, a heading, or a group kept with the next block. Where no cut there
// leaves what every cell must keep, the run moves to the next page together, as before; and where they start the page,
// they are laid out as before (their ordinary spacers dropped first). The documents are an invoice with a long
// description or note on A4, with 200 pt used above the table (a kept spacer) unless a case says otherwise.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { A4, beside, group, heading, pageBreak, paragraph, render, spacer, table } from '../src/index.ts';
import type { Block, Column, DocumentNode, TableRules } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page, TagNode } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

const COLUMNS: Column[] = [{ width: 100 }, { fr: 1 }];
/** Every line of the table's text is 14 pt tall and no paragraph has space after it. */
const LINE = { lineHeight: 14, spaceAfter: 0 };

/** `used` points of a kept spacer stand before the content; with 0, nothing does. */
const documentOf = (content: Block[], used = 200, leading: 'around' | 'between' = 'around'): DocumentNode => ({
  meta: { title: 'Invoice', author: 'Example Shop', lang: 'en', creationDate: '2026-12-01' },
  page: { ...A4, margins: { top: 50, right: 50, bottom: 50, left: 50 } },
  style: { font: 'Inter', size: 10, leading },
  content: [...(used > 0 ? [spacer(used, { keep: true })] : []), ...content],
});

const lay = (content: Block[], used?: number, leading?: 'around' | 'between'): LaidOut => {
  const doc = validateDocument(documentOf(content, used, leading));
  return paginate(doc, createLayoutContext(doc, book));
};

/** `prefix 1` to `prefix n`, from `from` on. */
const numbered = (prefix: string, n: number, from = 1): string[] => Array.from({ length: n }, (_, i) => `${prefix} ${from + i}`);
/** One paragraph with one line per entry. */
const lines = (entries: string[]): Block => paragraph([entries.join('\n')], LINE);
const one = (value: string): Block => lines([value]);

const HEADER: Block[][] = [
  [one('No.'), one('Description')],
  [one('Ref.'), one('Details')],
];
const HEADER_TEXTS = [['No.', 'Description'], ['Ref.', 'Details']];
const HEADING = 'Remarks';
const remarks = (): Block => heading(2, [HEADING], { weight: 400, lineHeight: 14, spaceAfter: 7 });
const TERMS = ['Payment due within 30 days.', 'Bank transfer only.'];

/** An item number and a description of `n` lines, `Line 1` to `Line n`. */
const item = (no: number, n: number): Block[] => [one(String(no)), lines(numbered('Line', n))];

interface TableOptions {
  header?: number;
  keepLastRows?: number;
  rules?: TableRules;
}
const invoice = (rows: Block[][], { header = 1, ...rest }: TableOptions = {}): Block =>
  table({ columns: COLUMNS, ...(header > 0 ? { header: HEADER.slice(0, header) } : {}), rows, splitRows: true, ...rest });

/** A note of numbered words, `w0001` on, at least `characters` long with the spaces between them. */
const noteWords = (characters: number): string[] => {
  const words: string[] = [];
  for (let length = 0; length < characters; length += words[words.length - 1]!.length + 1) {
    words.push(`w${String(words.length + 1).padStart(4, '0')}`);
  }
  return words;
};
const NOTE = noteWords(2000);
const noteTable = (): Block => invoice([[one('1'), paragraph([NOTE.join(' ')], LINE)]]);
/** A row whose description is `first`, then `breaks` line breaks, then `z`. */
const blankLines = (first: string[], breaks: number): Block[][] => [[one('1'), paragraph([`${first.join('\n')}${'\n'.repeat(breaks)}z`], LINE)]];

const isText = (item: Item): item is TextItem => item.kind === 'text';
const isTagged = (item: TextItem): item is TextItem & { tag: number } => 'tag' in item;
/** The text items of a page from top to bottom, and left to right on one baseline. */
const topDown = (page: Page): TextItem[] => page.items.filter(isText).sort((a, b) => a.baseline - b.baseline || a.x - b.x);
const textsOf = (laid: LaidOut): string[][] => laid.pages.map((page) => topDown(page).map((t) => t.text));
const words = (texts: string[]): string[] => texts.flatMap((text) => text.split(/\s+/)).filter((word) => word !== '');

/** Every word of the blocks, in document order. */
function wordsOf(blocks: Block[]): string[] {
  const out: string[] = [];
  const visit = (block: Block): void => {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        for (const inline of block.content) if (typeof inline === 'string') out.push(...words([inline]));
        return;
      case 'table':
        for (const row of [...(block.header ?? []), ...block.rows]) row.forEach(visit);
        return;
      case 'group':
        block.content.forEach(visit);
        return;
      case 'beside':
        block.content.forEach(visit);
        visit(block.side);
        return;
      default:
        return;
    }
  };
  blocks.forEach(visit);
  return out;
}

/** The structure elements by id, and the type of the nearest element of `types` at or above an element. */
const treeOf = (tags: TagNode[]): { up: (id: number, types: string[]) => TagNode | undefined } => {
  const byId = new Map(tags.map((tag) => [tag.id, tag]));
  return {
    up: (id, types) => {
      for (let tag = byId.get(id); tag; tag = tag.parent === null ? undefined : byId.get(tag.parent)) {
        if (types.includes(tag.type)) return tag;
      }
      return undefined;
    },
  };
};

/**
 * What holds wherever a table is cut where it stands:
 * - every word appears exactly once in the tagged text (the header rows drawn again are artifacts);
 * - the header rows stand once, above the body text, on every page that holds a piece of a body row;
 * - no heading, header row or line of a group kept with the next block stands last on a page;
 * - every cell starts on the page of its row;
 * - inside each cell no piece of a paragraph is a single first or last line, and a heading stands on the page of
 *   the line after it;
 * - the tag tree has one `TR` per row and one `TH` or `TD` per cell.
 */
function checkCut(laid: LaidOut, content: Block[], { header = 1, rows, kept = [] }: { header?: number; rows: number; kept?: string[] }): void {
  const { up } = treeOf(laid.tags);
  const tagged = laid.pages.flatMap((page) => page.items.filter(isText).filter(isTagged));
  expect(words(tagged.map((t) => t.text)).sort()).toEqual(wordsOf(content).sort());

  const headerTexts = HEADER_TEXTS.slice(0, header).flat();
  for (const page of laid.pages) {
    const texts = topDown(page);
    const body = texts.filter((t) => isTagged(t) && up(t.tag, ['TD']) !== undefined);
    if (body.length > 0) {
      const top = Math.min(...body.map((t) => t.baseline));
      for (const label of headerTexts) {
        const found = texts.filter((t) => t.text === label);
        expect(found).toHaveLength(1);
        expect(found[0]!.baseline).toBeLessThan(top);
      }
    }
    const bottom = Math.max(...texts.map((t) => t.baseline));
    for (const last of texts.filter((t) => t.baseline === bottom)) {
      expect([HEADING, ...headerTexts, ...kept]).not.toContain(last.text);
    }
  }

  // Per cell: the pages its lines stand on, element by element in document order.
  const cells = new Map<number, { row: number; parts: Map<number, Map<number, Set<number>>> }>();
  laid.pages.forEach((page, p) => {
    for (const t of page.items.filter(isText).filter(isTagged)) {
      const td = up(t.tag, ['TD']);
      if (!td) continue;
      const cell = cells.get(td.id) ?? { row: td.parent!, parts: new Map() };
      cells.set(td.id, cell);
      const part = cell.parts.get(t.tag) ?? new Map<number, Set<number>>();
      cell.parts.set(t.tag, part);
      const baselines = part.get(p) ?? new Set<number>();
      part.set(p, baselines);
      baselines.add(t.baseline);
    }
  });
  const rowStarts = new Map<number, number[]>();
  for (const { row, parts } of cells.values()) {
    const pages = [...parts.values()].flatMap((part) => [...part.keys()]);
    rowStarts.set(row, [...(rowStarts.get(row) ?? []), Math.min(...pages)]);
    const elements = [...parts.entries()].sort(([a], [b]) => a - b);
    elements.forEach(([id, part], k) => {
      const counts = [...part.entries()].sort(([a], [b]) => a - b).map(([, baselines]) => baselines.size);
      const total = counts.reduce((sum, n) => sum + n, 0);
      if (counts.length > 1 && total >= 2) {
        expect(counts[0]).toBeGreaterThanOrEqual(2);
        expect(counts[counts.length - 1]).toBeGreaterThanOrEqual(2);
      }
      const tag = laid.tags.find((t) => t.id === id)!;
      const next = elements[k + 1];
      if (tag.type === 'H1' || tag.type === 'H2') {
        expect(next).toBeDefined();
        expect(Math.min(...next![1].keys())).toBe(Math.max(...part.keys()));
      }
    });
  }
  for (const starts of rowStarts.values()) expect(new Set(starts).size).toBe(1);

  const count = (type: string): number => laid.tags.filter((t) => t.type === type).length;
  expect(count('Table')).toBe(1);
  expect(count('TR')).toBe(header + rows);
  expect(count('TH')).toBe(header * COLUMNS.length);
  expect(count('TD')).toBe(rows * COLUMNS.length);
}

const HDR = HEADER_TEXTS[0]!;
const HDR2 = HEADER_TEXTS.flat();

describe('table splitRows, a row kept with what stands before it is cut where it stands', () => {
  it('below the header rows: the header and the first 37 lines stay on the first page', () => {
    const content = [invoice([item(1, 60)])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR, '1', ...numbered('Line', 37)],
      [...HDR, ...numbered('Line', 23, 38)],
    ]);
    checkCut(laid, content, { rows: 1 });
  });

  it('below a heading and the header rows', () => {
    const content = [remarks(), invoice([item(1, 60)])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [HEADING, ...HDR, '1', ...numbered('Line', 35)],
      [...HDR, ...numbered('Line', 25, 36)],
    ]);
    checkCut(laid, content, { rows: 1 });
  });

  it('below a group kept with the next block, whose first line no longer stands alone at the end of the page', () => {
    const content = [group(TERMS.map(one), { keepWithNext: true }), invoice([item(1, 60)])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...TERMS, ...HDR, '1', ...numbered('Line', 35)],
      [...HDR, ...numbered('Line', 25, 36)],
    ]);
    checkCut(laid, content, { rows: 1, kept: TERMS });
  });

  it('below a heading, in a table without header rows', () => {
    const content = [remarks(), invoice([item(1, 60)], { header: 0 })];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [HEADING, '1', ...numbered('Line', 36)],
      numbered('Line', 24, 37),
    ]);
    checkCut(laid, content, { header: 0, rows: 1 });
  });

  it('below a heading in a group kept together and with the next block', () => {
    const content = [group([remarks()], { keepTogether: true, keepWithNext: true }), invoice([item(1, 60)])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [HEADING, ...HDR, '1', ...numbered('Line', 35)],
      [...HDR, ...numbered('Line', 25, 36)],
    ]);
    checkCut(laid, content, { rows: 1 });
  });

  it('below two header rows, which are never cut', () => {
    const content = [invoice([item(1, 60)], { header: 2 })];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR2, '1', ...numbered('Line', 35)],
      [...HDR2, ...numbered('Line', 25, 36)],
    ]);
    checkCut(laid, content, { header: 2, rows: 1 });
  });

  it('in a framed table, closed at the cut as any cut row is', () => {
    const rules: TableRules = { width: 0.4, color: '#000000', frame: true, vertical: true };
    const content = [invoice([item(1, 60)], { rules })];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR, '1', ...numbered('Line', 37)],
      [...HDR, ...numbered('Line', 23, 38)],
    ]);
    checkCut(laid, content, { rows: 1 });
    // The frame is closed at the bottom of the first piece: a horizontal line below its last line.
    const lowest = Math.max(...topDown(laid.pages[0]!).map((t) => t.baseline));
    const closing = laid.pages[0]!.items.filter((i) => i.kind === 'line' && i.y1 === i.y2 && i.y1 > lowest);
    expect(closing).toHaveLength(1);
  });

  it('in the content of a beside block, with the side on the page where the table starts', () => {
    const side = one('Paid');
    const content = [beside({ width: 60, gap: 10, side, content: [invoice([item(1, 60)])] })];
    const laid = lay(content);
    const pages = textsOf(laid);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('Paid');
    expect(pages[0]!.filter((t) => t !== 'Paid')).toEqual([...HDR, '1', ...numbered('Line', 37)]);
    expect(pages[1]).toEqual([...HDR, ...numbered('Line', 23, 38)]);
    checkCut(laid, content, { rows: 1 });
  });

  it('with keepLastRows: a first row that the last rows kept together do not reach is cut, and they stay together', () => {
    const content = [invoice([item(1, 60), [one('2'), one('Subtotal')], [one('3'), one('Total')]], { keepLastRows: 2 })];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR, '1', ...numbered('Line', 37)],
      [...HDR, ...numbered('Line', 23, 38), '2', 'Subtotal', '3', 'Total'],
    ]);
    checkCut(laid, content, { rows: 3 });
    // A table with one row keeps no rows together with keepLastRows: 2, nor does any table with keepLastRows: 1: the
    // row is cut as without the option.
    const alone = lay([invoice([item(1, 60)])]);
    expect(lay([invoice([item(1, 60)], { keepLastRows: 2 })])).toEqual(alone);
    expect(lay([invoice([item(1, 60)], { keepLastRows: 1 })])).toEqual(alone);
    expect(textsOf(lay([invoice([item(1, 60), [one('2'), one('Total')]], { keepLastRows: 1 })]))).toEqual([
      [...HDR, '1', ...numbered('Line', 37)],
      [...HDR, ...numbered('Line', 23, 38), '2', 'Total'],
    ]);
  });

  it('a row that would fit a page whole is cut too, as a row that is not kept', () => {
    const content = [invoice([item(1, 45)])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR, '1', ...numbered('Line', 37)],
      [...HDR, ...numbered('Line', 8, 38)],
    ]);
    checkCut(laid, content, { rows: 1 });
  });

  it('a note of 2,000 characters below a heading, with less room than it needs', () => {
    const content = [remarks(), noteTable()];
    const laid = lay(content, 450);
    const pages = textsOf(laid);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.slice(0, 4)).toEqual([HEADING, ...HDR, '1']);
    expect(words(pages[0]!.slice(4))).toEqual(NOTE.slice(0, 187));
    expect(pages[1]!.slice(0, 2)).toEqual(HDR);
    expect(words(pages[1]!.slice(2))).toEqual(NOTE.slice(187));
    checkCut(laid, content, { rows: 1 });
  });

  it('a cell that cannot be cut starts on the page of its row, whole', () => {
    // The second cell has three lines: widow and orphan control leave it no cut, but it fits whole in the first piece.
    const content = [invoice([[lines(numbered('Line', 60)), lines(numbered('Note', 3))]])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR, 'Line 1', 'Note 1', 'Line 2', 'Note 2', 'Line 3', 'Note 3', ...numbered('Line', 34, 4)],
      [...HDR, ...numbered('Line', 23, 38)],
    ]);
    checkCut(laid, content, { rows: 1 });
  });

  it('keeps widow and orphan control inside the cell at the cut', () => {
    // 37 lines would fit, but the last line would stand alone on the next page.
    const content = [invoice([item(1, 38)])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR, '1', ...numbered('Line', 36)],
      [...HDR, 'Line 37', 'Line 38'],
    ]);
    checkCut(laid, content, { rows: 1 });
  });

  it('keeps a heading in the cell with the line after it at the cut', () => {
    const terms = heading(2, ['Terms'], { weight: 400, ...LINE });
    const content = [invoice([[one('1'), group([lines(numbered('Line', 36)), terms, lines(numbered('Term', 10))])]])];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([
      [...HDR, '1', ...numbered('Line', 36)],
      [...HDR, 'Terms', ...numbered('Term', 10)],
    ]);
    checkCut(laid, content, { rows: 1 });
  });

  it('a row whose text lines are followed by blank lines is cut between its text lines', () => {
    // Ten lines of text, 60 line breaks, then one more line: the cut falls before the tenth line, the last one that
    // the blank lines after it stay with.
    const content = [invoice(blankLines(numbered('Line', 10), 60))];
    const laid = lay(content);
    expect(textsOf(laid)).toEqual([[...HDR, '1', ...numbered('Line', 9)], [...HDR, 'Line 10'], [...HDR, 'z']]);
  });

  it("gives the same pages with leading 'between'", () => {
    const cases: { content: Block[]; header?: number; used?: number }[] = [
      { content: [invoice([item(1, 60)])] },
      { content: [remarks(), invoice([item(1, 60)])] },
      { content: [group(TERMS.map(one), { keepWithNext: true }), invoice([item(1, 60)])] },
      { content: [remarks(), invoice([item(1, 60)], { header: 0 })], header: 0 },
      { content: [invoice([item(1, 60)], { header: 2 })], header: 2 },
      { content: [remarks(), noteTable()], used: 450 },
    ];
    for (const { content, header, used } of cases) {
      const around = lay(content, used, 'around');
      const between = lay(content, used, 'between');
      expect(around.pages).toHaveLength(2);
      expect(between.pages).toHaveLength(2);
      // The same blocks stand at the top of the first page; the row is cut where the lines of the other model end.
      expect(textsOf(between)[0]!.slice(0, 3)).toEqual(textsOf(around)[0]!.slice(0, 3));
      checkCut(between, content, { header, rows: 1, kept: TERMS });
    }
  });

  it('a group kept together cannot hold such a table, so no keep around the row is given up', () => {
    for (const keepTogether of [true, 'ifFits'] as const) {
      expect(() => lay([group([remarks(), invoice([item(1, 60)])], { keepTogether })])).toThrow(
        'a table with splitRows may not stand in a group with keepTogether',
      );
    }
  });
});

describe('table splitRows, documents in which no kept row is cut where it stands keep their bytes', () => {
  const bytes = async (content: Block[], used?: number): Promise<{ pages: number; hash: string }> => {
    const { pdf, pageCount } = await render(documentOf(content, used), { fonts });
    return { pages: pageCount, hash: pinnedHash(pdf) };
  };

  it('a kept run that starts the page drops its ordinary spacers first and is laid out as before', { timeout: 60_000 }, async () => {
    const plain = (): Block => heading(2, [HEADING], LINE);
    const got = [
      // A heading, an ordinary spacer and the table at the top of the document: without the spacer the row fits.
      await bytes([plain(), spacer(30), invoice([item(1, 50)])], 0),
      // The same after a page break, and after the run has moved to a new page.
      await bytes([lines(numbered('Intro', 3)), pageBreak(), plain(), spacer(30), invoice([item(1, 50)])], 0),
      await bytes([plain(), spacer(30), invoice([item(1, 50)])], 700),
      // A group kept with the next block, then an ordinary spacer.
      await bytes([group([one(TERMS[0]!)], { keepWithNext: true }), spacer(30), invoice([item(1, 50)])], 0),
    ];
    expect(got).toEqual([
      { pages: 1, hash: '5bf36a581ae1811ae4b9d4181370d81325258e32cd1da6ac7d9bb6c5c89eb065' },
      { pages: 2, hash: 'd5d52e3cc30ed6afe40d9cdde331b6e9135874423196409c4cfa7dc29dc76080' },
      { pages: 2, hash: '6e0e2149871c799234f9f316441d33e3e6f1ab30f50e0e511cda00086d036d47' },
      { pages: 1, hash: '77a248d5962b4b6023086204804b3540a5342594a08389fb7cd2014f385568b3' },
    ]);
  });

  it('a row with one or two text lines, then blank lines, has no cut and moves as before', { timeout: 60_000 }, async () => {
    // A blank line stays with the line before it, and the first two and last two lines of a paragraph stay together:
    // no cut is left, so the row moves with the header rows and is cut on the next page, where they start it.
    const got = [
      await bytes([invoice(blankLines(['a'], 60))]),
      await bytes([invoice(blankLines(['a', 'b'], 60))]),
      await bytes([invoice(blankLines(['a'], 600))]),
      await bytes([invoice(blankLines(['a', 'b'], 600))]),
    ];
    expect(got).toEqual([
      { pages: 3, hash: 'a65d654a55b6555f0c47c1262329b6f59c4dee773c7c24d5f1d7b2806a8bb9c3' },
      { pages: 3, hash: 'd83769d761beb37f474dc9ffd584850786c32179484cd39025faba1c3dec7aa2' },
      { pages: 13, hash: '84d3833e41b0ff3f630e5947f7a3a89fe07ca5e455134ad4a37ac2d7ff6d015e' },
      { pages: 13, hash: '13fa9c468d7fe9e9c2921f31c06993a24edf1c427c23b7dff80d227594acb76f' },
    ]);
  });

  // Pinned as laid out before a kept row was cut where it stands.
  it('render to the bytes they had before', { timeout: 60_000 }, async () => {
    const got = [
      // keepLastRows reaches the first row: it moves with the header rows and is cut on the next page.
      await bytes([invoice([item(1, 60), [one('2'), one('Total')]], { keepLastRows: 2 })]),
      // The last rows kept together: the long row moves with the row before it.
      await bytes([invoice([[one('1'), one('Delivery')], [one('2'), one('Subtotal')], item(3, 60)], { keepLastRows: 2 })]),
      // Room for the header rows and one line only.
      await bytes([invoice([item(1, 60)])], 704),
      // A cell of three lines that fits nowhere in the room left.
      await bytes([invoice([[lines(numbered('Line', 60)), lines(numbered('Note', 3))]])], 690),
      // Neither header rows nor a heading: the row is cut where it stands, as it was.
      await bytes([table({ columns: COLUMNS, rows: [[one('1'), one('Delivery')]] }), spacer(20), invoice([item(1, 60)], { header: 0 })]),
      // A note of 2,000 characters below a heading that fits in the room left.
      await bytes([remarks(), noteTable()]),
    ];
    expect(got).toEqual([
      { pages: 3, hash: '7ae490333de46fb05a98b60a5efd4940e47941960b9b6226957ec1ce6eecfdd2' },
      { pages: 3, hash: 'a1af1d35982bc40db8e6fa7099f91ca34007fd154f52ded44f0cd8b2a379c2cb' },
      { pages: 3, hash: '40d55d7bbf8a30044ac7c22eeb261c072a618a5a9250ac1baa36196085496a7d' },
      { pages: 3, hash: '05f7e016f62502afe5d333239e2d336fbab6b0638bbcdd4615f82bdeaa90ed18' },
      { pages: 2, hash: '35b8db308d28f27987e15cb17269275d7f8cbf8dae03ef45f9132cfdc809f7ac' },
      { pages: 1, hash: '31c189e9be21d41f37429f7cb31d77e91ce900e92151cc3801ab7ffe3b52d4d1' },
    ]);
  });
});
