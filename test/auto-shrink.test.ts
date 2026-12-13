// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `autoShrink` on a table and a grid: when the `auto` columns do not fit, `'proportional'` (the default) shrinks
// all of them by one factor; `'fair'` lets the columns at or under the equal share keep their width and splits
// what is left equally between the others. The widths are read from the boxes the cells hold: an empty box
// with a side inset of half of `n` is `n` wide by its natural width, and draws a rectangle as wide as the content
// of the column it is given.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { box, checkbox, grid, line, paragraph, RenderError, table, text } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { columnGeometry } from '../src/layout/table.ts';
import type { Block, Column, DocumentNode, Inset, PageSetup } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';

const { fonts } = basicFixture();
const book = new FontBook(fonts);
const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
type RectItem = Extract<Item, { kind: 'rect' }>;
type TextItem = Extract<Item, { kind: 'text' }>;

/** A page whose body is `body` wide. */
const pageOf = (body: number): PageSetup => ({ width: body + 40, height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } });

const documentOf = (content: Block[], body = 300, page: Partial<PageSetup> = {}): DocumentNode => ({
  meta: { title: 'Columns', author: 'Example Author', lang: 'en', creationDate: '2026-12-13' },
  page: { ...pageOf(body), ...page },
  style: STYLE,
  content,
});

const lay = (content: Block[], body = 300, page: Partial<PageSetup> = {}): LaidOut => {
  const doc = validateDocument(documentOf(content, body, page));
  return paginate(doc, createLayoutContext(doc, book));
};

const errorOf = (run: () => unknown): RenderError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** A table or grid, with the option when given (set apart from the builders so it also works before the type has it). */
interface Spec {
  columns: Column[];
  /** The natural width of each cell: an empty box of that width; `undefined`: no content. */
  naturals: (number | undefined)[];
  inset?: Inset;
  gutter?: number;
  autoShrink?: string;
  grid?: boolean;
  /** Columns whose cell is a `line({ width })` of the natural width inside a box with a stroke, in place of an empty box (a line wider than its column is refused, so only columns that keep their width). */
  lines?: number[];
}

/** An empty box `n` wide by its natural width, drawing a rectangle with a stroke of `strokeWidth` as wide as its column. */
const sized = (n: number, strokeWidth = 1): Block => box([], { inset: { x: n / 2, y: 0 }, stroke: { width: strokeWidth, color: '#000000' } });

const lined = (n: number): Block => box([line({ width: n })], { stroke: { width: 1, color: '#000000' } });

const build = (spec: Spec): Block => {
  const first = spec.columns.map((_, c) => (spec.lines?.includes(c) ? lined(spec.naturals[c] ?? 0) : sized(spec.naturals[c] ?? 0)));
  const option = spec.autoShrink === undefined ? {} : { autoShrink: spec.autoShrink };
  if (spec.grid) return { ...grid({ columns: spec.columns, cells: [first], gutter: spec.gutter }), ...option } as Block;
  return { ...table({ columns: spec.columns, rows: [first], inset: spec.inset ?? { x: 0, y: 2 }, gutter: spec.gutter }), ...option } as Block;
};

/** The widths of the rectangles (the content width of each column) and their left edges, in column order. */
const probeOf = (laid: LaidOut, strokeWidth = 1): { inner: number[]; x: number[] } => {
  const rects = laid.pages.flatMap((page) => page.items.filter((i): i is RectItem => i.kind === 'rect' && i.stroke?.width === strokeWidth));
  const sorted = [...rects].sort((a, b) => a.x - b.x);
  return { inner: sorted.map((r) => r.width), x: sorted.map((r) => r.x) };
};

const insetX = (inset: Inset | undefined): number => (inset === undefined ? 0 : typeof inset === 'number' ? inset : inset.x);

/** Column widths: the content widths with the inset on both sides. */
const widthsOf = (spec: Spec, body = 300): number[] => probeOf(lay([build(spec)], body)).inner.map((w) => w + 2 * insetX(spec.inset));

const A: Column = { auto: true };
const autos = (n: number): Column[] => Array.from({ length: n }, () => A);
const close = (got: number[], want: number[], digits = 2): void => {
  expect(got).toHaveLength(want.length);
  got.forEach((v, i) => expect(v, `column ${i + 1}: ${got.map((x) => x.toFixed(3)).join(' / ')}`).toBeCloseTo(want[i]!, digits));
};

describe('autoShrink: "fair", the rows of the rule', () => {
  const rows: [string, number[], number, number[], Partial<Spec>][] = [
    ['200 / 250 in 300', [200, 250], 300, [150, 150], {}],
    ['100 / 250 in 300', [100, 250], 300, [100, 200], {}],
    ['50 / 120 / 400 in 300', [50, 120, 400], 300, [50, 120, 130], {}],
    ['50 / 200 / 400 in 300', [50, 200, 400], 300, [50, 125, 125], {}],
    ['90 / 104 / 400 in 300 (three rounds)', [90, 104, 400], 300, [90, 104, 106], {}],
    ['60 / 115 / 400 in 300', [60, 115, 400], 300, [60, 115, 125], {}],
    ['50 / 60 / 200 / 400 in 300 (four columns)', [50, 60, 200, 400], 300, [50, 60, 95, 95], {}],
    ['100 / 250 in 300, a gutter of 20', [100, 250], 300, [100, 180], { gutter: 20 }],
  ];

  for (const asGrid of [false, true]) {
    for (const [name, naturals, body, want, extra] of rows) {
      it(`${name}, in a ${asGrid ? 'grid' : 'table'}: ${want.join(' / ')}`, () => {
        const spec: Spec = { columns: autos(naturals.length), naturals, grid: asGrid, ...extra };
        close(widthsOf({ ...spec, autoShrink: 'fair' }, body), want);
        // Today's rule gives other widths for each of them.
        const today = widthsOf(spec, body);
        expect(today.some((w, i) => Math.abs(w - want[i]!) >= 0.005), `${today.join(' / ')} is today's`).toBe(true);
        // Written out, 'proportional' is today's rule.
        expect(widthsOf({ ...spec, autoShrink: 'proportional' }, body)).toEqual(today);
      });
    }

    for (const [name, naturals, body, want, extra] of rows) {
      it(`${name}, with line cells, in a ${asGrid ? 'grid' : 'table'}: ${want.join(' / ')}`, () => {
        const spec: Spec = { columns: autos(naturals.length), naturals, grid: asGrid, lines: want.flatMap((w, i) => (Math.abs(w - naturals[i]!) < 0.005 ? [i] : [])), ...extra };
        close(widthsOf({ ...spec, autoShrink: 'fair' }, body), want);
        // Today's rule shrinks the line's column below the line, which is refused.
        if (spec.lines!.length > 0) expect(() => widthsOf(spec, body)).toThrow('a line is wider than the space available');
      });
    }

    it(`line cell beside a fixed column of 60, in a ${asGrid ? 'grid' : 'table'}: 100 / 140 / 60`, () => {
      const spec: Spec = { columns: [A, A, { width: 60 }], naturals: [100, 250, undefined], grid: asGrid, lines: [0], autoShrink: 'fair' };
      close(widthsOf(spec), [100, 140, 60]);
    });

    it(`100 / 250 beside a fixed column of 60, in a ${asGrid ? 'grid' : 'table'}: 100 / 140 / 60`, () => {
      const spec: Spec = { columns: [A, A, { width: 60 }], naturals: [100, 250, undefined], grid: asGrid, autoShrink: 'fair' };
      close(widthsOf(spec), [100, 140, 60]);
    });

    it(`200 / 250 beside a fixed column of 60 and two gutters of 10, in a ${asGrid ? 'grid' : 'table'}: 110 / 110 / 60`, () => {
      const spec: Spec = { columns: [A, A, { width: 60 }], naturals: [200, 250, undefined], gutter: 10, grid: asGrid, autoShrink: 'fair' };
      close(widthsOf(spec), [110, 110, 60]);
    });
  }

  it('leaves a table alone when the auto columns fit', () => {
    const spec: Spec = { columns: [A, A, { fr: 1 }], naturals: [100, 150, undefined] };
    const plain = lay([build(spec)]);
    expect(lay([build({ ...spec, autoShrink: 'fair' })])).toEqual(plain);
    close(widthsOf({ ...spec, autoShrink: 'fair' }), [100, 150, 50]);
  });
});

describe('autoShrink: "fair", with the other column options', () => {
  it('keeps a column with maxWidth at most at its maximum, and shares what is left', () => {
    // The first column holds 400 and is capped at 150: it wants 150. 150 / 300 in 400: today both shrink.
    const spec: Spec = { columns: [{ auto: true, maxWidth: 150 }, A], naturals: [400, 300] };
    close(widthsOf({ ...spec, autoShrink: 'fair' }, 400), [150, 250]);
    expect(widthsOf(spec, 400)[0]).toBeLessThan(149);
    // A capped column over the share is shared like any other.
    const three: Spec = { columns: [{ auto: true, maxWidth: 150 }, A, A], naturals: [400, 50, 300] };
    close(widthsOf({ ...three, autoShrink: 'fair' }), [125, 50, 125]);
  });

  it('gives an fr column that is empty no width, and refuses one with content as before', () => {
    const empty: Spec = { columns: [A, A, { fr: 1 }], naturals: [100, 250, undefined], autoShrink: 'fair' };
    close(widthsOf(empty), [100, 200, 0]);
    const filled: Block = {
      ...table({ columns: [A, A, { fr: 1 }], rows: [[sized(100), sized(250), paragraph(['x'])]], inset: { x: 0, y: 2 } }),
      autoShrink: 'fair',
    } as Block;
    const error = errorOf(() => lay([filled]));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.message).toContain('column 3 has no room for its content');
  });

  it('counts the x inset on both sides of a column: inner widths 90 / 190 in 300', () => {
    // 90 and 240 of content with an x inset of 5 want 100 and 250: 100 / 200 in 300, and 90 holds the first exactly.
    const spec: Spec = { columns: [A, A], naturals: [90, 240], inset: { x: 5, y: 2 }, autoShrink: 'fair' };
    const probe = probeOf(lay([build(spec)]));
    close(probe.inner, [90, 190]);
    close(widthsOf(spec), [100, 200]);
  });

  it('refuses a column whose share is under its inset, as before', () => {
    const spec: Spec = { columns: autos(6), naturals: [50, 50, 50, 50, 50, 50], inset: { x: 30, y: 2 }, autoShrink: 'fair' };
    const error = errorOf(() => lay([build(spec)], 300));
    expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
    expect(error.message).toContain('has no room for its content');
  });

  it('is set by each grid on its own: a grid in a cell of a table', () => {
    const inner = (option: string | undefined): Block =>
      ({ ...grid({ columns: [A, A], cells: [[sized(100, 2), sized(150, 2)]] }), ...(option ? { autoShrink: option } : {}) }) as Block;
    const outer = (innerGrid: Block, option: string | undefined): Block =>
      ({ ...table({ columns: [A, A], rows: [[sized(100), innerGrid], [sized(0, 3), sized(0, 3)]], inset: { x: 0, y: 2 } }), ...(option ? { autoShrink: option } : {}) }) as Block;
    const widths = (laid: LaidOut): { outer: number[]; inner: number[] } => ({ outer: probeOf(laid, 3).inner, inner: probeOf(laid, 2).inner });
    // The outer table is fair (100 / 200 of 300); its grid, without the option, shrinks by a factor in 200.
    const mixed = widths(lay([outer(inner(undefined), 'fair')]));
    close(mixed.outer, [100, 200]);
    close(mixed.inner, [80, 120]);
    // The same grid with the option is not set by the table: it keeps 100 and the second gets the rest.
    const both = widths(lay([outer(inner('fair'), 'fair')]));
    close(both.outer, [100, 200]);
    close(both.inner, [100, 100]);
    // The option on the grid alone leaves the table's rule as it is (100 / 250 in 300: 85.71 / 214.29).
    const gridOnly = widths(lay([outer(inner('fair'), undefined)]));
    close(gridOnly.outer, [85.714, 214.286], 2);
    close(gridOnly.inner, [100, 114.286], 2);
  });

  it('works out the widths once for a table whose rows split over pages', () => {
    const words = ['DE89370400440532013000', 'a long label that wraps in its column because it has many words in it and goes on and on'];
    const rowOf = (): Block[] => [paragraph([words[0]!]), paragraph([words[1]!])];
    const content: Block = {
      ...table({ columns: [A, A], rows: Array.from({ length: 12 }, rowOf), inset: { x: 0, y: 2 }, splitRows: true }),
      autoShrink: 'fair',
    } as Block;
    const laid = lay([content], 300, { height: 140 });
    expect(laid.pages.length).toBeGreaterThan(1);
    const numbers = laid.pages.flatMap((page) => page.items.filter((i): i is TextItem => i.kind === 'text' && i.text === words[0]));
    expect(numbers.length).toBe(12);
    const labels = laid.pages.flatMap((page) => page.items.filter((i): i is TextItem => i.kind === 'text' && i.x > 100));
    expect(new Set(labels.map((l) => l.x.toFixed(6))).size).toBe(1);
  });
});

describe('autoShrink: "fair", a very long label beside a short value', () => {
  const label = (): Block => paragraph([text('x '.repeat(100).trim(), { weight: 700 })]);

  it('wraps the label and keeps the date whole beside it', () => {
    for (const body of [200, 300, 495]) {
      const content: Block = {
        ...table({ columns: [A, A], rows: [[label(), paragraph(['13.12.2026'])]], inset: { x: 2, y: 2 } }),
        autoShrink: 'fair',
      } as Block;
      const laid = lay([content], body);
      const texts = laid.pages.flatMap((page) => page.items.filter((i): i is TextItem => i.kind === 'text')).map((t) => t.text);
      expect(texts.filter((t) => /2026|13\.1|2\.2/.test(t)), `${body} pt`).toEqual(['13.12.2026']);
    }
  });

  it('renders the label beside a checkbox with a label, and keeps the checkbox label whole', () => {
    const content: Block = {
      ...table({ columns: [A, A], rows: [[label(), checkbox({ label: ['13.12.2026'] })]], inset: { x: 2, y: 2 } }),
      autoShrink: 'fair',
    } as Block;
    const laid = lay([content], 300);
    const texts = laid.pages.flatMap((page) => page.items.filter((i): i is TextItem => i.kind === 'text')).map((t) => t.text);
    expect(texts.filter((t) => /2026|13\.1|2\.2/.test(t))).toEqual(['13.12.2026']);
  });
});

describe('autoShrink: validation', () => {
  const accepted = (block: Block): void => {
    validateDocument(documentOf([block]));
  };
  const rejected = (block: Block, path: string): void => {
    const error = errorOf(() => validateDocument(documentOf([block])));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.message).toContain(`${path}.autoShrink: must be one of "proportional", "fair"`);
  };
  const tableWith = (value: unknown): Block => ({ ...table({ columns: [A], rows: [[paragraph(['a'])]] }), autoShrink: value }) as unknown as Block;
  const gridWith = (value: unknown): Block => ({ ...grid({ columns: [A], cells: [[paragraph(['a'])]] }), autoShrink: value }) as unknown as Block;

  it('accepts "fair", "proportional" and nothing, on a table and on a grid', () => {
    for (const make of [tableWith, gridWith]) {
      accepted(make('fair'));
      accepted(make('proportional'));
    }
    accepted(table({ columns: [A], rows: [[paragraph(['a'])]] }));
  });

  it('refuses any other value, naming the path', () => {
    for (const value of ['equal', '', 'Fair', 1, true, false, null, [], ['fair'], {}]) {
      rejected(tableWith(value), 'content[0]');
      rejected(gridWith(value), 'content[0]');
    }
  });
});

describe('autoShrink: "fair", cost', () => {
  it('works out the widths of 1,000 auto columns that do not fit in under 50 ms', () => {
    const count = 1000;
    const wants = Array.from({ length: count }, (_, c) => 10 + ((c * 37) % 90));
    const row = wants.map((n) => sized(n));
    const doc = validateDocument(documentOf([table({ columns: autos(count), rows: [row] })], 5000));
    const ctx = createLayoutContext(doc, book);
    const widths = (): number[] => columnGeometry(autos(count), [row], ['content[0].rows[0]'], 5000, { x: 0, y: 2 }, 0, ctx, 'fair').widths;
    const first = widths();
    // The room is shared in full, and no column is wider than it wants.
    expect(first.reduce((a, b) => a + b, 0)).toBeCloseTo(5000, 6);
    first.forEach((w, c) => expect(w).toBeLessThanOrEqual(wants[c]! + 1e-9));
    let best = Infinity;
    for (let i = 0; i < 5; i += 1) {
      const started = performance.now();
      widths();
      best = Math.min(best, performance.now() - started);
    }
    console.info(`1,000 auto columns, 'fair': ${best.toFixed(2)} ms (best of 5)`);
    expect(best).toBeLessThan(50);
  });

  it('lays out a table of 1,000 auto columns that do not fit in under 50 ms', () => {
    const count = 1000;
    const naturals = Array.from({ length: count }, (_, c) => 10 + ((c * 37) % 90));
    const block = build({ columns: autos(count), naturals, autoShrink: 'fair' });
    const first = lay([block], 5000);
    // Every column is drawn, and together they fill the room.
    const { inner } = probeOf(first);
    expect(inner).toHaveLength(count);
    expect(inner.reduce((a, b) => a + b, 0)).toBeCloseTo(5000, 6);
    let best = Infinity;
    for (let i = 0; i < 5; i += 1) {
      const started = performance.now();
      lay([block], 5000);
      best = Math.min(best, performance.now() - started);
    }
    console.info(`a table of 1,000 auto columns, 'fair', laid out: ${best.toFixed(2)} ms (best of 5)`);
    expect(best).toBeLessThan(50);
  });
});
