// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents for the two line-distance models. Without `style.leading`, and with `'around'` written,
// a document keeps the bytes it had before the option existed. With `'between'`, the lines of generated
// documents never overlap, nothing but the part of a line below its baseline reaches below the page body, and
// every line is drawn once, in order.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import { render } from '../src/index.ts';
import { resolveAssets } from '../src/render.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item, LaidOut } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { DocumentNode } from '../src/tree.ts';
import { EPSILON } from '../src/units.ts';
import { validateDocument } from '../src/validate.ts';
import { bodyFor, checkedDocument, FALLBACK_FONTS, LEADING_ASSETS, leadingFonts, mixedDocument, withLeading } from './support/leading-documents.ts';
import { random } from './support/keep-documents.ts';
import { pinnedHash } from './support/pinned.ts';

type TextItem = Extract<Item, { kind: 'text' }>;

const fonts = leadingFonts();
const OPTIONS = { fonts, fallbackFonts: FALLBACK_FONTS, assets: LEADING_ASSETS, limits: { maxPages: 200 } };

const UNCHANGED = 3000;
const CHECKED = 2000;

/**
 * The bytes of the documents of `mixedDocument` rendered without `style.leading`: the sha256 of their pinned hashes
 * (or error codes and details), in order. As before the option existed, but for lines with a character from a
 * fallback font, which are placed by the metrics of the font of their text, for a space at the end of each line that a newline ends,
 * and for a row of a table with `splitRows` kept with what stands before it, which is cut where it stands when it does not fit the rest of the page.
 */
const PINNED = '1803ee6baedab7a2da8746221825a2a341703b03180875b55ad9834fdcbd72ab';

const book = new FontBook(fonts, { fallbackFonts: FALLBACK_FONTS });
const TOP = 20;

const lay = (document: DocumentNode): { laid: LaidOut } | { error: RenderError } => {
  try {
    const doc = validateDocument(document);
    return { laid: paginate(doc, createLayoutContext(doc, book), { maxPages: 500 }) };
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return { error };
  }
};

const outcomeOf = async (document: DocumentNode): Promise<string> => {
  try {
    return pinnedHash((await render(document, OPTIONS)).pdf);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${JSON.stringify(error.details)}`;
  }
};

/** The pages of a layout as text, each font named by its key, or the error. */
const layoutOf = async (document: DocumentNode): Promise<string> => {
  try {
    const doc = validateDocument(document);
    const laid = paginate(doc, createLayoutContext(doc, book, { assets: await resolveAssets(LEADING_ASSETS) }), { maxPages: 200 });
    return JSON.stringify(laid, (key, value: unknown) => (key === 'face' ? (value as { key: string }).key : value));
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${JSON.stringify(error.details)}`;
  }
};

describe('style.leading, generated documents', () => {
  it(`renders ${UNCHANGED} documents without the option to their pinned bytes, and with 'around' to the same pages`, { timeout: 900_000 }, async () => {
    const hash = createHash('sha256');
    const counts = { written: 0, refused: 0 };
    for (let seed = 1; seed <= UNCHANGED; seed += 1) {
      const document = mixedDocument(seed);
      const without = await outcomeOf(document);
      if (/^[0-9a-f]{64}$/.test(without)) counts.written += 1;
      else counts.refused += 1;
      hash.update(`${seed}: ${without}\n`);
      // With 'around' written: the same pages for every document, and the same bytes for every tenth.
      expect(await layoutOf(withLeading(document, 'around')), `seed ${seed}`).toBe(await layoutOf(document));
      if (seed % 10 === 0) expect(await outcomeOf(withLeading(document, 'around')), `seed ${seed}`).toBe(without);
    }
    console.log(`documents without the option: ${JSON.stringify(counts)}`);
    expect(counts.written).toBeGreaterThan(UNCHANGED * 0.8);
    expect(hash.digest('hex')).toBe(PINNED);
  });

  it(`with 'between', ${CHECKED} documents: no line boxes overlap, only the part below a baseline reaches below the body, every line once and in order`, { timeout: 900_000 }, () => {
    const counts = { laidOut: 0, refused: 0, pages: 0, lines: 0, nearBottom: 0 };
    for (let seed = 1; seed <= CHECKED; seed += 1) {
      const at = `seed ${seed}`;
      const { document, words, paragraphs } = checkedDocument(seed);
      const between = withLeading(document, 'between');
      // On the tall page, a baseline or a box or row bottom to put within 0.02 pt of the body bottom.
      const tall = lay(between);
      expect('laid' in tall, `${at}: ${'error' in tall ? tall.error.message : ''}`).toBe(true);
      const page = (tall as { laid: LaidOut }).laid.pages[0]!;
      const edges = [
        ...page.items.flatMap((item) => (item.kind === 'text' ? [item.baseline] : item.kind === 'rect' ? [item.y + item.height] : item.kind === 'line' ? [item.y1] : [])),
      ].map((y) => y - TOP);
      const next = random(seed);
      const edge = edges[Math.floor(next() * edges.length)]!;
      const offset = [-0.02, -0.01, -0.001, 0.001, 0.01, 0.02][Math.floor(next() * 6)]!;
      const body = Math.max(40, edge + offset);
      const outcome = lay(bodyFor(between, body));
      if ('error' in outcome) {
        counts.refused += 1;
        continue;
      }
      counts.laidOut += 1;
      if (Math.abs(edge + offset - body) < 1e-9) counts.nearBottom += 1;
      const { laid } = outcome;
      counts.pages += laid.pages.length;
      const drawn: { word: string; page: number }[] = [];
      laid.pages.forEach((p, index) => {
        const bottom = TOP + body + EPSILON;
        const texts = p.items.filter((item): item is TextItem => item.kind === 'text');
        // Line boxes: the items of one line share its baseline and its tag.
        const boxes = new Map<string, { left: number; right: number; top: number; baseline: number; words: string[] }>();
        for (const t of texts) {
          expect(t.baseline, `${at}: a baseline below the body`).toBeLessThanOrEqual(bottom);
          const key = `${t.baseline} ${'tag' in t ? t.tag : ''}`;
          const right = t.x + book.measure(t.face, t.text, t.size, t.features);
          const top = t.baseline - t.face.capHeight(t.size);
          const line = boxes.get(key) ?? { left: t.x, right, top, baseline: t.baseline, words: [] };
          line.left = Math.min(line.left, t.x);
          line.right = Math.max(line.right, right);
          line.top = Math.min(line.top, top);
          if (/^l[0-9a-z]+$/.test(t.text.trim())) {
            line.words.push(t.text.trim());
            drawn.push({ word: t.text.trim(), page: index });
          }
          boxes.set(key, line);
        }
        for (const item of p.items) {
          if (item.kind === 'rect') expect(item.y + item.height, `${at}: a box below the body`).toBeLessThanOrEqual(bottom);
          if (item.kind === 'line') expect(Math.max(item.y1, item.y2), `${at}: a rule below the body`).toBeLessThanOrEqual(bottom);
        }
        const list = [...boxes.values()];
        counts.lines += list.length;
        for (const line of list) {
          expect(line.top, `${at}: a cap top above the body`).toBeGreaterThanOrEqual(TOP - EPSILON);
          // Short lines given by hard breaks: one word on each, none wrapped.
          expect(line.words.length, `${at}: a line with ${line.words.join(' ')}`).toBe(1);
        }
        for (let a = 0; a < list.length; a += 1) {
          for (let b = a + 1; b < list.length; b += 1) {
            const [u, v] = [list[a]!, list[b]!];
            const side = Math.min(u.right, v.right) - Math.max(u.left, v.left);
            const over = Math.min(u.baseline, v.baseline) - Math.max(u.top, v.top);
            expect(side > EPSILON && over > EPSILON, `${at}: ${u.words} and ${v.words} overlap on page ${index + 1}`).toBe(false);
          }
        }
      });
      // Every line once; the lines of each paragraph in order, on pages that never go back.
      expect(drawn.map((d) => d.word).sort(), at).toEqual([...words].sort());
      const position = new Map(drawn.map((d, k) => [d.word, { k, page: d.page }]));
      for (let w = 1; w < words.length; w += 1) {
        if (paragraphs[w] !== paragraphs[w - 1]) continue;
        const [before, after] = [position.get(words[w - 1]!)!, position.get(words[w]!)!];
        expect(after.k > before.k && after.page >= before.page, `${at}: ${words[w]} before ${words[w - 1]}`).toBe(true);
      }
    }
    console.log(`'between' in ${CHECKED} documents: ${JSON.stringify(counts)}`);
    expect(counts.laidOut).toBeGreaterThan(CHECKED * 0.8);
  });
});
