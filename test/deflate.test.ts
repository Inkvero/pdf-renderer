// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The deflate the renderer compresses with must give exactly the bytes of the zlib that official Node.js
// builds bundle, so that switching to it changed no document, and it must stay the version it is pinned to.

import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants, deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Deflate, Z_FINISH, Z_NO_FLUSH, deflate as pakoDeflate } from 'pako';
import PNG from 'png-js';
import { PIECE_BYTES, deflate, deflatePieces, deflateRawFlushed } from '../src/deflate.ts';
import { render } from '../src/index.ts';
import { everyKind, inflatedStreams, longForm, samples } from './support/compression.ts';

const require = createRequire(import.meta.url);

/** Fixed-seed random numbers in [0, 1). */
const random = (seed: number): (() => number) => {
  let state = seed;
  return () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32;
};

/** `length` bytes drawn from `alphabet`. */
const draw = (rnd: () => number, length: number, alphabet: number[]): Uint8Array =>
  Uint8Array.from({ length }, () => alphabet[Math.floor(rnd() * alphabet.length)]!);

/** Inputs of the kinds a PDF holds and of the kinds where deflate's choices differ most. */
const generated = (corpus: Uint8Array[]): [string, Uint8Array][] => {
  const rnd = random(20261211);
  const all = Array.from({ length: 256 }, (_, i) => i);
  const line = new TextEncoder().encode('BT /F1 10 Tf 72 712 Td (Ölkännchen und Straßenbahn) Tj ET\n');
  const out: [string, Uint8Array][] = [];
  for (const length of [0, 1, 2, 3, 100, 258, 4096, 32_768, 32_769, 65_535, 65_536, 70_000, 300_000]) {
    out.push([`random ${length}`, draw(rnd, length, all)]);
    out.push([`two values ${length}`, draw(rnd, length, [0, 255])]);
    out.push([`four values ${length}`, draw(rnd, length, [0, 1, 2, 3])]);
    out.push([`zeros ${length}`, new Uint8Array(length)]);
    out.push([`text ${length}`, Uint8Array.from({ length }, (_, i) => (rnd() < 0.02 ? Math.floor(rnd() * 256) : line[i % line.length]!))]);
    const source = corpus[Math.floor(rnd() * corpus.length)]!;
    const mutated = Uint8Array.from(source.subarray(0, Math.max(1, length)));
    for (let i = 0; i < mutated.length; i += 1 + Math.floor(rnd() * 500)) mutated[i] ^= 1 + Math.floor(rnd() * 255);
    out.push([`mutated ${length}`, mutated]);
  }
  return out;
};

/** The test fonts, the inflated streams of rendered documents, and generated inputs. */
async function corpusOf(): Promise<[string, Uint8Array][]> {
  const corpus: [string, Uint8Array][] = [];
  for (const file of readdirSync(new URL('./fonts/', import.meta.url))) {
    if (file.endsWith('.ttf')) corpus.push([file, new Uint8Array(readFileSync(new URL(`./fonts/${file}`, import.meta.url)))]);
  }
  for (const { name, document, options } of [...samples(), everyKind(0), longForm(3)]) {
    for (const [i, stream] of inflatedStreams((await render(document, options)).pdf).entries()) corpus.push([`${name} ${i}`, stream]);
  }
  corpus.push(...generated(corpus.map(([, data]) => data)));
  return corpus;
}

/**
 * The colour and alpha planes pdfkit deflates for a PNG with an alpha channel or palette transparency, split
 * as it splits them from the pixels png-js decodes (8-bit files only: the renderer rewrites the others).
 */
function planesOf(file: Uint8Array): Uint8Array[] {
  const image = new PNG(file);
  if (image.bits !== 8 || image.interlaceMethod === 1) return [];
  if (image.transparency.indexed) {
    const pixels = image.decodePixelsSync();
    return [pixels, Uint8Array.from(pixels, (p) => image.transparency.indexed![p] ?? 255)];
  }
  if (!image.hasAlphaChannel) return [];
  const pixels = image.decodePixelsSync();
  const colors = image.colors;
  const colour = new Uint8Array((pixels.length / (colors + 1)) * colors);
  const alpha = new Uint8Array(pixels.length / (colors + 1));
  for (let i = 0, p = 0, a = 0; i < pixels.length; ) {
    for (let c = 0; c < colors; c += 1) colour[p++] = pixels[i++]!;
    alpha[a++] = pixels[i++]!;
  }
  return [colour, alpha];
}

/** `data` pushed to one deflate stream in pieces of `piece` bytes with no flush between them, then finished. */
function deflateInPieces(data: Uint8Array, piece: number): Uint8Array {
  const deflater = new Deflate({ level: 6 });
  for (let at = 0; at < data.length; at += piece) deflater.push(data.subarray(at, at + piece), Z_NO_FLUSH);
  deflater.push(new Uint8Array(0), Z_FINISH);
  if (deflater.err) throw new Error(deflater.msg);
  return deflater.result;
}

describe('the deflate', () => {
  it('gives the bytes of Node.js zlib at every level and in the raw form with a sync flush', { timeout: 300_000 }, async () => {
    const corpus = await corpusOf();
    expect(corpus.length).toBeGreaterThan(170);

    const differences: string[] = [];
    let cases = 0;
    for (const [name, data] of corpus) {
      for (let level = 1; level <= 9; level += 1) {
        cases += 1;
        if (!Buffer.from(deflate(data, level)).equals(deflateSync(data, { level }))) differences.push(`${name} level ${level}`);
      }
      cases += 1;
      const raw = deflateRawSync(data, { level: 4, finishFlush: constants.Z_SYNC_FLUSH });
      if (!Buffer.from(deflateRawFlushed(data, 4)).equals(raw)) differences.push(`${name} raw`);
    }
    expect(cases).toBe(corpus.length * 10);
    expect(differences).toEqual([]);
  });

  it('gives the bytes of one call when the input is pushed in pieces without a flush', { timeout: 300_000 }, async () => {
    const corpus = await corpusOf();
    const suite = new URL('./support/pngsuite/', import.meta.url);
    let planes = 0;
    for (const file of readdirSync(suite).filter((f) => f.endsWith('.png') && !f.startsWith('x'))) {
      for (const [i, plane] of planesOf(new Uint8Array(readFileSync(new URL(file, suite)))).entries()) {
        corpus.push([`${file} plane ${i}`, plane]);
        planes += 1;
      }
    }
    expect(planes).toBeGreaterThanOrEqual(20);
    const rnd = random(4096);
    for (const size of [1 << 20, 4 << 20, 16 << 20]) corpus.push([`two values ${size}`, draw(rnd, size, [0, 255])]);

    const differences: string[] = [];
    let cases = 0;
    for (const [name, data] of corpus) {
      const once = pakoDeflate(data, { level: 6 });
      if (!Buffer.from(once).equals(deflateSync(data))) differences.push(`${name}: one call`);
      // Pieces of one byte cost a call each: only for inputs up to 300,000 bytes. The largest input, which
      // takes seconds for each pass, is fed in pieces of the size the renderer uses only.
      for (const piece of [1, 1024, 65_536, 262_144, PIECE_BYTES]) {
        if (piece === 1 && data.length > 300_000) continue;
        if (data.length > 4 << 20 && piece !== PIECE_BYTES) continue;
        cases += 1;
        const pieces = piece === PIECE_BYTES ? deflatePieces(data, () => {}) : deflateInPieces(data, piece);
        if (!Buffer.from(pieces).equals(once)) differences.push(`${name}: pieces of ${piece}`);
      }
    }
    expect(cases).toBeGreaterThan(corpus.length * 3);
    expect(differences).toEqual([]);
  });

  it('checks the time between the pieces', () => {
    const data = new Uint8Array(PIECE_BYTES * 3 + 1);
    let checks = 0;
    deflatePieces(data, () => (checks += 1));
    expect(checks).toBe(4);
    const stop = new Error('stop');
    expect(() =>
      deflatePieces(data, () => {
        throw stop;
      }),
    ).toThrow(stop);
  });

  it('compresses at level 6 unless told otherwise', () => {
    const data = new TextEncoder().encode('q 1 0 0 1 0 0 cm BT ET Q\n'.repeat(200));
    expect(Buffer.from(deflate(data)).equals(deflateSync(data))).toBe(true);
  });

  it('is the version the package pins, and so is pdfkit', () => {
    const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
    expect(own.dependencies.pako).toBe('3.0.3');
    expect(own.dependencies.pdfkit).toBe('0.21.0');
    expect((require('pako/package.json') as { version: string }).version).toBe(own.dependencies.pako);
    const pdfkit = JSON.parse(readFileSync(require.resolve('pdfkit').replace(/js[/\\]pdfkit\.js$/, 'package.json'), 'utf8')) as { version: string };
    expect(pdfkit.version).toBe(own.dependencies.pdfkit);
  });

  it('compresses the streams of a 112-page form in a bounded time', { timeout: 60_000 }, async () => {
    const { document, options } = longForm();
    const streams = inflatedStreams((await render(document, options)).pdf);
    expect(streams.length).toBeGreaterThan(50);
    const time = (fn: (data: Uint8Array) => Uint8Array): number => {
      const runs: number[] = [];
      for (let round = 0; round < 7; round += 1) {
        const start = performance.now();
        for (const stream of streams) fn(stream);
        runs.push(performance.now() - start);
      }
      return runs.sort((a, b) => a - b)[3]!;
    };
    const zlib = time((data) => deflateSync(data));
    const own = time((data) => deflate(data));
    console.info(`the streams of a 112-page form: ${own.toFixed(0)} ms, zlib ${zlib.toFixed(0)} ms`);
    // Measured: 30 ms against 11 ms of zlib. A fixed bound, not a ratio of two times, which the load on the machine
    // moves apart: far above a machine ten times slower and under load.
    expect(own).toBeLessThan(2_000);
  });
});
