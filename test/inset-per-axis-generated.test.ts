// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents with tables and boxes that set `inset` as a number (tables with headers, `splitRows`, rules,
// gutters, `auto` columns with and without `maxWidth`, boxes with strokes and radii in cells and on their own,
// grids, page breaks, pages of several sizes):
//
// (a) the bytes of 0.8.0, or its error, pinned as one digest per run of 500 documents, and the fixture and the
//     examples pinned one by one;
// (b) with every `inset: n` written as `inset: { x: n, y: n }`: the bytes of (a).

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadFonts } from '../examples/files.ts';
import type { Example } from '../examples/files.ts';
import { form } from '../examples/form.ts';
import { invoice } from '../examples/invoice.ts';
import { letter } from '../examples/letter.ts';
import { box, grid, group, heading, pageBreak, paragraph, render, RenderError, spacer, table } from '../src/index.ts';
import type { Block, Column, DocumentNode, TableRules } from '../src/index.ts';
import { basicFixture } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';

const { fonts } = basicFixture();

const DOCUMENTS = 3000;
const RUN = 500;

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
  'a', 'of', 'the', 'name', 'value', 'account', 'reference', 'due date', 'amount', 'Main Street 12', '2026-12-12',
  '1,250.00', 'Westbridge', 'documentation', 'administration', 'renewal', 'membership', 'opening hours',
];

const INSETS = [0, 0.5, 1, 2, 2.835, 3, 4, 5.67, 8, 12.5, 20];

function generate(seed: number): DocumentNode {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const chance = (p: number): boolean => next() < p;
  const words = (max: number): string => Array.from({ length: int(1, max) }, () => pick(WORDS)).join(chance(0.1) ? '\n' : ' ');
  const inset = (): { inset?: number } => (chance(0.85) ? { inset: pick(INSETS) } : {});

  const columnsOf = (count: number, nested: boolean): Column[] =>
    Array.from({ length: count }, (): Column => {
      const kind = next();
      const align = chance(0.3) ? { align: pick(['left', 'right', 'center'] as const) } : {};
      if (kind < 0.45) return { auto: true, ...(chance(0.35) ? { maxWidth: int(nested ? 20 : 40, nested ? 90 : 200) } : {}), ...align };
      if (kind < 0.75) return { fr: pick([1, 1, 2, 3]), ...align };
      return { width: int(nested ? 20 : 40, nested ? 60 : 120), ...align };
    });

  const text = (): Block => {
    const kind = next();
    if (kind < 0.55) return paragraph([words(7)]);
    if (kind < 0.7) return paragraph([{ text: words(4), weight: 700 }], chance(0.5) ? { align: 'right' } : {});
    if (kind < 0.85) return group([paragraph([words(3)]), paragraph([words(6)], { size: pick([8, 12]) })]);
    if (kind < 0.95) return heading(2, [words(3)]);
    return paragraph(['']);
  };

  const boxOf = (depth: number): Block =>
    box(
      Array.from({ length: int(0, 2) }, () => (depth < 2 && chance(0.2) ? boxOf(depth + 1) : depth < 1 && chance(0.15) ? gridOf(true, depth + 1) : text())),
      {
        ...(chance(0.6) ? { stroke: { width: pick([0.3, 0.5, 1, 2]), color: '#555555' } } : {}),
        ...(chance(0.4) ? { radius: pick([2, 4, 8]) } : {}),
        ...inset(),
      },
    );

  const cell = (rich: boolean, depth: number): Block => {
    if (!rich) return text();
    const kind = next();
    if (kind < 0.18) return boxOf(depth + 1);
    if (kind < 0.24 && depth < 1) return gridOf(true, depth + 1);
    return text();
  };

  function gridOf(nested: boolean, depth: number): Block {
    const columns = columnsOf(int(1, nested ? 2 : 4), nested);
    const cells = Array.from({ length: int(1, nested ? 2 : 4) }, () =>
      columns.slice(0, int(1, columns.length)).map(() => cell(depth < 2, depth)),
    );
    return grid({ columns, cells, ...(chance(0.5) ? { gutter: pick([2, 4, 10]) } : {}) });
  }

  const rulesOf = (): boolean | TableRules =>
    pick<boolean | TableRules>([
      false,
      true,
      { width: 0.4, color: '#aaaaaa' },
      { width: pick([0.4, 1, 3]), color: '#777777', vertical: true },
      { width: pick([0.4, 2]), color: '#777777', frame: true },
      { width: pick([0.4, 1, 5]), color: '#333333', vertical: true, frame: true },
    ]);

  const tableOf = (): Block => {
    const columns = columnsOf(int(1, 3), false);
    const splitRows = chance(0.3);
    const header = Array.from({ length: pick([0, 0, 1, 2]) }, () => columns.map(() => cell(true, 0)));
    const rows = Array.from({ length: int(1, 14) }, () => columns.map(() => cell(!splitRows, 0)));
    const rules = rulesOf();
    return table({
      columns,
      ...(header.length > 0 ? { header } : {}),
      rows,
      ...(rules !== false || chance(0.5) ? { rules } : {}),
      ...inset(),
      ...(chance(0.5) ? { gutter: pick([0, 3, 8]) } : {}),
      ...(chance(0.2) ? { keepLastRows: int(1, 3) } : {}),
      ...(splitRows ? { splitRows } : {}),
    });
  };

  const content: Block[] = [];
  for (let b = int(1, 5); b > 0; b -= 1) {
    const kind = next();
    if (kind < 0.45) content.push(tableOf());
    else if (kind < 0.65) content.push(boxOf(0));
    else if (kind < 0.8) content.push(gridOf(false, 0));
    else if (kind < 0.87) content.push(pageBreak());
    else if (kind < 0.93) content.push(spacer(int(10, 200)));
    else content.push(text());
  }
  const width = pick([360, 420, 595.28]);
  const margin = pick([20, 40]);
  return {
    meta: { title: 'Insets', author: 'Example Author', lang: 'en', creationDate: '2026-12-12' },
    page: { width, height: pick([420, 600, 841.89]), margins: { top: margin, right: margin, bottom: margin, left: margin } },
    style: { font: 'Inter', size: pick([8, 10, 12]), hyphenate: chance(0.3) },
    content,
  };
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

/** A copy of a document with every number `inset` of a table or a box written as `{ x, y }`; and how many. */
function perAxis(document: DocumentNode): { document: DocumentNode; count: number } {
  const copy = structuredClone(document);
  let count = 0;
  const visit = (block: Block): void => {
    if ((block.type === 'table' || block.type === 'box') && typeof block.inset === 'number') {
      (block as { inset: unknown }).inset = { x: block.inset, y: block.inset };
      count += 1;
    }
    if (block.type === 'table') [...(block.header ?? []), ...block.rows].forEach((row) => row.forEach(visit));
    if (block.type === 'grid') block.cells.forEach((row) => row.forEach(visit));
    if (block.type === 'box' || block.type === 'group' || block.type === 'section') block.content.forEach(visit);
  };
  copy.content.forEach(visit);
  return { document: copy, count };
}

/** The outcome of each generated document, kept by the first test for the last one. */
const outcomes = new Map<number, string>();

/** The outcomes of 0.8.0 for each run of `RUN` generated documents, hashes and errors joined. */
const PINNED = [
  'b4a99580988af4b45bff1d95e8389a34cab0808eb92fabc38a99297e4cdf9c6f',
  '9062ae1e65abb99fe29e7894c90d400bd205e74b68e7f7e8edf500062963e96a',
  '904478edbe889114f50c5a4f8904219dba76a291d159d5293638007befe83f18',
  '741598a7f75ac592778c357f2e9e1f78b9d6f6d8001d552f7b53159546d12f83',
  'b7165c0850a0f956efd212a5b27e32cf25334c91a1fef806fe6139b17f7c9403',
  'cf108b97fdfd1281472d5e9dc6c03f91f00b7b5a10184b4e19ad89ea3dba43fa',
];

describe('number insets, generated', () => {
  it('render the fixture and the examples to the bytes of 0.8.0', { timeout: 120_000 }, async () => {
    const basic = basicFixture();
    const got = [pinnedHash((await render(basic.document, { fonts: basic.fonts })).pdf)];
    const exampleFonts = loadFonts();
    for (const build of [letter, invoice, form] as (() => Example)[]) {
      const { document, assets } = build();
      got.push(pinnedHash((await render(document, { fonts: exampleFonts, assets })).pdf));
    }
    expect(got).toEqual([
      'ee25d77a92df54855078b66187e9ea394cf51d59c111381108e7739b714aa2f7',
      'b749df2c6ba589215fe363c7677d0c26d3f776001a22a25c71cd0dd982f7e680',
      'a32e4ed5ce7176ea9771310e077682ac8a531fe572949c393a7d1846a872c4b8',
      '7790d19344a39161851856a6d1551c66fd63813082cfcf75942e8692f98fdabd',
    ]);
  });

  it(`render ${DOCUMENTS} documents to the bytes of 0.8.0`, { timeout: 900_000 }, async () => {
    const started = performance.now();
    const digests: string[] = [];
    const count = { rendered: 0, failed: 0 };
    let digest = createHash('sha256');
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const got = await outcome(generate(seed));
      outcomes.set(seed, got);
      if (/^[0-9a-f]{64}$/.test(got)) count.rendered += 1;
      else count.failed += 1;
      expect(got, `seed ${seed}`).not.toMatch(/^INTERNAL/);
      digest.update(`${seed} ${got}\n`);
      if (seed % RUN === 0) {
        digests.push(digest.digest('hex'));
        digest = createHash('sha256');
      }
    }
    console.info(`number insets, generated: ${JSON.stringify(count)} in ${Math.round((performance.now() - started) / 1000)} s`);
    expect(digests).toEqual(PINNED);
    expect(count.rendered).toBeGreaterThan(DOCUMENTS / 2);
  });

  it(`render the same ${DOCUMENTS} documents with every inset as { x: n, y: n } to the same bytes`, { timeout: 900_000 }, async () => {
    const started = performance.now();
    const count = { compared: 0, insets: 0, rendered: 0 };
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const document = generate(seed);
      const converted = perAxis(document);
      if (converted.count === 0) continue;
      const plain = outcomes.get(seed) ?? (await outcome(document));
      expect(await outcome(converted.document), `seed ${seed}`).toBe(plain);
      count.compared += 1;
      count.insets += converted.count;
      if (/^[0-9a-f]{64}$/.test(plain)) count.rendered += 1;
    }
    console.info(`insets as { x: n, y: n }, generated: ${JSON.stringify(count)} in ${Math.round((performance.now() - started) / 1000)} s`);
    expect(count.rendered).toBeGreaterThan(DOCUMENTS / 2);
  });
});
