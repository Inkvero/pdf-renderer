// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated grids and tables with `auto` columns (headers, `splitRows`, rules, insets, gutters, `align`, nested
// grids, columns beside fixed and `fr` ones, pages of several widths), rendered without and with `maxWidth`:
//
// (a) as generated, without `maxWidth`: the bytes of 0.6.0, or its error (pinned as one digest), but for
//     a piece without letters shaped with the script of the text around it;
// (b) with `maxWidth: 14400` on every `auto` column: the bytes of (a);
// (c) with `maxWidth` on one `auto` column (nested ones too) at its natural width (its widest cell plus the inset
//     on both sides), and that plus 1e-6 and 1e-3 points: the bytes of (a);
// (d) with `maxWidth` below the natural width on columns of a block of the content or of a grid in a cell of a
//     fixed or `fr` column (whose width does not depend on their content), one or several: where no auto column
//     shrinks, the bytes of the same document with each such column fixed at its maximum; always, each bounded
//     column at most its maximum and at most its width without its own maximum, no other column narrower, the
//     fixed columns of its table or grid refused only where they are without the maxima; and where the document
//     renders without the maxima and is refused with them, the refusal of the same document with each bounded
//     column fixed at the width it got;
// (e) with `maxWidth` on a column of a grid in a cell of an `auto` column (whose width follows its content): at
//     most its maximum, the fixed column of it where the grid's columns fit, and never an internal error.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { grid, group, paragraph, render, RenderError, table } from '../src/index.ts';
import type { Block, Column, DocumentNode, FontInput } from '../src/index.ts';
import type { Inset } from '../src/tree.ts';
import { createLayoutContext, naturalWidth } from '../src/layout/blocks.ts';
import { columnGeometry } from '../src/layout/table.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

const { fonts } = basicFixture();
const book = new FontBook(fonts);

const DOCUMENTS = 240;
const MORE = 1000;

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

const WORDS = [
  'a', 'of', 'the', 'card', 'title', 'reader', 'branch', 'library', 'opening', 'returned', 'overdue',
  'catalogue', 'reference', 'membership', 'circulation', 'interlibrary', 'Main Street 12', '2026-12-11',
  '1,250.00', 'Reading room', 'Westbridge', 'documentation', 'administration', 'renewal',
];

/** Where an `auto` column stands: its block, its index, and the inset of its cells. */
interface AutoColumn {
  block: { columns: Column[] };
  index: number;
  inset: number;
  /** The blocks of its cells. */
  cells: Block[];
  /** The index of the block of the document's content that holds it. */
  top: number;
  /** For a column of a grid in a cell of that block: the cell, and whether its column is `auto`. */
  nest?: { key: 'header' | 'rows' | 'cells'; row: number; column: number; inAuto: boolean };
}

interface Generated {
  document: DocumentNode;
  autos: AutoColumn[];
}

function generate(seed: number): Generated {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const autos: AutoColumn[] = [];
  const words = (max: number): string => Array.from({ length: int(1, max) }, () => pick(WORDS)).join(next() < 0.15 ? '\n' : ' ');

  const columnsOf = (count: number, nested: boolean): Column[] => {
    const columns: Column[] = Array.from({ length: count }, (): Column => {
      const kind = next();
      if (kind < 0.55) return { auto: true };
      if (kind < 0.8) return { fr: pick([1, 1, 2]) };
      return { width: int(nested ? 10 : 20, nested ? 60 : 140) };
    });
    if (!columns.some((col) => 'auto' in col)) columns[int(0, count - 1)] = { auto: true };
    for (const col of columns) if (next() < 0.4) col.align = pick(['left', 'right', 'center'] as const);
    return columns;
  };

  const register = (block: { columns: Column[] }, inset: number, rows: Block[][], top: number, nest?: AutoColumn['nest']): void => {
    block.columns.forEach((col, index) => {
      if ('auto' in col) autos.push({ block, index, inset, cells: rows.flatMap((row) => (row[index] ? [row[index]] : [])), top, ...(nest ? { nest } : {}) });
    });
  };

  const text = (): Block => {
    const kind = next();
    if (kind < 0.6) return paragraph([words(6)]);
    if (kind < 0.75) return paragraph([{ text: words(4), weight: 700 }]);
    if (kind < 0.9) return group([paragraph([words(3)]), paragraph([words(5)], { size: pick([8, 12]) })]);
    return paragraph(['']);
  };

  /** Where a cell stands: its block's index, its row and column, and that column. */
  type Place = { key: 'header' | 'rows' | 'cells'; row: number; column: number; col: Column };
  const nestedGrid = (place: Place): Block => {
    const columns = columnsOf(int(1, 3), true);
    const cells = Array.from({ length: int(1, 2) }, () => columns.map(() => text()));
    const block = grid({ columns, cells, ...(next() < 0.5 ? { gutter: pick([2, 6]) } : {}) });
    const { key, row, column, col } = place;
    register(block, 0, cells, content.length, { key, row, column, inAuto: 'auto' in col });
    return block;
  };

  const cell = (nesting: boolean, place: Place): Block => (nesting && next() < 0.15 ? nestedGrid(place) : text());

  const content: Block[] = [];
  for (let b = int(1, 2); b > 0; b -= 1) {
    const columns = columnsOf(int(1, 4), false);
    if (next() < 0.45) {
      const cells = Array.from({ length: int(1, 4) }, (_, row) =>
        columns.slice(0, int(1, columns.length)).map((col, column) => cell(true, { key: 'cells', row, column, col })),
      );
      const gutter = pick([0, 4, 10]);
      const block = grid({ columns, cells, ...(gutter > 0 ? { gutter } : {}) });
      register(block, 0, cells, content.length);
      content.push(block);
    } else {
      const splitRows = next() < 0.3;
      const inset = pick([0, 2, 5]);
      const header = Array.from({ length: pick([0, 0, 1, 2]) }, (_, row) => columns.map((col, column) => cell(true, { key: 'header', row, column, col })));
      const rows = Array.from({ length: int(1, 6) }, (_, row) => columns.map((col, column) => cell(!splitRows, { key: 'rows', row, column, col })));
      const rules = pick([false, true, { width: 0.4, color: '#aaaaaa' }, { width: 0.4, color: '#aaaaaa', vertical: true, frame: true }]);
      const block = table({
        columns,
        ...(header.length > 0 ? { header } : {}),
        rows,
        rules,
        inset,
        gutter: pick([0, 4, 10]),
        ...(splitRows ? { splitRows } : {}),
      });
      register(block, inset, [...header, ...rows], content.length);
      content.push(block);
    }
  }
  const width = pick([300, 420, 595.28]);
  const margin = pick([20, 40]);
  const document: DocumentNode = {
    meta: { title: 'Columns', author: 'Example Author', lang: 'en', creationDate: '2026-12-11' },
    page: { width, height: 600, margins: { top: margin, right: margin, bottom: margin, left: margin } },
    style: { font: 'Inter', size: pick([8, 10, 12]), hyphenate: next() < 0.3 },
    content,
  };
  return { document, autos };
}

/** The pinned hash of a render, or its error as code, message and details. */
const outcome = async (document: DocumentNode): Promise<string> => {
  try {
    return pinnedHash((await render(document, { fonts, limits: { maxPages: 50 } })).pdf);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${error.message} ${JSON.stringify(error.details)}`;
  }
};

/** A copy of the generated document with `change` applied to its `auto` columns (found again in the copy). */
function changed(generated: Generated, change: (column: Column, auto: AutoColumn) => Column): DocumentNode {
  const document = generated.document;
  const saved = generated.autos.map(({ block, index }) => block.columns[index]!);
  generated.autos.forEach((auto, k) => {
    auto.block.columns[auto.index] = change(saved[k]!, auto);
  });
  const copy = structuredClone(document);
  generated.autos.forEach(({ block, index }, k) => {
    block.columns[index] = saved[k]!;
  });
  return copy;
}

/** The natural width of a column as the layout works it out: its widest cell plus the inset on both sides. */
const naturalOf = (document: DocumentNode, auto: AutoColumn): number => {
  const ctx = createLayoutContext(validateDocument(document), book);
  return Math.max(0, ...auto.cells.map((block) => naturalWidth(block, ctx, true))) + 2 * auto.inset;
};

/** The columns of a table or grid at `path` laid out in `width`: their widths and inner widths, or `undefined`. */
function columnsIn(
  block: Block,
  path: string,
  width: number,
  ctx: ReturnType<typeof createLayoutContext>,
  rethrow = false,
): { widths: number[]; inner: number[] } | undefined {
  let rows: Block[][];
  let paths: string[];
  let inset: Inset = 0;
  if (block.type === 'table') {
    const header = block.header ?? [];
    rows = [...header, ...block.rows];
    paths = [...header.map((_, r) => `${path}.header[${r}]`), ...block.rows.map((_, r) => `${path}.rows[${r}]`)];
    inset = block.inset ?? 2;
  } else if (block.type === 'grid') {
    rows = block.cells;
    paths = block.cells.map((_, r) => `${path}.cells[${r}]`);
  } else throw new Error(`no columns at ${path}`);
  try {
    return columnGeometry(block.columns, rows, paths, width, inset, block.gutter ?? 0, { ...ctx, path });
  } catch (error) {
    if (error instanceof RenderError && !rethrow) return undefined;
    throw error;
  }
}

/** The message with which the layout refuses the columns of the table or grid that holds an `auto` column, if it does. */
function refusalOf(document: DocumentNode, auto: AutoColumn): string | undefined {
  const doc = validateDocument(document);
  const ctx = createLayoutContext(doc, book);
  const body = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const outer = doc.content[auto.top]!;
  const path = `content[${auto.top}]`;
  const geometry = columnsIn(outer, path, body, ctx);
  if (!auto.nest) return geometry ? undefined : refused(() => columnsIn(outer, path, body, ctx, true));
  if (!geometry) return undefined;
  const { key, row, column } = auto.nest;
  const inner = (outer as unknown as Record<string, Block[][]>)[key]![row]![column]!;
  return refused(() => columnsIn(inner, `${path}.${key}[${row}][${column}]`, geometry.inner[column]!, ctx, true));
}

const refused = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof RenderError) return error.message;
    throw error;
  }
  return undefined;
};

/**
 * The width of each column of the table or grid that holds an `auto` column, as the layout works it out: a
 * block of the content in the page body, a nested grid in the inner width of its cell. `undefined` where the
 * layout refuses the columns.
 */
function widthsOf(document: DocumentNode, auto: AutoColumn): number[] | undefined {
  const doc = validateDocument(document);
  const ctx = createLayoutContext(doc, book);
  const body = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const outer = doc.content[auto.top]!;
  const path = `content[${auto.top}]`;
  const geometry = columnsIn(outer, path, body, ctx);
  if (!auto.nest || !geometry) return geometry?.widths;
  const { key, row, column } = auto.nest;
  const rows = (outer as unknown as Record<string, Block[][]>)[key]!;
  return columnsIn(rows[row]![column]!, `${path}.${key}[${row}][${column}]`, geometry.inner[column]!, ctx)?.widths;
}

const rendered = (outcome: string): boolean => /^[0-9a-f]{64}$/.test(outcome);

/**
 * Whether the width of the table or grid that holds a column is the same whatever its content: a block of the
 * content, or a grid in a cell of a fixed or `fr` column. A grid in a cell of an `auto` column is not.
 */
const independent = (auto: AutoColumn): boolean => auto.nest === undefined || !auto.nest.inAuto;

/** The generated document with the given maxima on its `auto` columns. */
const boundedDoc = (generated: Generated, maxima: Map<AutoColumn, number>): DocumentNode =>
  changed(generated, (col, auto) => (maxima.has(auto) ? ({ ...col, maxWidth: maxima.get(auto)! } as Column) : col));

/** A maximum below a natural width: 0 now and then, otherwise drawn below it. */
const draw = (next: () => number, natural: number): number => (next() < 0.05 ? 0 : Math.round(natural * next() * 1000) / 1000);

/** Maxima on some of the given columns: most below their natural width, some above it. */
const several = (next: () => number, autos: AutoColumn[], natural: Map<AutoColumn, number>): Map<AutoColumn, number> =>
  new Map(autos.filter(() => next() < 0.6).map((auto) => [auto, next() < 0.2 ? natural.get(auto)! * 1.2 : draw(next, natural.get(auto)!)]));

/** What a column with these maxima wants: its natural width, or its maximum when that is less. */
const wantOf = (auto: AutoColumn, maxima: Map<AutoColumn, number>, natural: Map<AutoColumn, number>): number => {
  const maxWidth = maxima.get(auto);
  return maxWidth !== undefined && natural.get(auto)! > maxWidth ? maxWidth : natural.get(auto)!;
};

/** Whether no auto column of the table or grid that holds `auto` shrinks: each is as wide as it wants. */
const fitsIn = (document: DocumentNode, maxima: Map<AutoColumn, number>, natural: Map<AutoColumn, number>, auto: AutoColumn, autos?: AutoColumn[]): boolean => {
  const widths = widthsOf(document, auto);
  if (!widths) return false;
  const siblings = (autos ?? [...natural.keys()]).filter((other) => other.block === auto.block);
  return siblings.every((other) => widths[other.index] === wantOf(other, maxima, natural));
};

/** The generated document with each column whose maximum bites replaced by a fixed column of that maximum. */
const fixedAt = (generated: Generated, maxima: Map<AutoColumn, number>, natural: Map<AutoColumn, number>): DocumentNode =>
  changed(generated, (col, auto) =>
    maxima.has(auto) && wantOf(auto, maxima, natural) === maxima.get(auto) && natural.get(auto)! > maxima.get(auto)!
      ? { width: maxima.get(auto)!, ...(col.align ? { align: col.align } : {}) }
      : col,
  );

interface Tally {
  count: Record<string, number>;
  failures: Map<string, number>;
}

const newTally = (): Tally => ({
  count: { d: 0, fixedRefused: 0, dFit: 0, dFitRefused: 0, dShrunk: 0, dChanged: 0, widths: 0, others: 0, failsWith: 0, nested: 0, e: 0, eFit: 0, eFailsWith: 0 },
  failures: new Map(),
});

/**
 * Maxima on columns of tables and grids whose space available does not depend on their content. Where no auto
 * column of such a table or grid shrinks, a column whose maximum bites is the fixed column of its maximum, to the
 * byte. Always: a bounded column is at most its maximum and at most as wide as without its own maximum, no column
 * without a maximum is narrower than with none, and the fixed columns of the table or grid are refused only where
 * they are without the maxima. Where the document renders without the maxima and is refused with them, it is
 * refused as the same document with each bounded column fixed at the width it got.
 */
async function bounds(generated: Generated, maxima: Map<AutoColumn, number>, natural: Map<AutoColumn, number>, plain: string, seed: string, tally: Tally): Promise<void> {
  const { count, failures } = tally;
  for (const [auto, maxWidth] of maxima) if (maxWidth < 0) maxima.delete(auto);
  if (maxima.size === 0) return;
  const label = `${seed} (d) ${[...maxima.values()].join(', ')}`;
  const document = boundedDoc(generated, maxima);
  const got = await outcome(document);
  count.d! += 1;
  if ([...maxima.keys()].some((auto) => auto.nest)) count.nested! += 1;
  const holders = [...new Map([...maxima.keys()].map((auto) => [auto.block, auto])).values()];
  const withMax = new Map(holders.map((auto) => [auto.block, widthsOf(document, auto)]));
  const without = new Map(holders.map((auto) => [auto.block, widthsOf(generated.document, auto)]));
  for (const [auto, maxWidth] of maxima) {
    const w = withMax.get(auto.block)?.[auto.index];
    const others = new Map([...maxima].filter(([other]) => other !== auto));
    const before = widthsOf(boundedDoc(generated, others), auto)?.[auto.index];
    if (w === undefined || before === undefined) continue;
    expect(w, `${label}: at most maxWidth`).toBeLessThanOrEqual(maxWidth);
    expect(w, `${label}: at most the width without its own maximum`).toBeLessThanOrEqual(before + 1e-6);
    count.widths! += 1;
  }
  for (const holder of holders) {
    const after = withMax.get(holder.block);
    const none = without.get(holder.block);
    if (!after || !none) continue;
    holder.block.columns.forEach((_, c) => {
      const bounded = [...maxima.keys()].some((auto) => auto.block === holder.block && auto.index === c);
      if (bounded) return;
      expect(after[c]!, `${label}: column ${c + 1} not narrower`).toBeGreaterThanOrEqual(none[c]! - 1e-6);
      count.others! += 1;
    });
  }
  // The fixed columns and gutters of a bounded column's table or grid are too wide only where they are without its
  // maxima (those of other tables and grids kept: they may change the space of a grid in an fr column).
  for (const holder of holders) {
    if (refusalOf(document, holder) === 'the fixed columns and gutters are wider than the space available') {
      const others = new Map([...maxima].filter(([auto]) => auto.block !== holder.block));
      expect(refusalOf(boundedDoc(generated, others), holder), `${label}: fixed columns`).toBe('the fixed columns and gutters are wider than the space available');
      count.fixedRefused! += 1;
    }
  }
  if (holders.every((auto) => fitsIn(document, maxima, natural, auto))) {
    const expected = await outcome(fixedAt(generated, maxima, natural));
    expect(got, `${label}: as the fixed column`).toBe(expected);
    count.dFit! += 1;
    if (!rendered(expected)) count.dFitRefused! += 1;
  } else count.dShrunk! += 1;
  if (rendered(got) && got !== plain) count.dChanged! += 1;
  if (rendered(plain) && !rendered(got)) {
    count.failsWith! += 1;
    const kind = got.replace(/ \{.*$/, '');
    failures.set(kind, (failures.get(kind) ?? 0) + 1);
    expect(got, label).toMatch(/^(LAYOUT_IMPOSSIBLE|LIMIT_EXCEEDED) /);
    // Not the fixed columns of a bounded column's own table or grid: those render without the maxima.
    for (const holder of holders) {
      const path = holder.nest ? `content[${holder.top}].${holder.nest.key}[${holder.nest.row}][${holder.nest.column}]` : `content[${holder.top}]`;
      expect(got, label).not.toBe(`LAYOUT_IMPOSSIBLE the fixed columns and gutters are wider than the space available ${JSON.stringify({ path })}`);
    }
    // A column whose table or grid refuses its columns (a bounded column shrunk to no room for its content) keeps
    // its maximum in the twin.
    const twin = changed(generated, (col, auto) => {
      const w = maxima.has(auto) ? withMax.get(auto.block)?.[auto.index] : undefined;
      if (w !== undefined) return { width: w, ...(col.align ? { align: col.align } : {}) };
      return maxima.has(auto) ? ({ ...col, maxWidth: maxima.get(auto)! } as Column) : col;
    });
    expect(await outcome(twin), `${label}: as the fixed column of the width it got`).toBe(got);
  }
}

describe('auto columns with maxWidth, generated', () => {
  it(`render ${DOCUMENTS} documents as pinned without the option, and with it as the stated rule says`, { timeout: 900_000 }, async () => {
    const started = performance.now();
    const digest = createHash('sha256');
    const tally = newTally();
    const count = { rendered: 0, refused: 0, b: 0, c: 0 };
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const generated = generate(seed);
      const plain = await outcome(generated.document);
      digest.update(`${seed} ${plain}\n`);
      if (rendered(plain)) count.rendered += 1;
      else count.refused += 1;

      // (b) A maximum above every natural width changes nothing.
      expect(await outcome(changed(generated, (col) => ({ ...col, maxWidth: 14_400 }) as Column)), `seed ${seed} (b)`).toBe(plain);
      count.b += 1;

      const next = random(seed + 900_000);
      const natural = new Map(generated.autos.map((auto) => [auto, naturalOf(generated.document, auto)]));
      const bounded = (maxima: Map<AutoColumn, number>): DocumentNode => boundedDoc(generated, maxima);

      // (c) At the natural width and above it: the auto column.
      const any = generated.autos[Math.floor(next() * generated.autos.length)]!;
      for (const delta of [0, 1e-6, 1e-3]) {
        expect(await outcome(bounded(new Map([[any, natural.get(any)! + delta]]))), `seed ${seed} (c) +${delta}`).toBe(plain);
        count.c += 1;
      }

      // (d) Below it, where the width of the column's table or grid does not depend on its content: one column
      // by 1e-6, by 1e-3 and drawn, and several drawn at once.
      const free = generated.autos.filter(independent);
      const one = free[Math.floor(next() * free.length)];
      if (one) {
        for (const maxima of [
          new Map([[one, natural.get(one)! - 1e-6]]),
          new Map([[one, natural.get(one)! - 1e-3]]),
          new Map([[one, draw(next, natural.get(one)!)]]),
          several(next, free, natural),
        ]) await bounds(generated, maxima, natural, plain, `seed ${seed}`, tally);
      }

      // (e) A grid in a cell of an auto column: its width follows its content, a maximum included.
      const nested = generated.autos.filter((auto) => auto.nest?.inAuto);
      const inner = nested[Math.floor(next() * nested.length)];
      if (inner && natural.get(inner)! > 0) {
        const maxWidth = draw(next, natural.get(inner)!);
        const got = await outcome(bounded(new Map([[inner, maxWidth]])));
        tally.count.e += 1;
        expect(got, `seed ${seed} (e)`).not.toMatch(/^INTERNAL/);
        const w = widthsOf(bounded(new Map([[inner, maxWidth]])), inner)?.[inner.index];
        if (w !== undefined) expect(w, `seed ${seed} (e): at most maxWidth`).toBeLessThanOrEqual(maxWidth);
        // Its grid asks for the maximum as for a fixed column of it: where the grid's own columns fit, the same bytes.
        if (fitsIn(bounded(new Map([[inner, maxWidth]])), new Map([[inner, maxWidth]]), natural, inner)) {
          expect(got, `seed ${seed} (e): as the fixed column`).toBe(await outcome(fixedAt(generated, new Map([[inner, maxWidth]]), natural)));
          tally.count.eFit += 1;
        }
        if (rendered(plain) && !rendered(got)) tally.count.eFailsWith += 1;
      }
    }
    console.info(
      `auto columns with maxWidth, generated: ${JSON.stringify({ ...count, ...tally.count })}, failing only with the maximum: ${JSON.stringify([...tally.failures])} in ${Math.round((performance.now() - started) / 1000)} s`,
    );
    // The outcomes of the documents without the option, hashes and errors joined, as on 0.6.0 but for
    // a piece without letters shaped with the script of the text around it and for a space at the end of each line that a newline ends: 150
    // render, 90 fail.
    expect(digest.digest('hex')).toBe('3eee68893191c0ee3b89b2380fcacb2c24eba3cc102733ba60c6905254d33055');
    // Enough of each kind for the comparison to mean something.
    expect(count.rendered).toBeGreaterThan(DOCUMENTS / 2);
    expect(tally.count.dFit! - tally.count.dFitRefused!).toBeGreaterThan(DOCUMENTS / 3);
    expect(tally.count.dShrunk!).toBeGreaterThan(DOCUMENTS / 10);
    expect(tally.count.dChanged!).toBeGreaterThan(DOCUMENTS / 4);
    expect(tally.count.e!).toBeGreaterThan(DOCUMENTS / 10);
  });

  it(`bound the widths of ${MORE} more documents, nested grids in fixed and fr columns included`, { timeout: 900_000 }, async () => {
    const started = performance.now();
    const tally = newTally();
    for (let seed = DOCUMENTS + 1; seed <= DOCUMENTS + MORE; seed += 1) {
      const generated = generate(seed);
      const plain = await outcome(generated.document);
      const next = random(seed + 900_000);
      const natural = new Map(generated.autos.map((auto) => [auto, naturalOf(generated.document, auto)]));
      const free = generated.autos.filter(independent);
      await bounds(generated, several(next, free, natural), natural, plain, `seed ${seed}`, tally);
      const nested = free.filter((auto) => auto.nest);
      const one = nested[Math.floor(next() * nested.length)];
      if (one) await bounds(generated, new Map([[one, draw(next, natural.get(one)!)]]), natural, plain, `seed ${seed} nested`, tally);
    }
    console.info(
      `auto columns with maxWidth, widths: ${JSON.stringify(tally.count)}, failing only with the maximum: ${JSON.stringify([...tally.failures])} in ${Math.round((performance.now() - started) / 1000)} s`,
    );
    expect(tally.count.d!).toBeGreaterThan(MORE / 2);
    expect(tally.count.nested!).toBeGreaterThan(MORE / 20);
    expect(tally.count.widths!).toBeGreaterThan(MORE / 2);
  });
});

// Right-to-left text in bounded columns, and a bounded column in a group kept together when it fits: generated
// documents with Hebrew and Arabic words (from the fallback fonts) in the cells of a bounded column.
describe('auto columns with maxWidth and right-to-left text, generated', () => {
  const HEBREW = 'Noto Sans Hebrew';
  const ARABIC = 'Noto Sans Arabic';
  const noto = (family: string, file: string): FontInput => ({ family, weight: 400, style: 'normal', data: loadFont(file) });
  const FONTS: FontInput[] = [...fonts, noto(HEBREW, 'NotoSansHebrew-Regular.ttf'), noto(ARABIC, 'NotoSansArabic-Regular.ttf')];
  const FALLBACK = [HEBREW, ARABIC];
  const rtlBook = new FontBook(FONTS, { fallbackFonts: FALLBACK });
  const LATIN = ['Reading room', 'renewal', 'of the', 'branch', 'Westbridge', '2026-12-11', 'catalogue'];
  const RTL = ['שלום', 'ספרייה', 'קורא', 'كتاب', 'مكتبة', 'قارئ', 'تجديد'];
  const DOCUMENTS_RTL = 200;

  const outcomeOf = async (document: DocumentNode): Promise<string> => {
    try {
      return pinnedHash((await render(document, { fonts: FONTS, fallbackFonts: FALLBACK, limits: { maxPages: 50 } })).pdf);
    } catch (error) {
      if (!(error instanceof RenderError)) throw error;
      return `${error.code} ${error.message} ${JSON.stringify(error.details)}`;
    }
  };

  it(`lays out ${DOCUMENTS_RTL} documents with Hebrew and Arabic in a bounded column as the auto or the fixed column`, { timeout: 900_000 }, async () => {
    const count = { notBiting: 0, fixedTwin: 0, fixedTwinRefused: 0, shrunk: 0, ifFits: 0, ifFitsRefused: 0 };
    for (let seed = 1; seed <= DOCUMENTS_RTL; seed += 1) {
      const next = random(seed + 500_000);
      const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
      const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
      const mixed = (): Block => {
        const words = Array.from({ length: int(1, 6) }, () => (next() < 0.5 ? pick(RTL) : pick(LATIN)));
        if (!words.some((word) => RTL.includes(word))) words.push(pick(RTL));
        return paragraph([words.join(' ')], next() < 0.3 ? { align: pick(['left', 'right', 'center'] as const) } : {});
      };
      const other = (): Column => pick<Column>([{ fr: 1 }, { auto: true }, { width: int(40, 160) }]);
      const asTable = next() < 0.5;
      const inset = asTable ? pick([0, 2, 5]) : 0;
      const gutter = pick([0, 4, 10]);
      const rows = Array.from({ length: int(1, 4) }, () => [mixed(), paragraph([pick(LATIN)])]);
      const make = (target: Column, second: Column): Block =>
        asTable ? table({ columns: [target, second], rows, inset, gutter }) : grid({ columns: [target, second], cells: rows, gutter });
      const second = other();
      const page = { width: pick([300, 420, 595.28]), height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } };
      const documentOf = (content: Block[]): DocumentNode => ({
        meta: { title: 'Columns', author: 'Example Author', lang: 'en', creationDate: '2026-12-11' },
        page,
        style: { font: 'Inter', size: 10 },
        content,
      });
      const plain = make({ auto: true }, second);
      const ctx = createLayoutContext(validateDocument(documentOf([plain])), rtlBook);
      const natural = Math.max(0, ...rows.map(([cell]) => naturalWidth(cell!, ctx, true))) + 2 * inset;
      const plainOutcome = await outcomeOf(documentOf([plain]));
      const label = `seed ${seed}, natural ${natural}`;

      // Not biting: the plain auto column.
      for (const delta of [0, 1e-6]) expect(await outcomeOf(documentOf([make({ auto: true, maxWidth: natural + delta }, second)])), `${label} +${delta}`).toBe(plainOutcome);
      count.notBiting += 1;

      // Biting: never wider than the maximum; the fixed column of it where the auto columns fit.
      const maxWidth = Math.round(natural * (0.3 + 0.7 * next()) * 1000) / 1000;
      const bounded = make({ auto: true, maxWidth }, second);
      const body = page.width - 40;
      const docCtx = { ...createLayoutContext(validateDocument(documentOf([bounded])), rtlBook), path: 'content[0]' };
      let widths: number[] | undefined;
      try {
        widths = columnGeometry((bounded as { columns: Column[] }).columns, rows, rows.map((_, r) => `content[0].${asTable ? 'rows' : 'cells'}[${r}]`), body, inset, gutter, docCtx).widths;
      } catch (error) {
        if (!(error instanceof RenderError)) throw error;
      }
      const got = await outcomeOf(documentOf([bounded]));
      if (widths) {
        expect(widths[0]!, `${label}: at most maxWidth`).toBeLessThanOrEqual(maxWidth);
        const secondNatural = 'auto' in second ? Math.max(0, ...rows.map(([, cell]) => naturalWidth(cell!, ctx, true))) + 2 * inset : undefined;
        const fits = widths[0] === maxWidth && (secondNatural === undefined || widths[1] === secondNatural);
        if (fits) {
          const twin = await outcomeOf(documentOf([make({ width: maxWidth }, second)]));
          expect(got, `${label}: as the fixed column of ${maxWidth}`).toBe(twin);
          count.fixedTwin += 1;
          if (!/^[0-9a-f]{64}$/.test(twin)) count.fixedTwinRefused += 1;
        } else count.shrunk += 1;
      }

      // In a group kept together when it fits, after text that fills part of the page: as with `true`.
      const before = paragraph([Array.from({ length: int(0, 20) }, () => pick(LATIN)).join('\n')]);
      const kept = (keepTogether: true | 'ifFits'): DocumentNode => documentOf([before, group([paragraph(['Sender']), bounded], { keepTogether })]);
      const withTrue = await outcomeOf(kept(true));
      if (/^[0-9a-f]{64}$/.test(withTrue)) {
        expect(await outcomeOf(kept('ifFits')), `${label}: ifFits as true`).toBe(withTrue);
        count.ifFits += 1;
      } else count.ifFitsRefused += 1;
    }
    console.info(`auto columns with maxWidth and right-to-left text: ${JSON.stringify(count)}`);
    expect(count.fixedTwin - count.fixedTwinRefused).toBeGreaterThan(DOCUMENTS_RTL / 4);
    expect(count.ifFits).toBeGreaterThan(DOCUMENTS_RTL / 2);
  });
});
