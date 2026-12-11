// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every stream of a PDF is compressed by the renderer's own pinned deflate, never by the zlib of the
// Node.js build that runs it, so the bytes do not depend on that build. The deflate is handed to the
// writer for one document only: nothing another document or library in the process can see is changed.

import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import zlib from 'node:zlib';
import PDFDocument from 'pdfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '../src/index.ts';
import { DeflatingDocument } from '../src/pdfkit-document.ts';
import { RenderError } from '../src/index.ts';
import { compress, SLICE_BYTES } from '../src/png-convert.ts';
import { everyKind, largeImage, longForm, objectsOf, samples } from './support/compression.ts';
import type { Sample } from './support/compression.ts';
import { pinnedHash } from './support/pinned.ts';
import { encodePng } from './support/png.ts';

/** The functions of `node:zlib` that compress: every one of them throws while `withoutZlibDeflate` runs. */
const COMPRESSING = Object.keys(zlib).filter(
  (name) => typeof (zlib as unknown as Record<string, unknown>)[name] === 'function' && /deflate|gzip|compress|zip/i.test(name) && !/inflate|gunzip|unzip|decompress/i.test(name),
);

/** Runs `fn` with every compressing function of `node:zlib` and `CompressionStream` replaced by one that throws. */
async function withoutZlibDeflate<T>(fn: () => Promise<T>): Promise<{ result: T; calls: string[] }> {
  // Some of them are read-only properties: each is defined anew and its descriptor put back afterwards.
  const saved = new Map(COMPRESSING.map((name) => [name, Object.getOwnPropertyDescriptor(zlib, name)!]));
  const calls: string[] = [];
  for (const name of COMPRESSING) {
    Object.defineProperty(zlib, name, {
      ...saved.get(name),
      value: function refused(): never {
        calls.push(name);
        throw new Error(`zlib.${name} was called`);
      },
    });
  }
  syncBuiltinESMExports();
  vi.stubGlobal('CompressionStream', function refused(): never {
    calls.push('CompressionStream');
    throw new Error('CompressionStream was called');
  });
  try {
    return { result: await fn(), calls };
  } finally {
    for (const [name, descriptor] of saved) Object.defineProperty(zlib, name, descriptor);
    syncBuiltinESMExports();
    vi.unstubAllGlobals();
  }
}

/** The own properties of an object, by name, with their values or accessors. */
const snapshot = (object: object): Map<string | symbol, unknown> =>
  new Map(Reflect.ownKeys(object).map((key) => [key, Object.getOwnPropertyDescriptor(object, key)]));

const same = (a: Map<string | symbol, unknown>, b: Map<string | symbol, unknown>): boolean =>
  a.size === b.size && [...a].every(([key, d]) => {
    const e = b.get(key) as PropertyDescriptor | undefined;
    const f = d as PropertyDescriptor;
    return e !== undefined && e.value === f.value && e.get === f.get && e.set === f.set;
  });

/** What another document or library in the process could see: `node:zlib` and pdfkit's classes. */
const shared = (): Map<string | symbol, unknown>[] => {
  const reference = Object.getPrototypeOf(new PDFDocument().ref({})) as object;
  return [snapshot(zlib), snapshot(PDFDocument.prototype), snapshot(reference), snapshot(PDFDocument)];
};

const renderSample = async ({ document, options }: Sample): Promise<Uint8Array> => (await render(document, options)).pdf;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('compression', () => {
  it('names every function of node:zlib that deflates', () => {
    for (const name of ['deflateSync', 'deflateRawSync', 'deflate', 'deflateRaw', 'createDeflate', 'createDeflateRaw', 'gzipSync']) {
      expect(COMPRESSING).toContain(name);
    }
  });

  it('calls no compressing function of node:zlib for any stream, font or PNG', { timeout: 120_000 }, async () => {
    const all = [...samples(), everyKind(0)];
    const { result, calls } = await withoutZlibDeflate(() => Promise.all(all.map(renderSample)));
    expect(calls).toEqual([]);
    for (const [i, pdf] of result.entries()) {
      // Every stream the writer compressed inflates; an image passed through as it is has a predictor.
      const flate = objectsOf(pdf).filter((o) => o.stream && o.dict.includes('/Filter /FlateDecode'));
      expect(flate.length, all[i]!.name).toBeGreaterThan(5);
      for (const o of flate) expect(() => zlib.inflateSync(o.stream!)).not.toThrow();
    }
    // The PNG of each kind is in the page: colour with and without alpha, alpha split off, palette with alpha.
    const kinds = objectsOf(result.at(-1)!).filter((o) => o.dict.includes('/Subtype /Image'));
    expect(kinds.filter((o) => o.dict.includes('/SMask')).length).toBeGreaterThanOrEqual(4);
    expect(kinds.some((o) => o.dict.includes('/Indexed'))).toBe(true);
    expect(kinds.some((o) => o.dict.includes('/DecodeParms'))).toBe(true);
  });

  it('draws the PNGs the renderer rewrites first with no compressing function of node:zlib when pdfkit gets them', async () => {
    // The renderer never hands pdfkit an interlaced PNG; the document still compresses such pixels itself.
    const PALETTE: [number, number, number][] = [
      [255, 0, 0],
      [0, 160, 0],
      [0, 0, 255],
    ];
    const files = [
      encodePng({ width: 9, height: 7, colorType: 2, interlace: true, pixel: (x, y) => [x * 20, y * 30, 90] }),
      encodePng({ width: 9, height: 7, colorType: 3, interlace: true, palette: PALETTE, trns: [0, 128], pixel: (x) => [x % 3] }),
      encodePng({ width: 9, height: 7, colorType: 6, interlace: true, pixel: (x, y) => [x * 20, y * 30, 90, 200] }),
    ];
    const { result, calls } = await withoutZlibDeflate(async () => {
      const doc = new DeflatingDocument({ autoFirstPage: false });
      const chunks: Uint8Array[] = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      const done = new Promise<void>((resolve) => doc.on('end', resolve));
      doc.addPage({ size: [100, 100], margin: 0 });
      for (const [i, file] of files.entries()) doc.image(doc.openImage(file), 10 + 30 * i, 10, { width: 27, height: 21 });
      doc.end();
      await done;
      return Buffer.concat(chunks);
    });
    expect(calls).toEqual([]);
    const images = objectsOf(result).filter((o) => o.dict.includes('/Subtype /Image'));
    expect(images.length).toBe(5);
    for (const o of images) expect(() => zlib.inflateSync(o.stream!)).not.toThrow();
  });

  it('stands in for the pdfkit code it was adapted from, unchanged', () => {
    // The sha256 of the source text of the pdfkit 0.21.0 methods that src/pdfkit-document.ts wraps or
    // replaces, from js/pdfkit.node.mjs (the build Node loads by import). When one fails, pdfkit's code
    // changed: read the change in pdfkit and carry it into src/pdfkit-document.ts, then pin the new value.
    const PINNED = {
      finalize: 'a6ef9ffc3035e50df1d5edd01dfdef48ed3e4ba8f95f5edefd88d5de739a44e2',
      splitAlphaChannel: 'e1bbf5984e8587edf804ea0f939b0ffcc07fc6f24db548a73b743530454ec8d8',
      loadIndexedAlphaChannel: 'c2bd818dd9f0b31d1bc16b5509918ee9a255732f8820c2fb2ce7e81b7a1dcc21',
      decodeData: '3bce1fc9be769d063f14d268cd4a6ff260c9933db9d18bcd45010484af45a6cb',
    };
    const source = (fn: unknown): string => createHash('sha256').update(String(fn)).digest('hex');
    const doc = new PDFDocument();
    const reference = Object.getPrototypeOf(doc.ref({})) as Record<string, unknown>;
    const png = encodePng({ width: 1, height: 1, colorType: 6, pixel: () => [1, 2, 3, 4] });
    const image = Object.getPrototypeOf(doc.openImage(png)) as Record<string, unknown>;
    expect({
      finalize: source(reference.finalize),
      splitAlphaChannel: source(image.splitAlphaChannel),
      loadIndexedAlphaChannel: source(image.loadIndexedAlphaChannel),
      decodeData: source(image.decodeData),
    }).toEqual(PINNED);
  });

  it('rewrites a PNG with no compressing function of node:zlib', async () => {
    const rows = Uint8Array.from({ length: SLICE_BYTES * 2 + 5 }, (_, i) => (i * 7) % 3);
    const { result, calls } = await withoutZlibDeflate(() => compress(rows, 1001, () => {}));
    expect(calls).toEqual([]);
    expect(Buffer.from(zlib.inflateSync(result)).equals(Buffer.from(rows))).toBe(true);
  });

  it('writes the bytes it wrote before it compressed by itself', { timeout: 120_000 }, async () => {
    const pinned: Record<string, string> = {
      basic: 'ee25d77a92df54855078b66187e9ea394cf51d59c111381108e7739b714aa2f7',
      letter: 'b749df2c6ba589215fe363c7677d0c26d3f776001a22a25c71cd0dd982f7e680',
      invoice: 'a32e4ed5ce7176ea9771310e077682ac8a531fe572949c393a7d1846a872c4b8',
      form: '7790d19344a39161851856a6d1551c66fd63813082cfcf75942e8692f98fdabd',
      'form-112': 'c32da0e9aad57f5bd435efe2947fda47f4622b3a6b773a2d4ed086ae1b8d911c',
      'every-kind-0': '91a5d51003a0e8936946e3dfd3389c3c9618e97590a71f750fd8b162a7f3ca90',
    };
    for (const sample of [...samples(), longForm(), everyKind(0)]) {
      expect(pinnedHash(await renderSample(sample)), sample.name).toBe(pinned[sample.name]);
    }
  });

  it('leaves the XMP metadata uncompressed, as PDF/A requires', { timeout: 60_000 }, async () => {
    for (const sample of [...samples(), everyKind(0)]) {
      const metadata = objectsOf(await renderSample(sample)).filter((o) => o.dict.includes('/Type /Metadata'));
      expect(metadata.length, sample.name).toBe(1);
      expect(metadata[0]!.dict, sample.name).not.toContain('/Filter');
      expect(metadata[0]!.stream!.toString('latin1'), sample.name).toContain('<x:xmpmeta');
    }
  });

  it('gives each of eight different renders started together the bytes of the render run alone', { timeout: 120_000 }, async () => {
    const all = [...samples(), everyKind(1), everyKind(2), everyKind(3), longForm(3)];
    expect(all.length).toBe(8);
    const alone: string[] = [];
    for (const sample of all) alone.push(pinnedHash(await renderSample(sample)));
    expect(new Set(alone).size).toBe(8);
    const before = shared();
    // While the renders run, at every turn of the event loop they give each other, nothing shared has changed.
    let running = true;
    let looks = 0;
    const watch = (async () => {
      while (running) {
        await new Promise((resolve) => setImmediate(resolve));
        looks += 1;
        expect(same(snapshot(zlib), before[0]!)).toBe(true);
        expect(same(snapshot(PDFDocument.prototype), before[1]!)).toBe(true);
      }
    })();
    const together = await Promise.all(all.map(renderSample)).finally(() => {
      running = false;
    });
    await watch;
    expect(looks).toBeGreaterThan(1);
    expect(together.map(pinnedHash)).toEqual(alone);
    const after = shared();
    for (const [i, s] of before.entries()) expect(same(s, after[i]!)).toBe(true);
  });

  it('changes nothing shared when a render stops half way', { timeout: 60_000 }, async () => {
    const before = shared();
    const original = zlib.deflateSync;
    const sample = longForm(20);
    const reference = pinnedHash(await renderSample(sample));
    const error = await render(sample.document, { ...sample.options, timeoutMs: 30 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('TIMEOUT');
    const after = shared();
    for (const [i, s] of before.entries()) expect(same(s, after[i]!)).toBe(true);
    expect(zlib.deflateSync).toBe(original);
    const data = new TextEncoder().encode('plain data, plain zlib');
    expect(zlib.inflateSync(zlib.deflateSync(data)).toString()).toBe('plain data, plain zlib');
    expect(pinnedHash(await renderSample(sample))).toBe(reference);
  });
});

describe('the rewrite of a large PNG', () => {
  // The slowest case measured: 16 MB of rows with two values, in rows of 4,097 bytes.
  const twoValuedRows = (seed: number): Uint8Array => {
    const rnd = ((state: number) => () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 31)(seed);
    return Uint8Array.from({ length: 16 << 20 }, () => rnd());
  };

  it('is checked after every slice and stopped within one by the time limit', { timeout: 120_000 }, async () => {
    const rows = twoValuedRows(7);
    let checks = 0;
    let started = performance.now();
    await compress(rows, 4097, () => (checks += 1));
    const whole = performance.now() - started;
    // Slices of 63 rows (258,111 bytes, the whole rows that fit in 256 KB): 66 of them, the last a short one.
    expect(checks).toBe(66);
    // A time limit at a fifth of the whole rewrite stops it soon after, not at its end.
    started = performance.now();
    const deadline = started + whole / 5;
    const error = await compress(rows, 4097, () => {
      if (performance.now() > deadline) throw new RenderError('TIMEOUT', 'too slow');
    }).catch((e: unknown) => e);
    expect((error as RenderError).code).toBe('TIMEOUT');
    expect(performance.now() - started).toBeLessThan(whole * 0.6);
  });

  it('takes a few times what zlib took for the slowest case', { timeout: 120_000 }, async () => {
    const rows = twoValuedRows(11);
    let checks = 0;
    let start = performance.now();
    await compress(rows, 4097, () => (checks += 1));
    const own = performance.now() - start;
    expect(checks).toBe(66);
    start = performance.now();
    const step = Math.floor(SLICE_BYTES / 4097) * 4097;
    for (let at = 0; at < rows.length; at += step) {
      zlib.deflateRawSync(rows.subarray(at, at + step), { level: 4, finishFlush: zlib.constants.Z_SYNC_FLUSH });
    }
    const native = performance.now() - start;
    // Measured: 440 ms against 146 ms.
    expect(own).toBeLessThan(Math.max(8 * native, 1_000));
    expect(own).toBeLessThan(30_000);
  });
});

describe('a large image the writer embeds as it is', () => {
  // Pinned before its pixels were deflated in pieces: the pieces give the bytes of one call.
  const PINNED = {
    rgba: '3f076f6c56d0cbefb10cbfbc8f0c3c2525be5c3d78aabd6defa32a79c9e21df6',
    indexed: '8b71f8c65cd138c5829131d5697b96036dbcd9d80768b29c2f3023f19cfadbd1',
  };

  /** A signal, shaped like an `AbortSignal`, that reads as aborted from `at` (a `performance.now()` time) on. */
  const abortedFrom = (at: number): AbortSignal =>
    ({
      addEventListener: () => {},
      removeEventListener: () => {},
      get aborted() {
        return performance.now() > at;
      },
    }) as unknown as AbortSignal;

  for (const kind of ['rgba', 'indexed'] as const) {
    it(`keeps its bytes and stops within a piece past the time limit or after an abort (${kind})`, { timeout: 300_000 }, async () => {
      const sample = largeImage(kind);
      let started = performance.now();
      const pdf = await renderSample(sample);
      const whole = performance.now() - started;
      expect(pinnedHash(pdf)).toBe(PINNED[kind]);

      // Most of the time goes into compressing the pixels; a limit at a third of it lands there.
      started = performance.now();
      const late = await render(sample.document, { ...sample.options, timeoutMs: Math.ceil(whole / 3) }).catch((e: unknown) => e);
      expect((late as RenderError).code).toBe('TIMEOUT');
      expect(performance.now() - started).toBeLessThan(whole * 0.7);

      started = performance.now();
      const signal = abortedFrom(started + whole / 3);
      const aborted = await render(sample.document, { ...sample.options, signal }).catch((e: unknown) => e);
      expect((aborted as RenderError).code).toBe('ABORTED');
      expect(performance.now() - started).toBeLessThan(whole * 0.7);
    });
  }
});
