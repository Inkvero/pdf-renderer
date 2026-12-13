// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated tables and grids with `autoShrink: 'fair'`: 1 to 8 `auto` columns of known natural widths, some with
// `maxWidth`, beside fixed and `fr` columns, gutters and x insets, in pages of several widths. The widths of the
// laid-out columns are compared with a model written from the rule alone (rounds of an equal share, no layout
// code), and the properties of the rule are checked on the laid-out widths themselves: the autos together take the
// room, none is wider than it wants, each that wants at most the final share has what it wants, the others have
// the same width, and a permutation of the columns permutes the widths (the reversal and three seeded shuffles).

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { box, grid, RenderError, table } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, Column, DocumentNode } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';

const { fonts } = basicFixture();
const book = new FontBook(fonts);
type RectItem = Extract<Item, { kind: 'rect' }>;

const DOCUMENTS = 2000;
const TOLERANCE = 1e-6;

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

/** The rule as it is worded: rounds, each taking the columns at or under the equal share of what is left. */
function fairShare(wants: number[], room: number): number[] {
  const total = wants.reduce((a, b) => a + b, 0);
  if (total <= room) return [...wants];
  const out = new Array<number>(wants.length).fill(0);
  let set = wants.map((_, i) => i);
  let left = room;
  let share = left / set.length;
  for (;;) {
    const keep = set.filter((i) => wants[i]! <= share);
    if (keep.length === 0) break;
    for (const i of keep) {
      out[i] = wants[i]!;
      left -= wants[i]!;
    }
    set = set.filter((i) => wants[i]! > share);
    if (set.length === 0) break;
    share = left / set.length;
  }
  for (const i of set) out[i] = share;
  return out;
}

interface Generated {
  columns: Column[];
  naturals: number[];
  inset: number;
  gutter: number;
  body: number;
  isGrid: boolean;
}

function generate(seed: number): Generated {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const isGrid = next() < 0.35;
  const autoCount = int(1, 8);
  const columns: Column[] = [];
  const naturals: number[] = [];
  const place = (column: Column, natural: number): void => {
    columns.push(column);
    naturals.push(natural);
  };
  const inset = isGrid ? 0 : [0, 0, 1, 2, 3, 5][int(0, 5)]!;
  for (let i = 0; i < autoCount; i += 1) {
    const natural = next() < 0.2 ? int(0, 6) * 25 : Math.round(next() * 40000) / 100;
    const capped = next() < 0.25;
    place(capped ? { auto: true, maxWidth: 2 * inset + 1 + Math.round(next() * 25000) / 100 } : { auto: true }, natural);
  }
  for (let i = int(0, 2); i > 0; i -= 1) place({ width: int(20, 90) }, 0);
  for (let i = int(0, 2); i > 0; i -= 1) place({ fr: int(1, 3) }, 0);
  // A fixed order of columns is not the same as the order they were made in.
  for (let i = columns.length - 1; i > 0; i -= 1) {
    const j = int(0, i);
    [columns[i], columns[j]] = [columns[j]!, columns[i]!];
    [naturals[i], naturals[j]] = [naturals[j]!, naturals[i]!];
  }
  return { columns, naturals, inset, gutter: [0, 0, 4, 10][int(0, 3)]!, body: [200, 300, 420, 600][int(0, 3)]!, isGrid };
}

const blockOf = (g: Generated, order: number[]): Block => {
  const columns = order.map((c) => g.columns[c]!);
  // An empty box with a side inset of half the natural width: its natural width, and a rectangle as wide as its column.
  const first = order.map((c) => box([], { inset: { x: g.naturals[c]! / 2, y: 0 }, stroke: { width: 1, color: '#000000' } }));
  const option = { autoShrink: 'fair' };
  if (g.isGrid) return { ...grid({ columns, cells: [first], gutter: g.gutter }), ...option } as Block;
  return { ...table({ columns, rows: [first], inset: { x: g.inset, y: 2 }, gutter: g.gutter }), ...option } as Block;
};

const layOut = (block: Block, body: number): LaidOut => {
  const document: DocumentNode = {
    meta: { title: 'Columns', author: 'Example Author', lang: 'en', creationDate: '2026-12-13' },
    page: { width: body + 40, height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 },
    content: [block],
  };
  const doc = validateDocument(document);
  return paginate(doc, createLayoutContext(doc, book));
};

/** The width of each column, in column order, from the rectangles; `null` for a refusal. */
const widthsOf = (g: Generated, order: number[] = g.columns.map((_, c) => c)): number[] | null => {
  try {
    const laid = layOut(blockOf(g, order), g.body);
    const rects = laid.pages.flatMap((page) => page.items.filter((i): i is RectItem => i.kind === 'rect'));
    return [...rects].sort((a, b) => a.x - b.x).map((r) => r.width + 2 * g.inset);
  } catch (error) {
    if (error instanceof RenderError && error.code === 'LAYOUT_IMPOSSIBLE') return null;
    throw error;
  }
};

describe('autoShrink: "fair", generated tables and grids against the model', () => {
  it(`lays out ${DOCUMENTS} of them as the rule says, and keeps its properties`, { timeout: 600_000 }, () => {
    const count = { checked: 0, shrunk: 0, fitted: 0, refused: 0, withFr: 0, withMax: 0, grids: 0 };
    const wrong: string[] = [];
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const g = generate(seed);
      const fixed = g.columns.reduce((a, col) => a + ('width' in col ? col.width : 0), 0);
      const gutters = g.gutter * Math.max(0, g.columns.length - 1);
      const room = g.body - fixed - gutters;
      const got = widthsOf(g);
      const fail = (message: string): void => void wrong.push(`seed ${seed}: ${message}`);
      if (room < 0) {
        if (got !== null) fail('fixed columns wider than the space, not refused');
        count.refused += 1;
        continue;
      }
      const autoAt = g.columns.flatMap((col, c) => ('auto' in col ? [c] : []));
      const wants = autoAt.map((c) => {
        const col = g.columns[c]! as { auto: true; maxWidth?: number };
        const want = g.naturals[c]! + 2 * g.inset;
        return col.maxWidth !== undefined && want > col.maxWidth ? col.maxWidth : want;
      });
      const model = fairShare(wants, room);
      const fits = wants.reduce((a, b) => a + b, 0) <= room + TOLERANCE;
      // A refusal is as today's: a column with content whose width is not above its inset.
      const crowded = autoAt.some((c, i) => g.naturals[c]! > 0 && model[i]! <= 2 * g.inset + TOLERANCE);
      const frWithContent = false;
      if (crowded || frWithContent) {
        if (got !== null) fail(`not refused though a column has no room: ${model.join(' / ')}`);
        count.refused += 1;
        continue;
      }
      if (got === null) {
        fail('refused');
        continue;
      }
      count.checked += 1;
      if (g.isGrid) count.grids += 1;
      if (g.columns.some((col) => 'fr' in col)) count.withFr += 1;
      if (g.columns.some((col) => 'auto' in col && col.maxWidth !== undefined)) count.withMax += 1;
      autoAt.forEach((c, i) => {
        if (Math.abs(got[c]! - model[i]!) > TOLERANCE) fail(`column ${c + 1}: ${got[c]} is not ${model[i]} (model)`);
      });
      if (fits) count.fitted += 1;
      else {
        count.shrunk += 1;
        const widths = autoAt.map((c) => got[c]!);
        const total = widths.reduce((a, b) => a + b, 0);
        if (Math.abs(total - room) > TOLERANCE) fail(`autos take ${total} of a room of ${room}`);
        widths.forEach((w, i) => {
          if (w > wants[i]! + TOLERANCE) fail(`column ${autoAt[i]! + 1} is wider (${w}) than it wants (${wants[i]})`);
        });
        const shrunk = widths.filter((w, i) => w < wants[i]! - TOLERANCE);
        const share = shrunk.length > 0 ? shrunk[0]! : Infinity;
        if (shrunk.some((w) => Math.abs(w - share) > TOLERANCE)) fail(`the shrunk columns are not equal: ${shrunk.join(' / ')}`);
        wants.forEach((want, i) => {
          if (want <= share + TOLERANCE && Math.abs(widths[i]! - want) > TOLERANCE) fail(`column ${autoAt[i]! + 1} wants ${want}, at most the share ${share}, and has ${widths[i]}`);
        });
        // The fr columns have nothing left.
        g.columns.forEach((col, c) => {
          if ('fr' in col && got[c]! > 2 * g.inset + TOLERANCE) fail(`fr column ${c + 1} has ${got[c]} though the autos do not fit`);
        });
      }
      // Any order of the columns gives the same width to each column: the reversal and three seeded shuffles.
      const next = random(seed * 7919 + 13);
      const orders = [g.columns.map((_, c) => c).reverse()];
      for (let k = 0; k < 3; k += 1) {
        const order = g.columns.map((_, c) => c);
        for (let i = order.length - 1; i > 0; i -= 1) {
          const j = Math.floor(next() * (i + 1));
          [order[i], order[j]] = [order[j]!, order[i]!];
        }
        orders.push(order);
      }
      for (const order of orders) {
        const permuted = widthsOf(g, order);
        if (permuted === null) fail(`refused with the columns in the order ${order.join(',')}`);
        else if (permuted.some((w, i) => Math.abs(w - got[order[i]!]!) > 1e-9)) fail(`the widths depend on the order of the columns (${order.join(',')})`);
      }
    }
    console.info(`autoShrink fair, generated: ${JSON.stringify(count)}`);
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(count.shrunk).toBeGreaterThan(DOCUMENTS / 4);
    expect(count.fitted).toBeGreaterThan(50);
    expect(count.refused).toBeGreaterThan(0);
    expect(count.withFr).toBeGreaterThan(100);
    expect(count.withMax).toBeGreaterThan(100);
    expect(count.grids).toBeGreaterThan(100);
  });
});
