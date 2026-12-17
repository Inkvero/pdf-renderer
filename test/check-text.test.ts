// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The text checker against render, on 1,200 seeded paragraphs: 24 in each of the ten contexts (body, headings,
// cells, labels, bands) with each of the five font sets, and a few over the caps of the check. For every
// paragraph the document that holds it is rendered, and the check is given the paragraph alone with the document
// style, the inherited language and the same options. The two must agree on the code and the details that name the
// character or the face. A difference is allowed only where it is one of the documented ones, and each such
// difference has to meet the conditions of its kind.

import { describe, expect, it } from 'vitest';
import { RenderError, createTextChecker, render } from '../src/index.ts';
import type { TextChecker } from '../src/index.ts';
import { classify, hasRightToLeft, outcomeOfError, rawPathsDiffer, sameVerdict } from './support/text-check-compare.ts';
import type { Difference, Outcome } from './support/text-check-compare.ts';
import { CONTEXTS, FONT_SETS, checkerInputs, generateItem, overCapItem, OVER_CAP_KINDS } from './support/text-check-documents.ts';
import type { TextCheckItem } from './support/text-check-documents.ts';

const SEED = 20_261_216;
const PER_CELL = 24;
const COUNT = PER_CELL * CONTEXTS.length * FONT_SETS.length;

const checkers = new Map<string, Promise<TextChecker>>();
const checkerFor = (item: TextCheckItem): Promise<TextChecker> => {
  const key = `${item.variant}|${item.renderOptions.limits?.maxItems ?? ''}|${item.renderOptions.fallbackFonts.length}`;
  if (!checkers.has(key)) checkers.set(key, createTextChecker(item.renderOptions));
  return checkers.get(key) as Promise<TextChecker>;
};

const renderOutcome = async (item: TextCheckItem): Promise<Outcome> => {
  try {
    await render(item.document, item.renderOptions);
    return { ok: true };
  } catch (error) {
    return outcomeOfError(error);
  }
};
const checkOutcome = async (item: TextCheckItem): Promise<Outcome> => {
  const { paragraph, inputs } = checkerInputs(item);
  try {
    (await checkerFor(item)).check(paragraph, inputs);
    return { ok: true };
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return outcomeOfError(error);
  }
};

/** What a render may refuse with first or instead (K4); its `INTERNAL` is never one of them. */
const OUT_OF_SCOPE = new Set(['LAYOUT_IMPOSSIBLE', 'LIMIT_EXCEEDED', 'TIMEOUT', 'ABORTED']);

/** Compares one item; returns the class of its difference, or `undefined` when the two agree. */
const compare = async (item: TextCheckItem): Promise<Difference | undefined> => {
  const r = await renderOutcome(item);
  const c = await checkOutcome(item);
  if (sameVerdict(r, c)) return undefined;
  const kind = classify(item, r, c);
  const where = `#${item.index} ${item.context} ${item.variant} ${item.marks.mode}${item.marks.pair ? `/${item.marks.pair}` : ''}`;
  const context = `${where}\n  render ${JSON.stringify(r)}\n  check  ${JSON.stringify(c)}`;
  expect(kind, `a difference that is not documented: ${context}`).not.toBe('unexplained');
  // Each documented kind has to meet its conditions, so that no other difference hides behind it.
  if (kind === 'K1' || kind === 'K2') expect(item.fontSet, context).toBe('F3');
  if (kind === 'K3') expect(hasRightToLeft(item), context).toBe(true);
  if (kind === 'K4') expect('code' in r && OUT_OF_SCOPE.has(r.code), context).toBe(true);
  if (kind === 'K5') expect(item.marks.overCap, context).toBeDefined();
  return kind;
};

describe('the text checker against render', () => {
  for (const set of FONT_SETS) {
    it(`agrees on ${PER_CELL} paragraphs in each context, font set ${set}`, { timeout: 180_000 }, async () => {
      const kinds = new Map<string, number>();
      let agreed = 0;
      for (let i = 0; i < COUNT; i += 1) {
        const item = generateItem(SEED, i);
        if (item.fontSet !== set) continue;
        const kind = await compare(item);
        if (kind) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        else agreed += 1;
      }
      expect(agreed + [...kinds.values()].reduce((a, b) => a + b, 0)).toBe(COUNT / FONT_SETS.length);
      // Most paragraphs agree: the documented differences are rare.
      expect(agreed).toBeGreaterThan((COUNT / FONT_SETS.length) * 0.8);
    });
  }

  it('covers every context and every font set', () => {
    const cells = new Set<string>();
    for (let i = 0; i < COUNT; i += 1) {
      const item = generateItem(SEED, i);
      cells.add(`${item.context}/${item.fontSet}`);
    }
    expect(cells.size).toBe(CONTEXTS.length * FONT_SETS.length);
  });

  it('refuses a text over a cap of the check and accepts one exactly at it', { timeout: 120_000 }, async () => {
    for (let k = 0; k < OVER_CAP_KINDS; k += 1) {
      const item = overCapItem(SEED, k);
      const c = await checkOutcome(item);
      if (item.marks.overCap) {
        expect(c, item.marks.overCap).toMatchObject({ code: 'LIMIT_EXCEEDED' });
        expect(await compare(item)).toBe('K5');
      } else {
        expect(c).toEqual({ ok: true });
        expect(await compare(item)).toBeUndefined();
      }
    }
  });

  it('maps a path to one relative to the paragraph', async () => {
    // A refusal of a block names the block in render and the paragraph in the check: the mapped paths agree.
    let relative = 0;
    for (let i = 0; i < COUNT && relative < 3; i += 1) {
      const item = generateItem(SEED, i);
      if (!item.marks.rtlRule || item.fontSet !== 'F2') continue;
      const r = await renderOutcome(item);
      const c = await checkOutcome(item);
      if (sameVerdict(r, c) && rawPathsDiffer(r, c)) relative += 1;
    }
    expect(relative).toBeGreaterThan(0);
  });
});
