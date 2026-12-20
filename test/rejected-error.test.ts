// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The error a render or a text checker rejects with is text and data: a caller that keeps it (to log it later, to
// collect the errors of a batch) keeps nothing of the fonts the render read. Until its stack trace is first read, an error
// holds the functions it was thrown through and what they worked on, so the library reads it before the error leaves;
// what that read does in a host (`Error.prepareStackTrace` that throws, or returns something else) never changes what is
// rejected.

import { queryObjects, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as fontkit from 'fontkit';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { withStackRead } from '../src/errors.ts';
import { RenderError, clearMemory, createTextChecker, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions, TextChecker } from '../src/index.ts';
import { gdefOf, withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');
const FONT_CLASS = Object.getPrototypeOf(fontkit.create(Buffer.from(INTER))).constructor as new () => unknown;
const GLYPHS = (fontkit.create(Buffer.from(INTER)) as unknown as { numGlyphs: number }).numGlyphs;
const counts = globalThis as { __fontCounts?: unknown };

const fileOf = (n: number): Uint8Array => withTable(INTER, 'zz' + String(n).padStart(2, '0'), new Uint8Array([n & 255, n >> 8, 0, 0]));
/** A character the fonts here do not have. */
const MISSING = 'Seeds and bulbs ก.';
const documentOf = (text: string): DocumentNode => ({
  meta: { title: 'Errors', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: [{ type: 'paragraph', content: [text] }],
});
const optionsOf = (data: Uint8Array): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data }], rememberFonts: false });
const CHECK = { style: { font: 'Inter' }, lang: 'en' };

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
/** Font objects alive now, after full collections. */
const alive = (): number => {
  collect();
  collect();
  return queryObjects(FONT_CLASS as never, { format: 'count' }) as number;
};
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const rejection = async (work: () => Promise<unknown>): Promise<unknown> => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
};

beforeEach(() => {
  delete counts.__fontCounts;
  clearMemory();
});
afterAll(() => clearMemory());

describe('errors kept by the caller', () => {
  it('of renders hold none of their fonts', { timeout: 60_000 }, async () => {
    await turn();
    const fonts = alive();
    const kept: unknown[] = [];
    for (let n = 0; n < 8; n += 1) kept.push(await rejection(() => render(documentOf(MISSING), optionsOf(fileOf(n)))));
    expect(kept.every((error) => error instanceof RenderError && error.code === 'MISSING_GLYPH')).toBe(true);
    // In the same turn: no font of any of the eight renders is left.
    expect(alive()).toBe(fonts);
  });

  it('of text checkers hold none of their fonts once the checker is dropped', { timeout: 60_000 }, async () => {
    await turn();
    const fonts = alive();
    const kept: unknown[] = [];
    for (let n = 0; n < 4; n += 1) {
      // Refused as the checker is made: a font with too many glyph class ranges.
      kept.push(await rejection(() => createTextChecker(optionsOf(withTable(fileOf(n), 'GDEF', gdefOf(2_049, 0, GLYPHS))))));
      // Refused by a check.
      let checker: TextChecker | undefined = await createTextChecker(optionsOf(fileOf(n)));
      const made = checker;
      kept.push(await rejection(async () => made.check({ type: 'paragraph', content: [MISSING] }, CHECK)));
      checker = undefined;
    }
    expect(kept.map((error) => (error as RenderError).code)).toEqual(['DOCUMENT_INVALID', 'MISSING_GLYPH', 'DOCUMENT_INVALID', 'MISSING_GLYPH', 'DOCUMENT_INVALID', 'MISSING_GLYPH', 'DOCUMENT_INVALID', 'MISSING_GLYPH']);
    // Until the event loop turns, the last checker may still be reachable from the stack (its three font objects): no
    // more than that, however many errors are kept; after a turn, none.
    expect(alive() - fonts).toBeLessThanOrEqual(3);
    await turn();
    expect(alive()).toBe(fonts);
    expect(kept).toHaveLength(8);
  });
});

describe('a host whose stack traces cannot be made', () => {
  const host = Error as { prepareStackTrace?: unknown };
  const throwing = (): never => {
    throw new Error('no stack traces here');
  };

  it('gets the error back as it was given from the read of its stack', () => {
    const before = host.prepareStackTrace;
    host.prepareStackTrace = throwing;
    try {
      const error = new RenderError('MISSING_GLYPH', 'a character is not drawn');
      expect(withStackRead(error)).toBe(error);
      // A stack whose getter throws.
      const other = Object.defineProperty(new RenderError('INTERNAL', 'x'), 'stack', { get: throwing });
      expect(withStackRead(other)).toBe(other);
    } finally {
      host.prepareStackTrace = before;
    }
  });

  for (const prepared of [throwing, () => ({ not: 'a string' })]) {
    it(`still sees renders and checks rejected with their own error (${prepared === throwing ? 'it throws' : 'it gives an object'})`, { timeout: 60_000 }, async () => {
      const before = host.prepareStackTrace;
      host.prepareStackTrace = prepared;
      try {
        const rendered = await rejection(() => render(documentOf(MISSING), optionsOf(INTER)));
        expect(rendered).toBeInstanceOf(RenderError);
        expect((rendered as RenderError).code).toBe('MISSING_GLYPH');
        const refused = await rejection(() => createTextChecker(optionsOf(withTable(INTER, 'GDEF', gdefOf(2_049, 0, GLYPHS)))));
        expect(refused).toBeInstanceOf(RenderError);
        expect((refused as RenderError).code).toBe('DOCUMENT_INVALID');
        const checker = await createTextChecker(optionsOf(INTER));
        const checked = await rejection(async () => checker.check({ type: 'paragraph', content: [MISSING] }, CHECK));
        expect(checked).toBeInstanceOf(RenderError);
        expect((checked as RenderError).code).toBe('MISSING_GLYPH');
      } finally {
        host.prepareStackTrace = before;
      }
    });
  }
});
