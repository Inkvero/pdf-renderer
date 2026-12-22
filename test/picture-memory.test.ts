// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The picture memory (`rememberPictures`): what it keeps, its bounds, that a PNG found in it is neither read nor
// decoded and compressed again, and that a render stopped half way keeps nothing of the PNG it was embedding.

import { Deflate, Z_NO_FLUSH } from 'pako';
import PDFDocument from 'pdfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RenderError, clearMemory, render } from '../src/index.ts';
import { MAX_KEPT_PICTURES, MAX_KEPT_PICTURE_BYTES, MAX_PICTURE_BYTES, PictureMemory, pictureMemory } from '../src/picture-memory.ts';
import { PICTURES, countingSignal, hashOf, letterWith, optionsWith } from './support/pictures.ts';
import { PNG_SIGNATURE, chunk, concat, encodePng, ihdr } from './support/png.ts';
import { deflateSync } from 'node:zlib';

beforeEach(() => {
  clearMemory();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const run = (names: string[], assets: Record<string, Uint8Array>, extra: Parameters<typeof optionsWith>[1] = {}) =>
  render(letterWith(names), optionsWith(assets, extra));

/** An 8-bit RGB PNG `width` pixels wide, so that each width is a different file. */
const rgbOfWidth = (width: number): Uint8Array =>
  encodePng({ width, height: 6, colorType: 2, pixel: (x, y) => [x * 9, y * 30, (x + y) & 0xff] });

/** An 8-bit RGBA PNG of noise, its image data stored without compression. */
function noisePng(width: number, height: number, seed: number): Uint8Array {
  const row = width * 4 + 1;
  const raw = new Uint8Array(row * height);
  let state = seed * 2_654_435_761;
  for (let y = 0; y < height; y += 1) {
    for (let i = 1; i < row; i += 1) {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      raw[y * row + i] = state >>> 24;
    }
  }
  return concat([PNG_SIGNATURE, chunk('IHDR', ihdr(width, height, 8, 6)), chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND')]);
}

/** A picture to keep of `bytes` bytes in all, for the memory alone. */
const picture = (bytes: number, seed = 0) => ({ width: 1, height: 1, data: new Uint8Array(bytes).fill(seed & 0xff), dataKey: `data-${seed}` });

describe('the picture memory', () => {
  it('keeps nothing unless a render asks for it', async () => {
    const assets = { picture: PICTURES.rgba!() };
    await run(['picture'], assets);
    await run(['picture'], assets, { rememberPictures: false });
    expect([pictureMemory.size, pictureMemory.bytes, pictureMemory.hits]).toEqual([0, 0, 0]);
    await run(['picture'], assets, { rememberPictures: true });
    expect(pictureMemory.size).toBe(1);
    // A render without it neither takes nor adds.
    await run(['picture'], { picture: PICTURES.grey!() }, { rememberPictures: false });
    expect([pictureMemory.size, pictureMemory.hits]).toEqual([1, 0]);
  });

  it('keeps a PNG once the render has read and embedded it, and finds it again by its bytes', async () => {
    const data = PICTURES.rgba!();
    await run(['picture'], { picture: data }, { rememberPictures: true });
    expect([pictureMemory.size, pictureMemory.hits, pictureMemory.reused]).toEqual([1, 0, 0]);
    await run(['picture', 'again'], { picture: data.slice(), again: data.slice() }, { rememberPictures: true });
    // Found once for the render (the same bytes under two names are one file), and embedded from what was kept.
    expect([pictureMemory.size, pictureMemory.hits, pictureMemory.reused]).toEqual([1, 1, 1]);
  });

  it('counts the file as read and the colour and alpha as compressed', async () => {
    await run(['picture'], { picture: PICTURES.rgb!() }, { rememberPictures: true });
    const plainFile = pictureMemory.bytes;
    // Drawn as it is: only the file is kept.
    expect(plainFile).toBe(PICTURES.rgb!().length);
    await run(['picture'], { picture: PICTURES.large!() }, { rememberPictures: true });
    const large = pictureMemory.bytes - plainFile;
    // The file, and colour and alpha of 512 by 512 pixels compressed: more than the file, less than the pixels.
    expect(large).toBeGreaterThan(PICTURES.large!().length);
    expect(large).toBeLessThan(PICTURES.large!().length + 512 * 512 * 4);
  });

  it('does not read or compress a PNG found in it', async () => {
    const assets = { picture: PICTURES.large!() };
    let pieces = 0;
    const original = Deflate.prototype.push;
    vi.spyOn(Deflate.prototype, 'push').mockImplementation(function (this: Deflate, data, mode) {
      if (mode === Z_NO_FLUSH || mode === false) pieces += 1;
      return original.call(this, data, mode);
    });
    const cold = await run(['picture'], assets, { rememberPictures: true });
    expect(pieces).toBeGreaterThan(0);
    pieces = 0;
    const warm = await run(['picture'], assets, { rememberPictures: true });
    expect(pieces).toBe(0);
    expect(hashOf(warm.pdf)).toBe(hashOf(cold.pdf));
  });

  it('is emptied by clearMemory, with or without the fonts', async () => {
    await run(['picture'], { picture: PICTURES.rgba!() }, { rememberPictures: true });
    expect(pictureMemory.size).toBe(1);
    clearMemory({ fonts: false });
    expect([pictureMemory.size, pictureMemory.bytes]).toEqual([0, 0]);
    await run(['picture'], { picture: PICTURES.rgba!() }, { rememberPictures: true });
    clearMemory();
    expect([pictureMemory.size, pictureMemory.bytes]).toEqual([0, 0]);
  });

  it('keeps nothing of a render under way when clearMemory is called', async () => {
    const pending = run(['picture'], { picture: PICTURES.large!() }, { rememberPictures: true });
    clearMemory();
    await pending;
    expect(pictureMemory.size).toBe(0);
    // The same render without the call keeps the file.
    await run(['picture'], { picture: PICTURES.large!() }, { rememberPictures: true });
    expect(pictureMemory.size).toBe(1);
  });

  it('does not keep a picture that would take more than 16,000,000 bytes, and keeps one just under', { timeout: 120_000 }, async () => {
    // RGBA noise: the file (stored, not compressed) and its colour and alpha as compressed are each about the size of
    // the pixels, so a picture of n pixels takes about 8n bytes kept.
    const limits = { maxInputBytes: 20_000_000 };
    const under = noisePng(1400, 1400, 1);
    const over = noisePng(1420, 1420, 2);
    for (const file of [under, over]) expect(file.length).toBeLessThan(8 * 1024 * 1024);

    await run(['picture'], { picture: under }, { rememberPictures: true, limits });
    expect(pictureMemory.size).toBe(1);
    expect(pictureMemory.bytes).toBeGreaterThan(15_000_000);
    expect(pictureMemory.bytes).toBeLessThanOrEqual(16_000_000);

    clearMemory();
    const expected = hashOf((await run(['picture'], { picture: over }, { limits })).pdf);
    const first = await run(['picture'], { picture: over }, { rememberPictures: true, limits });
    expect([pictureMemory.size, pictureMemory.bytes]).toEqual([0, 0]);
    // Read and embedded again the next time, with the same bytes.
    const second = await run(['picture'], { picture: over }, { rememberPictures: true, limits });
    expect([pictureMemory.size, pictureMemory.hits]).toEqual([0, 0]);
    expect([hashOf(first.pdf), hashOf(second.pdf)]).toEqual([expected, expected]);
  });

  it('has the documented bounds', () => {
    expect([MAX_KEPT_PICTURES, MAX_KEPT_PICTURE_BYTES, MAX_PICTURE_BYTES]).toEqual([8, 32_000_000, 16_000_000]);
    expect([pictureMemory.maxFiles, pictureMemory.maxBytes, pictureMemory.maxFileBytes]).toEqual([8, 32_000_000, 16_000_000]);
  });

  it('keeps at most 8 files, forgetting the one used longest ago first', async () => {
    // Ten different files: the same kind of picture, each of another width.
    const files = Array.from({ length: 10 }, (_, i) => ({ data: rgbOfWidth(8 + i) }));
    for (const { data } of files.slice(0, 8)) await run(['picture'], { picture: data }, { rememberPictures: true });
    expect(pictureMemory.size).toBe(8);
    // The first is used again, so the second is now the one used longest ago.
    await run(['picture'], { picture: files[0]!.data }, { rememberPictures: true });
    expect(pictureMemory.hits).toBe(1);
    await run(['picture'], { picture: files[8]!.data }, { rememberPictures: true });
    expect(pictureMemory.size).toBe(8);
    await run(['picture'], { picture: files[0]!.data }, { rememberPictures: true });
    expect(pictureMemory.hits).toBe(2);
    await run(['picture'], { picture: files[1]!.data }, { rememberPictures: true });
    expect(pictureMemory.hits).toBe(2);
  });

  it('keeps at most its bytes in all, and no file over its bound for one', () => {
    const memory = new PictureMemory(8, 1_000, 400);
    expect(memory.keep('a', picture(300, 1), memory.generation)).toBe(true);
    expect(memory.keep('b', picture(300, 2), memory.generation)).toBe(true);
    expect(memory.keep('c', picture(300, 3), memory.generation)).toBe(true);
    expect([memory.size, memory.bytes]).toEqual([3, 900]);
    // Over the bytes in all: the oldest goes.
    expect(memory.keep('d', picture(300, 4), memory.generation)).toBe(true);
    expect([memory.size, memory.bytes, memory.keys()]).toEqual([3, 900, ['b', 'c', 'd']]);
    // Over the bound for one file: not kept, nothing dropped.
    expect(memory.keep('e', picture(401, 5), memory.generation)).toBe(false);
    expect([memory.size, memory.bytes, memory.keys()]).toEqual([3, 900, ['b', 'c', 'd']]);
    // At the bound for one file: kept, the oldest dropped.
    expect(memory.keep('f', picture(400, 6), memory.generation)).toBe(true);
    expect([memory.size, memory.bytes, memory.keys()]).toEqual([3, 1_000, ['c', 'd', 'f']]);
    // The colour and alpha count too; two older ones dropped.
    expect(memory.keep('g', { ...picture(100, 7), colour: new Uint8Array(150), alpha: new Uint8Array(151) }, memory.generation)).toBe(false);
    expect(memory.keep('h', { ...picture(100, 8), colour: new Uint8Array(150), alpha: new Uint8Array(150) }, memory.generation)).toBe(true);
    expect([memory.size, memory.bytes, memory.keys()]).toEqual([2, 800, ['f', 'h']]);
    // Found: used last, so dropped last.
    expect(memory.find('f')?.data.length).toBe(400);
    expect(memory.keys()).toEqual(['h', 'f']);
    // A file kept again is not counted twice.
    expect(memory.keep('f', picture(400, 6), memory.generation)).toBe(true);
    expect([memory.size, memory.bytes]).toEqual([2, 800]);
    // Kept by a render that started before the memory was emptied: not kept.
    const before = memory.generation;
    memory.clear();
    expect([memory.size, memory.bytes, memory.hits]).toEqual([0, 0, 0]);
    expect(memory.keep('a', picture(10, 1), before)).toBe(false);
    expect(memory.keep('a', picture(10, 1), memory.generation)).toBe(true);
  });

  it('keeps at most 8 files when they are small', () => {
    const memory = new PictureMemory();
    for (let i = 0; i < 12; i += 1) memory.keep(`k${i}`, picture(10, i), memory.generation);
    expect([memory.size, memory.keys()[0]]).toEqual([8, 'k4']);
  });
});

describe('a PNG found in the memory', () => {
  it('is looked up at a checkpoint, so an abort just before it stops the render as without the memory', async () => {
    // Two files of 960 pixels each: with maxDocumentImagePixels 1000 the second is past the limit, but an abort seen
    // just before it is looked up stops the render first, kept or not.
    const assets = { first: PICTURES.rgb!(), second: PICTURES.rgba!() };
    const names = ['first', 'second'];
    const limits = { maxDocumentImagePixels: 1_000 };
    /** The reads of the signal made when the second file is looked up in the memory. */
    const readsAtLookup = async (warm: boolean): Promise<number> => {
      clearMemory();
      if (warm) await run(names, assets, { rememberPictures: true });
      const counter = countingSignal(Infinity);
      const seen: number[] = [];
      const find = pictureMemory.find.bind(pictureMemory);
      const spy = vi.spyOn(pictureMemory, 'find').mockImplementation((key: string) => {
        seen.push(counter.reads());
        return find(key);
      });
      await run(names, assets, { signal: counter.signal, rememberPictures: true });
      spy.mockRestore();
      expect(seen).toHaveLength(2);
      return seen[1]!;
    };
    const outcome = async (warm: boolean, at: number) => {
      clearMemory();
      if (warm) await run(names, assets, { rememberPictures: true });
      const error = await run(names, assets, { signal: countingSignal(at + 1).signal, limits, rememberPictures: true }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RenderError);
      const { code, message, details } = error as RenderError;
      return { code, message, details };
    };
    const cold = await outcome(false, await readsAtLookup(false));
    const warm = await outcome(true, await readsAtLookup(true));
    expect(cold.code).toBe('ABORTED');
    expect(warm).toEqual(cold);
    // Both files were found in the memory in the warm render: the abort came after the second was looked up.
    expect(pictureMemory.hits).toBe(2);
  });
});

describe('a render stopped while it embeds a PNG', () => {
  /**
   * A clock for the time limit that moves one millisecond each time it is read, so that a limit is a number of
   * checks: how fast the machine is plays no part.
   */
  const countingClock = (): { reads: () => number } => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 1));
    return { reads: () => now };
  };

  for (const stop of ['abort', 'timeout'] as const) {
    it(`keeps nothing of it and the next render gives its bytes (${stop})`, { timeout: 120_000 }, async () => {
      const assets = { picture: PICTURES.large!() };
      const expected = hashOf((await run(['picture'], assets)).pdf);
      // Where the embedding starts, and how many checks it takes: one for each piece of pixels compressed.
      let count = (): number => 0;
      const openedAt: number[] = [];
      const original = PDFDocument.prototype.openImage;
      vi.spyOn(PDFDocument.prototype, 'openImage').mockImplementation(function (this: PDFDocument, ...args: Parameters<typeof original>) {
        openedAt.push(count());
        return original.apply(this, args);
      });
      // From empty memories, as the stopped render below: reading the fonts takes checks too.
      clearMemory();
      const whole = countingSignal(Infinity);
      count = whole.reads;
      await run(['picture'], assets, { signal: whole.signal });
      const embedding = whole.reads() - openedAt[0]!;
      // The colour (3 bytes a pixel) and the alpha of 512 by 512 pixels, in pieces of 64 KB: 16 checks.
      expect(embedding).toBeGreaterThanOrEqual(16);
      const at = openedAt[0]! + Math.ceil(embedding / 2);
      clearMemory();
      openedAt.length = 0;

      let stopped: unknown;
      if (stop === 'abort') {
        const abort = countingSignal(at);
        count = abort.reads;
        stopped = await run(['picture'], assets, { signal: abort.signal, rememberPictures: true }).catch((e: unknown) => e);
        expect((stopped as RenderError).code).toBe('ABORTED');
      } else {
        const clock = countingClock();
        count = clock.reads;
        stopped = await run(['picture'], assets, { timeoutMs: at, rememberPictures: true }).catch((e: unknown) => e);
        vi.restoreAllMocks();
        expect((stopped as RenderError).code).toBe('TIMEOUT');
      }
      // Stopped inside the embedding, after the PNG was read.
      expect(openedAt).toHaveLength(1);
      expect(stopped).toBeInstanceOf(RenderError);
      expect([pictureMemory.size, pictureMemory.bytes]).toEqual([0, 0]);
      vi.restoreAllMocks();
      const next = await run(['picture'], assets, { rememberPictures: true });
      expect(hashOf(next.pdf)).toBe(expected);
      expect(pictureMemory.size).toBe(1);
      expect(hashOf((await run(['picture'], assets, { rememberPictures: true })).pdf)).toBe(expected);
      expect(pictureMemory.reused).toBe(1);
    });
  }
});
