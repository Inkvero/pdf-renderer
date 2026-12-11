// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents with groups whose `keepTogether` is left open, to lay out the same document without the
// keep, with `true` and with `'ifFits'`.

import type { Fragment } from '../../src/layout/blocks.ts';
import type { Band, Block, DocumentNode } from '../../src/tree.ts';
import { EPSILON } from '../../src/units.ts';

export type Keep = boolean | 'ifFits';

/** Stands for the value under test in a generated document; `withKeep` replaces it. */
const OPEN = '\u0000open';

export const LINE = 14;

/** A small deterministic generator (mulberry32). */
export const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export interface KeepDocument {
  /** The document with the open keeps still open: pass it through `withKeep`. */
  document: DocumentNode;
  /** The words of the content, in reading order. Headers, footers and table header rows hold none. */
  words: string[];
  /** For each open keep, the first word of its group, if it has one. */
  slots: (string | undefined)[];
}

/** A word of the content: `w` and a number in base 36. Nothing else in a generated document looks like one. */
export const isWord = (text: string): boolean => /^w[0-9a-z]+$/.test(text);

/**
 * A document of paragraphs of 1 to 80 lines, headings, ordinary and kept spacers, page breaks, tables with
 * header rows and `keepLastRows`, grids, and groups nested up to 3 deep, in table and grid cells too. Most groups
 * have the open keep, some `keepTogether: true`, some `keepWithNext`. The page body is 150 to 700 pt, under a
 * first-page header of another height than the header of the other pages.
 */
export function keepDocument(seed: number): KeepDocument {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const words: string[] = [];
  let count = 0;
  const fresh = (): string => {
    count += 1;
    const word = `w${count.toString(36)}`;
    words.push(word);
    return word;
  };
  const spaceAfter = pick([0, 0, 4]);
  const bodyHeight = int(150, 700);

  const lines = (n: number): Block => ({ type: 'paragraph', content: [Array.from({ length: n }, fresh).join('\n')] });
  const slots: (string | undefined)[] = [];
  /** The keeps of a group whose content made the words from `from` on. */
  const keepOf = (from: number): Partial<Extract<Block, { type: 'group' }>> => {
    const roll = next();
    const open = (): never => {
      slots.push(words[from]);
      return `${OPEN}${slots.length - 1}` as never;
    };
    return {
      ...(roll < 0.6 ? { keepTogether: open() } : roll < 0.68 ? { keepTogether: true } : roll < 0.72 ? { keepTogether: false } : {}),
      ...(next() < 0.3 ? { keepWithNext: true } : {}),
    };
  };
  /** A cell: a word, or a group of short paragraphs with an open keep. */
  const cell = (): Block => {
    if (next() < 0.6) return lines(1);
    const from = words.length;
    return { type: 'group', content: Array.from({ length: int(1, 3) }, () => lines(int(1, 3))), ...keepOf(from) };
  };

  const block = (depth: number): Block => {
    const kind = next();
    if (kind < 0.4) return lines(next() < 0.2 ? int(10, 80) : int(1, 8));
    if (kind < 0.5) return { type: 'heading', level: 2, content: [fresh()], lineHeight: LINE };
    if (kind < 0.58) return { type: 'spacer', height: int(0, 60) };
    if (kind < 0.62) return { type: 'spacer', height: int(0, 30), keep: true };
    if (kind < 0.64) return { type: 'pageBreak' };
    if (kind < 0.72) {
      const columns = int(1, 3);
      const header = next() < 0.6 ? { header: [Array.from({ length: columns }, (): Block => ({ type: 'paragraph', content: ['th'] }))] } : {};
      const rows = Array.from({ length: next() < 0.2 ? int(10, 40) : int(1, 6) }, () => Array.from({ length: columns }, cell));
      return { type: 'table', columns: Array.from({ length: columns }, () => ({ fr: 1 })), ...header, rows, ...(next() < 0.3 ? { keepLastRows: int(1, 3) } : {}) };
    }
    if (kind < 0.76) return { type: 'grid', columns: [{ fr: 1 }, { fr: 2 }], cells: [[cell(), cell()]] };
    if (depth < 3) {
      const from = words.length;
      return { type: 'group', content: Array.from({ length: int(1, 4) }, () => block(depth + 1)), ...keepOf(from) };
    }
    return lines(int(1, 8));
  };
  const content = Array.from({ length: int(1, 14) }, () => block(0));

  const band = (n: number): Band => ({ content: [{ type: 'paragraph', content: [Array.from({ length: n }, (_, i) => `Head ${i + 1}`).join('\n')] }], offset: 2 });
  const document: DocumentNode = {
    meta: { title: 'Permit', author: 'Example Author', lang: 'en', creationDate: '2026-12-11' },
    page: {
      width: 400,
      height: bodyHeight + 80,
      margins: { top: 60, right: 20, bottom: 20, left: 20 },
      // The first page has a header of 1 to 4 lines, the others one of 1 line, or none.
      firstHeader: band(int(1, 4)),
      ...(next() < 0.7 ? { header: band(1) } : {}),
    },
    style: { font: 'Inter', size: 10, lineHeight: LINE, spaceAfter, hyphenate: false },
    content,
  };
  return { document, words, slots };
}

/**
 * The document with every open keep set to `keep`, or left out for `undefined`. With `only`, just that open keep
 * (by its index in `slots`) is set; the others are left out.
 */
export function withKeep(document: DocumentNode, keep: Keep | undefined, only?: number): DocumentNode {
  const map = (block: Block): Block => {
    switch (block.type) {
      case 'group': {
        const { keepTogether, ...rest } = block;
        const open = typeof keepTogether === 'string' && keepTogether.startsWith(OPEN);
        const chosen = open && (only === undefined || keepTogether === `${OPEN}${only}`);
        const value = open ? (chosen ? keep : undefined) : keepTogether;
        return { ...rest, content: block.content.map(map), ...(value !== undefined ? { keepTogether: value } : {}) };
      }
      case 'table':
        return { ...block, rows: block.rows.map((row) => row.map(map)) };
      case 'grid':
        return { ...block, cells: block.cells.map((row) => row.map(map)) };
      default:
        return block;
    }
  };
  return { ...document, content: document.content.map(map) };
}

/** The group of open keep `only`, with `keepTogether: keep`. */
export function slotGroup(document: DocumentNode, keep: Keep, only: number): Block | undefined {
  let found: Block | undefined;
  const visit = (block: Block): void => {
    if (block.type === 'group') {
      if (block.keepTogether === `${OPEN}${only}`) found = { ...withKeep({ ...document, content: [block] }, keep, only).content[0]! };
      block.content.forEach(visit);
    } else if (block.type === 'table') block.rows.forEach((row) => row.forEach(visit));
    else if (block.type === 'grid') block.cells.forEach((row) => row.forEach(visit));
  };
  document.content.forEach(visit);
  return found;
}


/**
 * The reference for whether fragments kept together fit in a page body of `room`: walked one by one in the order
 * pagination places them from the top of an empty page, with the gap after each content, without ordinary spacers,
 * each part between forced breaks on its own.
 */
export function fitsByWalk(fragments: readonly Fragment[], room: number): boolean {
  let last: Fragment | undefined;
  let lastY = 0;
  for (const fragment of fragments) {
    if (fragment.breakBefore === 'forced') last = undefined;
    if (fragment.discardable) continue;
    const y = last ? lastY + last.height + last.spaceAfter : 0;
    if (y + fragment.height > room + EPSILON) return false;
    if (fragment.height > 0 || fragment.items.length > 0) {
      last = fragment;
      lastY = y;
    }
  }
  return true;
}

/** The next float after `x` (`steps` > 0) or before it (`steps` < 0). */
export const nextFloat = (x: number, steps: number): number => {
  const view = new Float64Array([x]);
  const bits = new BigInt64Array(view.buffer);
  bits[0] = bits[0]! + BigInt(steps);
  return view[0]!;
};

/**
 * A nested structure for the edge of the page body: groups (mostly with `keepTogether: 'ifFits'`), sections with
 * and without a language and with page breaks, empty groups and sections, groups of placed blocks only,
 * paragraphs in mixed sizes, leadings and `spaceAfter`, ordinary and kept spacers, some of no height.
 */
export function edgeStructure(seed: number, options: { spacers?: boolean } = {}): Block {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  let count = 0;
  const paragraph = (): Block => ({
    type: 'paragraph',
    content: [Array.from({ length: int(1, 4) }, () => `w${(count++).toString(36)}`).join('\n')],
    size: pick([7.3, 8, 9.1, 10.7, 11.9]),
    lineHeight: { em: pick([1.17, 1.31, 1.43, 1.618]) },
    spaceAfter: pick([0, 0.7, 2.9, 4.13]),
  });
  const empty = (): Block =>
    pick<Block>([
      { type: 'group', content: [] },
      { type: 'section', content: [] },
      { type: 'section', content: [{ type: 'group', content: [], keepTogether: 'ifFits' }] },
      { type: 'group', content: [{ type: 'placed', x: 0, y: 0, width: 40, height: 20, content: [{ type: 'paragraph', content: ['p'] }] }], keepTogether: 'ifFits' },
      { type: 'section', content: [{ type: 'section', content: [] }] },
    ]);
  const group = (depth: number): Block => {
    const content: Block[] = [];
    for (let i = int(1, 3); i > 0; i -= 1) {
      const roll = next();
      if (depth > 0 && roll < 0.4) content.push(group(depth - 1));
      else if (depth > 0 && roll < 0.5) content.push({ type: 'section', ...(next() < 0.5 ? { lang: 'de' } : {}), content: [paragraph(), ...(next() < 0.6 ? [group(depth - 1)] : [])] });
      else if (roll < 0.55) content.push({ type: 'pageBreak' });
      else if (roll < 0.62) content.push(empty());
      else if (roll < 0.68) content.push({ type: 'spacer', height: pick([0, 0, 0.001, 2.5]), keep: true });
      else if (options.spacers !== false && roll < 0.74) content.push({ type: 'spacer', height: pick([0, 3, 11.3]) });
      else content.push(paragraph());
    }
    return { type: 'group', content, keepTogether: pick<Keep | undefined>(['ifFits', 'ifFits', 'ifFits', true, undefined]) } as Block;
  };
  return group(int(1, 5));
}

/**
 * A group of paragraphs that mix Latin with Hebrew or Arabic words, in mixed sizes and leadings, with inner groups
 * that keep with `'ifFits'`, `true` or not at all, nested up to 3 deep.
 */
export function rightToLeftStructure(seed: number): Block {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const words = ['card', 'loan', 'שלום', 'ספר', 'קריאה', 'ספרייה', 'مرحبا', 'كتاب', 'مكتبة', 'قراءة', '2026', 'A-12'];
  const line = (): string => Array.from({ length: int(1, 6) }, () => pick(words)).join(' ');
  const paragraph = (): Block => ({
    type: 'paragraph',
    content: [Array.from({ length: next() < 0.2 ? int(8, 30) : int(1, 5) }, line).join('\n')],
    size: pick([8, 9.1, 10.7]),
    lineHeight: { em: pick([1.17, 1.31, 1.43]) },
    spaceAfter: pick([0, 2.9, 4.13]),
  });
  const group = (depth: number): Block => ({
    type: 'group',
    content: Array.from({ length: int(1, 4) }, () => (depth > 0 && next() < 0.4 ? group(depth - 1) : paragraph())),
    keepTogether: pick<Keep | undefined>(['ifFits', 'ifFits', true, undefined]),
  } as Block);
  return group(int(1, 3));
}
