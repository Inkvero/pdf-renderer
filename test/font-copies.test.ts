// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Font files found again by comparing their bytes with the private copies earlier renders hashed: the copy and
// the hash are saved, never the result changed. A caller's array changed after, during or between renders is
// read as it is when the render reads it.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_COMPARED_COPIES, comparedCopies, fontKeyWork, forgetCopies } from '../src/font-key.ts';
import { fontMemory } from '../src/fonts.ts';
import { RenderError, paragraph, render, text } from '../src/index.ts';
import type { DocumentNode, FontInput, RenderOptions } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';
import { formFonts } from './support/form.ts';
import { pinnedHash } from './support/pinned.ts';

const REGULAR = loadFont('Inter-Regular.ttf');
const BOLD = loadFont('Inter-Bold.ttf');
/** Both files at one length, the shorter padded with zeros after its tables: two different fonts of the same size. */
const SIZE = Math.max(REGULAR.length, BOLD.length);
const padded = (bytes: Uint8Array): Uint8Array => {
  const out = new Uint8Array(SIZE);
  out.set(bytes);
  return out;
};
const A = padded(REGULAR);
const B = padded(BOLD);

const document: DocumentNode = {
  meta: { title: 'Notice', author: 'Example Library', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 420, height: 595, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: 'Sans', size: 11 },
  content: [paragraph([text('Opening hours: ', { weight: 400 }), 'the reading room is open on weekdays, 9 to 17.'])],
};

const options = (data: Uint8Array, more: Partial<RenderOptions> = {}): RenderOptions => ({
  fonts: [{ family: 'Sans', weight: 400, style: 'normal', data }],
  ...more,
});

/** The result of a render as plain data: the pinned hash of its bytes, or its error. */
const outcome = async (data: Uint8Array, more: Partial<RenderOptions> = {}): Promise<unknown> => {
  try {
    return pinnedHash((await render(document, options(data, more))).pdf);
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const { code, message, details } = error as RenderError;
    return { code, message, details };
  }
};

/** A render of these bytes alone: a new array, nothing kept before it and nothing kept by it. */
const fresh = async (bytes: Uint8Array): Promise<unknown> => {
  fontMemory.clear();
  forgetCopies();
  const result = await outcome(new Uint8Array(bytes), { rememberFonts: false });
  expect(comparedCopies()).toBe(0);
  return result;
};

let soloA: unknown;
let soloB: unknown;

beforeEach(async () => {
  soloA ??= await fresh(A);
  soloB ??= await fresh(B);
  expect(soloA).not.toEqual(soloB);
  fontMemory.clear();
  forgetCopies();
  fontKeyWork.hashed = 0;
});

describe('a font found by its bytes', () => {
  it('takes the kept copy for the same file in a new array, hashes nothing and gives the same bytes', async () => {
    expect(await outcome(new Uint8Array(A))).toEqual(soloA);
    expect(fontKeyWork.hashed).toBe(1);
    expect(comparedCopies()).toBe(1);
    expect(await outcome(new Uint8Array(A))).toEqual(soloA);
    expect(await outcome(Buffer.from(A))).toEqual(soloA);
    expect(fontKeyWork.hashed).toBe(1);
    expect(comparedCopies()).toBe(1);
  });

  it('copies and hashes again a font whose bytes the caller changed after a render, at the same length', async () => {
    const data = new Uint8Array(A);
    expect(await outcome(data)).toEqual(soloA);
    data.set(B);
    expect(await outcome(data)).toEqual(soloB);
    expect(fontKeyWork.hashed).toBe(2);
    // One byte changed at the very end, past the tables: another file to the memory, the same font to the PDF.
    data.set(A);
    data[SIZE - 1] = 1;
    expect(await outcome(data)).toEqual(soloA);
    expect(fontKeyWork.hashed).toBe(3);
    // Changed into something that is no font: refused as a fresh render refuses it.
    data.fill(0x41, 0, 4096);
    const refused = await outcome(data);
    expect(refused).toMatchObject({ code: 'DOCUMENT_INVALID' });
    expect(await fresh(data)).toEqual(refused);
  });

  it('uses the bytes the array held when the render read it, changed during the render', async () => {
    for (const round of [1, 2]) {
      const data = new Uint8Array(A);
      const pending = outcome(data);
      data.set(B);
      expect(await pending, `round ${round}`).toEqual(soloA);
      const next = outcome(data);
      data.set(A);
      expect(await next, `round ${round}`).toEqual(soloB);
    }
  });

  it('uses the bytes each render read, for renders side by side on one array', async () => {
    for (const round of [1, 2, 3]) {
      const data = new Uint8Array(A);
      const started: Promise<unknown>[] = [];
      for (const bytes of [B, A, B, B, A]) {
        started.push(outcome(data));
        data.set(bytes);
      }
      expect(await Promise.all(started), `round ${round}`).toEqual([soloA, soloB, soloA, soloB, soloB]);
    }
  });

  it('gives two fonts of one file in one render an array each, with copies kept and without', async () => {
    // The bold file as both the regular and the bold face, next to three other files.
    const fonts = (): FontInput[] => {
      const list = formFonts();
      list[0] = { ...list[0]!, data: loadFont('Inter-Bold.ttf') };
      return list;
    };
    const form: DocumentNode = {
      ...document,
      style: { font: 'Inter', size: 10 },
      content: [paragraph([text('Opening hours: ', { weight: 700 }), 'the reading room ', text('is open', { weight: 600 })])],
    };
    const hash = async (more: Partial<RenderOptions> = {}): Promise<string> => pinnedHash((await render(form, { fonts: fonts(), ...more })).pdf);
    const alone = await hash({ rememberFonts: false });
    expect(comparedCopies()).toBe(0);
    for (const round of [1, 2, 3]) {
      expect(await hash(), `round ${round}`).toBe(alone);
      expect(await hash({ rememberFonts: false }), `round ${round}`).toBe(alone);
    }
    expect(fontKeyWork.hashed).toBe(5);
  });

  it('keeps nothing new with rememberFonts: false', async () => {
    expect(await outcome(new Uint8Array(A), { rememberFonts: false })).toEqual(soloA);
    expect(comparedCopies()).toBe(0);
    expect(fontKeyWork.hashed).toBe(0);
    expect(fontMemory.size).toBe(0);
  });

  it('counts the budget and gives the budget errors as without a kept copy', async () => {
    const tight = { limits: { maxInputBytes: SIZE - 1 } };
    const exact = { limits: { maxInputBytes: SIZE } };
    const without = [await outcome(new Uint8Array(A), tight), await outcome(new Uint8Array(A), exact)];
    expect(without[0]).toMatchObject({ code: 'LIMIT_EXCEEDED', details: { limit: 'maxInputBytes', value: SIZE - 1 } });
    expect(comparedCopies()).toBe(0);
    await outcome(new Uint8Array(A));
    expect(comparedCopies()).toBe(1);
    const hashed = fontKeyWork.hashed;
    expect([await outcome(new Uint8Array(A), tight), await outcome(new Uint8Array(A), exact)]).toEqual(without);
    expect(fontKeyWork.hashed).toBe(hashed);
    // Two fonts of one file: the second is counted too.
    const twice = (data: Uint8Array): RenderOptions => ({
      fonts: [
        { family: 'Sans', weight: 400, style: 'normal', data },
        { family: 'Sans', weight: 700, style: 'normal', data },
      ],
      limits: { maxInputBytes: 2 * SIZE - 1 },
    });
    await expect(render(document, twice(new Uint8Array(A)))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('refuses what is not a Uint8Array as before, with a kept copy of the same length', async () => {
    await outcome(new Uint8Array(A));
    for (const data of [new Uint16Array(SIZE / 2), new DataView(A.buffer), Array.from(A.subarray(0, 8))]) {
      await expect(render(document, options(data as unknown as Uint8Array))).rejects.toMatchObject({
        code: 'DOCUMENT_INVALID',
        message: 'options.fonts[0].data: must be a Uint8Array',
      });
    }
  });

  it('never hands the caller array to the render, nor writes a kept copy', async () => {
    const data = new Uint8Array(A);
    await outcome(data);
    const before = new Uint8Array(A);
    for (let i = 0; i < 3; i += 1) await outcome(new Uint8Array(A));
    data.fill(0);
    expect(await outcome(new Uint8Array(A))).toEqual(soloA);
    expect(A).toEqual(before);
  });

  // It renders 70 times, longer than the default timeout on a loaded machine.
  it('keeps a bounded number of copies, weakly', { timeout: 15_000 }, async () => {
    expect(MAX_COMPARED_COPIES).toBe(64);
    for (let i = 0; i < MAX_COMPARED_COPIES + 6; i += 1) {
      const data = new Uint8Array(A);
      data[SIZE - 1 - (i % 200)] = 1 + Math.floor(i / 200);
      data[SIZE - 201] = i;
      await outcome(data);
    }
    expect(comparedCopies()).toBeLessThanOrEqual(MAX_COMPARED_COPIES);
  });
});
