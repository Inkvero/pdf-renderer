// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents laid out three ways: without the keeps under test, with `keepTogether: true` and with
// `keepTogether: 'ifFits'`. Where `true` lays a document out, `'ifFits'` gives the same pages and bytes; where
// `true` refuses kept content as too tall, `'ifFits'` lays it out and loses no word. Documents without the new
// value keep the bytes they had before it existed.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { render } from '../src/index.ts';
import { createLayoutContext, fitDecisions, layoutBlock } from '../src/layout/blocks.ts';
import type { Fragment } from '../src/layout/blocks.ts';
import type { LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, DocumentNode } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { edgeStructure, fitsByWalk, isWord, keepDocument, nextFloat, rightToLeftStructure, slotGroup, withKeep } from './support/keep-documents.ts';
import type { Keep } from './support/keep-documents.ts';
import { pinnedHash } from './support/pinned.ts';

const { fonts } = basicFixture();
const book = new FontBook(fonts);

const DOCUMENTS = 1500;
/** Every this many documents are rendered to bytes, besides being laid out. */
const RENDERED = 3;
const TOO_TALL = 'content kept together is taller than the page body';

/**
 * The bytes of the documents rendered without the keeps under test and with `true`, pinned before
 * `keepTogether: 'ifFits'` existed, but for a space at the end of each line that a newline ends: the sha256 of their pinned hashes (or
 * error codes and paths), in order.
 */
const PINNED = 'e532f0d41c6ff54c06775d649b4c1e47a732ff7d246ff9c29f9dad3c663f9add';

type Outcome = { laid: LaidOut } | { error: RenderError };

const lay = (document: DocumentNode, layoutAllFirst = false, fonts: FontBook = book): Outcome => {
  try {
    const doc = validateDocument(document);
    return { laid: paginate(doc, createLayoutContext(doc, fonts), { layoutAllFirst }) };
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return { error };
  }
};

const layWith = (document: DocumentNode, layoutAllFirst: boolean, fonts: FontBook): Outcome => lay(document, layoutAllFirst, fonts);

/** The pages of a layout as text, each font named by its key. */
const fingerprint = (laid: LaidOut): string =>
  JSON.stringify(laid, (key, value: unknown) => (key === 'face' ? (value as { key: string }).key : value));

/** The words drawn, page by page, in the order they are drawn. */
const drawnWords = (laid: LaidOut): string[] =>
  laid.pages.flatMap((page) => page.items.flatMap((item) => (item.kind === 'text' ? item.text.split(/\s+/).filter(isWord) : [])));

/**
 * The height of the tallest part of a block between forced breaks, stacked as pagination stacks it on an empty
 * page: the gaps between pieces with content, without ordinary spacers.
 */
const stackedHeight = (block: Block, document: DocumentNode): number => {
  const doc = validateDocument({ ...document, page: { ...document.page, height: 14_400 }, content: [block] });
  const ctx = { ...createLayoutContext(doc, book), pageBody: 14_000, path: 'content[0]' };
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  let tallest = 0;
  let last: Fragment | undefined;
  let lastY = 0;
  for (const fragment of layoutBlock(doc.content[0]!, width, ctx)) {
    if (fragment.breakBefore === 'forced') last = undefined;
    if (fragment.discardable) continue;
    const y = last ? lastY + last.height + last.spaceAfter : 0;
    tallest = Math.max(tallest, y + fragment.height);
    if (fragment.height > 0 || fragment.items.length > 0) {
      last = fragment;
      lastY = y;
    }
  }
  return tallest;
};

const outcomeOf = async (document: DocumentNode): Promise<string> => {
  try {
    return pinnedHash((await render(document, { fonts })).pdf);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${JSON.stringify(error.details)}`;
  }
};

describe("keepTogether: 'ifFits', generated documents", () => {
  it(`gives the bytes pinned before 'ifFits' for ${Math.ceil(DOCUMENTS / RENDERED)} documents without it and with true`, { timeout: 600_000 }, async () => {
    const hash = createHash('sha256');
    const written = { unkept: 0, true: 0 };
    for (let seed = 1; seed <= DOCUMENTS; seed += RENDERED) {
      const { document } = keepDocument(seed);
      for (const keep of [undefined, true] as const) {
        const outcome = await outcomeOf(withKeep(document, keep));
        if (/^[0-9a-f]{64}$/.test(outcome)) written[keep ? 'true' : 'unkept'] += 1;
        hash.update(`${seed} ${keep}: ${outcome}\n`);
      }
    }
    console.log(`documents written to bytes: ${JSON.stringify(written)} of ${Math.ceil(DOCUMENTS / RENDERED)} each`);
    expect(hash.digest('hex')).toBe(PINNED);
  });

  it(`agrees with true where true lays out, and loses no word where true refuses, in ${DOCUMENTS} documents`, { timeout: 600_000 }, async () => {
    const counts = { same: 0, refusedByTrue: 0, laidOutWhereRefused: 0, wordsLost: 0, refusedByAll: 0, rendered: 0 };
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const at = `seed ${seed}`;
      const { document, words } = keepDocument(seed);
      const arms = new Map<Keep | undefined, Outcome>([undefined, true, 'ifFits'].map((keep) => [keep as Keep | undefined, lay(withKeep(document, keep as Keep | undefined))]));
      const unkept = arms.get(undefined)!;
      const hard = arms.get(true)!;
      const ifFits = arms.get('ifFits')!;

      // Every word laid out is read back once, in order, whether kept or not.
      for (const outcome of [unkept, ifFits]) if ('laid' in outcome) expect(drawnWords(outcome.laid), at).toEqual(words);

      if ('laid' in hard) {
        expect('laid' in ifFits, `${at}: refused with 'ifFits' (${'error' in ifFits ? ifFits.error.message : ''})`).toBe(true);
        expect(fingerprint((ifFits as { laid: LaidOut }).laid), at).toBe(fingerprint(hard.laid));
        counts.same += 1;
        if (seed % RENDERED === 0) {
          expect((await render(withKeep(document, 'ifFits'), { fonts })).pdf, at).toEqual((await render(withKeep(document, true), { fonts })).pdf);
          counts.rendered += 1;
        }
      } else if ('laid' in unkept && hard.error.code === 'LAYOUT_IMPOSSIBLE' && hard.error.message === TOO_TALL) {
        counts.refusedByTrue += 1;
        expect('laid' in ifFits, `${at}: refused with 'ifFits' where it is laid out unkept (${'error' in ifFits ? ifFits.error.message : ''})`).toBe(true);
        counts.laidOutWhereRefused += 1;
        const drawn = drawnWords((ifFits as { laid: LaidOut }).laid);
        counts.wordsLost += words.length - drawn.length;
      }
      // 'ifFits' fails only where the document fails without the keeps under test too. (The other way round does not
      // hold in general: a paragraph's widow or orphan mark can be given up at another place on the page.)
      if ('error' in ifFits) {
        expect('error' in unkept, `${at}: 'ifFits' fails with ${ifFits.error.message}, unkept it lays out`).toBe(true);
        counts.refusedByAll += 1;
      }
      if (seed % 4 === 0 && 'laid' in ifFits) {
        const first = lay(withKeep(document, 'ifFits'), true);
        expect('laid' in first && fingerprint(first.laid), at).toBe(fingerprint(ifFits.laid));
      }
    }
    console.log(`'ifFits' in ${DOCUMENTS} documents: ${JSON.stringify(counts)}`);
    expect(counts.wordsLost).toBe(0);
    // The generator reaches both outcomes often enough to mean something.
    expect(counts.same).toBeGreaterThan(DOCUMENTS / 5);
    expect(counts.laidOutWhereRefused).toBeGreaterThan(DOCUMENTS / 5);
  });

  it(`lays out a group whose keep is given up where it stands as unkept content, with one keep open in ${DOCUMENTS} documents`, { timeout: 600_000 }, () => {
    const counts = { kept: 0, inPlace: 0, moved: 0, refused: 0 };
    /** The page a word is drawn on. */
    const pageOf = (laid: LaidOut, word: string): number =>
      laid.pages.findIndex((page) => page.items.some((item) => item.kind === 'text' && item.text.split(/\s+/).includes(word)));
    const pagesBefore = (laid: LaidOut, page: number): string => fingerprint({ ...laid, pages: laid.pages.slice(0, page), tags: [] });
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const { document, slots } = keepDocument(seed);
      if (slots.length === 0) continue;
      const slot = seed % slots.length;
      const first = slots[slot];
      const at = `seed ${seed}, keep ${slot}`;
      const unkept = lay(withKeep(document, undefined));
      const hard = lay(withKeep(document, true, slot));
      const ifFits = lay(withKeep(document, 'ifFits', slot));
      if ('error' in ifFits) {
        expect('error' in unkept, `${at}: 'ifFits' fails with ${ifFits.error.message}, unkept it lays out`).toBe(true);
        counts.refused += 1;
        continue;
      }
      if ('laid' in hard) {
        expect(fingerprint(ifFits.laid), at).toBe(fingerprint(hard.laid));
        counts.kept += 1;
        continue;
      }
      if (first === undefined || 'error' in unkept) continue;
      const page = pageOf(ifFits.laid, first);
      const unkeptPage = pageOf(unkept.laid, first);
      expect(page, at).toBeGreaterThanOrEqual(unkeptPage);
      if (page === unkeptPage && pagesBefore(ifFits.laid, page) === pagesBefore(unkept.laid, page)) {
        // Not kept, or kept and given up on the page where it stands: from there on it is unkept content.
        expect(fingerprint(ifFits.laid), at).toBe(fingerprint(unkept.laid));
        counts.inPlace += 1;
      } else {
        // Kept with what stands before it and moved to the next page first: it starts there.
        counts.moved += 1;
      }
    }
    console.log(`one keep 'ifFits' in ${DOCUMENTS} documents: ${JSON.stringify(counts)}`);
    expect(counts.inPlace).toBeGreaterThan(DOCUMENTS / 20);
  });

  it(`lays out a group that fits alone but not after the heading that starts its page as unkept content, in ${DOCUMENTS} documents`, { timeout: 600_000 }, () => {
    const counts = { givenUp: 0, kept: 0, refused: 0 };
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const { document, slots } = keepDocument(seed);
      if (slots.length === 0) continue;
      const slot = seed % slots.length;
      const at = `seed ${seed}, keep ${slot}`;
      // The page body is as tall as the group, or up to 13 pt taller: the group fits alone, not after a heading.
      const height = stackedHeight(slotGroup(document, true, slot)!, document);
      if (height <= 0) continue;
      const room = height + (seed % 14);
      const page = { ...document.page, height: room + document.page.margins.top + document.page.margins.bottom };
      const title: Block = { type: 'heading', level: 2, content: ['Heading'], lineHeight: 14 };
      const variant = (keep: Keep | undefined): DocumentNode => ({ ...document, page, content: [title, slotGroup(document, keep as Keep, slot)!] });
      // With true it must lay out alone. (It does not where an ordinary spacer ends the group just below the page
      // body: the gap before the spacer stays when the spacer is dropped.)
      if ('error' in lay({ ...document, page, content: [slotGroup(document, true, slot)!] })) continue;
      const unkept = lay(variant(undefined));
      const ifFits = lay(variant('ifFits'));
      const hard = lay(variant(true));
      // Kept after all, as true keeps it: a page break in the group puts the heading on a page of its own.
      if ('laid' in hard) {
        expect('laid' in ifFits && fingerprint(ifFits.laid), at).toBe(fingerprint(hard.laid));
        counts.kept += 1;
        continue;
      }
      if ('error' in unkept) {
        counts.refused += 1;
        continue;
      }
      expect('laid' in ifFits && fingerprint(ifFits.laid), at).toBe(fingerprint(unkept.laid));
      counts.givenUp += 1;
    }
    console.log(`a group after a heading, given up where it stands, in ${DOCUMENTS} documents: ${JSON.stringify(counts)}`);
    expect(counts.givenUp).toBeGreaterThan(DOCUMENTS / 2);
  });
});

describe("keepTogether: 'ifFits' at the edge of the page body", () => {
  const STRUCTURES = 2000;
  const base: DocumentNode = {
    meta: { title: 'Library card', author: 'Example Author', lang: 'en', creationDate: '2026-12-11' },
    page: { width: 260, height: 400, margins: { top: 20.3, right: 10, bottom: 19.7, left: 10 } },
    style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 },
    content: [],
  };

  it(`decides each group as walking its fragments decides, at the float where that flips and around it, in ${STRUCTURES} structures with such groups`, { timeout: 600_000 }, () => {
    const decided: { fragments: Fragment[]; fits: boolean }[] = [];
    fitDecisions.observe = (fragments, fits) => decided.push({ fragments, fits });
    const counts = { structures: 0, probes: 0, groups: 0, fit: 0, tooTall: 0 };
    try {
      for (let seed = 1; counts.structures < STRUCTURES; seed += 1) {
        const doc = validateDocument({ ...base, content: [edgeStructure(seed)] });
        /** The decisions of every group with keepTogether 'ifFits', inner ones first, for a page body of `room`. */
        const layOut = (room: number): { fragments: Fragment[]; fits: boolean }[] => {
          decided.length = 0;
          layoutBlock(doc.content[0]!, 240, { ...createLayoutContext(doc, book), pageBody: room, path: 'content[0]' });
          return [...decided];
        };
        const all = layOut(14_000);
        if (all.length === 0) continue;
        counts.structures += 1;
        // The outermost group, and one other, by the seed.
        for (const target of new Set([all.length - 1, seed % all.length])) {
          const fragments = all[target]!.fragments;
          let low = 0;
          let high = 14_000;
          if (fitsByWalk(fragments, low) || !fitsByWalk(fragments, high)) continue;
          while (nextFloat(low, 1) < high) {
            const middle = (low + high) / 2;
            const step = middle > low && middle < high ? middle : nextFloat(low, 1);
            if (fitsByWalk(fragments, step)) high = step;
            else low = step;
          }
          const rooms = [...Array.from({ length: 17 }, (_, k) => nextFloat(high, k - 8)), high - 1e-9, high + 1e-9, high - 1e-7, high + 1e-7, high - 1e-6, high + 1e-6];
          for (const room of rooms) {
            counts.probes += 1;
            for (const { fragments: of, fits } of layOut(room)) {
              expect(fits, `seed ${seed}, page body ${room}`).toBe(fitsByWalk(of, room));
              counts.groups += 1;
              counts[fits ? 'fit' : 'tooTall'] += 1;
            }
          }
        }
      }
    } finally {
      delete fitDecisions.observe;
    }
    console.log(`decisions at the edge: ${JSON.stringify(counts)}`);
    expect(counts.probes).toBeGreaterThan(STRUCTURES * 10);
  });

  /** The structure between two paragraphs, its outermost group with `keep`, on a page `height` high. */
  const edgeDocument = (structure: Block, keep: Keep | undefined, height: number): DocumentNode => {
    const { keepTogether: _, ...rest } = structure as Extract<Block, { type: 'group' }>;
    return {
      ...base,
      page: { ...base.page, height },
      content: [{ type: 'paragraph', content: ['pre'] }, { ...rest, ...(keep === undefined ? {} : { keepTogether: keep }) }, { type: 'paragraph', content: ['post'] }],
    };
  };

  /** Where true flips from refused to laid out, the page heights at and around it: 'ifFits' as true, or unkept. */
  const checkEdge = (structure: Block, height: number, at: string, fonts: FontBook = book): 'kept' | 'unkept' | 'refused' => {
    const lay = (document: DocumentNode): Outcome => layWith(document, false, fonts);
    const hard = lay(edgeDocument(structure, true, height));
    const ifFits = lay(edgeDocument(structure, 'ifFits', height));
    if ('laid' in hard) {
      expect('laid' in ifFits && fingerprint(ifFits.laid), at).toBe(fingerprint(hard.laid));
      return 'kept';
    }
    const unkept = lay(edgeDocument(structure, undefined, height));
    if (hard.error.message !== TOO_TALL || 'error' in unkept) return 'refused';
    // Too tall for true: laid out where it stands, as unkept content, never moved first.
    expect('laid' in ifFits && fingerprint(ifFits.laid), at).toBe(fingerprint(unkept.laid));
    return 'unkept';
  };

  it('lays out as true where true lays out, and as unkept content where true is too tall, around the height where true flips', { timeout: 600_000 }, () => {
    const counts = { configurations: 0, kept: 0, unkept: 0, refused: 0 };
    for (let seed = 1; seed <= 150; seed += 1) {
      const structure = edgeStructure(10_000 + seed, { spacers: false });
      const laidOut = (height: number): boolean => 'laid' in lay(edgeDocument(structure, true, height));
      let low = 60;
      let high = 2_000;
      if (laidOut(low) || !laidOut(high)) continue;
      while (nextFloat(low, 1) < high) {
        const middle = (low + high) / 2;
        const step = middle > low && middle < high ? middle : nextFloat(low, 1);
        if (laidOut(step)) high = step;
        else low = step;
      }
      counts.configurations += 1;
      for (const height of [...[-4, -3, -2, -1, 0, 1, 2, 3].map((d) => nextFloat(high, d)), high - 1e-7, high + 1e-7, high - 1e-6, high + 1e-6]) {
        counts[checkEdge(structure, height, `seed ${10_000 + seed}, height ${height}`)] += 1;
      }
    }
    console.log(`around the edge of true: ${JSON.stringify(counts)}`);
    expect(counts.configurations).toBeGreaterThan(50);
    expect(counts.unkept).toBeGreaterThan(100);
  });

  it('lays out groups of right-to-left paragraphs as true where true lays out, and as unkept content where it is too tall', { timeout: 600_000 }, () => {
    // The document font has no Hebrew or Arabic: they come from fallback fonts, as in the tests of right-to-left text.
    const noto = (family: string, file: string) => ({ family, weight: 400 as const, style: 'normal' as const, data: loadFont(file) });
    const fonts = new FontBook([...basicFixture().fonts, noto('Noto Sans Hebrew', 'NotoSansHebrew-Regular.ttf'), noto('Noto Sans Arabic', 'NotoSansArabic-Regular.ttf')], {
      fallbackFonts: ['Noto Sans Hebrew', 'Noto Sans Arabic'],
    });
    const counts = { documents: 0, kept: 0, unkept: 0, refused: 0 };
    for (let seed = 1; counts.documents < 300; seed += 1) {
      const structure = rightToLeftStructure(seed);
      for (const height of [120 + (seed % 5) * 37.3, 260 + (seed % 7) * 41.9]) {
        counts.documents += 1;
        counts[checkEdge(structure, height, `seed ${seed}, height ${height}`, fonts)] += 1;
      }
    }
    console.log(`right-to-left paragraphs in kept groups: ${JSON.stringify(counts)}`);
    expect(counts.kept).toBeGreaterThan(50);
    expect(counts.unkept).toBeGreaterThan(50);
  });

  it('lays out two structures found at the edge as true and as unkept content', () => {
    const p = (text: string, size: number, em: number, spaceAfter: number): Block => ({ type: 'paragraph', content: [text], size, lineHeight: { em }, spaceAfter });
    // true lays this out whole on the second page.
    const kept: Block = {
      type: 'group',
      content: [p('wwl\nwwm\nwwn', 10.7, 1.31, 2.9), { type: 'group', content: [{ type: 'group', content: [p('wwo\nwwp', 7.3, 1.31, 4.13), p('wwq\nwwr\nwws\nwwt', 7.3, 1.43, 0), p('wwu', 8, 1.43, 0)], keepTogether: 'ifFits' }], keepTogether: true }],
    };
    expect(checkEdge(kept, 161.402999, 'kept')).toBe('kept');
    // true refuses this as too tall.
    const tall: Block = {
      type: 'group',
      content: [
        p('w1b', 7.3, 1.43, 2.9),
        { type: 'group', content: [{ type: 'group', content: [{ type: 'group', content: [{ type: 'group', content: [p('w1c\nw1d', 9.1, 1.43, 2.9), p('w1e', 9.1, 1.17, 0)], keepTogether: true }, p('w1f\nw1g\nw1h\nw1i', 7.3, 1.618, 0)], keepTogether: 'ifFits' }] }], keepTogether: 'ifFits' },
      ],
    };
    expect(checkEdge(tall, 140.157599, 'tall')).toBe('unkept');
  });
});
