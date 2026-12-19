// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// With `rememberPictures`, a PNG read by an earlier render is taken from memory: the PDF has the bytes it has
// without the memory, whatever was rendered before and in which order, and every limit refuses as it does
// without it, with the same code, message and details.

import { beforeEach, describe, expect, it } from 'vitest';
import { RenderError, clearMemory, render } from '../src/index.ts';
import { PICTURES, hashOf, letterWith, optionsWith } from './support/pictures.ts';

beforeEach(() => {
  clearMemory();
});

const errorOf = async (run: Promise<unknown>): Promise<{ code: string; message: string; details: unknown }> => {
  const error = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RenderError);
  const { code, message, details } = error as RenderError;
  return { code, message, details };
};

/** The bytes of a render of `names` from `assets` without any memory of pictures. */
const plain = async (names: string[], assets: Record<string, Uint8Array>): Promise<string> =>
  hashOf((await render(letterWith(names), optionsWith(assets, { rememberPictures: false }))).pdf);

const kept = async (names: string[], assets: Record<string, Uint8Array>): Promise<string> =>
  hashOf((await render(letterWith(names), optionsWith(assets, { rememberPictures: true }))).pdf);

describe('the bytes with rememberPictures', () => {
  for (const [kind, make] of Object.entries(PICTURES)) {
    it(`are those without it, the first time and after (${kind})`, async () => {
      const assets = { picture: make() };
      const expected = await plain(['picture'], assets);
      expect(await kept(['picture'], assets)).toBe(expected);
      expect(await kept(['picture'], assets)).toBe(expected);
      // In new arrays with the same bytes, and again without the memory after it was filled.
      expect(await kept(['picture'], { picture: make() })).toBe(expected);
      expect(await plain(['picture'], assets)).toBe(expected);
    });
  }

  it('are those without it for a PNG drawn twice, and under two names, in one render', async () => {
    const rgba = PICTURES.rgba!();
    const palette = PICTURES.paletteAlpha!();
    const assets = { a: rgba, b: palette, c: rgba.slice() };
    const names = ['a', 'b', 'a', 'c', 'b'];
    const expected = await plain(names, assets);
    expect(await kept(names, assets)).toBe(expected);
    expect(await kept(names, assets)).toBe(expected);
    expect(await kept(['c', 'a'], assets)).toBe(await plain(['c', 'a'], assets));
  });

  it('are those without it in any order of earlier renders', async () => {
    const all = Object.fromEntries(Object.entries(PICTURES).map(([kind, make]) => [kind, make()]));
    const kinds = Object.keys(all);
    const expected = new Map<string, string>();
    for (const kind of kinds) expected.set(kind, await plain([kind], all));
    const orders = [kinds, [...kinds].reverse(), kinds.map((_, i) => kinds[(i * 5) % kinds.length]!)];
    for (const order of orders) {
      clearMemory();
      for (const kind of order) expect(await kept([kind], all)).toBe(expected.get(kind));
      for (const kind of order) expect(await kept([kind], all)).toBe(expected.get(kind));
    }
    // All of them in one render, from memory, and the same render without it.
    expect(await kept(kinds, all)).toBe(await plain(kinds, all));
  });

  it('are those without it for two renders side by side with the same PNG', async () => {
    const assets = { picture: PICTURES.large!(), other: PICTURES.rgba!() };
    const expected = await plain(['picture', 'other'], assets);
    const together = await Promise.all([kept(['picture', 'other'], assets), kept(['picture', 'other'], assets), plain(['picture', 'other'], assets)]);
    expect(together).toEqual([expected, expected, expected]);
    const again = await Promise.all([kept(['picture', 'other'], assets), kept(['picture', 'other'], assets)]);
    expect(again).toEqual([expected, expected]);
  });

  it('follow the bytes of the caller array in this render, not those of an earlier one', async () => {
    const first = PICTURES.rgba!();
    const second = PICTURES.greyAlpha!();
    const expectedFirst = await plain(['picture'], { picture: first });
    const expectedSecond = await plain(['picture'], { picture: second });
    // One array, rendered, then given other bytes by the caller.
    const array = new Uint8Array(Math.max(first.length, second.length));
    const view = (bytes: Uint8Array): Uint8Array => {
      array.fill(0);
      array.set(bytes);
      return array.subarray(0, bytes.length);
    };
    expect(await kept(['picture'], { picture: view(first) })).toBe(expectedFirst);
    expect(await kept(['picture'], { picture: view(second) })).toBe(expectedSecond);
    expect(await kept(['picture'], { picture: view(first) })).toBe(expectedFirst);
    // Changed after a render, by one byte of its pixels: a damaged file, refused as without the memory.
    const damaged = view(first);
    damaged[damaged.length - 20] ^= 0xff;
    const refusedPlain = await errorOf(render(letterWith(['picture']), optionsWith({ picture: damaged }, { rememberPictures: false })));
    view(first);
    await kept(['picture'], { picture: view(first) });
    damaged[damaged.length - 20] ^= 0xff;
    const refusedKept = await errorOf(render(letterWith(['picture']), optionsWith({ picture: damaged }, { rememberPictures: true })));
    expect(refusedKept).toEqual(refusedPlain);
  });
});

describe('the limits with rememberPictures', () => {
  const picture = PICTURES.rgba!(); // 40 by 24: 960 pixels
  const other = PICTURES.greyAlpha!(); // 33 by 17: 561 pixels

  const refusal = async (limits: Record<string, number>, warm: boolean, remember: boolean, assets: Record<string, Uint8Array> = { picture }) => {
    clearMemory();
    if (warm) await render(letterWith(Object.keys(assets)), optionsWith(assets, { rememberPictures: true }));
    return errorOf(render(letterWith(Object.keys(assets)), optionsWith(assets, { rememberPictures: remember, limits })));
  };

  for (const [name, limits, assets] of [
    ['maxImagePixels below the PNG', { maxImagePixels: 959 }, { picture }],
    ['maxDocumentImagePixels below the PNG', { maxDocumentImagePixels: 959 }, { picture }],
    ['maxDocumentImagePixels below two PNGs', { maxDocumentImagePixels: 1500 }, { picture, other }],
    ['maxImagePixels below the second PNG', { maxImagePixels: 600 }, { other, picture }],
    ['maxDocumentImagePixels of 0', { maxDocumentImagePixels: 0 }, { other, picture }],
  ] as const) {
    it(`refuse as without it: ${name}, with the PNG read before and not`, async () => {
      const expected = await refusal(limits, false, false, assets);
      expect(expected.code).toMatch(/^(ASSET_INVALID|LIMIT_EXCEEDED)$/);
      expect(await refusal(limits, false, true, assets)).toEqual(expected);
      expect(await refusal(limits, true, true, assets)).toEqual(expected);
      expect(await refusal(limits, true, false, assets)).toEqual(expected);
    });
  }

  it('let a PNG at the limits through, read before and not', async () => {
    const limits = { maxImagePixels: 960, maxDocumentImagePixels: 960 };
    const expected = await plain(['picture'], { picture });
    clearMemory();
    const first = await render(letterWith(['picture']), optionsWith({ picture }, { rememberPictures: true, limits }));
    const second = await render(letterWith(['picture']), optionsWith({ picture }, { rememberPictures: true, limits }));
    expect([hashOf(first.pdf), hashOf(second.pdf)]).toEqual([expected, expected]);
  });
});
