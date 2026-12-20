// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The document a render writes keeps the fonts it was given and opened (pdfkit's font fields) for as long as it is
// reachable, and it can stay reachable from the stack of the code that wrote it until the event loop turns. It lets go of
// them once its output has ended, or once it was stopped: then nothing reads them again. A second document under way
// beside it keeps its own. Where the installed pdfkit's font fields are not those this package was written against, the
// document keeps them as pdfkit leaves them, and nothing else changes.

import { queryObjects, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import * as fontkit from 'fontkit';
import PDFDocument from 'pdfkit';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fingerprint } from '../src/fonts.ts';
import { RenderError, clearMemory, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { DeflatingDocument, PDFKIT_FONT_FIELDS_CODE } from '../src/pdfkit-document.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');
const FONT_CLASS = Object.getPrototypeOf(fontkit.create(Buffer.from(INTER))).constructor as new () => unknown;
const counts = globalThis as { __fontCounts?: unknown };

const documentOf = (paragraphs: number, text = 'Seeds and bulbs for the garden, sown in spring and lifted in autumn.'): DocumentNode => ({
  meta: { title: 'Kept', author: 'Example Garden Supply', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Inter', size: 10 },
  content: Array.from({ length: paragraphs }, (_, n) => ({ type: 'paragraph' as const, content: [`${n + 1}. ${text}`] })),
});
const optionsOf = (more: Partial<RenderOptions> = {}): RenderOptions => ({ fonts: [{ family: 'Inter', weight: 400, style: 'normal', data: INTER }], ...more });

/**
 * Objects of the class alive now: counted after full collections until two counts agree, since what a stopped stream
 * leaves can take more than one collection to go.
 */
setFlagsFromString('--expose-gc');
// The optimizing compiler, working beside the tests, holds the objects it compiles code for until its job is installed:
// compiled where the tests run, nothing it holds is counted.
setFlagsFromString('--no-concurrent-recompilation');
setFlagsFromString('--no-concurrent-osr');
const collect = runInNewContext('gc') as () => void;
const alive = (type: abstract new (...args: never[]) => unknown): number => {
  const count = (): number => {
    collect();
    return queryObjects(type as never, { format: 'count' }) as number;
  };
  let now = count();
  for (let round = 0; round < 8; round += 1) {
    const next = count();
    if (next === now) break;
    now = next;
  }
  return now;
};

/** What a pdfkit document has of a Node.js stream, which its types do not say. */
interface Streamed {
  readableEnded: boolean;
  emit(event: string, ...args: unknown[]): boolean;
}
const ended = (doc: DeflatingDocument): boolean => (doc as unknown as Streamed).readableEnded;
/** pdfkit's document prototype, with the method that sets its font fields. */
const fontsOfPdfkit = PDFDocument.prototype as unknown as { initFonts: (...args: unknown[]) => unknown };

/** pdfkit's font fields of a document, as the tests read them. */
interface FontFields {
  _fontFamilies: Record<string, unknown>;
  _registeredFonts: Record<string, unknown>;
  _font: unknown;
  _fontSource: unknown;
}
const fieldsOf = (doc: unknown): FontFields => doc as FontFields;
const holdsFonts = (doc: unknown): boolean => {
  const fields = fieldsOf(doc);
  return Object.keys(fields._fontFamilies).length > 0 || Object.keys(fields._registeredFonts).length > 0 || fields._font !== null || fields._fontSource !== null;
};

/** Each document that let go of its fonts, with whether its output had ended then and whether it held fonts after. */
interface LetGo {
  doc: DeflatingDocument;
  ended: boolean;
  holdsAfter: boolean;
}
const watchLettingGo = (): LetGo[] => {
  const seen: LetGo[] = [];
  const letGo = DeflatingDocument.prototype.letGoOfFonts;
  vi.spyOn(DeflatingDocument.prototype, 'letGoOfFonts').mockImplementation(function (this: DeflatingDocument) {
    const endedThen = ended(this);
    letGo.call(this);
    seen.push({ doc: this, ended: endedThen, holdsAfter: holdsFonts(this) });
  });
  return seen;
};

beforeEach(() => {
  delete counts.__fontCounts;
  clearMemory();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => clearMemory());

describe('the document of a render', () => {
  it('is written against the font fields of the pdfkit installed', () => {
    expect(fingerprint(Function.prototype.toString.call(fontsOfPdfkit.initFonts))).toBe(PDFKIT_FONT_FIELDS_CODE);
  });

  it('lets go of its fonts once its output has ended, and not before', async () => {
    const seen = watchLettingGo();
    const ends: boolean[] = [];
    const end = DeflatingDocument.prototype.end;
    vi.spyOn(DeflatingDocument.prototype, 'end').mockImplementation(function (this: DeflatingDocument) {
      const result = end.call(this);
      // Right after pdfkit wrote the end of the document, the fonts are still the document's.
      ends.push(holdsFonts(this));
      return result;
    });
    await render(documentOf(3), optionsOf());
    expect(ends).toEqual([true]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.ended).toBe(true);
    expect(seen[0]!.holdsAfter).toBe(false);
  });

  it('leaves no font object behind in the same turn, with the font memory off', { timeout: 30_000 }, async () => {
    await new Promise((resolve) => setImmediate(resolve));
    const fonts = alive(FONT_CLASS);
    for (let n = 0; n < 4; n += 1) await render(documentOf(2), optionsOf({ rememberFonts: false }));
    expect(alive(FONT_CLASS)).toBe(fonts);
  });

  it('writes the same bytes beside a second document under way, which keeps its fonts until its own output ends', { timeout: 30_000 }, async () => {
    const alone = [(await render(documentOf(600), optionsOf())).sha256, (await render(documentOf(2, 'Lifted in autumn.'), optionsOf())).sha256];
    clearMemory();
    const docs = new Set<DeflatingDocument>();
    const addPage = DeflatingDocument.prototype.addPage;
    vi.spyOn(DeflatingDocument.prototype, 'addPage').mockImplementation(function (this: DeflatingDocument, ...args: Parameters<DeflatingDocument['addPage']>) {
      docs.add(this);
      return addPage.apply(this, args);
    });
    let lettingGo = 0;
    const others: boolean[] = [];
    const letGo = DeflatingDocument.prototype.letGoOfFonts;
    vi.spyOn(DeflatingDocument.prototype, 'letGoOfFonts').mockImplementation(function (this: DeflatingDocument) {
      // What the other document holds as this one lets go: still under way, with its fonts.
      for (const other of docs) if (other !== this && !ended(other)) others.push(holdsFonts(other));
      lettingGo += 1;
      letGo.call(this);
    });
    // The shorter document starts once the longer one draws its pages, and ends while the longer one is under way.
    const longer = render(documentOf(600), optionsOf());
    while (docs.size === 0) await new Promise((resolve) => setImmediate(resolve));
    const beside = await Promise.all([longer, render(documentOf(2, 'Lifted in autumn.'), optionsOf())]);
    expect(beside.map((result) => result.sha256)).toEqual(alone);
    expect(docs.size).toBe(2);
    expect(others).toEqual([true]);
    expect(lettingGo).toBe(2);
  });
});

describe('a document stopped before its output ends', () => {
  const stopped = async (stop: 'abort' | 'throw' | 'error'): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    const fonts = alive(FONT_CLASS);
    const seen = watchLettingGo();
    let drawing = false;
    const addPage = DeflatingDocument.prototype.addPage;
    vi.spyOn(DeflatingDocument.prototype, 'addPage').mockImplementation(function (this: DeflatingDocument, ...args: Parameters<DeflatingDocument['addPage']>) {
      drawing = true;
      return addPage.apply(this, args);
    });
    // Put in place by hand, not as a spy: a spy keeps what it threw, and with it the stack it was thrown through.
    const end = Object.getOwnPropertyDescriptor(DeflatingDocument.prototype, 'end');
    DeflatingDocument.prototype.end = function (this: DeflatingDocument) {
      if (stop === 'throw') throw new Error('the output could not be written');
      if (stop === 'error') {
        (this as unknown as Streamed).emit('error', new Error('the output could not be written'));
        return this;
      }
      return PDFDocument.prototype.end.call(this);
    };
    const signal = {
      addEventListener() {},
      removeEventListener() {},
      get aborted() {
        return stop === 'abort' && drawing;
      },
    } as unknown as AbortSignal;
    let error: unknown;
    try {
      error = await render(documentOf(40), optionsOf({ signal, rememberFonts: false })).then(
        () => undefined,
        (rejected: unknown) => rejected,
      );
    } finally {
      if (end) Object.defineProperty(DeflatingDocument.prototype, 'end', end);
      else delete (DeflatingDocument.prototype as { end?: unknown }).end;
    }
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe(stop === 'abort' ? 'ABORTED' : 'INTERNAL');
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.every((one) => !one.ended && !one.holdsAfter)).toBe(true);
    expect(alive(FONT_CLASS)).toBe(fonts);
  };

  it('lets go of its fonts when the render is aborted while drawing', { timeout: 30_000 }, () => stopped('abort'));
  it('lets go of its fonts when writing its end throws', { timeout: 30_000 }, () => stopped('throw'));
  it('lets go of its fonts when its output reports an error', { timeout: 30_000 }, () => stopped('error'));
});

describe('a pdfkit whose font fields are not those expected', () => {
  it('keeps the fonts in the document as pdfkit leaves them, and writes the same bytes', { timeout: 30_000 }, async () => {
    const expected = (await render(documentOf(3), optionsOf())).sha256;
    clearMemory();
    const initFonts = fontsOfPdfkit.initFonts;
    // Another function in its place: its source text is not pdfkit 0.21.0's.
    fontsOfPdfkit.initFonts = function (this: unknown, ...args: unknown[]) {
      return initFonts.apply(this, args);
    };
    try {
      const seen = watchLettingGo();
      expect((await render(documentOf(3), optionsOf())).sha256).toBe(expected);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.holdsAfter).toBe(true);
    } finally {
      fontsOfPdfkit.initFonts = initFonts;
    }
  });
});
