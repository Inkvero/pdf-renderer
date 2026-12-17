// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every stream of a PDF is compressed by the renderer's own pinned deflate, never by the zlib of the
// Node.js build that runs it, so the bytes do not depend on that build. The deflate is handed to the
// writer for one document only: nothing another document or library in the process can see is changed.

import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import zlib from 'node:zlib';
import { Deflate, Z_NO_FLUSH } from 'pako';
import PDFDocument from 'pdfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '../src/index.ts';
import { PIECE_BYTES } from '../src/deflate.ts';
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
      letter: '9c94495a6c72cc332bdaa6dea6db4e1580c993d4c88a1262f163dfd37badade7',
      invoice: 'da94d69fe689338031742a5d31521edc19dd5c7397837e1928d148bd0a8770db',
      form: 'd1811dde393e8199bfb4880c5d07de3244808d04e811748183e014e85d3fb1e5',
      'form-112': 'ed22cec00cc21c47ed272c0d030c562adcd6dbe39fe68371aef9662e866b2383',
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

  it('is checked after every slice and stopped at the check that throws', { timeout: 120_000 }, async () => {
    const rows = twoValuedRows(7);
    let checks = 0;
    await compress(rows, 4097, () => (checks += 1));
    // Slices of 63 rows (258,111 bytes, the whole rows that fit in 256 KB): 66 of them, the last a short one.
    expect(checks).toBe(66);
    // A time limit that runs out a fifth of the way through stops the rewrite at that check, not at its end: counted
    // in checks, so that how fast the machine is plays no part.
    checks = 0;
    const error = await compress(rows, 4097, () => {
      checks += 1;
      if (checks === 13) throw new RenderError('TIMEOUT', 'too slow');
    }).catch((e: unknown) => e);
    expect((error as RenderError).code).toBe('TIMEOUT');
    expect(checks).toBe(13);
  });

  it('rewrites the slowest case in a bounded time', { timeout: 120_000 }, async () => {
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
    console.info(`the slowest case: ${own.toFixed(0)} ms, zlib ${native.toFixed(0)} ms`);
    // Measured: 440 ms against 146 ms of zlib. A fixed bound, not a ratio of two times, which the load on the
    // machine moves apart: far above a machine ten times slower and under load.
    expect(own).toBeLessThan(10_000);
  });
});

describe('a large image the writer embeds as it is', () => {
  // Pinned before its pixels were deflated in pieces: the pieces give the bytes of one call.
  const PINNED = {
    rgba: '3f076f6c56d0cbefb10cbfbc8f0c3c2525be5c3d78aabd6defa32a79c9e21df6',
    indexed: '8b71f8c65cd138c5829131d5697b96036dbcd9d80768b29c2f3023f19cfadbd1',
  };

  /** A signal, shaped like an `AbortSignal`, that counts how often it is read and reads as aborted from read `from` on. */
  const countingSignal = (from: number): { signal: AbortSignal; reads: () => number } => {
    let reads = 0;
    const signal = {
      addEventListener: () => {},
      removeEventListener: () => {},
      get aborted() {
        reads += 1;
        return reads >= from;
      },
    } as unknown as AbortSignal;
    return { signal, reads: () => reads };
  };

  /**
   * A clock for the time limit that moves one millisecond each time it is read, so that a limit is a number of
   * checks: how fast the machine is plays no part. Read once when the render starts, and once at every checkpoint.
   */
  const countingClock = (): { reads: () => number; restore: () => void } => {
    let now = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => (now += 1));
    return { reads: () => now, restore: () => spy.mockRestore() };
  };

  for (const kind of ['rgba', 'indexed'] as const) {
    it(`keeps its bytes and stops at the first check past the time limit or after an abort while the PNG is read, before the writer starts (${kind})`, { timeout: 300_000 }, async () => {
      const sample = largeImage(kind);
      // Counted, not timed: every checkpoint reads the signal once, and the clock once.
      const whole = countingSignal(Infinity);
      expect(pinnedHash(await render(sample.document, { ...sample.options, signal: whole.signal }).then((r) => r.pdf))).toBe(PINNED[kind]);
      const checks = whole.reads();
      // The checks of the whole render: mostly those of reading and checking the PNG's data, which run before the
      // writer starts (a few come from the fonts, the tree, the assets and the layout), and those of the writer, which
      // deflates the pixels in pieces, a check after each. Most are from before the writer, so a third of them falls
      // there: that is the stop this test shows.
      expect(checks).toBeGreaterThan(kind === 'rgba' ? 256 : 64);

      // A limit a third of the way through the checks.
      const clock = countingClock();
      let late: unknown;
      try {
        late = await render(sample.document, { ...sample.options, timeoutMs: Math.ceil(checks / 3) }).catch((e: unknown) => e);
      } finally {
        clock.restore();
      }
      expect((late as RenderError).code).toBe('TIMEOUT');
      // One read at the start, one at each check: the check that finds the limit passed is the last.
      expect(clock.reads()).toBe(Math.ceil(checks / 3) + 2);

      const abort = countingSignal(Math.ceil(checks / 3));
      const aborted = await render(sample.document, { ...sample.options, signal: abort.signal }).catch((e: unknown) => e);
      expect((aborted as RenderError).code).toBe('ABORTED');
      expect(abort.reads()).toBe(Math.ceil(checks / 3));
    });
  }

  for (const kind of ['rgba', 'indexed'] as const) {
    it(`stops at the first check past the time limit or after an abort while the writer embeds it (${kind})`, { timeout: 300_000 }, async () => {
      const sample = largeImage(kind);
      // The docs give the size of a piece: 64 KB. The counts below follow the constant, so it is pinned here.
      expect(PIECE_BYTES).toBe(64 * 1024);
      // The pieces the writer deflates the pixels in: the colour (3 bytes a pixel) and the alpha (1 byte) of an RGBA
      // image, only the alpha of an indexed one. The sample is 2,048 by 2,048. Each buffer is cut into whole pieces and
      // a shorter last one, if any is left.
      const pixels = 2048 * 2048;
      const cut = (bytes: number): number[] => [
        ...Array.from({ length: Math.floor(bytes / PIECE_BYTES) }, () => PIECE_BYTES),
        ...(bytes % PIECE_BYTES ? [bytes % PIECE_BYTES] : []),
      ];
      const sizes = [...(kind === 'rgba' ? cut(pixels * 3) : []), ...cut(pixels)];
      const pieces = sizes.length;

      // What is counted, by the reads of the signal or the clock of the run in hand. `openedAt`: the count when pdfkit
      // opens an image, which every image the writer embeds goes through. `pushedAt` and `pushedBytes`: the count at, and
      // the length of, each piece pushed to the deflate without a flush: every other push of the library finishes or
      // flushes, so these are the pieces and nothing else.
      let count = () => 0;
      let openedAt: number[] = [];
      let pushedAt: number[] = [];
      let pushedBytes: number[] = [];
      const original = PDFDocument.prototype.openImage;
      const opening = vi.spyOn(PDFDocument.prototype, 'openImage').mockImplementation(function (this: unknown, ...args: Parameters<typeof original>) {
        openedAt.push(count());
        return original.apply(this as PDFDocument, args);
      });
      const originalPush = Deflate.prototype.push;
      const pushing = vi.spyOn(Deflate.prototype, 'push').mockImplementation(function (this: Deflate, data: Parameters<typeof originalPush>[0], mode?: Parameters<typeof originalPush>[1]) {
        if (mode === Z_NO_FLUSH || mode === false) {
          pushedAt.push(count());
          pushedBytes.push((data as Uint8Array).byteLength);
        }
        return originalPush.call(this, data, mode);
      });
      try {
        const run = async (options: Record<string, unknown>, reads: () => number) => {
          openedAt = [];
          pushedAt = [];
          pushedBytes = [];
          count = reads;
          return render(sample.document, { ...sample.options, ...options }).catch((e: unknown) => e);
        };
        /**
         * Every piece is pushed at the check after the one before it: none skipped, none put off until later. And each
         * is as long as it should be, so that the data is deflated in the pieces and not at the end.
         */
        const oneCheckAfterAnother = (): void => {
          expect(openedAt).toHaveLength(1);
          const first = pushedAt.slice(0, pieces);
          expect(first).toEqual(Array.from({ length: first.length }, (_, k) => openedAt[0]! + k));
          expect(pushedBytes).toEqual(sizes.slice(0, pushedBytes.length));
        };

        const whole = countingSignal(Infinity);
        await run({ signal: whole.signal }, whole.reads);
        const opened = openedAt[0]!;
        expect(pushedAt).toHaveLength(pieces);
        oneCheckAfterAnother();
        // Together they are the bytes deflated.
        expect(pushedBytes.reduce((a, b) => a + b, 0)).toBe(kind === 'rgba' ? pixels * 4 : pixels);
        // Halfway into the pieces: the check after piece `stop - opened` is read `stop`.
        const stop = opened + Math.ceil(pieces / 2);
        expect(whole.reads()).toBeGreaterThanOrEqual(opened + pieces);

        const clock = countingClock();
        let late: unknown;
        let atStop = 0;
        try {
          late = await run({ timeoutMs: stop }, () => clock.reads());
          atStop = clock.reads();
        } finally {
          clock.restore();
        }
        expect((late as RenderError).code).toBe('TIMEOUT');
        expect((late as RenderError).details).toEqual({ timeoutMs: stop });
        // One read at the start, one at each check: the check that finds the limit passed is the last.
        expect(atStop).toBe(stop + 2);
        // The deflate had been given exactly the pieces whose check had passed, and the one after which the limit was
        // found passed: it stopped within a piece, inside the embedding.
        oneCheckAfterAnother();
        expect(pushedAt).toHaveLength(atStop - openedAt[0]!);
        expect(pushedAt.length).toBeLessThan(pieces);

        const abort = countingSignal(stop);
        const aborted = await run({ signal: abort.signal }, abort.reads);
        expect((aborted as RenderError).code).toBe('ABORTED');
        expect(abort.reads()).toBe(stop);
        oneCheckAfterAnother();
        expect(openedAt).toEqual([opened]);
        expect(pushedAt).toHaveLength(stop - opened);
        expect(pushedAt.length).toBeLessThan(pieces);
      } finally {
        pushing.mockRestore();
        opening.mockRestore();
      }
    });
  }
});
