// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A line breaks at a space before a middle dot (U+00B7) wherever text is laid out: a paragraph, a heading, a
// table or grid cell, a box, a placed block, the bands, a checkbox label, the content and the side of a
// `beside`; also in right-to-left text. In each the line is exactly as wide as the text up to `Form v2` and the
// dot after it, halfway, so the one break the pair allows decides the lines.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import { beside, box, checkbox, grid, group, heading, paragraph, placed, section, table, text } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const HEBREW = 'Noto Sans Hebrew';
const fonts: FontInput[] = [
  ...basicFixture().fonts,
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
  { family: HEBREW, weight: 700, style: 'normal', data: loadFont('NotoSansHebrew-Bold.ttf') },
];
const book = new FontBook(fonts, { fallbackFonts: [HEBREW] });
const regular = book.face('Inter', 400, false);
const META = { title: 'Sample', author: 'Example Author', lang: 'en', creationDate: '2026-12-10' };
const SIZE = 9;
const MARGIN = 20;

const widthOf = (text: string, size = SIZE): number => book.measure(regular, book.visibleText(text), size, []);

const HEAD = 'Order 2026-0417 \u00b7 Item sample.widget_large \u00b7 Form v2';
const TEXT = `${HEAD} \u00b7 Ref XY 5678`;
/** The width at which the text breaks before the third dot, if a line may break there, and never before `v2`. */
const FIT = (widthOf(HEAD) + widthOf(`${HEAD} \u00b7`)) / 2;

/** The lines of every text on the page: its items grouped by tag and baseline, in the order they stand. */
const linesOnPage = (page: Page): string[] => {
  const rows = new Map<string, { x: number; text: string }[]>();
  for (const item of page.items) {
    if (item.kind !== 'text') continue;
    const key = `${'tag' in item ? item.tag : 'band'}:${item.baseline}`;
    const row = rows.get(key) ?? [];
    row.push({ x: item.x, text: (item as TextItem).text });
    rows.set(key, row);
  }
  return [...rows.values()].map((row) => row.sort((a, b) => a.x - b.x).map((r) => r.text).join('').replace(/\s+/g, ' ').trim());
};

const layOut = (content: Block[], page: Partial<PageSetup> = {}, width = FIT + 2 * MARGIN): string[] => {
  const setup: PageSetup = { width, height: 600, margins: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN }, ...page };
  const doc = validateDocument({
    meta: META,
    page: setup,
    style: { font: 'Inter', size: SIZE },
    content,
  } satisfies DocumentNode);
  const laid = paginate(doc, createLayoutContext(doc, book));
  expect(laid.pages).toHaveLength(1);
  return linesOnPage(laid.pages[0]!);
};

const BROKEN = [HEAD, '\u00b7 Ref XY 5678'];

describe('the pair breaks in every container', () => {
  const containers: [string, () => string[]][] = [
    ['a paragraph', () => layOut([paragraph([TEXT])])],
    ['a heading', () => layOut([heading(2, [TEXT], { size: SIZE, weight: 400 })])],
    ['a section', () => layOut([section([paragraph([TEXT])], { lang: 'de' })])],
    ['a group', () => layOut([group([paragraph([TEXT])])])],
    ['a box with no inset', () => layOut([box([paragraph([TEXT])], { inset: 0 })])],
    ['a box with an inset', () => layOut([box([paragraph([TEXT])], { inset: 6 })], {}, FIT + 2 * MARGIN + 12)],
    ['a table cell', () => layOut([table({ columns: [{ width: FIT }], rows: [[paragraph([TEXT])]], inset: 0 })])],
    ['a table cell with an inset', () => layOut([table({ columns: [{ width: FIT + 6 }], rows: [[paragraph([TEXT])]], inset: 3 })], {}, FIT + 6 + 2 * MARGIN)],
    ['a grid cell', () => layOut([grid({ columns: [{ width: FIT }], cells: [[paragraph([TEXT])]] })])],
    ['a grid cell in a fractional column', () => layOut([grid({ columns: [{ fr: 1 }], cells: [[paragraph([TEXT])]] })])],
    ['a placed block', () => layOut([paragraph(['x']), placed({ x: 30, y: 100, width: FIT, height: 60, content: [paragraph([TEXT])] })]).slice(1)],
    ['a header', () => layOut([paragraph(['x'])], { margins: { top: 60, right: MARGIN, bottom: MARGIN, left: MARGIN }, header: { content: [paragraph([TEXT])] } }).filter((l) => l !== 'x')],
    ['a footer', () => layOut([paragraph(['x'])], { margins: { top: MARGIN, right: MARGIN, bottom: 60, left: MARGIN }, footer: { content: [paragraph([TEXT])] } }).filter((l) => l !== 'x')],
    ['a first-page footer', () => layOut([paragraph(['x'])], { margins: { top: MARGIN, right: MARGIN, bottom: 60, left: MARGIN }, firstFooter: { content: [paragraph([TEXT])] } }).filter((l) => l !== 'x')],
    ['the label of a check box', () => layOut([checkbox({ size: SIZE, label: [TEXT] })], {}, FIT + 1.5 * SIZE + 2 * MARGIN)],
    ['the content of a beside block', () => layOut([beside({ side: paragraph(['x']), width: 40, gap: 10, content: [paragraph([TEXT])] })], {}, FIT + 50 + 2 * MARGIN).filter((l) => l !== 'x')],
    ['the side of a beside block', () => layOut([beside({ side: paragraph([TEXT]), width: FIT, gap: 10, content: [paragraph(['x'])] })], {}, FIT + 10 + 40 + 2 * MARGIN).filter((l) => l !== 'x')],
  ];

  it.each(containers)('breaks before the dot in %s', (_name, lay) => {
    expect(lay()).toEqual(BROKEN);
  });

  it('breaks the same in a text of two runs, the second in bold, the border at the space before the dot', () => {
    expect(layOut([paragraph([`${HEAD} `, text('\u00b7 Ref XY 5678', { weight: 700 })])])).toEqual(BROKEN);
  });
});

describe('a text without the pair keeps its lines in every container', () => {
  const plain = 'Order 2026-0417 \u2022 Item sample.widget_large \u2022 Form v2 \u2022 Ref XY 5678';
  it('breaks a bullet as before, and a dot without a space before it', () => {
    const w = (widthOf('Order 2026-0417 \u2022 Item sample.widget_large \u2022 Form v2') + widthOf('Order 2026-0417 \u2022 Item sample.widget_large \u2022 Form v2 \u2022')) / 2;
    expect(layOut([paragraph([plain])], {}, w + 2 * MARGIN)).toEqual(['Order 2026-0417 \u2022 Item sample.widget_large \u2022 Form v2', '\u2022 Ref XY 5678']);
    const glued = 'Order 2026-0417\u00b7Item sample.widget_large\u00b7Form v2\u00b7Ref XY 5678';
    for (let w2 = 40; w2 < 260; w2 += 13) {
      const lines = layOut([paragraph([glued])], {}, w2 + 2 * MARGIN);
      for (const l of lines.slice(1)) expect(l.startsWith('\u00b7')).toBe(false);
    }
  });
});

describe('the pair in text with right-to-left letters', () => {
  const HE = '\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd';
  const dotsPerLine = (lines: string[]): number[] => lines.map((l) => [...l].filter((ch) => ch === '\u00b7').length);

  it('breaks before the dot in a left-to-right paragraph with a Hebrew part', () => {
    const text = `${HEAD} \u00b7 ${HE}`;
    const lines = layOut([paragraph([text])]);
    expect(dotsPerLine(lines)).toEqual([2, 1]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Form v2');
    expect(lines[1]!.startsWith('\u00b7')).toBe(true);
    expect(lines[0]).not.toContain(HE);
  });

  it('breaks before a dot, and loses none, in a paragraph that starts with Hebrew, at every width', () => {
    // The lines are read in the order they are drawn, which is not the order of the text: a line is compared by its
    // letters. A line that holds the last dot and what follows it, and no more, can only come from a break before
    // that dot.
    const key = (line: string): string => [...line.replace(/ /g, '')].sort().join('');
    const tail = key('\u00b7 Ref XY 5678');
    const t = `${HE} \u00b7 ${HEAD} \u00b7 Ref XY 5678`;
    let found = 0;
    for (let w = 40; w <= 260; w += 0.5) {
      const lines = layOut([paragraph([t])], {}, w + 2 * MARGIN);
      expect(dotsPerLine(lines).reduce((a, b) => a + b, 0)).toBe(4);
      if (lines.length > 1 && key(lines.at(-1)!) === tail) found += 1;
    }
    expect(found).toBeGreaterThan(0);
  });

  it('breaks as in a left-to-right text in a table cell with Hebrew', () => {
    const text = `${HEAD} \u00b7 ${HE}`;
    const lines = layOut([table({ columns: [{ width: FIT }], rows: [[paragraph([text])]], inset: 0 })]);
    expect(dotsPerLine(lines)).toEqual([2, 1]);
    expect(lines[1]!.startsWith('\u00b7')).toBe(true);
  });
});

describe('the pair with a no-break space, after a tab and after a hard line break in blocks', () => {
  it('breaks before the dot after a tab as after a space', () => {
    expect(layOut([paragraph([`${HEAD}\t\u00b7 Ref XY 5678`])])).toEqual(BROKEN);
  });
  it('puts no break between a no-break space and the dot', () => {
    const joined = TEXT.replace(/ \u00b7/g, '\u00a0\u00b7');
    for (const line of layOut([paragraph([joined])]).slice(1)) expect(line.startsWith('\u00b7')).toBe(false);
  });
  it('breaks a text after a hard line break in a box', () => {
    const lines = layOut([box([paragraph([`Form v2\n${TEXT}`])], { inset: 0 })]);
    expect(lines[0]).toBe('Form v2');
    expect(lines.slice(1)).toEqual(BROKEN);
  });
});
