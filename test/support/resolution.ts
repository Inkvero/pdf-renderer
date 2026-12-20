// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// For the tests of `maxImageResolution`: PNG pictures of every kind the format has, large enough to be reduced, a
// document that draws one in every place the layout can put a picture, and readers of the images and page contents
// of a written PDF.

import { inflateSync } from 'node:zlib';
import PDFDocument from 'pdfkit';
import { vi } from 'vitest';
import { beside, box, grid, group, image, paragraph, placed, section, table } from '../../src/index.ts';
import type { Block, DocumentNode, FontInput, RenderOptions } from '../../src/index.ts';
import { objectsOf } from './compression.ts';
import { loadFont } from './fixtures.ts';
import { encodePng } from './png.ts';
import type { PngSpec } from './png.ts';

export const fonts = (): FontInput[] => [
  { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: loadFont('Inter-Bold.ttf') },
];

/** A well-mixed 32-bit hash of a few integers, so that a sample depends only on where it is. */
export const noise = (...values: number[]): number => {
  let h = 2166136261;
  for (const v of values) {
    h = Math.imul(h ^ v, 16777619);
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    h ^= h >>> 15;
  }
  return h >>> 0;
};

/** The width and height in pixels of every picture of `KINDS`. */
export const SOURCE = { width: 320, height: 160 };

/** Sixteen colours, for the palette pictures. */
const PALETTE: [number, number, number][] = Array.from({ length: 16 }, (_, i) => [(i * 53) & 0xff, (i * 97 + 40) & 0xff, (i * 151 + 90) & 0xff]);

/** A picture of noise of one kind, `SOURCE` in size: its samples, in the range of its bit depth, depend on `seed`. */
const kind = (seed: number, spec: Omit<PngSpec, 'width' | 'height' | 'pixel'>): (() => Uint8Array) => {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[spec.colorType];
  const top = spec.colorType === 3 ? spec.palette!.length : 2 ** (spec.bitDepth ?? 8);
  return () => encodePng({ ...SOURCE, ...spec, pixel: (x, y) => Array.from({ length: channels }, (_, c) => noise(seed, x, y, c) % top) });
};

/**
 * One picture of every kind PNG has, each `SOURCE` in size and of noise, so that a reduction makes it smaller: grey,
 * RGB and palette, 2 to 16 bits, with an alpha channel, a colour key or palette transparency, interlaced or not.
 * With each, whether it has transparency and whether it is grey, which a reduced picture keeps.
 */
export const KINDS: { name: string; file: () => Uint8Array; grey: boolean; alpha: boolean }[] = [
  { name: 'grey', file: kind(1, { colorType: 0 }), grey: true, alpha: false },
  { name: 'grey2', file: kind(2, { colorType: 0, bitDepth: 2 }), grey: true, alpha: false },
  { name: 'grey16', file: kind(3, { colorType: 0, bitDepth: 16 }), grey: true, alpha: false },
  { name: 'greyKey', file: kind(4, { colorType: 0, trns: [0, 7] }), grey: true, alpha: true },
  { name: 'greyAlpha', file: kind(5, { colorType: 4 }), grey: true, alpha: true },
  { name: 'rgb', file: kind(6, { colorType: 2 }), grey: false, alpha: false },
  { name: 'rgb16', file: kind(7, { colorType: 2, bitDepth: 16 }), grey: false, alpha: false },
  { name: 'rgbKey', file: kind(8, { colorType: 2, trns: [0, 10, 0, 20, 0, 30] }), grey: false, alpha: true },
  { name: 'rgba', file: kind(9, { colorType: 6 }), grey: false, alpha: true },
  { name: 'rgba16', file: kind(10, { colorType: 6, bitDepth: 16 }), grey: false, alpha: true },
  { name: 'palette', file: kind(11, { colorType: 3, palette: PALETTE }), grey: false, alpha: false },
  { name: 'paletteAlpha', file: kind(12, { colorType: 3, palette: PALETTE, trns: [0, 64, 128, 200] }), grey: false, alpha: true },
  { name: 'paletteLow', file: kind(13, { colorType: 3, bitDepth: 4, palette: PALETTE, trns: [255, 0, 90] }), grey: false, alpha: true },
  { name: 'interlaced', file: kind(14, { colorType: 2, interlace: true }), grey: false, alpha: false },
  { name: 'interlacedAlpha', file: kind(15, { colorType: 6, interlace: true }), grey: false, alpha: true },
  { name: 'interlacedPalette', file: kind(16, { colorType: 3, palette: PALETTE, interlace: true }), grey: false, alpha: false },
];

/** The placements a picture can have, in the order of `KINDS`: the one drawn with each kind. */
export const PLACEMENTS = [
  'the body',
  'a section',
  'a group',
  'a box',
  'a grid cell',
  'a table header row',
  'a table body cell',
  'the content of a beside block',
  'the side of a beside block',
  'a box of fixed height (valign)',
  'a block placed on the first page',
  'a block placed on every page',
  'the header of the first page',
  'the footer of the first page',
  'the header of the other pages',
  'the footer of the other pages',
] as const;

/** The width each placement draws its picture at, in points: all different, so that each reduces to its own size. */
export const DRAWN: number[] = PLACEMENTS.map((_, i) => 21 + 2 * i);

/** An image block for the picture of placement `i`, drawn `DRAWN[i]` wide (half as high, as every picture is 2:1). */
const pictureOf = (i: number, extra: Partial<Extract<Block, { type: 'image' }>> = {}): Block =>
  image({ asset: KINDS[i]!.name, maxWidth: DRAWN[i]!, maxHeight: DRAWN[i]!, alt: `Picture ${i + 1}`, ...extra });

const p = (text: string): Block => paragraph([text]);

/**
 * A three-page order form of a made-up shop that draws the picture of each kind in one placement: in the body, a
 * group, a box, a grid cell, the header row and a body cell of a table that runs onto the second page (so its header
 * row, picture and all, is drawn again there), both columns of a beside block, a box of fixed height, blocks placed
 * on the first and on every page, a section (which starts the third page) and the four bands.
 */
export function placementsDocument(): DocumentNode {
  const band = (i: number): { offset: number; content: Block[] } => ({ offset: 20, content: [pictureOf(i)] });
  return {
    meta: { title: 'Order form', author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
    page: {
      width: 595,
      height: 842,
      margins: { top: 80, right: 56, bottom: 80, left: 56 },
      firstHeader: band(12),
      firstFooter: band(13),
      header: band(14),
      footer: band(15),
    },
    style: { font: 'Inter', size: 10 },
    content: [
      p('Order form'),
      pictureOf(0),
      group([pictureOf(2), p('In a group')]),
      box([pictureOf(3)], { inset: 4 }),
      grid({ columns: [{ width: 200 }, { width: 200 }], cells: [[p('In a grid'), pictureOf(4)]] }),
      beside({ side: pictureOf(8), width: 80, gap: 10, content: [p('Beside a picture'), pictureOf(7)] }),
      box([pictureOf(9, { valign: 'middle', maxHeight: 60 })]),
      placed({ x: 400, y: 100, width: 80, height: 40, content: [pictureOf(10)] }),
      placed({ x: 400, y: 150, width: 80, height: 40, pages: 'all', content: [pictureOf(11)] }),
      table({
        columns: [{ width: 200 }, { width: 200 }],
        header: [[p('Item'), pictureOf(5)]],
        rows: [[p('Notebook'), pictureOf(6)], ...Array.from({ length: 45 }, (_, i) => [p(`Line ${i + 1}`), p('Envelopes')])],
      }),
      section([p('Terms'), pictureOf(1)], { lang: 'en' }),
    ],
  };
}

/** The PNG files of `KINDS`, by name, made once. */
let files: Record<string, Uint8Array> | undefined;
export const kindFiles = (): Record<string, Uint8Array> => (files ??= Object.fromEntries(KINDS.map((k) => [k.name, k.file()])));

/** The options of a render of PNG `assets`, with `extra` added. */
export function optionsWith(assets: Record<string, Uint8Array>, extra: Partial<RenderOptions> = {}): RenderOptions {
  return {
    fonts: fonts(),
    assets: Object.fromEntries(Object.entries(assets).map(([name, data]) => [name, { type: 'png' as const, data }])),
    ...extra,
  };
}

/** An image of a written PDF, as its dictionary describes it. */
export interface EmbeddedImage {
  id: number;
  width: number;
  height: number;
  /** `/DeviceGray`, `/DeviceRGB`, or the `[/Indexed ...]` array, as written. */
  colourSpace: string;
  /** Whether it is drawn through a soft mask (its alpha). */
  softMask: boolean;
  /** Its raw stream. */
  stream: Buffer;
}

/** The images a PDF draws, in the order they were written, without the soft masks that hold their alpha. */
export function imagesOf(pdf: Uint8Array): EmbeddedImage[] {
  const images = objectsOf(pdf).filter((o) => o.dict.includes('/Subtype /Image'));
  const masks = new Set(images.flatMap((o) => [.../\/SMask (\d+) 0 R/.exec(o.dict) ?? []].slice(1).map(Number)));
  return images
    .filter((o) => !masks.has(o.id))
    .map((o) => ({
      id: o.id,
      width: Number(/\/Width (\d+)/.exec(o.dict)![1]),
      height: Number(/\/Height (\d+)/.exec(o.dict)![1]),
      colourSpace: /\/ColorSpace (\/\w+|\[[^\]]*\]|\d+ 0 R)/.exec(o.dict)![1]!,
      softMask: o.dict.includes('/SMask '),
      stream: o.stream!,
    }));
}

/** The content stream of every page of a PDF, inflated, in the order the pages were written. */
export function contentsOf(pdf: Uint8Array): string[] {
  const objects = objectsOf(pdf);
  const byId = new Map(objects.map((o) => [o.id, o]));
  return objects
    .filter((o) => /\/Type \/Page\b/.test(o.dict))
    .map((page) => inflateSync(byId.get(Number(/\/Contents (\d+) 0 R/.exec(page.dict)![1]))!.stream!).toString('latin1'));
}

/** The sizes of `images` as `width x height`, sorted, to compare as a multiset. */
export const sizesOf = (images: { width: number; height: number }[]): string[] => images.map((i) => `${i.width}x${i.height}`).sort();

/**
 * Watches the stages of renders: what `count()` says each time a decompression starts (the check of a PNG, then its
 * reduction) and each time the writer opens an image. `count` is set to what a test counts with, the reads of a
 * signal or of a clock. Undone by `vi.unstubAllGlobals()` and `vi.restoreAllMocks()`.
 */
export function watchStages(): { decompressions: number[]; opened: number[]; count: () => number; setCount: (count: () => number) => void; reset: () => void } {
  const stages = { decompressions: [] as number[], opened: [] as number[], count: (): number => 0 };
  const Real = globalThis.DecompressionStream;
  vi.stubGlobal(
    'DecompressionStream',
    class extends Real {
      constructor(format: ConstructorParameters<typeof DecompressionStream>[0]) {
        super(format);
        stages.decompressions.push(stages.count());
      }
    },
  );
  const original = PDFDocument.prototype.openImage;
  vi.spyOn(PDFDocument.prototype, 'openImage').mockImplementation(function (this: PDFDocument, ...args: Parameters<typeof original>) {
    stages.opened.push(stages.count());
    return original.apply(this, args);
  });
  return {
    get decompressions() {
      return stages.decompressions;
    },
    get opened() {
      return stages.opened;
    },
    count: () => stages.count(),
    setCount: (count) => {
      stages.count = count;
    },
    reset: () => {
      stages.decompressions = [];
      stages.opened = [];
    },
  };
}

/**
 * A clock for the time limit that moves one millisecond each time it is read, so that a limit is a number of
 * checks: how fast the machine is plays no part. Undone by `vi.restoreAllMocks()`.
 */
export const countingClock = (): { reads: () => number } => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 1));
  return { reads: () => now };
};
