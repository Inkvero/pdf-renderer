// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents with grids: rows and columns of several kinds, gutters, grids in the cells of tables and
// of other grids, boxes, paragraphs that push grids across page breaks, and groups kept together.
//
// (a) as generated, without `rowGap`: the bytes of 0.8.0, or its error (pinned as one digest), but for
//     a piece without letters shaped with the script of the text around it;
// (b) with `rowGap: 0` on every grid: the bytes of (a).

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { box, grid, group, paragraph, render, RenderError, table } from '../src/index.ts';
import type { Block, Column, DocumentNode } from '../src/index.ts';
import { basicFixture } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

const { fonts } = basicFixture();

const DOCUMENTS = 3000;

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
  'a', 'of', 'the', 'name', 'date', 'signature', 'place', 'witness', 'applicant', 'reference', 'approved',
  'Main Street 12', '2026-12-12', '1,250.00', 'Westbridge', 'documentation', 'administration', 'renewal',
];

type GridBlock = Extract<Block, { type: 'grid' }>;

interface Generated {
  document: DocumentNode;
  /** Every grid of the document, nested ones included. */
  grids: GridBlock[];
}

function generate(seed: number): Generated {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const grids: GridBlock[] = [];
  const words = (max: number): string => Array.from({ length: int(1, max) }, () => pick(WORDS)).join(next() < 0.15 ? '\n' : ' ');

  const columnsOf = (count: number, nested: boolean): Column[] =>
    Array.from({ length: count }, (): Column => {
      const kind = next();
      const col: Column = kind < 0.35 ? { auto: true } : kind < 0.75 ? { fr: pick([1, 1, 2]) } : { width: int(nested ? 10 : 20, nested ? 40 : 100) };
      if (next() < 0.3) col.align = pick(['left', 'right', 'center'] as const);
      return col;
    });

  /** The content of a cell; shorter in a nested grid. */
  const text = (nested = false): Block => {
    const kind = next();
    const most = nested ? 2 : 5;
    if (kind < 0.55) return paragraph([words(most)]);
    if (kind < 0.7) return paragraph([{ text: words(most), weight: 700 }]);
    if (kind < 0.82) return group([paragraph([words(2)]), paragraph([words(most)], { size: pick([8, 12]) })]);
    if (kind < 0.9) return box([paragraph([words(3)])], { inset: pick([0, 2, 4]), ...(next() < 0.5 ? { stroke: { width: 0.5, color: '#333333' } } : {}) });
    // An empty cell: a row of height 0 where every cell of the row is one.
    return group([]);
  };

  const gridOf = (depth: number, nested: boolean): GridBlock => {
    const columns = columnsOf(int(1, nested ? 2 : 4), nested);
    const rows = int(1, nested ? 3 : 5);
    const cells = Array.from({ length: rows }, () =>
      columns.slice(0, int(1, columns.length)).map(() => (depth < 2 && next() < 0.1 ? gridOf(depth + 1, true) : text(nested))),
    );
    const gutter = pick([0, 0, 2, 6, 12]);
    const block = grid({ columns, cells, ...(gutter > 0 ? { gutter } : {}) });
    grids.push(block);
    return block;
  };

  const tableOf = (): Block => {
    const columns = columnsOf(int(1, 3), true);
    const cell = (): Block => (next() < 0.35 ? gridOf(1, true) : text());
    const header = Array.from({ length: pick([0, 0, 1]) }, () => columns.map(() => text()));
    const rows = Array.from({ length: int(1, 5) }, () => columns.map(() => cell()));
    return table({
      columns,
      ...(header.length > 0 ? { header } : {}),
      rows,
      rules: pick([false, true, { width: 0.4, color: '#aaaaaa', vertical: true, frame: true }]),
      inset: pick([0, 2, 5]),
      ...(next() < 0.3 ? { gutter: pick([4, 10]) } : {}),
    });
  };

  const filler = (): Block => paragraph([Array.from({ length: int(5, 80) }, () => pick(WORDS)).join(' ')]);

  const content: Block[] = [];
  for (let b = int(1, 6); b > 0; b -= 1) {
    const kind = next();
    if (kind < 0.4) content.push(gridOf(0, false));
    else if (kind < 0.6) content.push(tableOf());
    else if (kind < 0.75) content.push(filler());
    else if (kind < 0.85) content.push(group([gridOf(0, false), ...(next() < 0.5 ? [filler()] : [])], { keepTogether: pick([true, 'ifFits'] as const) }));
    else if (kind < 0.92) content.push(group([filler()], { keepWithNext: true }), gridOf(0, false));
    else content.push(box([gridOf(1, true)], { inset: pick([0, 3]), stroke: { width: 0.5, color: '#000000' } }));
  }
  const height = pick([360, 600, 842]);
  const margin = pick([20, 40]);
  const document: DocumentNode = {
    meta: { title: 'Grids', author: 'Example Author', lang: 'en', creationDate: '2026-12-12' },
    page: { width: pick([420, 595.28]), height, margins: { top: margin, right: margin, bottom: margin, left: margin } },
    style: { font: 'Inter', size: pick([8, 10, 12]), ...(next() < 0.3 ? { spaceAfter: pick([0, 6]) } : {}) },
    content,
  };
  return { document, grids };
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

/** A copy of the document with `rowGap` set on every grid. */
const withRowGap = (generated: Generated, rowGap: number): DocumentNode => {
  for (const block of generated.grids) (block as GridBlock & { rowGap?: number }).rowGap = rowGap;
  const copy = structuredClone(generated.document);
  for (const block of generated.grids) delete (block as GridBlock & { rowGap?: number }).rowGap;
  return copy;
};

const rendered = (value: string): boolean => /^[0-9a-f]{64}$/.test(value);

describe('grids, generated', () => {
  it(`render ${DOCUMENTS} documents as pinned without rowGap, and the same with rowGap 0`, { timeout: 1_800_000 }, async () => {
    const started = performance.now();
    const digest = createHash('sha256');
    const count = { rendered: 0, refused: 0, grids: 0 };
    const refusals = new Map<string, number>();
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const generated = generate(seed);
      const plain = await outcome(generated.document);
      digest.update(`${seed} ${plain}\n`);
      count.grids += generated.grids.length;
      if (rendered(plain)) count.rendered += 1;
      else {
        count.refused += 1;
        const kind = plain.replace(/ \{.*$/, '');
        refusals.set(kind, (refusals.get(kind) ?? 0) + 1);
      }
      expect(await outcome(withRowGap(generated, 0)), `seed ${seed}: rowGap 0`).toBe(plain);
    }
    console.info(`grids, generated: ${JSON.stringify(count)}, refused: ${JSON.stringify([...refusals])} in ${Math.round((performance.now() - started) / 1000)} s`);
    // The outcomes, hashes and errors joined: 2,000 render, 1,000 fail. On 0.8.0 2,002 rendered; with a piece
    // without letters shaped with the script of the text around it, two (seeds 664 and 2532) no longer fit a page
    // body.
    expect(digest.digest('hex')).toBe('375ce1d35350625619ad1c469803dbd84f76423da6209e51bc85a5b7e606dd41');
    expect(count.rendered).toBeGreaterThan(DOCUMENTS / 2);
  });
});
