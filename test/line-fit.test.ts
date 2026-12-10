// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A line fits its width with the slack the layout uses wherever it compares lengths. A width made of the
// width of a text and other lengths (a checkbox's square and gap, a box's inset, a column's share) gives
// back a hair less or more than the text when the other lengths are taken off again; the text must not
// break for that. A line wider than its room by clearly more than the slack breaks as before, documents
// whose text did not break for rounding keep their bytes, and no document shapes more characters.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import type { Face } from '../src/fonts.ts';
import { RenderError } from '../src/errors.ts';
import { box, checkbox, choices, grid, group, mm, placed, paragraph, render, table } from '../src/index.ts';
import { createLayoutContext, naturalWidth } from '../src/layout/blocks.ts';
import type { Item, Page } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { breakLines } from '../src/text/lines.ts';
import type { BreakOptions, Line } from '../src/text/lines.ts';
import type { Block, DocumentNode, PageSetup, TextStyle } from '../src/tree.ts';
import { EPSILON } from '../src/units.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** The slack, in points. */
const SLACK = 1e-6;
const SETS = 500;
const BOX_CASES = 300;
const NESTED_CASES = 1_000;
/** Wide enough that no auto column is ever shrunk. */
const WIDE = { width: 14_400, height: 600, margins: { top: 20, right: 20, bottom: 20, left: 20 } };
const META = { title: 'Formular', author: 'Example Author', lang: 'de', creationDate: '2026-12-10' };

const pageOf = (content: Block[], style: TextStyle = { font: 'Inter', size: 10 }, page: PageSetup = WIDE): Page => {
  const doc = validateDocument({ meta: META, page, style: style as DocumentNode['style'], content } satisfies DocumentNode);
  const laidOut = paginate(doc, createLayoutContext(doc, book));
  expect(laidOut.pages).toHaveLength(1);
  return laidOut.pages[0]!;
};

/** The number of lines of each text on the page, in order: a text is one `P`, its lines distinct baselines. */
const linesPerLabel = (page: Page): { text: string; lines: number }[] => {
  const labels = new Map<number, { text: string; baselines: Set<number> }>();
  for (const item of page.items) {
    if (item.kind !== 'text' || !('tag' in item)) continue;
    const label = labels.get(item.tag) ?? { text: '', baselines: new Set<number>() };
    label.text += (label.text ? ' ' : '') + (item as TextItem).text;
    label.baselines.add(item.baseline);
    labels.set(item.tag, label);
  }
  return [...labels.values()].map(({ text, baselines }) => ({ text, lines: baselines.size }));
};

const autoColumns = (count: number) => Array.from({ length: count }, () => ({ auto: true as const }));

/** A small deterministic generator (mulberry32). */
const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const FORM_WORDS = [
  'Verloren', 'Haustier', 'Schlüssel', 'Ja', 'Nein', 'Sonstiges', 'Einzugsermächtigung', 'Wohnungsübergabe',
  'Gefunden', 'Mieter', 'Vermieter', 'Keller', 'Dachboden', 'Briefkasten', 'Zähler', 'Rauchmelder',
];
const LETTERS = 'abcdefghijklmnopqrstuvwxyzäöüßABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ';

const generator = (seed: number) => {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const word = (): string =>
    next() < 0.5 ? pick(FORM_WORDS) : Array.from({ length: int(1, 30) }, () => pick([...LETTERS])).join('');
  const label = (): string => Array.from({ length: pick([1, 1, 1, 2, 3]) }, word).join(' ');
  return { next, int, pick, word, label };
};

interface LabelSet {
  labels: string[];
  style: TextStyle;
  size: number | undefined;
  gutter: number;
  inset: number | undefined;
}

function generate(seed: number): LabelSet {
  const { int, pick, label } = generator(seed);
  return {
    labels: Array.from({ length: int(1, 8) }, label),
    style: { font: 'Inter', size: int(70, 140) / 10, weight: pick([400, 700] as const) },
    size: pick([undefined, mm(3), mm(3.5), mm(4.5), 7.3, 11]),
    gutter: pick([0, mm(2), mm(3), 7.1]),
    inset: pick([undefined, 0, 2, 3.3]),
  };
}

/** The texts of more than one line of a grid and a table of one row in auto columns. */
function brokenLabels(cells: Block[], texts: string[], style: TextStyle, gutter: number, inset: number | undefined): string[] {
  const columns = autoColumns(cells.length);
  const blocks: [string, Block][] = [
    ['grid', grid({ columns, cells: [cells], gutter })],
    ['table', table({ columns, rows: [cells], gutter, ...(inset !== undefined ? { inset } : {}) })],
  ];
  const broken: string[] = [];
  for (const [kind, block] of blocks) {
    const found = linesPerLabel(pageOf([block], style));
    // Nothing lost or reordered; the spaces depend on where lines broke.
    expect(found.map((label) => label.text.replaceAll(' ', ''))).toEqual(texts.map((text) => text.replaceAll(' ', '')));
    for (const label of found) if (label.lines > 1) broken.push(`${kind}: ${label.text}`);
  }
  return broken;
}

it('the slack is the one the layout uses', () => {
  expect(EPSILON).toBe(SLACK);
});

describe('a checkbox label in an auto column', () => {
  const labels = ['Verloren', 'Haustier', 'Schlüssel', 'Ja', 'Nein', 'Sonstiges'];
  const cells = (): Block[] => labels.map((label) => checkbox({ label: [label] }));

  it('stays on one line in a grid', () => {
    const page = pageOf([grid({ columns: autoColumns(labels.length), cells: [cells()], gutter: mm(3) })]);
    expect(linesPerLabel(page)).toEqual(labels.map((text) => ({ text, lines: 1 })));
  });

  it('stays on one line in a table', () => {
    const page = pageOf([table({ columns: autoColumns(labels.length), rows: [cells()], gutter: mm(3) })]);
    expect(linesPerLabel(page)).toEqual(labels.map((text) => ({ text, lines: 1 })));
  });
});

describe('generated checkbox labels in auto columns', () => {
  it(`keep every label of ${SETS} sets on one line, in a grid and in a table`, { timeout: 60_000 }, () => {
    const broken: string[] = [];
    for (let seed = 1; seed <= SETS; seed++) {
      const set = generate(seed);
      const cells = set.labels.map((label) => checkbox({ label: [label], ...(set.size !== undefined ? { size: set.size } : {}) }));
      for (const found of brokenLabels(cells, set.labels, set.style, set.gutter, set.inset)) broken.push(`seed ${seed} ${found}`);
    }
    expect(broken).toEqual([]);
  });
});

describe('generated boxes in auto columns', () => {
  const INSETS = [0, 1.5, 4, 6.029, 7.3];

  it(`keep the text of ${BOX_CASES} cases on one line, in a grid and in a table`, { timeout: 60_000 }, () => {
    const broken: string[] = [];
    for (let seed = 1; seed <= BOX_CASES; seed++) {
      const { int, pick, label } = generator(seed + 10_000);
      const texts = Array.from({ length: int(1, 6) }, label);
      const inset = pick(INSETS);
      const nested = pick([false, true]);
      const cells = texts.map((text): Block => {
        const content = pick([true, false])
          ? paragraph([text])
          : checkbox({ label: [text], size: pick([mm(4), mm(3), 7.3, 11]) });
        return nested ? box([group([box([content], { inset: pick(INSETS) })])], { inset }) : box([content], { inset });
      });
      const style: TextStyle = { font: 'Inter', size: int(70, 140) / 10, weight: pick([400, 700] as const) };
      const found = brokenLabels(cells, texts, style, pick([0, mm(2), 7.1]), pick([undefined, 0, 2, 3.3]));
      for (const text of found) broken.push(`seed ${seed} ${text}`);
    }
    expect(broken).toEqual([]);
  });
});

describe('a text beside a checkbox in a grid nested in an auto column', () => {
  const LABELS = ['Ja', 'Nein', 'Sonstiges', 'Haustier', 'Verloren', 'Schlüssel', 'Mieter', 'Keller'];
  const TEXTS = ['Haustier', 'Name', 'Straße', 'Ort', 'Telefon', 'r Haustier', 'Datum', 'Unterschrift'];
  const A4: PageSetup = { width: 595.28, height: 841.89, margins: { top: 40, right: 40, bottom: 40, left: 40 } };

  it(`stays on one line with the label in ${NESTED_CASES} cases`, { timeout: 60_000 }, () => {
    const { next, pick } = generator(777);
    const word = (): string => Array.from({ length: 2 + Math.floor(next() * 10) }, () => pick([...'abcdefghijklmnopqrstuvwxyzäöüAVWT'])).join('');
    const broken: string[] = [];
    for (let n = 0; n < NESTED_CASES; n++) {
      const label = next() < 0.5 ? pick(LABELS) : word();
      const text = next() < 0.5 ? pick(TEXTS) : word();
      const size = pick([5, 7.3, mm(4), 8.5, 9.9]);
      const inner = grid({
        columns: [{ auto: true }, { fr: 1 }],
        gutter: pick([0, 3, 8.5, 7.1]),
        cells: [[checkbox({ size, label: [label] }), paragraph([text])]],
      });
      const page = pageOf([grid({ columns: [{ auto: true }], cells: [[inner]] })], { font: 'Inter', size: pick([8, 9, 10, 10.5, 11.3]) }, A4);
      for (const found of linesPerLabel(page)) if (found.lines > 1) broken.push(`case ${n}: ${found.text}`);
    }
    expect(broken).toEqual([]);
  });
});

describe('a block given exactly the width of its text', () => {
  const LABELS = ['Ja', 'Nein', 'Sonstiges', 'Haustier', 'Verloren', 'Schlüssel', 'Gefunden', 'Mieter', 'Keller', 'Zähler', 'Rauchmelder', 'Briefkasten'];
  const SIZES = [mm(4), mm(3), 7.3, 11, mm(3.5)];
  const margins = { top: 10, right: 10, bottom: 10, left: 10 };

  it('keeps a checkbox label on one line in the page body, a fixed or fr column, a placed block and a nested grid', { timeout: 60_000 }, () => {
    const broken: string[] = [];
    for (const label of LABELS) {
      for (const size of SIZES) {
        for (const fontSize of [8, 9, 10, 10.5, 11, 12]) {
          const style: TextStyle = { font: 'Inter', size: fontSize };
          const doc = validateDocument({ meta: META, page: { width: 600, height: 600, margins }, style: style as DocumentNode['style'], content: [] });
          const text = naturalWidth(paragraph([label]), createLayoutContext(doc, book));
          // What a caller, or the share of a column, hands over: the square, the gap and the label.
          const exact = size + size * 0.5 + text;
          const cb = checkbox({ size, label: [label] });
          const cases: [string, PageSetup, Block[]][] = [
            ['page body', { width: exact + 20, height: 600, margins }, [cb]],
            ['fixed column', { width: 600, height: 600, margins }, [grid({ columns: [{ width: exact }, { fr: 1 }], cells: [[cb, paragraph(['x'])]] })]],
            ['fr column', { width: exact + 20, height: 600, margins }, [grid({ columns: [{ fr: 1 }], cells: [[cb]] })]],
            ['placed block', { width: 600, height: 600, margins }, [paragraph(['x']), placed({ x: 100, y: 100, width: exact, height: 100, content: [cb] })]],
            ['nested grid', { width: 2000, height: 600, margins }, [grid({ columns: [{ auto: true }], cells: [[grid({ columns: [{ auto: true }, { fr: 1 }], cells: [[paragraph(['A']), cb]] })]] })]],
          ];
          for (const [where, page, content] of cases) {
            for (const found of linesPerLabel(pageOf(content, style, page))) {
              if (found.lines > 1) broken.push(`${where}, ${label}, ${size}, ${fontSize}: ${found.text}`);
            }
          }
        }
      }
    }
    expect(broken).toEqual([]);
  });
});

const regularFace: Face = book.face('Inter', 400, false);
const runOf = (text: string, size = 10) => ({ text, face: regularFace, size, color: '#000000', features: [], lang: 'de' });
const options = (align: BreakOptions['align'] = 'left', hyphenate = false): BreakOptions => ({
  align,
  lineHeight: { em: 1.2 },
  hyphenate,
  book,
  fallback: { face: regularFace, size: 10 },
});
/** The widest line of a text when nothing limits it. */
const naturalOf = (text: string, size = 10): number =>
  Math.max(...breakLines([runOf(text, size)], Infinity, { ...options(), natural: true }).map((line) => line.width));
const linesAt = (text: string, width: number, align: BreakOptions['align'] = 'left', size = 10): Line[] =>
  breakLines([runOf(text, size)], width, options(align));

describe('the slack', () => {
  it('fits a line over its width by less than the slack, and breaks one over it by more', () => {
    for (const text of ['Nein', 'Sonstiges', 'Haustier Verloren']) {
      const natural = naturalOf(text);
      expect(linesAt(text, natural)).toHaveLength(1);
      expect(linesAt(text, natural - 1e-7)).toHaveLength(1);
      expect(linesAt(text, natural - 1e-5)).toHaveLength(2);
      expect(linesAt(text, natural - 0.01)).toHaveLength(2);
    }
  });

  it(`lays out every label of ${SETS} sets on one line at its natural width and up to the slack below it`, { timeout: 60_000 }, () => {
    const broken: string[] = [];
    for (let seed = 1; seed <= SETS; seed++) {
      const set = generate(seed);
      for (const label of set.labels) {
        const size = set.style.size!;
        const natural = naturalOf(label, size);
        for (const width of [natural, natural - 4 * ulp(natural), natural - 5e-7]) {
          if (linesAt(label, width, 'left', size).length > 1) broken.push(`seed ${seed}, ${natural - width} under: ${label}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it('does not move a right or centred line left of its block by more than the slack', { timeout: 60_000 }, () => {
    let worst = 0;
    for (let seed = 1; seed <= SETS; seed++) {
      const set = generate(seed);
      for (const label of set.labels) {
        const size = set.style.size!;
        const natural = naturalOf(label, size);
        for (const under of [0, 1e-7, 5e-7, 9.9e-7]) {
          for (const align of ['right', 'center'] as const) {
            const lines = linesAt(label, natural - under, align, size);
            expect(lines).toHaveLength(1);
            for (const run of lines[0]!.runs) worst = Math.min(worst, run.x);
          }
        }
      }
    }
    expect(worst).toBeLessThan(0);
    expect(worst).toBeGreaterThanOrEqual(-SLACK);
  });
});

/** The distance from a positive number to the next one above. */
const ulp = (x: number): number => 2 ** (Math.floor(Math.log2(x)) - 52);

describe('a cell holding a line fitted within the slack', () => {
  const scanPage: PageSetup = { width: 14_400, height: 2000, margins: { top: 10, right: 10, bottom: 10, left: 10 } };

  it('is not refused as wider than its column', () => {
    const page = pageOf([grid({ columns: [{ width: 32.6443349375 }], cells: [[checkbox({ size: 7.3, label: ['Nein'] })]] })], undefined, A4);
    expect(linesPerLabel(page)).toEqual([{ text: 'Nein', lines: 1 }]);
  });

  it('renders whatever its width near the natural width of the content, in five shapes', { timeout: 60_000 }, () => {
    const LABELS = ['Nein', 'Ja', 'Sonstiges', 'Haustier', 'AVTWAVA', 'fi Wohnung', 'Schlüssel'];
    const refused: string[] = [];
    let layouts = 0;
    for (const label of LABELS) {
      for (const size of [7.3, 5]) {
        for (const inset of [0, 3.3]) {
          for (const fontSize of [10, 7]) {
            const style: TextStyle = { font: 'Inter', size: fontSize };
            const doc = validateDocument({ meta: META, page: scanPage, style: style as DocumentNode['style'], content: [] });
            const text = naturalWidth(paragraph([label]), createLayoutContext(doc, book));
            const shapes: [string, number, (width: number) => Block][] = [
              ['checkbox in a grid', size + size * 0.5 + text, (width) => grid({ columns: [{ width }], cells: [[checkbox({ size, label: [label] })]] })],
              ['checkbox in a table', size + size * 0.5 + text + 2 * inset, (width) => table({ inset, columns: [{ width }], rows: [[checkbox({ size, label: [label] })]] })],
              ['box in a grid', text + 2 * inset + 2 * size, (width) => grid({ columns: [{ width }], cells: [[box([paragraph([label])], { inset: inset + size })]] })],
              ['right-aligned column', text, (width) => grid({ columns: [{ width, align: 'right' }], cells: [[paragraph([label])]] })],
              ['centred column with a box', text + 2 * inset, (width) => grid({ columns: [{ width, align: 'center' }], cells: [[box([paragraph([label])], { inset })]] })],
            ];
            for (const [shape, natural, make] of shapes) {
              for (let k = -12; k <= 12; k++) {
                const width = natural - SLACK + k * ulp(natural);
                layouts++;
                try {
                  pageOf([make(width)], style, scanPage);
                } catch (error) {
                  if (!(error instanceof RenderError)) throw error;
                  refused.push(`${shape}, ${label}, ${size}, ${inset}, ${fontSize}, ${width}: ${error.message}`);
                }
              }
            }
          }
        }
      }
    }
    expect(layouts).toBe(7_000);
    expect(refused).toEqual([]);
  });
});

describe('choices at the slack', () => {
  const size = mm(4);
  const gap = size * 0.5;
  const spacing = size;

  it('keep an item on the line when it is over the rest of it by less than the slack', () => {
    const doc = validateDocument({ meta: META, page: A4, style: { font: 'Inter', size: 10 }, content: [] });
    const ctx = createLayoutContext(doc, book);
    const labels = ['Ja', 'Nein'];
    const [first, second] = labels.map((label) => size + gap + naturalWidth(paragraph([label]), ctx)) as [number, number];
    const squares = (width: number): number => {
      const page = pageOf([grid({ columns: [{ width }], cells: [[choices({ items: labels.map((label) => ({ label: [label] })) })]] })], undefined, A4);
      return new Set(page.items.filter((item) => item.kind === 'rect').map((item) => (item as Extract<Item, { kind: 'rect' }>).y)).size;
    };
    // One line of squares, or two.
    expect(squares(first + spacing + second)).toBe(1);
    expect(squares(first + spacing + second - 5e-7)).toBe(1);
    expect(squares(first + spacing + second - 1e-5)).toBe(2);
  });
});

/** Words of 3 to 11 letters, `length` code units in all, ending in a letter. */
const words = (length: number, seed = 7): string => {
  const next = random(seed);
  const letters = 'abcdefghijklmnopqrstuvwxyzäöüß';
  let text = '';
  while (text.length < length) {
    const n = 3 + Math.floor(next() * 9);
    for (let i = 0; i < n; i++) text += letters[Math.floor(next() * letters.length)];
    text += ' ';
  }
  return `${text.slice(0, length - 1)}x`;
};

const A4: PageSetup = { width: 595.28, height: 841.89, margins: { top: 40, right: 40, bottom: 40, left: 40 } };
const regular = [{ family: 'Inter', weight: 400 as const, style: 'normal' as const, data: loadFont('Inter-Regular.ttf') }];

/** The SHA-256 of the PDF without the version that wrote it, or the code and details of the error it fails with. */
const outcome = async (content: Block[], page: PageSetup = A4, size = 10, maxShapedCharacters?: number, style: Partial<DocumentNode['style']> = {}): Promise<string> => {
  const doc: DocumentNode = { meta: { title: 'T', author: 'A', lang: 'de', creationDate: '2026-12-10' }, page, style: { font: 'Inter', size, ...style }, content };
  try {
    const out = await render(doc, { fonts: regular, limits: maxShapedCharacters ? { maxShapedCharacters } : {} });
    return pinnedHash(out.pdf);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${JSON.stringify(error.details)}`;
  }
};

// The pinned values are those of the release before lines were fitted with the slack (0.4.0), without the
// version that wrote them.
describe('a long checkbox label', () => {
  it('stops at the height of a placed block before a shaped-character limit is reached', async () => {
    const content = [paragraph(['x']), placed({ x: 50, y: 50, width: 200, height: 40, content: [checkbox({ label: [words(4000)] })] })];
    expect(await outcome(content, A4, 10, 3000)).toBe('LAYOUT_IMPOSSIBLE {"path":"content[1]"}');
  });

  it('stops at the height of the page body before a shaped-character limit is reached', { timeout: 30_000 }, async () => {
    expect(await outcome([checkbox({ label: [words(12_000)] })], A4, 10, 16_000)).toBe('LAYOUT_IMPOSSIBLE {"path":"content[0]"}');
  });

  it('wraps within the shaped characters it needed before', { timeout: 30_000 }, async () => {
    const page = { width: 14_400, height: 14_400, margins: { top: 10, right: 10, bottom: 10, left: 10 } };
    const content = [checkbox({ label: [words(30_000)] })];
    expect(await outcome(content, page, 3, 60_293)).toBe('b93b8ff124e31a13619d28a9e409c07d8359d71da500cb96c3e3d22b363924cf');
    expect(await outcome(content, page, 3, 60_292)).toBe('LIMIT_EXCEEDED {"limit":"maxShapedCharacters","value":60292}');
  });
});

describe('a checkbox label that wraps', () => {
  it('has the same bytes as before outside an auto column', async () => {
    const content = [checkbox({ label: [words(300)] }), checkbox({ checked: true, size: 9, label: [words(300, 8)] })];
    expect(await outcome(content)).toBe('d024a12ec3f201cdeae699b1d33c966d16c4c45160c62be5d774f392f6835e84');
  });

  it('still wraps in auto columns shrunk to fit the page', () => {
    const labels = [words(120, 1), words(120, 2)];
    const page = pageOf([grid({ columns: autoColumns(2), cells: [labels.map((label) => checkbox({ label: [label] }))] })], undefined, A4);
    const found = linesPerLabel(page);
    expect(found).toHaveLength(2);
    for (const label of found) expect(label.lines).toBeGreaterThan(1);
  });
});

describe('shaped characters', () => {
  const labels = ['Verloren', 'Haustier', 'Schlüssel', 'Ja', 'Nein', 'Sonstiges'];
  const boxed = (inset: number) => labels.map((label, i) => box([i % 2 ? paragraph([label]) : checkbox({ label: [label] })], { inset }));
  const documents: [string, Block[], PageSetup, Partial<DocumentNode['style']>][] = [
    ['checkboxes in a grid', [grid({ columns: autoColumns(6), cells: [labels.map((label) => checkbox({ label: [label] }))], gutter: mm(3) })], A4, {}],
    ['boxes in a table', [table({ columns: autoColumns(6), rows: [boxed(6.029)], inset: 3.3 })], A4, {}],
    ['a box in a group in a box in a grid', [grid({ columns: autoColumns(3), cells: [labels.slice(0, 3).map((label) => box([group([box([checkbox({ label: [label] })], { inset: 1.5 })])], { inset: 7.3 }))] })], A4, {}],
    ['a grid in a placed block', [paragraph(['x']), placed({ x: 50, y: 50, width: 495, height: 60, content: [grid({ columns: autoColumns(6), cells: [boxed(4)] })] })], A4, {}],
    ['a grid in a header', [paragraph(['x'])], { ...A4, margins: { ...A4.margins, top: 120 }, header: { content: [grid({ columns: autoColumns(6), cells: [boxed(1.5)] })] } }, {}],
    ['text that wraps outside a column', [checkbox({ label: [words(300)] }), box([paragraph([words(300, 5)])], { inset: 6.029 })], A4, {}],
    ['long labels shrunk to fit', [table({ columns: autoColumns(2), rows: [[checkbox({ label: [words(400, 3)] }), box([paragraph([words(400, 4)])], { inset: 7.3 })]] })], A4, {}],
    ['wrapping paragraphs', [paragraph([words(900, 11)]), paragraph([words(700, 12)])], A4, {}],
    ['right-aligned text', [paragraph([words(600, 13)]), checkbox({ label: [words(200, 14)] })], A4, { align: 'right' }],
    ['centred text', [paragraph([words(600, 15)]), grid({ columns: [{ fr: 1 }, { fr: 2 }], cells: [[paragraph([words(150, 16)]), paragraph([words(300, 17)])]] })], A4, { align: 'center' }],
    ['hyphenated text', [paragraph([words(900, 18)]), box([paragraph([words(300, 19)])], { inset: 4 })], A4, { hyphenate: true }],
  ];
  // The fewest shaped characters each document renders with, in the release before and now, and its bytes
  // now. A document none of whose text broke for rounding is the same as before, in bytes too; one whose text
  // did shapes less now that the text is not broken.
  const pins: Record<string, { before: number; now: number; sha: string }> = {
    'checkboxes in a grid': { before: 47, now: 40, sha: '769928a76d98d07c63e2d408d904ec6981c6afff939ae35280773322df7f5791' },
    'boxes in a table': { before: 71, now: 40, sha: 'ecfb5da0fe3690b7187c8f703d1f4ddf3ae3090afa8e79bc993dceb3d4302083' },
    'a box in a group in a box in a grid': { before: 51, now: 25, sha: '98292db17c73de52e58c5f4168ed9e307f0f08787972db9124d29b1bd59a15dd' },
    'a grid in a placed block': { before: 48, now: 41, sha: '394752ebfc7f4356e826072fc573dc23be9b4567510f6bc75732acc85bece3f1' },
    'a grid in a header': { before: 48, now: 41, sha: '4aae60540bcbb5e382af99986a317342150ad02f0aa703ee772e32528a157e9e' },
    'text that wraps outside a column': { before: 1729, now: 1729, sha: 'f87fb21ec96e46914e227d2d8e92e1c43b8204b69426dc4c2830dcace56c5eed' },
    'long labels shrunk to fit': { before: 3160, now: 3160, sha: '00deb8c2081c43bd06197f7eb11ba233a4bd1b96753338c0bec5214841af4d36' },
    'wrapping paragraphs': { before: 4647, now: 4647, sha: 'fb56e586fdc48b7b211d1177639e9b9d8d1a07121ea106e4555163931a6a3964' },
    'right-aligned text': { before: 2305, now: 2305, sha: '2dafe4e5062ed0555e675b69bef0942ccb658ec727ec173f75c8537cd39f29af' },
    'centred text': { before: 3031, now: 3031, sha: '5a69948d0ae357251c77933dab9a3998bfecd50c0a42716f4ffd89eadb24b6a3' },
    'hyphenated text': { before: 4893, now: 4893, sha: 'd531c6663f0f6da739dade766a70b3c01a8fcf97ec5f585e0619e36246388310' },
  };

  for (const [name, content, page, style] of documents) {
    it(`are no more than before for ${name}`, async () => {
      const { before, now, sha } = pins[name]!;
      expect(now).toBeLessThanOrEqual(before);
      expect(await outcome(content, page, 10, now, style)).toBe(sha);
      expect(await outcome(content, page, 10, now - 1, style)).toBe(`LIMIT_EXCEEDED {"limit":"maxShapedCharacters","value":${now - 1}}`);
    });
  }
});
