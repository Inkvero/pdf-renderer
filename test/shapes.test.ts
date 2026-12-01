// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import {
  box,
  checkbox,
  grid,
  group,
  line,
  mm,
  pageCount,
  pageNumber,
  paragraph,
  placed,
  render,
  section,
  spacer,
  table,
} from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf, need, wordBoxes } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type LineItem = Extract<Item, { kind: 'line' }>;
type RectItem = Extract<Item, { kind: 'rect' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt: 11 lines of 14 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };

const documentOf = (content: Block[], page: Partial<PageSetup> = {}, style: object = STYLE): DocumentNode => ({
  meta: { title: 'Formen', author: 'Example Author', lang: 'de', creationDate: '2026-11-30' },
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
const linesOf = (page: Page): LineItem[] => page.items.filter((i): i is LineItem => i.kind === 'line');
const rectsOf = (page: Page): RectItem[] => page.items.filter((i): i is RectItem => i.kind === 'rect');
const find = (page: Page, text: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === text);
  if (!found) throw new Error(`no text item ${JSON.stringify(text)} on the page`);
  return found;
};
const right = (t: TextItem): number => t.x + book.measure(t.face, t.text, t.size, t.features);
/** The text of each line of a page, top to bottom, runs joined. */
const textLines = (page: Page): string[] => {
  const out: { baseline: number; text: string }[] = [];
  for (const item of textsOf(page)) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.baseline - item.baseline) < 0.01) last.text += item.text;
    else out.push({ baseline: item.baseline, text: item.text });
  }
  return out.map((l) => l.text);
};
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

const STROKE = { width: 1, color: '#336699' };

describe('box', () => {
  it('stacks its content in the inner width and draws a frame around it', () => {
    const [page] = lay([box([p('Eins'), p('Zwei')], { stroke: STROKE, inset: 6 })]).pages;
    const [frame] = rectsOf(page!);
    expect(frame).toMatchObject({ x: 20, y: 20, width: 260, height: 2 * 14 + 12, stroke: STROKE, artifact: 'layout' });
    expect(frame).not.toHaveProperty('radius');
    expect(find(page!, 'Eins').x).toBe(26);
    expect(find(page!, 'Eins').baseline).toBeCloseTo(baselineAt(26), 9);
    expect(find(page!, 'Zwei').baseline).toBeCloseTo(baselineAt(40), 9);
  });

  it('gives the frame a radius when one is set and none when there is no stroke', () => {
    const [page] = lay([box([p('Eins')], { stroke: STROKE, radius: 5 }), box([p('Zwei')], { radius: 5, inset: 3 })]).pages;
    const frames = rectsOf(page!);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ x: 20, y: 20, width: 260, height: 14, radius: 5 });
    // The second box has no frame and still takes its place, content at the inset.
    expect(find(page!, 'Zwei').x).toBe(23);
    expect(find(page!, 'Zwei').baseline).toBeCloseTo(baselineAt(34 + 3), 9);
  });

  it('lays content out in the width left by the inset and wraps there', () => {
    const word = 'Wortwortwortwortwort';
    const text = Array.from({ length: 5 }, () => word).join(' ');
    const [page] = lay([box([p(text)], { stroke: STROKE, inset: 30 })]).pages;
    const items = textsOf(page!);
    expect(items.length).toBeGreaterThan(1);
    for (const t of items) {
      expect(t.x).toBeGreaterThanOrEqual(50 - 1e-9);
      expect(right(t)).toBeLessThanOrEqual(250 + 1e-6);
    }
    const [frame] = rectsOf(page!);
    expect(frame!.height).toBe(items.length * 14 + 60);
  });

  it('uses the page spaceAfter rule between its blocks and none after the last', () => {
    const [page] = lay([box([p('Eins'), p('Zwei')], { stroke: STROKE })], {}, { ...STYLE, spaceAfter: 6 }).pages;
    expect(rectsOf(page!)[0]!.height).toBe(14 + 6 + 14);
    expect(find(page!, 'Zwei').baseline).toBeCloseTo(baselineAt(40), 9);
  });

  it('adds the page spaceAfter after itself like a paragraph', () => {
    const [page] = lay([box([p('Eins')]), p('Danach')], {}, { ...STYLE, spaceAfter: 6 }).pages;
    expect(find(page!, 'Danach').baseline).toBeCloseTo(baselineAt(40), 9);
  });

  it('keeps the normal tags of its content under the current parent and adds none of its own', () => {
    const laidOut = lay([section([box([p('Eins')], { stroke: STROKE })])]);
    expect(laidOut.tags.map((t) => [t.type, t.parent])).toEqual([['Document', null], ['Sect', 0], ['P', 1]]);
    const item = find(laidOut.pages[0]!, 'Eins');
    expect(item).toMatchObject({ tag: 2 });
    expect(rectsOf(laidOut.pages[0]!)[0]).not.toHaveProperty('tag');
  });

  it('moves whole to the next page when it does not fit', () => {
    const fillers = Array.from({ length: 8 }, (_, i) => p(`Zeile ${i + 1}`));
    const laidOut = lay([...fillers, box([p('A'), p('B'), p('C'), p('D')], { stroke: STROKE })]);
    expect(laidOut.pages).toHaveLength(2);
    expect(textLines(laidOut.pages[0]!)).toHaveLength(8);
    expect(textLines(laidOut.pages[1]!)).toEqual(['A', 'B', 'C', 'D']);
    expect(rectsOf(laidOut.pages[1]!)[0]).toMatchObject({ y: 20, height: 56 });
  });

  it('is LAYOUT_IMPOSSIBLE with its own path when taller than the page body', () => {
    const tall = Array.from({ length: 12 }, (_, i) => p(`Zeile ${i + 1}`));
    const error = layoutError(() => lay([p('Vorher'), box(tall, { stroke: STROKE })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[1]');
  });

  it('takes the inner width of a table cell', () => {
    const [page] = lay([
      table({ columns: [{ width: 100 }, { fr: 1 }], inset: 4, rows: [[box([p('Innen')], { stroke: STROKE, inset: 2 }), p('Rechts')]] }),
    ]).pages;
    expect(rectsOf(page!)[0]).toMatchObject({ x: 24, y: 24, width: 92, height: 18 });
    expect(find(page!, 'Innen').x).toBe(26);
  });

  it('is an artifact of pagination inside a header', () => {
    const header = { offset: 4, content: [box([p('Kopf')], { stroke: STROKE })] };
    const [page] = lay([p('Text')], { header, margins: { top: 40, right: 20, bottom: 20, left: 20 } }).pages;
    expect(rectsOf(page!)[0]).toMatchObject({ artifact: 'pagination', x: 20, y: 4, width: 260, height: 14 });
    expect(find(page!, 'Kopf')).toMatchObject({ artifact: 'pagination' });
  });
});

describe('line', () => {
  it('spans the body width without a width and sits in the middle of its thickness', () => {
    const [page] = lay([p('Davor'), line(), p('Danach')]).pages;
    expect(linesOf(page!)).toEqual([{ kind: 'line', x1: 20, y1: 34.25, x2: 280, y2: 34.25, thickness: 0.5, color: '#000000', artifact: 'layout' }]);
    expect(find(page!, 'Danach').baseline).toBeCloseTo(baselineAt(34.5), 9);
  });

  it('takes its width, thickness and colour, and the spaceAfter of a paragraph', () => {
    const [page] = lay([line({ width: 100, thickness: 2, color: '#cc0000' }), p('Danach')], {}, { ...STYLE, spaceAfter: 6 }).pages;
    expect(linesOf(page!)[0]).toMatchObject({ x1: 20, x2: 120, y1: 21, y2: 21, thickness: 2, color: '#cc0000' });
    expect(find(page!, 'Danach').baseline).toBeCloseTo(baselineAt(28), 9);
  });

  it('spans the inner width of a box and a cell', () => {
    const [page] = lay([box([line()], { inset: 10 }), grid({ columns: [{ width: 80 }], cells: [[line()]] })]).pages;
    const [inBox, inCell] = linesOf(page!);
    expect([inBox!.x1, inBox!.x2]).toEqual([30, 270]);
    expect([inCell!.x1, inCell!.x2]).toEqual([20, 100]);
  });

  it('refuses a width beyond the column', () => {
    const error = layoutError(() => lay([line({ width: 400 })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[0]');
  });
});

describe('checkbox', () => {
  it('draws an unchecked square of 4 mm and nothing else, without a tag', () => {
    const laidOut = lay([checkbox()]);
    const page = laidOut.pages[0]!;
    expect(page.items).toEqual([
      { kind: 'rect', x: 20, y: 20, width: mm(4), height: mm(4), stroke: { width: 0.5, color: '#000000' }, artifact: 'layout' },
    ]);
    expect(laidOut.tags).toHaveLength(1);
  });

  it('draws two diagonals inside the square when checked', () => {
    const [page] = lay([checkbox({ size: 10, checked: true }), checkbox({ size: 10 })]).pages;
    expect(rectsOf(page!)).toHaveLength(2);
    const diagonals = linesOf(page!);
    expect(diagonals).toHaveLength(2);
    for (const d of diagonals) {
      expect(d).toMatchObject({ thickness: 0.5, color: '#000000', artifact: 'layout' });
      for (const x of [d.x1, d.x2]) expect(x).toBeGreaterThan(20);
      for (const x of [d.x1, d.x2]) expect(x).toBeLessThan(30);
      for (const y of [d.y1, d.y2]) expect(y).toBeGreaterThan(20);
      for (const y of [d.y1, d.y2]) expect(y).toBeLessThan(30);
    }
    expect(diagonals[0]!.x1).not.toBe(diagonals[1]!.x1);
  });

  it('puts the first baseline of the label on the bottom edge of the square, tagged P', () => {
    const laidOut = lay([checkbox({ size: 12, label: ['Einverstanden'] }), p('Danach')]);
    const page = laidOut.pages[0]!;
    const [square] = rectsOf(page);
    const label = find(page, 'Einverstanden');
    expect(Math.abs(label.baseline - (square!.y + square!.height))).toBeLessThanOrEqual(1);
    expect(label.x).toBeCloseTo(20 + 12 + 6, 9);
    expect(label).toMatchObject({ tag: 1 });
    expect(laidOut.tags[1]).toMatchObject({ type: 'P', parent: 0 });
    // The label moves down so that its first baseline is on the edge: the fragment is the label's height plus that.
    expect(find(page, 'Danach').baseline).toBeCloseTo(baselineAt(20 + (12 - baselineAt(0)) + 14), 9);
  });

  it('moves the square down when the label is large', () => {
    const [page] = lay([checkbox({ size: 6, label: [{ text: 'Gross', size: 20 }] })]).pages;
    const [square] = rectsOf(page!);
    expect(Math.abs(find(page!, 'Gross').baseline - (square!.y + square!.height))).toBeLessThanOrEqual(1);
    expect(square!.y).toBeGreaterThan(20);
  });

  it('wraps a long label in the width right of the square and gap, and grows taller', () => {
    const text = Array.from({ length: 12 }, (_, i) => `Wort${i + 1}`).join(' ');
    const [page] = lay([checkbox({ size: 10, label: [text] }), p('Danach')]).pages;
    const rows = textLines(page!);
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.at(-1)).toBe('Danach');
    for (const t of textsOf(page!)) expect(right(t)).toBeLessThanOrEqual(280 + 1e-6);
    const labelItems = textsOf(page!).filter((t) => t.text !== 'Danach');
    for (const t of labelItems) expect(t.x).toBeGreaterThanOrEqual(35 - 1e-9);
    // The first baseline sits on the square's bottom edge, so the label is as tall as its lines.
    expect(find(page!, 'Danach').baseline).toBeCloseTo(baselineAt(20 + (rows.length - 1) * 14), 9);
  });

  it('is refused when the label has no room', () => {
    const error = layoutError(() => lay([grid({ columns: [{ width: 12 }], cells: [[checkbox({ size: 10, label: ['Text'] })]] })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
  });
});

describe('placed', () => {
  const block = (extra: object = {}): Block =>
    placed({ x: 100, y: 60, width: 120, height: 50, content: [p('Platziert'), p('Zweite Zeile')], ...extra });

  it('draws its content at the page position, margins ignored, on page 1 only', () => {
    const laidOut = lay([block(), ...Array.from({ length: 14 }, (_, i) => p(`Zeile ${i + 1}`))]);
    expect(laidOut.pages).toHaveLength(2);
    const first = find(laidOut.pages[0]!, 'Platziert');
    expect(first.x).toBe(100);
    expect(first.baseline).toBeCloseTo(baselineAt(60), 9);
    expect(find(laidOut.pages[0]!, 'Zweite Zeile').baseline).toBeCloseTo(baselineAt(74), 9);
    expect(textsOf(laidOut.pages[1]!).some((t) => t.text === 'Platziert')).toBe(false);
  });

  it('never moves the flow, adds no page and no space', () => {
    const [page] = lay([block(), p('Fluss')]).pages;
    expect(find(page!, 'Fluss').baseline).toBeCloseTo(baselineAt(20), 9);
    expect(find(page!, 'Fluss').x).toBe(20);
    expect(lay([block()]).pages).toHaveLength(1);
    expect(lay([block({ pages: 'all' })]).pages).toHaveLength(1);
  });

  it('is tagged in document order, where it stands in the tree', () => {
    const laidOut = lay([p('Eins'), block(), p('Drei')]);
    expect(laidOut.tags.map((t) => t.type)).toEqual(['Document', 'P', 'P', 'P', 'P']);
    expect(find(laidOut.pages[0]!, 'Eins')).toMatchObject({ tag: 1 });
    expect(find(laidOut.pages[0]!, 'Platziert')).toMatchObject({ tag: 2 });
    expect(find(laidOut.pages[0]!, 'Zweite Zeile')).toMatchObject({ tag: 3 });
    expect(find(laidOut.pages[0]!, 'Drei')).toMatchObject({ tag: 4 });
  });

  it('is allowed in a section and in a group and goes under the section tag', () => {
    const laidOut = lay([section([group([block()], { keepTogether: true }), p('Fluss')])]);
    expect(laidOut.tags.map((t) => [t.type, t.parent])).toEqual([['Document', null], ['Sect', 0], ['P', 1], ['P', 1], ['P', 1]]);
    expect(laidOut.pages).toHaveLength(1);
  });

  it('with pages all draws tagged on page 1 and as untagged artifacts afterwards', () => {
    const laidOut = lay([block({ pages: 'all' }), ...Array.from({ length: 14 }, (_, i) => p(`Zeile ${i + 1}`))]);
    expect(laidOut.pages).toHaveLength(2);
    const [one, two] = laidOut.pages.map((page) => find(page, 'Platziert'));
    expect(one).toMatchObject({ tag: 1 });
    expect(two).toMatchObject({ artifact: 'layout', x: 100 });
    expect(two).not.toHaveProperty('tag');
    expect(two!.baseline).toBe(one!.baseline);
    expect(laidOut.tags.filter((t) => t.type === 'P')).toHaveLength(2 + 14);
  });

  it('resolves page tokens on every page it is drawn on', () => {
    const laidOut = lay([
      placed({ x: 100, y: 60, width: 150, height: 20, pages: 'all', content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount()])] }),
      ...Array.from({ length: 14 }, (_, i) => p(`Zeile ${i + 1}`)),
    ]);
    const shown = laidOut.pages.map((page) => textsOf(page).filter((t) => t.x >= 100 && t.baseline < 80).map((t) => t.text).join(''));
    expect(shown).toEqual(['Seite 1 von 2', 'Seite 2 von 2']);
  });

  it('is LAYOUT_IMPOSSIBLE with its own path when the content is taller than its height', () => {
    const error = layoutError(() => lay([p('Vorher'), block({ height: 20 })]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.details.path).toBe('content[1]');
    // Exactly as tall as its height is fine.
    expect(() => lay([block({ height: 28 })])).not.toThrow();
  });

  it('wraps its content in its own width', () => {
    const text = Array.from({ length: 10 }, () => 'Wortwort').join(' ');
    const [page] = lay([placed({ x: 100, y: 60, width: 90, height: 150, content: [p(text)] })]).pages;
    for (const t of textsOf(page!)) expect(right(t)).toBeLessThanOrEqual(190 + 1e-6);
    expect(textLines(page!).length).toBeGreaterThan(1);
  });

  it('is refused inside a table cell, a grid cell, a box, another placed block and a band', () => {
    const inner = placed({ x: 0, y: 0, width: 10, height: 10, content: [] });
    const invalid = (content: Block[], page: object = {}): string => {
      const error = layoutError(() => validateDocument(documentOf(content, page)));
      expect(error.code).toBe('DOCUMENT_INVALID');
      return error.details.path as string;
    };
    expect(invalid([table({ columns: [{ fr: 1 }], rows: [[inner]] })])).toBe('content[0].rows[0][0]');
    expect(invalid([grid({ columns: [{ fr: 1 }], cells: [[group([inner])]] })])).toBe('content[0].cells[0][0].content[0]');
    expect(invalid([box([p('x'), inner])])).toBe('content[0].content[1]');
    expect(invalid([box([group([inner])])])).toBe('content[0].content[0].content[0]');
    expect(invalid([placed({ x: 0, y: 0, width: 10, height: 10, content: [inner] })])).toBe('content[0].content[0]');
    expect(invalid([p('x')], { header: { content: [inner] } })).toBe('page.header.content[0]');
  });
});

describe('natural width', () => {
  /** An auto column next to a fr column: the auto column is as wide as its widest cell. */
  const columnWidth = (cell: Block): number => {
    const [page] = lay([table({ columns: [{ auto: true }, { fr: 1 }], inset: 0, rows: [[cell, p('Rest')]] })]).pages;
    return find(page!, 'Rest').x - 20;
  };

  it('is the widest content plus both insets for a box', () => {
    const text = book.measure(book.face('Inter', 400, false), 'Eine Zeile', 10);
    expect(columnWidth(box([p('Eine Zeile'), p('Kurz')], { inset: 5 }))).toBeCloseTo(text + 10, 6);
    expect(columnWidth(box([], { inset: 5 }))).toBeCloseTo(10, 9);
  });

  it('is the width of a line, or 0 without one', () => {
    expect(columnWidth(line({ width: 70 }))).toBeCloseTo(70, 9);
    expect(columnWidth(line())).toBe(0);
  });

  it('is the square, the gap and the label for a checkbox', () => {
    const label = book.measure(book.face('Inter', 400, false), 'Bestaetigt', 10);
    expect(columnWidth(checkbox({ size: 10, label: ['Bestaetigt'] }))).toBeCloseTo(10 + 5 + label, 6);
    expect(columnWidth(checkbox({ size: 10 }))).toBeCloseTo(10, 9);
  });
});

describe('bands', () => {
  it('may hold a line, a box and a checkbox', () => {
    const margins = { top: 60, right: 20, bottom: 60, left: 20 };
    const header = { offset: 4, content: [box([p('Kopf')], { stroke: STROKE }), line()] };
    const footer = { offset: 4, content: [checkbox({ size: 8, checked: true, label: ['Fuss'] })] };
    const [page] = lay([p('Text')], { margins, header, footer }).pages;
    const artifacts = page!.items.filter((i) => 'artifact' in i);
    expect(artifacts.every((i) => 'artifact' in i && i.artifact === 'pagination')).toBe(true);
    expect(rectsOf(page!)).toHaveLength(2);
    expect(linesOf(page!)).toHaveLength(3);
    expect(page!.items.filter((i) => 'tag' in i)).toHaveLength(1);
  });
});

/** The text of every content stream of a PDF, inflated. */
const streamsOf = (pdf: Uint8Array): string => {
  const text = Buffer.from(pdf).toString('latin1');
  const out: string[] = [];
  for (const m of text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      out.push(inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1'));
    } catch {
      // Not a deflated stream: fonts and the like.
    }
  }
  return out.join('\n');
};

describe('render, shapes', () => {
  it('writes rounded and plain frames, lines and a checkbox into a valid multi-page PDF', { timeout: 90_000 }, async ({ skip }) => {
    const result = await render(
      documentOf([
        placed({ x: 100, y: 120, width: 150, height: 30, pages: 'all', content: [paragraph(['Entwurf ', pageNumber()])] }),
        box([p('Rund')], { stroke: STROKE, radius: 6, inset: 4 }),
        box([p('Eckig')], { stroke: { width: 2, color: '#000000' }, inset: 2 }),
        line({ thickness: 1 }),
        checkbox({ size: 9, checked: true, label: ['Gelesen'] }),
        checkbox({ size: 9, label: ['Offen'] }),
        ...Array.from({ length: 12 }, (_, i) => p(`Zeile ${i + 1}`)),
      ], { header: { offset: 4, content: [line({ thickness: 0.3 })] }, margins: { top: 40, right: 20, bottom: 20, left: 20 } }),
      { fonts },
    );
    expect(result.pageCount).toBe(2);
    const content = streamsOf(result.pdf);
    // Both frames reach the content stream: the rounded one with curve segments, the plain one as a rectangle.
    expect(content).toMatch(/\d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)? c\n/);
    expect(content).toMatch(/ re\n/);
    expect(content).toContain('\n2 w');
    const text = need((await checkPdf(result.pdf)).text, skip, 'pdftotext');
    expect(text).toContain('Gelesen');
    expect(text).toContain('Entwurf 1');
    expect(text).toContain('Entwurf 2');
  });

  it('draws a placed block inside its rectangle on page 1 only, and on every page with pages all', { timeout: 60_000 }, async ({ skip }) => {
    const page: Partial<PageSetup> = { width: mm(210), height: mm(297), margins: { top: 60, right: 60, bottom: 60, left: 60 } };
    const rect = { x: mm(20), y: mm(45), width: mm(85), height: mm(45) };
    const filler = Array.from({ length: 80 }, (_, i) => p(`Fluss ${i + 1}`));
    for (const pages of ['first', 'all'] as const) {
      const result = await render(
        documentOf([placed({ ...rect, pages, content: [p('Absender Beispielweg'), p('Muster GmbH')] }), ...filler], page),
        { fonts },
      );
      expect(result.pageCount).toBeGreaterThan(1);
      const boxes = need(await wordBoxes(result.pdf), skip, 'pdftotext');
      const inside = (b: { xMin: number; xMax: number; yMin: number; yMax: number }): boolean =>
        b.xMin >= rect.x - 0.5 && b.xMax <= rect.x + rect.width + 0.5 && b.yMin >= rect.y - 0.5 && b.yMax <= rect.y + rect.height + 0.5;
      const mine = boxes.filter((b) => ['Absender', 'Beispielweg', 'Muster', 'GmbH'].includes(b.text));
      expect(mine.length).toBeGreaterThan(0);
      for (const b of mine) expect(inside(b)).toBe(true);
      const pagesWith = new Set(mine.map((b) => b.page));
      if (pages === 'first') expect([...pagesWith]).toEqual([1]);
      else expect(pagesWith.size).toBe(result.pageCount);
      // The flow starts at the top margin whatever is placed on the page.
      const first = boxes.find((b) => b.text === 'Fluss' && b.page === 1)!;
      expect(first.yMin).toBeGreaterThanOrEqual(60 - 1);
      expect(first.yMin).toBeLessThanOrEqual(60 + 5);
    }
  });

  it('writes a box inside a table cell and a section after it as a valid PDF', { timeout: 60_000 }, async () => {
    const result = await render(
      documentOf([
        table({ columns: [{ auto: true }, { fr: 1 }], rows: [[box([p('Hinweis')], { stroke: STROKE, radius: 3, inset: 3 }), p('Beschreibung')]] }),
        spacer(10),
        section([p('Ende')]),
      ]),
      { fonts },
    );
    expect(result.pageCount).toBe(2);
    await checkPdf(result.pdf);
  });
});
