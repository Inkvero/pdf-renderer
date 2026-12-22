// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The option `maxImageResolution`: what it accepts and refuses, that without it (or at a bound no picture exceeds)
// every PDF is the same bytes, and that with it each PNG file is embedded once, at the size its widest drawing needs,
// wherever the layout draws it, with its drawn box, its colour type and its transparency as without it.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFonts } from '../examples/files.ts';
import { form } from '../examples/form.ts';
import { invoice } from '../examples/invoice.ts';
import { letter } from '../examples/letter.ts';
import { RenderError, createTextChecker, image, paragraph, render } from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { FontBook } from '../src/fonts.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { readOptions } from '../src/options.ts';
import { Damaged } from '../src/png-convert.ts';
import { partsOf, reducePng, reducedSize } from '../src/png-reduce.ts';
import { readPng } from '../src/png.ts';
import { resolveAssets } from '../src/render.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf } from './support/checks.ts';
import { countingSignal, hashOf } from './support/pictures.ts';
import { encodeLargePng, encodePng } from './support/png.ts';
import {
  DRAWN,
  KINDS,
  PLACEMENTS,
  SOURCE,
  contentsOf,
  countingClock,
  fonts,
  imagesOf,
  kindFiles,
  noise,
  optionsWith,
  placementsDocument,
  sizesOf,
  watchStages,
} from './support/resolution.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rejection = async (rejected: () => Promise<unknown>): Promise<RenderError> => {
  try {
    await rejected();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const refusal = (thrown: () => unknown): RenderError => {
  try {
    thrown();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** A delivery note that draws the PNG assets named, each as an image block of the width given, in points. */
function deliveryNote(drawn: [asset: string, width: number][]): DocumentNode {
  return {
    meta: { title: 'Delivery note', author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 595, height: 842, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
    style: { font: 'Inter', size: 10 },
    content: [
      paragraph(['Delivered: 12 notebooks, 3 boxes of envelopes']),
      ...drawn.map(([asset, width]) => image({ asset, maxWidth: width, maxHeight: width, alt: `Picture ${asset}` })),
      paragraph(['Received in good order']),
    ],
  };
}

/** A tablet signature of `width` by `height` pixels: dark ink on a transparent white ground, with soft edges. */
const signature = (width: number, height: number): Uint8Array =>
  encodePng({
    width,
    height,
    colorType: 6,
    pixel: (x, y) => {
      const distance = Math.abs(y - height / 2 - (height / 4) * Math.sin(x / (width / 12)));
      const alpha = distance < 3 ? 255 : distance < 5 ? Math.round(255 * (5 - distance) / 2) : 0;
      return [20, 24, 70, alpha];
    },
  });

/** The widest width each asset is drawn at in a laid-out document, by asset name, and the pages it is drawn on. */
async function drawnWidths(document: DocumentNode, assets: Record<string, Uint8Array>): Promise<Map<string, { width: number; pages: number[] }>> {
  const doc = validateDocument(document);
  const resolved = await resolveAssets(Object.fromEntries(Object.entries(assets).map(([name, data]) => [name, { type: 'png' as const, data }])));
  const laidOut = paginate(doc, createLayoutContext(doc, new FontBook(fonts()), { assets: resolved }));
  const widths = new Map<string, { width: number; pages: number[] }>();
  laidOut.pages.forEach((page, index) => {
    for (const item of page.items.filter((i): i is Extract<Item, { kind: 'png' }> => i.kind === 'png')) {
      const seen = widths.get(item.asset) ?? { width: 0, pages: [] };
      seen.width = Math.max(seen.width, item.width);
      if (!seen.pages.includes(index + 1)) seen.pages.push(index + 1);
      widths.set(item.asset, seen);
    }
  });
  return widths;
}

describe('the option maxImageResolution', () => {
  it('is absent unless set, and takes a whole number from 72 to 1,200', async () => {
    expect(readOptions({ fonts: fonts() }).maxImageResolution).toBeUndefined();
    expect(readOptions({ fonts: fonts(), maxImageResolution: undefined }).maxImageResolution).toBeUndefined();
    for (const value of [72, 73, 300, 1199, 1200]) expect(readOptions({ fonts: fonts(), maxImageResolution: value }).maxImageResolution).toBe(value);
    const assets = { sig: signature(400, 200) };
    for (const value of [72, 1200]) {
      const { pdf } = await render(deliveryNote([['sig', 100]]), optionsWith(assets, { maxImageResolution: value }));
      expect(imagesOf(pdf)).toHaveLength(1);
    }
  });

  it('refuses anything else with DOCUMENT_INVALID at options.maxImageResolution', async () => {
    const values: unknown[] = [71, 1201, 0, -300, 300.5, 72.000001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '300', null, true, {}, [300], 300n];
    for (const value of values) {
      const error = await rejection(() => render(deliveryNote([]), { fonts: fonts(), maxImageResolution: value } as RenderOptions));
      expect([error.code, error.message, error.details]).toEqual([
        'DOCUMENT_INVALID',
        'options.maxImageResolution: must be a whole number from 72 to 1200',
        { path: 'options.maxImageResolution' },
      ]);
    }
  });

  it('is read once, after rememberPictures', () => {
    let reads = 0;
    const counted = {
      fonts: fonts(),
      get maxImageResolution(): number {
        reads += 1;
        return 300;
      },
    };
    expect(readOptions(counted).maxImageResolution).toBe(300);
    expect(reads).toBe(1);
    const throwing = Object.defineProperty({ fonts: fonts() }, 'maxImageResolution', {
      enumerable: true,
      get(): number {
        throw new Error('no');
      },
    });
    const unreadable = refusal(() => readOptions(throwing));
    expect([unreadable.code, unreadable.message, unreadable.details]).toEqual([
      'DOCUMENT_INVALID',
      'options.maxImageResolution: cannot be read',
      { path: 'options.maxImageResolution' },
    ]);
    expect(refusal(() => readOptions({ fonts: fonts(), rememberPictures: 'z', maxImageResolution: 'y' })).details).toEqual({ path: 'options.rememberPictures' });
    expect(refusal(() => readOptions({ fonts: fonts(), assets: 1, maxImageResolution: 'y' })).details).toEqual({ path: 'options.assets' });
    expect(refusal(() => readOptions({ fonts: fonts(), maxImageResolutions: 300 })).details).toEqual({ path: 'options.maxImageResolutions' });
  });

  it('is not a limit', async () => {
    const error = await rejection(() => render(deliveryNote([]), { fonts: fonts(), limits: { maxImageResolution: 300 } } as never));
    expect([error.code, error.details]).toEqual(['DOCUMENT_INVALID', { path: 'options.limits.maxImageResolution' }]);
  });

  it('is refused by createTextChecker, which reads no picture', async () => {
    const error = await rejection(() => createTextChecker({ fonts: fonts(), maxImageResolution: 300 } as never));
    expect([error.code, error.message, error.details]).toEqual(['DOCUMENT_INVALID', 'options.maxImageResolution: unknown option', { path: 'options.maxImageResolution' }]);
  });
});

describe('without the option, or with it at a bound no picture exceeds', () => {
  it('writes the same bytes, with pictures of every kind in every placement', { timeout: 60_000 }, async () => {
    const assets = kindFiles();
    const document = placementsDocument();
    const plain = await render(document, optionsWith(assets));
    // At 1,200 pixels per inch, the narrowest drawing, 21 pt, needs 350 pixels: more than every picture has.
    expect(reducedSize(SOURCE.width, SOURCE.height, Math.min(...DRAWN), 1200).width).toBe(SOURCE.width);
    const bounded = await render(document, optionsWith(assets, { maxImageResolution: 1200 }));
    expect(bounded.sha256).toBe(plain.sha256);
    expect(Buffer.from(bounded.pdf).equals(Buffer.from(plain.pdf))).toBe(true);
    expect(sizesOf(imagesOf(plain.pdf))).toEqual(KINDS.map(() => `${SOURCE.width}x${SOURCE.height}`));
  });

  it('writes the same bytes for the examples', { timeout: 60_000 }, async () => {
    const exampleFonts = loadFonts();
    for (const [build, resolution] of [[form, 300], [form, 1200], [letter, 72], [invoice, 72]] as const) {
      const example = build();
      const plain = await render(example.document, { fonts: exampleFonts, assets: example.assets });
      const bounded = await render(example.document, { fonts: exampleFonts, assets: example.assets, maxImageResolution: resolution });
      expect(bounded.sha256).toBe(plain.sha256);
    }
  });
});

describe('with the option', () => {
  for (const resolution of [150, 72]) {
    it(`embeds the picture of every placement at the size its drawing needs at ${resolution} pixels per inch`, { timeout: 60_000 }, async () => {
      const assets = kindFiles();
      const document = placementsDocument();
      const widths = await drawnWidths(document, assets);
      // Every placement draws its picture at the width planned, on the pages expected.
      const pages = PLACEMENTS.map((place) => {
        if (place === 'a section') return [3];
        if (place === 'a table header row') return [1, 2];
        if (place === 'a block placed on every page') return [1, 2, 3];
        return place.endsWith('other pages') ? [2, 3] : [1];
      });
      KINDS.forEach((kind, i) => {
        expect(widths.get(kind.name)?.width, PLACEMENTS[i]).toBeCloseTo(DRAWN[i]!, 9);
        expect(widths.get(kind.name)?.pages, PLACEMENTS[i]).toEqual(pages[i]);
      });
      const expected = KINDS.map((kind) => reducedSize(SOURCE.width, SOURCE.height, widths.get(kind.name)!.width, resolution));
      // All different, and all smaller than the pictures.
      expect(new Set(sizesOf(expected)).size).toBe(KINDS.length);
      expect(expected.every((size) => size.width < SOURCE.width && size.height < SOURCE.height)).toBe(true);

      const { pdf } = await render(document, optionsWith(assets, { maxImageResolution: resolution }));
      const images = imagesOf(pdf);
      expect(sizesOf(images)).toEqual(sizesOf(expected));
      KINDS.forEach((kind, i) => {
        const embedded = images.filter((image) => image.width === expected[i]!.width && image.height === expected[i]!.height);
        expect(embedded, PLACEMENTS[i]).toHaveLength(1);
        // Grey stays grey, and only a picture with transparency has a soft mask.
        expect(embedded[0]!.colourSpace, kind.name).toBe(kind.grey ? '/DeviceGray' : '/DeviceRGB');
        expect(embedded[0]!.softMask, kind.name).toBe(kind.alpha);
      });
    });
  }

  it('draws every picture in the box it has without the option', { timeout: 60_000 }, async () => {
    const assets = kindFiles();
    const document = placementsDocument();
    const plain = await render(document, optionsWith(assets));
    const reduced = await render(document, optionsWith(assets, { maxImageResolution: 72 }));
    expect(reduced.pdf.length).toBeLessThan(plain.pdf.length);
    const contents = contentsOf(reduced.pdf);
    expect(contents).toHaveLength(3);
    // The same content streams: every image drawn with the same name, at the same place and size.
    expect(contents).toEqual(contentsOf(plain.pdf));
    const drawings = [...(await drawnWidths(document, assets)).values()].reduce((n, seen) => n + seen.pages.length, 0);
    expect(drawings).toBe(KINDS.length + 5);
    expect(contents.join('\n').match(/ Do\n/g)).toHaveLength(drawings);
  });

  it('writes the reduced pictures of every kind as valid PDF/A', { timeout: 90_000 }, async () => {
    const { pdf } = await render(placementsDocument(), optionsWith(kindFiles(), { maxImageResolution: 150 }));
    expect((await checkPdf(pdf)).pageCount).toBe(3);
  });

  it('embeds the pixels of the exact area average', async () => {
    const file = kindFiles().rgb!;
    const widths = await drawnWidths(deliveryNote([['rgb', 91]]), { rgb: file });
    const size = reducedSize(SOURCE.width, SOURCE.height, widths.get('rgb')!.width, 200);
    const expected = await reducePng(partsOf((await readPng(file, 'rgb')).data), size, () => {});
    const { pdf } = await render(deliveryNote([['rgb', 91]]), optionsWith({ rgb: file }, { maxImageResolution: 200 }));
    const [embedded] = imagesOf(pdf);
    expect([embedded!.width, embedded!.height]).toEqual([size.width, size.height]);
    // An opaque 8-bit file is embedded as its image data, which is the reduced file's.
    expect(Buffer.from(embedded!.stream).equals(Buffer.from(partsOf(expected).idat[0]!))).toBe(true);
  });

  it('embeds one copy of a picture drawn at two sizes, the size of the wider drawing', async () => {
    const assets = { sig: signature(800, 400) };
    const document = deliveryNote([['sig', 60], ['sig', 120]]);
    const widths = await drawnWidths(document, assets);
    const { pdf } = await render(document, optionsWith(assets, { maxImageResolution: 300 }));
    const images = imagesOf(pdf);
    expect(sizesOf(images)).toEqual(sizesOf([reducedSize(800, 400, widths.get('sig')!.width, 300)]));
    expect(widths.get('sig')!.width).toBeCloseTo(120, 9);
    // Both drawings show that one image, each in its own box.
    const [content] = contentsOf(pdf);
    expect(content!.match(/\/I1 Do\n/g)).toHaveLength(2);
    expect(content!.match(/^60 0 0 -30 /m)).not.toBeNull();
    expect(content!.match(/^120 0 0 -60 /m)).not.toBeNull();
  });

  it('embeds one copy for two names of the same bytes, the size of the wider drawing', async () => {
    const file = signature(800, 400);
    const assets = { first: file, second: file.slice() };
    const document = deliveryNote([['first', 50], ['second', 110]]);
    const { pdf } = await render(document, optionsWith(assets, { maxImageResolution: 300 }));
    const widths = await drawnWidths(document, assets);
    expect(sizesOf(imagesOf(pdf))).toEqual(sizesOf([reducedSize(800, 400, widths.get('second')!.width, 300)]));
    expect(contentsOf(pdf)[0]!.match(/\/I1 Do\n/g)).toHaveLength(2);
  });

  it('embeds a picture as given when its reduction would not be smaller', async () => {
    // A 2-bit palette of noise: a quarter of a byte a pixel, against three for its reduction to RGB.
    const file = encodePng({ width: 200, height: 100, colorType: 3, bitDepth: 2, palette: [[0, 0, 0], [200, 30, 30], [30, 200, 30], [250, 250, 250]], pixel: (x, y) => [noise(x, y) % 4] });
    const document = deliveryNote([['palette', 150]]);
    const size = reducedSize(200, 100, (await drawnWidths(document, { palette: file })).get('palette')!.width, 72);
    expect(size.width).toBeLessThan(200);
    const reduced = await reducePng(partsOf(file), size, () => {});
    expect(reduced.length).toBeGreaterThanOrEqual(file.length);
    const plain = await render(document, optionsWith({ palette: file }));
    const bounded = await render(document, optionsWith({ palette: file }, { maxImageResolution: 72 }));
    expect(bounded.sha256).toBe(plain.sha256);
    expect(sizesOf(imagesOf(bounded.pdf))).toEqual(['200x100']);
  });

  it('embeds as given a palette file with an index beyond its palette, as before', async () => {
    // Three colours, and index 3 here and there: accepted and drawn as it is, though not by the reduction.
    const file = encodePng({ width: 200, height: 100, colorType: 3, bitDepth: 2, palette: [[0, 0, 0], [200, 30, 30], [250, 250, 250]], pixel: (x, y) => [(x * 7 + y) % 4] });
    await expect(reducePng(partsOf(file), { width: 20, height: 10 }, () => {})).rejects.toBeInstanceOf(Damaged);
    const document = deliveryNote([['palette', 20]]);
    const plain = await render(document, optionsWith({ palette: file }));
    const bounded = await render(document, optionsWith({ palette: file }, { maxImageResolution: 72 }));
    expect(bounded.sha256).toBe(plain.sha256);
  });

  it('leaves SVG drawings as they are', async () => {
    const logo = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#336699"/></svg>');
    const document = deliveryNote([['logo', 20]]);
    const options = { fonts: fonts(), assets: { logo: { type: 'svg' as const, data: logo } } };
    const plain = await render(document, options);
    expect((await render(document, { ...options, maxImageResolution: 72 })).sha256).toBe(plain.sha256);
  });

  it('refuses what it refused before, with the same error', async () => {
    const sig = signature(400, 200);
    const damaged = sig.slice();
    damaged[40] = damaged[40]! ^ 0xff;
    const cases: [Record<string, Uint8Array>, [string, number][], Partial<RenderOptions>][] = [
      [{ sig: damaged }, [['sig', 50]], {}],
      [{ sig }, [['sig', 50]], { limits: { maxImagePixels: 79_999 } }],
      // The pixels of the file as given count, not those it is reduced to.
      [{ sig, other: signature(300, 100) }, [['sig', 20]], { limits: { maxDocumentImagePixels: 109_999 } }],
      [{ sig }, [['sig', 50], ['missing', 20]], {}],
    ];
    for (const [assets, drawn, extra] of cases) {
      const before = await rejection(() => render(deliveryNote(drawn), optionsWith(assets, extra)));
      const after = await rejection(() => render(deliveryNote(drawn), optionsWith(assets, { ...extra, maxImageResolution: 72 })));
      expect([after.code, after.message, after.details]).toEqual([before.code, before.message, before.details]);
    }
    const passed = await render(deliveryNote([['sig', 20]]), optionsWith({ sig, other: signature(300, 100) }, { limits: { maxDocumentImagePixels: 110_000 }, maxImageResolution: 150 }));
    // 20 pt at 150 pixels per inch: 41.7 pixels, so 42 by 21.
    expect(sizesOf(imagesOf(passed.pdf))).toEqual(['42x21']);
  });
});

describe('a render stopped while it reduces a picture', () => {
  // About 1,000 source rows to reduce, one checkpoint each, between the check of the file and the writer.
  const assets = { scan: encodeLargePng(1200, 1000, 6, 1) };
  const document = deliveryNote([['scan', 100]]);
  const options = (extra: Partial<RenderOptions>): RenderOptions => optionsWith(assets, { maxImageResolution: 72, ...extra });

  for (const stop of ['abort', 'timeout'] as const) {
    it(`gives ${stop === 'abort' ? 'ABORTED' : 'TIMEOUT'} there, before the writer`, { timeout: 60_000 }, async () => {
      const expected = hashOf((await render(document, options({}))).pdf);
      const stages = watchStages();
      const whole = countingSignal(Infinity);
      stages.setCount(whole.reads);
      await render(document, options({ signal: whole.signal }));
      // The check of the file, then its reduction; then the writer.
      expect(stages.decompressions).toHaveLength(2);
      expect(stages.opened).toHaveLength(1);
      const reducing = stages.opened[0]! - stages.decompressions[1]!;
      expect(reducing).toBeGreaterThanOrEqual(1000);
      const at = stages.decompressions[1]! + Math.ceil(reducing / 2);
      stages.reset();

      let stopped: RenderError;
      if (stop === 'abort') {
        const abort = countingSignal(at);
        stages.setCount(abort.reads);
        stopped = await rejection(() => render(document, options({ signal: abort.signal })));
        expect([stopped.code, stopped.details]).toEqual(['ABORTED', {}]);
      } else {
        const clock = countingClock();
        stages.setCount(clock.reads);
        stopped = await rejection(() => render(document, options({ timeoutMs: at })));
        expect([stopped.code, stopped.details]).toEqual(['TIMEOUT', { timeoutMs: at }]);
      }
      // Stopped in the reduction: it had started, and the writer had not.
      expect(stages.decompressions).toHaveLength(2);
      expect(stages.opened).toHaveLength(0);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      expect(hashOf((await render(document, options({}))).pdf)).toBe(expected);
    });
  }
});
