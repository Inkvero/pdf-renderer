// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated `choices` blocks. What is checked follows from the positions the layout reports and from the
// width of each item, not from how the layout reached them: every item inside the width, no two items
// overlapping, items in reading order, a new line only where the item would not fit on the line before, a
// wrapped item alone on its line, and the text of the labels unchanged, on the page and read back through
// the tag tree.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { choices, mm, pageNumber, render, text } from '../src/index.ts';
import { createLayoutContext, layoutBlock, naturalWidth } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import type { DocumentNode, Inline } from '../src/tree.ts';
import { EPSILON } from '../src/units.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture } from './support/fixtures.ts';
import { structureText } from './support/struct.ts';

type TextItem = Extract<Item, { kind: 'text' }>;
type RectItem = Extract<Item, { kind: 'rect' }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

const BLOCKS = 2_000;
/** Every this many blocks is also rendered and read back through the tag tree. */
const READ_BACK_EVERY = 20;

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
  'Verloren', 'Haustier', 'Schlüssel', 'Ja', 'Nein', 'Sonstiges', 'Einzugsermächtigung', 'Wohnungsübergabe', 'Keller',
  'Dachboden', 'Briefkasten', 'Zähler', 'Rauchmelder', 'a', 'in', 'der', 'Mieterin', 'Vermieter', 'Übergabe', 'WWW',
];
const LETTERS = 'abcdefghijklmnopqrstuvwxyzäöüßABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ';

interface Generated {
  block: ReturnType<typeof choices>;
  /** The text of each label, a page number as `#`. */
  labels: string[];
  width: number;
  fontSize: number;
  align: 'left' | 'right' | 'center';
}

/** Both sides the same way: no soft hyphen or hyphen added at a break, no newline, no spaces, digits of a page number as `#`. */
const normalise = (value: string): string => value.replace(/[\u00ad\-\n ]/g, '').replace(/\d+/g, '#');
/** As read back through the tag tree: as `normalise`, but with the spaces, one for several, and a newline read as a space. */
const readable = (value: string): string => value.replace(/[-\u00ad]/g, '').replace(/ *\n/g, ' ').replace(/\d+/g, '#').replace(/ +/g, ' ').trim();

/**
 * Labels of 1 to 200 characters made of words: form words, and words of random letters, which may be longer
 * than a narrow line. Most labels on a form are short, so most are up to 20 characters. The blocks draw their
 * labels from this set, so the text of a label is shaped once and the time goes into the layout.
 */
const LABELS = ((): string[] => {
  const next = random(0);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const word = (): string => (next() < 0.6 ? pick(WORDS) : Array.from({ length: int(1, 24) }, () => pick([...LETTERS])).join(''));
  return Array.from({ length: 1_000 }, () => {
    const length = next() < 0.88 ? int(1, 20) : int(21, 200);
    let value = word();
    while (value.length < length) value += ` ${word()}`;
    return value.slice(0, length).trim();
  });
})();

/**
 * One block. Most forms have a few choices, so small blocks are the most common; the whole range, up to 100
 * items, is in the set too.
 */
function generate(seed: number): Generated {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const r = next();
  const count = r < 0.75 ? int(1, 6) : r < 0.95 ? int(1, 20) : int(1, 100);
  const label = (): string => pick(LABELS);
  const fontSize = int(14, 28) / 2;
  // Now and then a label with a newline, a soft hyphen or a page number, or one that draws nothing.
  const items = Array.from({ length: count }, (): { source: string; label: Inline[] } => {
    let value = label();
    const r2 = next();
    if (r2 < 0.04) value = pick(['', ' ', '\n']);
    else if (r2 < 0.08) value += `\n${label()}`;
    else if (r2 < 0.12 && value.length > 6) value = `${value.slice(0, 3)}\u00ad${value.slice(3)}`;
    else if (r2 < 0.16) return { source: `${value} #`, label: [`${value} `, pageNumber()] };
    // Some labels in a size of their own, so the baselines of a line differ.
    return { source: value, label: next() < 0.3 ? [text(value, { size: int(14, 28) / 2 })] : [value] };
  });
  const labels = items.map((item) => item.source);
  // A square of size 0 comes with spacing, so items never share a left edge.
  const size = next() < 0.03 ? 0 : next() < 0.8 ? int(8, 32) / 2 : undefined;
  const block = choices({
    items: items.map((item) => ({ label: item.label, ...(next() < 0.4 ? { checked: true } : {}) })),
    ...(size !== undefined ? { size } : {}),
    ...(next() < 0.7 ? { gap: int(0, 16) / 2 } : {}),
    ...(size === 0 ? { spacing: int(2, 40) / 2 } : next() < 0.7 ? { spacing: int(0, 40) / 2 } : {}),
    ...(next() < 0.6 ? { rowGap: int(0, 20) / 2 } : {}),
  });
  const r3 = next();
  const align = r3 < 0.1 ? 'right' : r3 < 0.2 ? 'center' : 'left';
  return { block, labels, width: mm(int(200, 1800) / 10), fontSize, align };
}

const documentOf = (content: DocumentNode['content'], fontSize: number, bodyWidth: number, align: Generated['align'] = 'left', height = 14_400): DocumentNode =>
  validateDocument({
    meta: { title: 'Erzeugte Auswahl', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-10' },
    page: { width: bodyWidth + 80, height, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
    style: { font: 'Inter', size: fontSize, lineHeight: { em: 1.3 }, spaceAfter: 4, align },
    content,
  });

/** Checks one block and returns its height, its number of lines and whether an item wraps; failures name the seed. */
function check(seed: number, made: Generated): { height: number; lines: number; wraps: boolean } {
  const { block, labels, width, fontSize, align } = made;
  const doc = documentOf([block], fontSize, width, align);
  const ctx = { ...createLayoutContext(doc, book), path: 'content[0]' };
  const fragments = layoutBlock(block, width, ctx);
  expect(fragments, `seed ${seed}`).toHaveLength(1);
  const { items, height } = fragments[0]!;
  const size = block.size ?? mm(4);
  const gap = block.gap ?? size / 2;
  const spacing = block.spacing ?? size;

  // The P of each label that draws something, in item order.
  const draws = labels.map((label) => label.trim() !== '');
  const tags = ctx.tags.filter((tag) => tag.type === 'P').map((tag) => tag.id);
  expect(tags, `seed ${seed}`).toHaveLength(draws.filter(Boolean).length);
  const tagOf = draws.map((drawn, i) => (drawn ? tags[draws.slice(0, i).filter(Boolean).length] : undefined));
  const squares = items.filter((item): item is RectItem => item.kind === 'rect');
  expect(squares, `seed ${seed}`).toHaveLength(labels.length);
  const texts = items.filter((item): item is TextItem => item.kind === 'text');

  interface Placed { x: number; width: number; top: number; bottom: number; baseline: number; lines: number }
  const placed = labels.map((label, i): Placed => {
    const square = squares[i]!;
    const own = texts.filter((t) => 'tag' in t && t.tag === tagOf[i]);
    // The label as drawn, nothing lost or reordered; the spaces depend on where lines broke.
    expect(normalise(own.map((t) => t.text).join('')), `seed ${seed} item ${i}`).toBe(normalise(label));
    const natural = naturalWidth({ type: 'paragraph', content: block.items[i]!.label }, ctx);
    const itemWidth = draws[i] ? size + gap + natural : size;
    let top = square.y;
    let bottom = square.y + square.height;
    for (const t of own) {
      const right = t.x + book.measure(t.face, t.text, t.size, t.features);
      // Every glyph inside the block, and inside its item.
      expect(t.x, `seed ${seed} item ${i}`).toBeGreaterThanOrEqual(square.x + size + gap - EPSILON);
      expect(right, `seed ${seed} item ${i}`).toBeLessThanOrEqual(width + EPSILON);
      if (itemWidth <= width + EPSILON) expect(right, `seed ${seed} item ${i}`).toBeLessThanOrEqual(square.x + itemWidth + EPSILON);
      top = Math.min(top, t.baseline - t.face.ascent(t.size));
      bottom = Math.max(bottom, t.baseline + t.face.descent(t.size));
    }
    expect(square.x, `seed ${seed} item ${i}`).toBeGreaterThanOrEqual(0);
    expect(square.x + size, `seed ${seed} item ${i}`).toBeLessThanOrEqual(width + EPSILON);
    expect(top, `seed ${seed} item ${i}`).toBeGreaterThanOrEqual(-EPSILON);
    expect(bottom, `seed ${seed} item ${i}`).toBeLessThanOrEqual(height + EPSILON);
    return { x: square.x, width: itemWidth, top, bottom, baseline: square.y + size, lines: new Set(own.map((t) => t.baseline)).size };
  });

  // Lines in reading order: a line starts at the left edge, and only there.
  const lines: Placed[][] = [];
  placed.forEach((item, i) => {
    if (i === 0 || item.x === 0) lines.push([item]);
    else lines[lines.length - 1]!.push(item);
  });
  lines.forEach((line, k) => {
    for (let j = 1; j < line.length; j += 1) {
      const [before, item] = [line[j - 1]!, line[j]!];
      // One baseline for the line; items left to right, `spacing` apart, none overlapping.
      expect(item.baseline, `seed ${seed} line ${k}`).toBeCloseTo(line[0]!.baseline, 9);
      expect(item.x, `seed ${seed} line ${k}`).toBeCloseTo(before.x + before.width + spacing, 9);
      expect(item.x + item.width, `seed ${seed} line ${k}`).toBeLessThanOrEqual(width + EPSILON);
    }
    if (k === 0) return;
    const above = lines[k - 1]!;
    // Below the line above, without overlapping it.
    expect(Math.min(...line.map((item) => item.top)), `seed ${seed} line ${k}`).toBeGreaterThanOrEqual(Math.max(...above.map((item) => item.bottom)) - EPSILON);
    // A new line only when the item would not fit the line before.
    const last = above[above.length - 1]!;
    expect(last.x + last.width + spacing + line[0]!.width, `seed ${seed} line ${k}`).toBeGreaterThan(width + EPSILON);
  });
  // A wrapped label (or an item wider than the line) stands alone on its line.
  for (const line of lines) {
    if (line.some((item) => item.lines > 1 && item.width > width + EPSILON)) expect(line, `seed ${seed}`).toHaveLength(1);
    for (const item of line) if (item.width > width + EPSILON) expect(line, `seed ${seed}`).toHaveLength(1);
  }
  return { height, lines: lines.length, wraps: placed.some((item) => item.width > width + EPSILON) };
}

describe('generated choices', () => {
  it(`lays out ${BLOCKS} blocks with every item in place, and reads every ${READ_BACK_EVERY}th back as its labels`, { timeout: 320_000 }, async ({ skip }) => {
    const started = performance.now();
    const readBack: Generated[] = [];
    let wrapped = 0;
    let multiLine = 0;
    let items = 0;
    const seen = { newline: 0, softHyphen: 0, pageNumber: 0, blank: 0, sizeZero: 0, aligned: 0 };
    for (let seed = 1; seed <= BLOCKS; seed += 1) {
      const made = generate(seed);
      const { height, lines, wraps } = check(seed, made);
      items += made.labels.length;
      for (const label of made.labels) {
        if (label.trim() === '') seen.blank += 1;
        else if (label.includes('\n')) seen.newline += 1;
        if (label.includes('\u00ad')) seen.softHyphen += 1;
        if (label.endsWith('#')) seen.pageNumber += 1;
      }
      if (made.block.size === 0) seen.sizeZero += 1;
      if (made.align !== 'left') seen.aligned += 1;
      if (wraps) wrapped += 1;
      if (lines > 1) multiLine += 1;
      if (seed % READ_BACK_EVERY === 0 && height < 14_400 - 80) readBack.push(made);
    }
    const laidOut = performance.now() - started;

    // Read back in documents of 20 blocks, in the widest width and the smallest font size of them: no block
    // is taller there than where it was checked.
    let compared = 0;
    for (let from = 0; from < readBack.length; from += 20) {
      const group = readBack.slice(from, from + 20);
      const width = Math.max(...group.map((made) => made.width));
      const doc = documentOf(group.map((made) => made.block), Math.min(...group.map((made) => made.fontSize)), width, group[0]!.align);
      const { pdf } = await render(doc, { fonts, limits: { maxPages: 2_000, maxItems: 1_000_000 } });
      const structure = await structureText(pdf);
      if (!structure) skip('poppler is not installed');
      const expected = group.flatMap((made) => made.labels).filter((label) => label.trim() !== '').map(readable);
      expect(structure!.blocks.map((b) => readable(b.text)), `blocks ${from} to ${from + group.length}`).toEqual(expected);
      compared += expected.length;
    }
    console.log(
      `generated choices: ${BLOCKS} blocks, ${items} items, laid out and checked in ${Math.round(laidOut)} ms; ` +
        `${wrapped} with a wrapped item, ${multiLine} of several lines; ${compared} labels read back; total ${Math.round(performance.now() - started)} ms`,
    );
    // The set holds what it is for: blocks with a wrapped item, blocks of several lines, labels read back.
    expect(wrapped).toBeGreaterThan(100);
    expect(multiLine).toBeGreaterThan(500);
    expect(compared).toBeGreaterThan(500);
    for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(30);
  });
});
