// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `maxImageResolution` with `rememberPictures`: the reduced form of a file is kept by the file and its reduced size,
// with what the writer compressed of it, within the bounds of the picture memory; a later render that reduces the
// same file to the same size takes it, and every render gives the bytes of a render without the memory.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RenderError, clearMemory, image, paragraph, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { sha256 } from '../src/hash.ts';
import { pictureMemory } from '../src/picture-memory.ts';
import { partsOf, reducePng, reducedSize } from '../src/png-reduce.ts';
import { countingSignal, hashOf } from './support/pictures.ts';
import { encodeLargePng, encodePng } from './support/png.ts';
import { imagesOf, noise, optionsWith, watchStages } from './support/resolution.ts';

beforeEach(() => {
  clearMemory();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A form signed on a tablet: the signature drawn `width` points wide (the picture is 2:1, so width-limited). */
const signedForm = (width: number): DocumentNode => ({
  meta: { title: 'Registration form', author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 595, height: 842, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
  style: { font: 'Inter', size: 10 },
  content: [
    paragraph(['Name: Ada Example']),
    image({ asset: 'signature', maxWidth: width, maxHeight: width, alt: 'Signature' }),
    paragraph(['Signature of the participant']),
  ],
});

/** Dark ink on a transparent white ground, 600 by 300 pixels. */
const signature = encodePng({
  width: 600,
  height: 300,
  colorType: 6,
  pixel: (x, y) => (Math.abs(y - 150 - 70 * Math.sin(x / 50)) < 4 ? [20, 24, 70, 255] : [255, 255, 255, 0]),
});
/** An opaque RGB picture of noise, 600 by 300 pixels: embedded as its file, so only the file is kept. */
const scan = encodePng({ width: 600, height: 300, colorType: 2, pixel: (x, y) => [noise(x, y, 0) & 0xff, noise(x, y, 1) & 0xff, noise(x, y, 2) & 0xff] });

const run = (width: number, file: Uint8Array, extra: Partial<RenderOptions> = {}) =>
  render(signedForm(width), optionsWith({ signature: file }, { maxImageResolution: 150, ...extra }));

/** The key of the reduced form of `file` drawn `width` points wide at 150 pixels per inch (no width here is near a whole pixel). */
const keyOf = (file: Uint8Array, width: number): string => {
  const size = reducedSize(600, 300, width, 150);
  return `${sha256(file)} ${size.width}x${size.height}`;
};

describe('the reduced form of a picture in the memory', () => {
  it('is kept by the file and its reduced size, and taken by a later render at that size', async () => {
    const stages = watchStages();
    const plain = await run(100, signature);
    const cold = await run(100, signature, { rememberPictures: true });
    expect(cold.sha256).toBe(plain.sha256);
    expect(pictureMemory.keys()).toEqual([keyOf(signature, 100)]);
    // Checked and reduced (two decompressions) in each of the two renders.
    expect(stages.decompressions).toHaveLength(4);
    stages.reset();
    const warm = await run(100, signature, { rememberPictures: true });
    expect(warm.sha256).toBe(plain.sha256);
    // Checked again, as the file as given is not kept, but not reduced again, and embedded from what was kept.
    expect(stages.decompressions).toHaveLength(1);
    expect([pictureMemory.size, pictureMemory.hits, pictureMemory.reused]).toEqual([1, 1, 1]);
    expect(imagesOf(warm.pdf).map((i) => [i.width, i.height, i.softMask])).toEqual([[209, 105, true]]);
  });

  it('is another entry at another size, and the render at each size gives its own bytes', async () => {
    const plain = [await run(100, signature), await run(50, signature)].map((r) => r.sha256);
    await run(100, signature, { rememberPictures: true });
    const second = await run(50, signature, { rememberPictures: true });
    expect(second.sha256).toBe(plain[1]);
    expect(pictureMemory.keys()).toEqual([keyOf(signature, 100), keyOf(signature, 50)]);
    const again = await run(100, signature, { rememberPictures: true });
    expect(again.sha256).toBe(plain[0]);
    // Found, so now the one used last.
    expect(pictureMemory.keys()).toEqual([keyOf(signature, 50), keyOf(signature, 100)]);
    expect([pictureMemory.hits, pictureMemory.reused]).toEqual([1, 1]);
  });

  it('counts in the bounds of the memory: at most 8 entries, the one used longest ago forgotten first, and its bytes', async () => {
    const widths = Array.from({ length: 10 }, (_, i) => 41 + 5 * i);
    for (const width of widths) await run(width, scan, { rememberPictures: true });
    expect(pictureMemory.size).toBe(8);
    expect(pictureMemory.keys()).toEqual(widths.slice(2).map((width) => keyOf(scan, width)));
    // An opaque file is embedded as it is: what is kept of each size is the reduced file alone.
    let bytes = 0;
    for (const width of widths.slice(2)) bytes += (await reducePng(partsOf(scan), reducedSize(600, 300, width, 150), () => {})).length;
    expect(pictureMemory.bytes).toBe(bytes);
    // The first two sizes are reduced again, and found the next time.
    await run(widths[0]!, scan, { rememberPictures: true });
    expect(pictureMemory.hits).toBe(0);
    await run(widths[0]!, scan, { rememberPictures: true });
    expect(pictureMemory.hits).toBe(1);
    expect(pictureMemory.size).toBe(8);
  });

  it('is not made for a file drawn at no more than the resolution, which is kept as before', async () => {
    const plain = await run(100, signature, { maxImageResolution: 1200 });
    await run(100, signature, { maxImageResolution: 1200, rememberPictures: true });
    expect(pictureMemory.keys()).toEqual([sha256(signature)]);
    const warm = await run(100, signature, { maxImageResolution: 1200, rememberPictures: true });
    expect(warm.sha256).toBe(plain.sha256);
    expect([pictureMemory.hits, pictureMemory.reused]).toEqual([1, 1]);
  });

  it('is not kept for a file whose reduction would not be smaller, which is kept as before', async () => {
    // A 2-bit palette of noise: its reduction to RGB is larger, so the file is embedded as given.
    const palette = encodePng({ width: 200, height: 100, colorType: 3, bitDepth: 2, palette: [[0, 0, 0], [200, 30, 30], [30, 200, 30], [250, 250, 250]], pixel: (x, y) => [noise(x, y) % 4] });
    const document = signedForm(150);
    const options = (extra: Partial<RenderOptions>) => optionsWith({ signature: palette }, { maxImageResolution: 72, ...extra });
    const plain = await render(document, options({}));
    await render(document, options({ rememberPictures: true }));
    expect(pictureMemory.keys()).toEqual([sha256(palette)]);
    const warm = await render(document, options({ rememberPictures: true }));
    expect(warm.sha256).toBe(plain.sha256);
    expect([pictureMemory.hits, pictureMemory.reused]).toEqual([1, 1]);
  });

  it('is kept once for two names of the same bytes', async () => {
    const document: DocumentNode = {
      ...signedForm(100),
      content: [image({ asset: 'first', maxWidth: 60, maxHeight: 60, alt: 'Signature' }), image({ asset: 'second', maxWidth: 100, maxHeight: 100, alt: 'Signature' })],
    };
    const assets = { first: signature, second: signature.slice() };
    const plain = await render(document, optionsWith(assets, { maxImageResolution: 150 }));
    await render(document, optionsWith(assets, { maxImageResolution: 150, rememberPictures: true }));
    expect(pictureMemory.keys()).toEqual([keyOf(signature, 100)]);
    const warm = await render(document, optionsWith(assets, { maxImageResolution: 150, rememberPictures: true }));
    expect(warm.sha256).toBe(plain.sha256);
    expect([pictureMemory.hits, pictureMemory.reused]).toEqual([1, 1]);
  });

  it('is not kept when the render is stopped while it reduces the file, and the next render gives its bytes', { timeout: 60_000 }, async () => {
    const large = encodeLargePng(1200, 1000, 6, 2);
    const options = (extra: Partial<RenderOptions>) => optionsWith({ signature: large }, { maxImageResolution: 72, ...extra });
    const document = signedForm(100);
    const expected = hashOf((await render(document, options({}))).pdf);
    const stages = watchStages();
    const whole = countingSignal(Infinity);
    stages.setCount(whole.reads);
    await render(document, options({ signal: whole.signal }));
    const at = stages.decompressions[1]! + Math.ceil((stages.opened[0]! - stages.decompressions[1]!) / 2);
    stages.reset();
    const abort = countingSignal(at);
    stages.setCount(abort.reads);
    const stopped = await render(document, options({ signal: abort.signal, rememberPictures: true })).catch((e: unknown) => e);
    expect((stopped as RenderError).code).toBe('ABORTED');
    expect([stages.decompressions.length, stages.opened.length]).toEqual([2, 0]);
    expect([pictureMemory.size, pictureMemory.bytes]).toEqual([0, 0]);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(hashOf((await render(document, options({ rememberPictures: true }))).pdf)).toBe(expected);
    expect(pictureMemory.size).toBe(1);
    expect(hashOf((await render(document, options({ rememberPictures: true }))).pdf)).toBe(expected);
    expect(pictureMemory.reused).toBe(1);
  });
});
