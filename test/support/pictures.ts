// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// PNG files of every kind the writer embeds differently, and documents that draw them, for the tests of the
// picture memory (`rememberPictures`).

import { createHash } from 'node:crypto';
import { image, paragraph } from '../../src/index.ts';
import type { DocumentNode, FontInput, RenderOptions } from '../../src/index.ts';
import { loadFont } from './fixtures.ts';
import { encodeLargePng, encodePng } from './png.ts';

export const fonts = (): FontInput[] => [
  { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: loadFont('Inter-Bold.ttf') },
];

const wave = (x: number, y: number, k: number): number => (x * 7 + y * 13 + k * 31 + ((x * y) % 17)) & 0xff;

/** One PNG of each kind: drawn as it is, with an alpha channel, with palette transparency, rewritten first. */
export const PICTURES: Record<string, () => Uint8Array> = {
  rgb: () => encodePng({ width: 40, height: 24, colorType: 2, pixel: (x, y) => [wave(x, y, 0), wave(x, y, 1), wave(x, y, 2)] }),
  rgba: () => encodePng({ width: 40, height: 24, colorType: 6, pixel: (x, y) => [wave(x, y, 0), wave(x, y, 1), wave(x, y, 2), wave(x, y, 3)] }),
  grey: () => encodePng({ width: 33, height: 17, colorType: 0, pixel: (x, y) => [wave(x, y, 4)] }),
  greyAlpha: () => encodePng({ width: 33, height: 17, colorType: 4, pixel: (x, y) => [wave(x, y, 4), wave(x, y, 5)] }),
  palette: () =>
    encodePng({
      width: 30,
      height: 20,
      colorType: 3,
      palette: [
        [255, 0, 0],
        [0, 128, 0],
        [0, 0, 255],
        [250, 250, 250],
      ],
      pixel: (x, y) => [(x + y) % 4],
    }),
  paletteAlpha: () =>
    encodePng({
      width: 30,
      height: 20,
      colorType: 3,
      palette: [
        [255, 0, 0],
        [0, 128, 0],
        [0, 0, 255],
      ],
      trns: [255, 128, 0],
      pixel: (x, y) => [(x * 3 + y) % 3],
    }),
  paletteLowDepth: () =>
    encodePng({
      width: 30,
      height: 20,
      colorType: 3,
      bitDepth: 2,
      palette: [
        [255, 0, 0],
        [0, 128, 0],
        [0, 0, 255],
      ],
      trns: [255, 0],
      pixel: (x, y) => [(x + 2 * y) % 3],
    }),
  interlaced: () => encodePng({ width: 37, height: 21, colorType: 2, interlace: true, pixel: (x, y) => [wave(x, y, 6), wave(x, y, 7), wave(x, y, 8)] }),
  interlacedAlpha: () =>
    encodePng({ width: 37, height: 21, colorType: 6, interlace: true, pixel: (x, y) => [wave(x, y, 6), wave(x, y, 7), wave(x, y, 8), wave(x, y, 9)] }),
  deep: () => encodePng({ width: 20, height: 12, colorType: 2, bitDepth: 16, pixel: (x, y) => [wave(x, y, 1) * 257, wave(x, y, 2) * 250, wave(x, y, 3) * 3] }),
  deepAlpha: () =>
    encodePng({ width: 20, height: 12, colorType: 6, bitDepth: 16, pixel: (x, y) => [wave(x, y, 1) * 257, wave(x, y, 2) * 250, wave(x, y, 3) * 3, wave(x, y, 4) * 199] }),
  colourKey: () => encodePng({ width: 16, height: 16, colorType: 2, trns: [0, 10, 0, 20, 0, 30], pixel: (x, y) => ((x + y) % 5 === 0 ? [10, 20, 30] : [wave(x, y, 1), 0, 9]) }),
  large: () => encodeLargePng(512, 512, 6, 3),
};

/** A letter that draws the assets named, in order, each as an image block; a name may come more than once. */
export function letterWith(names: string[], title = 'Pictures'): DocumentNode {
  return {
    meta: { title, author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 595, height: 842, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
    style: { font: 'Inter', size: 10 },
    content: [
      paragraph(['Dear Ms Example,']),
      ...names.map((asset) => image({ asset, maxWidth: 120, maxHeight: 80, alt: `Picture ${asset}` })),
      paragraph(['Kind regards']),
    ],
  };
}

/** The options of a render of `assets`, each a PNG, with `rememberPictures` as given. */
export function optionsWith(assets: Record<string, Uint8Array>, extra: Partial<RenderOptions> = {}): RenderOptions {
  return {
    fonts: fonts(),
    assets: Object.fromEntries(Object.entries(assets).map(([name, data]) => [name, { type: 'png' as const, data }])),
    ...extra,
  };
}

export const hashOf = (pdf: Uint8Array): string => createHash('sha256').update(pdf).digest('hex');

/** A signal, shaped like an `AbortSignal`, that counts how often it is read and reads as aborted from read `from` on. */
export const countingSignal = (from: number): { signal: AbortSignal; reads: () => number } => {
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
