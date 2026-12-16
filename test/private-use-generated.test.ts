// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Private-use characters in drawn text are refused. The invariant, on generated documents (paragraphs,
// headings, table cells in auto and fractional columns, check box and choices labels, a placed block,
// headers and footers; hyphenation on and off; Inter alone and with a fallback font): a document without
// them renders exactly the bytes it rendered on 0.5.0, but for a piece without letters shaped with the script of
// the text around it, or fails with the same error; the same document with one private-use character put into one
// of its texts at a random place is refused, naming it.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkbox, choices, paragraph, placed, render, RenderError, table } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, Inline } from '../src/index.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { FALLBACK, make, random } from './support/generated-text.ts';
import type { Made } from './support/generated-text.ts';

const inter = basicFixture().fonts;
const MONO = 'DejaVu Sans Mono';
const fonts: FontInput[] = [...inter, { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') }];

/** The pinned hash of a render, or its error as code and details. */
const outcome = async (document: DocumentNode, fallback: boolean): Promise<string> => {
  try {
    const result = await render(document, { fonts, ...(fallback ? { fallbackFonts: [MONO] } : {}), limits: { maxPages: 500 } });
    return pinnedHash(result.pdf);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${JSON.stringify(error.details)}`;
  }
};

/** Symbols Inter has, in place of those only the fallback font has when a document has no fallback font. */
const INTER_SYMBOLS = ['⚠', '✓', '→'];

/** The inlines of a made block; without fallback fonts, Inter's symbols for the fallback ones. */
function inlines(made: Made, fallback: boolean, limit = Infinity): Inline[] {
  return made.parts.map(({ part }) => {
    if (typeof part !== 'string' && !('text' in part)) return part;
    let value = typeof part === 'string' ? part : part.text;
    if (!fallback) value = value.replace(new RegExp(`[${FALLBACK.join('')}]`, 'gu'), (ch) => INTER_SYMBOLS[FALLBACK.indexOf(ch) % INTER_SYMBOLS.length]!);
    if (limit !== Infinity) value = [...value].slice(0, limit).join('');
    return typeof part === 'string' ? value : { ...part, text: value };
  });
}

/** One generated document of a seed: blocks, tables, check boxes, choices, a placed block, a header and a footer. */
function documentFor(seed: number): { document: DocumentNode; fallback: boolean } {
  const fallback = seed % 2 === 0;
  const next = random(seed);
  const block = (): Block => {
    const made = make(next);
    return { ...made.block, content: inlines(made, fallback), hyphenate: next() < 0.5 } as Block;
  };
  const label = (): Inline[] => inlines(make(next), fallback, 12).slice(0, 2);
  const bodyWidth = 120 + Math.floor(next() * 260);
  const content: Block[] = [
    block(),
    placed({ x: 20, y: 20, width: 100, height: 800, content: [paragraph(label())] }),
    block(),
    table({ columns: [{ auto: true }, { fr: 1 }], rows: [[paragraph(label()), block()], [paragraph(label()), block()]], splitRows: true }),
    table({ columns: [{ auto: true }, { fr: 1 }], rows: [[checkbox({ checked: next() < 0.5, label: label() }), paragraph(label())]] }),
    checkbox({ label: label() }),
    choices({ items: [{ label: label() }, { label: label(), checked: true }, { label: label() }] }),
    block(),
  ];
  const document: DocumentNode = {
    meta: { title: 'Erzeugte Absätze', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
    page: {
      width: bodyWidth + 80,
      height: 900,
      margins: { top: 60, right: 40, bottom: 60, left: 40 },
      header: { content: [paragraph(label(), { size: 7 })] },
      footer: { content: [paragraph(label(), { size: 7, hyphenate: true })] },
    },
    style: { font: 'Inter', size: 9, lineHeight: 12, spaceAfter: 3 },
    content,
  };
  return { document, fallback };
}

/** A text of a document that is drawn: the list that holds it, its place there and the face of its run. */
interface Holder {
  list: Inline[];
  index: number;
  face: string;
  /** Where the text is: header, footer, placed block, table cell, checkbox, choices or body. */
  path: string;
}

/** Every text of the document, in the order of the tree, with the face it is drawn in. */
function texts(document: DocumentNode): Holder[] {
  const found: Holder[] = [];
  const add = (list: Inline[], weight: number, italic: boolean, path: string): void => {
    list.forEach((inline, index) => {
      if (typeof inline !== 'string' && !('text' in inline)) return;
      const w = typeof inline === 'string' ? weight : (inline.weight ?? weight);
      const i = typeof inline === 'string' ? italic : (inline.italic ?? italic);
      found.push({ list, index, face: `Inter-${w}-${i ? 'italic' : 'normal'}`, path });
    });
  };
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, path);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const block = node as Record<string, unknown>;
    if (block['type'] === 'paragraph' || block['type'] === 'heading') {
      const level = block['level'];
      const weight = (block['weight'] as number | undefined) ?? (level === 1 ? 700 : level === 2 ? 600 : 400);
      add(block['content'] as Inline[], weight, (block['italic'] as boolean | undefined) ?? false, path);
      return;
    }
    if (block['type'] === 'checkbox') {
      if (block['label']) add(block['label'] as Inline[], 400, false, `${path} checkbox`);
      return;
    }
    if (block['type'] === 'choices') {
      for (const item of block['items'] as { label: Inline[] }[]) add(item.label, 400, false, `${path} choices`);
      return;
    }
    const inner = block['type'] === 'placed' ? 'placed' : block['type'] === 'table' ? `${path} table` : path;
    for (const key of ['content', 'rows', 'cells']) walk(block[key], inner);
  };
  walk(document.page.header?.content, 'header');
  walk(document.content, 'body');
  walk(document.page.footer?.content, 'footer');
  return found;
}

/** Private-use characters to put in: Inter's glyphs, the ends of the ranges and characters no font maps. */
const PRIVATE_USE = [0xe088, 0xe000, 0xf6c3, 0xf8ff, 0xf020, 0xf0000, 0xffffd, 0x100000, 0x10fffd, 0xe8e8];

describe('private-use characters, the invariant', () => {
  it('renders 150 generated documents as pinned, and refuses each with a private-use character put in', { timeout: 600_000 }, async () => {
    const started = performance.now();
    const digest = createHash('sha256');
    let rendered = 0;
    let refusedByRule = 0;
    let failedBefore = 0;
    const paths = new Map<string, number>();
    for (let seed = 1; seed <= 150; seed += 1) {
      const { document, fallback } = documentFor(seed);
      const clean = await outcome(document, fallback);
      digest.update(`${seed} ${clean}\n`);
      const ok = /^[0-9a-f]{64}$/.test(clean);
      if (ok) rendered += 1;

      const next = random(seed + 700_000);
      const changed = structuredClone(document);
      const holders = texts(changed);
      // A place first, then a text there, so that every place gets its share.
      const places = [...new Set(holders.map((one) => one.path))];
      const place = places[Math.floor(next() * places.length)]!;
      const there = holders.filter((one) => one.path === place);
      const holder = there[Math.floor(next() * there.length)]!;
      const codePoint = PRIVATE_USE[Math.floor(next() * PRIVATE_USE.length)]!;
      const inline = holder.list[holder.index]!;
      const value = typeof inline === 'string' ? inline : (inline as { text: string }).text;
      const points = [...value];
      const at = Math.floor(next() * (points.length + 1));
      const inserted = [...points.slice(0, at), String.fromCodePoint(codePoint), ...points.slice(at)].join('');
      holder.list[holder.index] = typeof inline === 'string' ? inserted : { ...(inline as object), text: inserted } as Inline;
      const want = `MISSING_GLYPH ${JSON.stringify({ font: holder.face, char: `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`, reason: 'private use' })}`;
      const got = await outcome(changed, fallback);
      if (ok) {
        expect(got, `seed ${seed}`).toBe(want);
        refusedByRule += 1;
      } else {
        // A document that fails without it may fail first for that reason, or for the character.
        expect([clean, want], `seed ${seed}`).toContain(got);
        failedBefore += 1;
      }
      paths.set(place, (paths.get(place) ?? 0) + 1);
    }
    console.info(
      `private-use characters, the invariant: ${rendered} rendered, ${refusedByRule} refused, ${failedBefore} failing without, ${JSON.stringify([...paths])} in ${Math.round((performance.now() - started) / 1000)} s`,
    );
    // The outcomes of the 150 documents without private-use characters: hashes and errors, joined, as on 0.5.0
    // but for a piece without letters shaped with the script of the text around it and for a space after a
    // character from a fallback font drawn in the font of the text, and for a line with a character from a fallback
    // font, placed by the metrics of the font of its text, and for a space at the end of each line that a newline ends. 139 of them render; 11
    // fail, as on 0.5.0.
    expect(digest.digest('hex')).toBe('0541597eeca5b543eaed7254d8231acab512bc6fb2507c228c3cf080b1f5de48');
    expect(rendered).toBeGreaterThan(130);
    // Every place holds a share of the characters put in.
    for (const place of ['header', 'footer', 'placed', 'body', 'body table', 'body table checkbox', 'body checkbox', 'body choices']) {
      expect(paths.get(place) ?? 0, place).toBeGreaterThan(8);
    }
  });
});
