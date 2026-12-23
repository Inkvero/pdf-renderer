// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { FontBook } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import {
  box,
  checkbox,
  grid,
  group,
  heading,
  image,
  line,
  pageBreak,
  pageCount,
  pageNumber,
  paragraph,
  placed,
  qr,
  render,
  section,
  spacer,
  table,
  validateDocument,
} from '../src/index.ts';
import type { DocumentNode, RenderOptions } from '../src/index.ts';
import { readInput } from '../src/input.ts';
import { DEFAULT_LIMITS, readOptions } from '../src/options.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { ResolvedAssets } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import { resolveAssets } from '../src/render.ts';
import { qrRects } from '../src/qr.ts';
import { readPng } from '../src/png.ts';
import { readSvg } from '../src/svg.ts';
import type { Block, PageSetup } from '../src/tree.ts';
import { PdfkitWriter } from '../src/writer-pdfkit.ts';
import { basicFixture } from './support/fixtures.ts';
import { PNG_SIGNATURE, chunk, concat, encodeLargePng, encodeTwoValued16BitPng, encodePng, encodeTwoValuedPalettePng, ihdr } from './support/png.ts';

type Assets = NonNullable<RenderOptions['assets']>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);
const fontBytes = fonts.reduce((n, font) => n + font.data.byteLength, 0);

const STYLE = { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt. */
const SMALL: PageSetup = { width: 300, height: 200, margins: { top: 20, right: 20, bottom: 20, left: 20 } };

const documentOf = (content: unknown[], page: Partial<PageSetup> = {}): DocumentNode => ({
  meta: { title: 'Grenzen', author: 'Example Author', lang: 'de', creationDate: '2026-12-01' },
  page: { ...SMALL, ...page },
  style: STYLE,
  content: content as Block[],
});

const p = (text: string): Block => paragraph([text]);
/** `n` pages, each one short paragraph. */
const pages = (n: number): Block[] => Array.from({ length: n }, (_, i) => (i === 0 ? [p('Seite')] : [pageBreak(), p('Seite')])).flat();

const errorOf = async (fn: () => unknown): Promise<RenderError> => {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const logoSvg = new Uint8Array(readFileSync(new URL('./assets/logo.svg', import.meta.url)));
const gradientSvg = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect width="40" height="20" fill="url(#g)"/></svg>',
);
const stampPng = encodePng({ width: 20, height: 10, colorType: 6, pixel: (x, y) => [200, 20, 20, x < 10 ? 255 : (x * 9 + y * 5) % 256] });

/** A three-page letter with a logo, a stamp, a table, a QR code and page numbers in the footer. */
const letter = (): { document: DocumentNode; assets: Assets } => {
  const rows = Array.from({ length: 60 }, (_, i) => [p(`Posten ${i + 1}`), p(`${(i * 7.5).toFixed(2)} EUR`)]);
  return {
    document: {
      meta: { title: 'Rechnung', author: 'Beispiel Werkstatt', lang: 'de', creationDate: '2026-12-01' },
      page: {
        width: 595.28,
        height: 841.89,
        margins: { top: 90, right: 56, bottom: 72, left: 64 },
        header: { content: [image({ asset: 'logo', maxWidth: 120, maxHeight: 40, alt: 'Beispiel Werkstatt' })] },
        footer: { content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { align: 'right' })] },
      },
      style: { font: 'Inter', size: 10 },
      content: [
        heading(1, ['Rechnung 2026-117']),
        p('Sehr geehrte Frau Beispiel, für die Arbeiten im November berechnen wir die folgenden Posten.'),
        table({ columns: [{ fr: 1 }, { width: 100, align: 'right' }], header: [[p('Posten'), p('Betrag')]], rows, rules: true }),
        image({ asset: 'stamp', maxWidth: 60, maxHeight: 30, alt: 'Stempel' }),
        qr({ payload: 'https://example.com/rechnung/2026-117', size: 80, alt: 'Link zur Rechnung' }),
        p('Mit freundlichen Grüßen'),
      ],
    },
    assets: { logo: { type: 'svg', data: logoSvg }, stamp: { type: 'png', data: stampPng } },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('render options', () => {
  const doc = documentOf([p('Text')]);

  it.each([
    ['null', null],
    ['an array', []],
    ['a number', 5],
    ['a string', 'maxPages'],
    ['true', true],
  ])('refuses %s as limits', async (_name, limits) => {
    const error = await errorOf(() => render(doc, { fonts, limits: limits as never }));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: 'options.limits' });
  });

  it.each([
    ['limit', { limit: { maxPages: 0 } }],
    ['timeoutMS', { timeoutMs: undefined, timeoutMS: 1 }],
    ['font', { font: [] }],
  ])('refuses the unknown option %s instead of ignoring it', async (key, extra) => {
    const error = await errorOf(() => render(doc, { fonts, ...extra } as never));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: `options.${key}` });
  });

  it('refuses a symbol key and a non-enumerable key in the options as well', async () => {
    const withSymbol = { fonts, [Symbol('limits')]: { maxPages: 0 } };
    const symbolError = await errorOf(() => render(doc, withSymbol as never));
    expect(symbolError.code).toBe('DOCUMENT_INVALID');
    expect(symbolError.details).toEqual({ path: 'options.Symbol(limits)' });
    const hidden = Object.defineProperty({ fonts }, 'timeoutMS', { value: 1, enumerable: false });
    const hiddenError = await errorOf(() => render(doc, hidden as never));
    expect(hiddenError.details).toEqual({ path: 'options.timeoutMS' });
  });

  it('refuses an unknown limit instead of falling back to a default', async () => {
    const error = await errorOf(() => render(doc, { fonts, limits: { maxPagez: 3 } as never }));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: 'options.limits.maxPagez' });
  });

  it.each([
    ['NaN', Number.NaN],
    ['a string', 'abc'],
    ['a numeric string', '5'],
    ['an object', {}],
    ['null', null],
    ['a negative number', -5],
    ['a non-integer', 2.5],
    ['true', true],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('refuses %s as any limit', async (_name, value) => {
    for (const key of ['maxPages', 'maxInputBytes', 'maxGradientStops', 'maxGradients', 'maxImagePixels', 'maxDocumentImagePixels', 'maxPathSegments', 'maxShapedCharacters']) {
      const error = await errorOf(() => render(doc, { fonts, limits: { [key]: value } as never }));
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details).toEqual({ path: `options.limits.${key}` });
    }
  });

  it('leaves undefined limits at their defaults', async () => {
    const limits = {
      maxPages: undefined,
      maxInputBytes: undefined,
      maxGradientStops: undefined,
      maxGradients: undefined,
      maxImagePixels: undefined,
      maxDocumentImagePixels: undefined,
      maxPathSegments: undefined,
      maxShapedCharacters: undefined,
    };
    await expect(render(doc, { fonts, limits })).resolves.toBeDefined();
  });

  it.each([
    ['0', 0],
    ['a negative number', -1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a numeric string', '100'],
    ['null', null],
  ])('refuses %s as timeoutMs', async (_name, timeoutMs) => {
    const error = await errorOf(() => render(doc, { fonts, timeoutMs: timeoutMs as never }));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: 'options.timeoutMs' });
  });

  it('accepts a fractional timeoutMs', async () => {
    await expect(render(doc, { fonts, timeoutMs: 60_000.5 })).resolves.toBeDefined();
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['a string', 'abort'],
    ['an object without addEventListener', { aborted: false }],
    ['an object whose aborted is not a boolean', { aborted: 'no', addEventListener: () => {} }],
  ])('refuses %s as signal', async (_name, signal) => {
    const error = await errorOf(() => render(doc, { fonts, signal: signal as never }));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: 'options.signal' });
  });

  it('refuses options that are not an object, fonts that are not a list and malformed font entries', async () => {
    expect((await errorOf(() => render(doc, undefined as never))).details).toEqual({ path: 'options' });
    expect((await errorOf(() => render(doc, { fonts: 'Inter' as never }))).details).toEqual({ path: 'options.fonts' });
    // oxlint-disable-next-line no-sparse-arrays
    const holes = [fonts[0], , fonts[1]] as FontInput[];
    expect((await errorOf(() => render(doc, { fonts: holes }))).details).toEqual({ path: 'options.fonts[1]' });
    const noData = [{ ...fonts[0]!, data: 'bytes' }] as never;
    expect((await errorOf(() => render(doc, { fonts: noData }))).details).toEqual({ path: 'options.fonts[0].data' });
    const badWeight = [{ ...fonts[0]!, weight: 500 }] as never;
    expect((await errorOf(() => render(doc, { fonts: badWeight }))).details).toEqual({ path: 'options.fonts[0].weight' });
  });
});

describe('the safety net for defects', () => {
  const internal = { code: 'INTERNAL', message: 'internal error in the renderer or a dependency' };

  it('turns an error that is not a RenderError into INTERNAL, with only its message', async () => {
    vi.spyOn(PdfkitWriter.prototype, 'write').mockRejectedValue(new TypeError('unsupported number: 1e+22'));
    const error = await errorOf(() => render(documentOf([p('Text')]), { fonts }));
    expect(error).toMatchObject(internal);
    expect(error.details).toEqual({ cause: 'unsupported number: 1e+22' });
    expect(error.cause).toBeUndefined();
    expect(error.stack ?? '').not.toContain('TypeError');
  });

  it('catches what is thrown synchronously at the very start of a render', async () => {
    vi.spyOn(performance, 'now').mockImplementation(() => {
      throw new Error('no clock');
    });
    const error = await errorOf(() => render(documentOf([p('Text')]), { fonts }));
    expect(error).toMatchObject(internal);
    expect(error.details).toEqual({ cause: 'no clock' });
  });

  it('catches an error the PDF stream reports', async () => {
    vi.spyOn(PDFDocument.prototype, 'end').mockImplementation(function (this: PDFDocument) {
      (this as unknown as { emit(event: string, error: Error): void }).emit('error', new Error('stream broke'));
      return this;
    });
    const error = await errorOf(() => render(documentOf([p('Text')]), { fonts }));
    expect(error).toMatchObject(internal);
    expect(error.details).toEqual({ cause: 'stream broke' });
  });

  it('describes a thrown value that is not an error, or whose message cannot be read', async () => {
    const hostile = Object.defineProperty(new Error('x'), 'message', {
      get() {
        throw new Error('no message');
      },
    });
    for (const [thrown, cause] of [
      ['a string', 'a string'],
      [42, '42'],
      [null, 'null'],
      [hostile, 'an error without a readable message'],
    ] as const) {
      vi.spyOn(PdfkitWriter.prototype, 'write').mockImplementation(() => {
        throw thrown;
      });
      const error = await errorOf(() => render(documentOf([p('Text')]), { fonts }));
      expect(error).toMatchObject(internal);
      expect(error.details).toEqual({ cause });
    }
  });

  it('passes a RenderError on as it is', async () => {
    const own = new RenderError('TIMEOUT', 'the render took longer than 1 ms', { timeoutMs: 1 });
    vi.spyOn(PdfkitWriter.prototype, 'write').mockRejectedValue(own);
    expect(await errorOf(() => render(documentOf([p('Text')]), { fonts }))).toBe(own);
  });
});

describe('objects of the caller', () => {
  const doc = documentOf([p('Text')]);
  const throwing = (): never => {
    throw new Error('read failed');
  };
  const withGetter = <T extends object>(target: T, key: string, get: () => unknown): T =>
    Object.defineProperty(target, key, { enumerable: true, configurable: true, get });

  it('turns a throwing accessor anywhere in the options into DOCUMENT_INVALID with its path', async () => {
    const options = (patch: (o: Record<string, unknown>) => void): RenderOptions => {
      const o: Record<string, unknown> = { fonts: [...fonts] };
      patch(o);
      return o as unknown as RenderOptions;
    };
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const cases: [string, RenderOptions, string][] = [
      ['a proxy as options', new Proxy({}, { get: throwing }) as RenderOptions, 'options.signal'],
      ['a revoked proxy as options', revoked.proxy as RenderOptions, 'options'],
      ['options.fonts', options((o) => withGetter(o, 'fonts', throwing)), 'options.fonts'],
      ['a font entry', options((o) => withGetter(o.fonts as object, '0', throwing)), 'options.fonts[0]'],
      ['font data', options((o) => ((o.fonts as unknown[])[0] = withGetter({ ...fonts[0]! }, 'data', throwing))), 'options.fonts[0].data'],
      ['options.assets', options((o) => withGetter(o, 'assets', throwing)), 'options.assets'],
      ['an asset', options((o) => (o.assets = withGetter({}, 'logo', throwing))), 'options.assets.logo'],
      ['asset data', options((o) => (o.assets = { logo: withGetter({ type: 'png' }, 'data', throwing) })), 'options.assets.logo.data'],
      ['options.limits', options((o) => withGetter(o, 'limits', throwing)), 'options.limits'],
      ['a limit', options((o) => (o.limits = withGetter({}, 'maxPages', throwing))), 'options.limits.maxPages'],
      ['options.timeoutMs', options((o) => withGetter(o, 'timeoutMs', throwing)), 'options.timeoutMs'],
      ['options.signal', options((o) => withGetter(o, 'signal', throwing)), 'options.signal'],
    ];
    for (const [name, opts, path] of cases) {
      const error = await errorOf(() => render(doc, opts));
      expect(error.code, name).toBe('DOCUMENT_INVALID');
      expect(error.details, name).toEqual({ path });
    }
  });

  it('stops with ABORTED when the signal cannot be read, at once or later', async () => {
    const broken = withGetter({ addEventListener: () => {} }, 'aborted', throwing);
    expect((await errorOf(() => render(doc, { fonts, signal: broken as never }))).code).toBe('ABORTED');
    let reads = 0;
    const later = withGetter({ addEventListener: () => {} }, 'aborted', () => {
      reads += 1;
      if (reads > 200) throw new Error('read failed');
      return false;
    });
    const error = await errorOf(() => render(documentOf(pages(150)), { fonts, signal: later as never }));
    expect(error.code).toBe('ABORTED');
    expect(reads).toBeGreaterThan(200);
  });

  it('refuses limits that are not a plain object', async () => {
    class Settings {
      maxPages = 1;
    }
    for (const limits of [new Map([['maxPages', 1]]), new Settings(), new Date(0)]) {
      const error = await errorOf(() => render(doc, { fonts, limits: limits as never }));
      expect(error.details).toEqual({ path: 'options.limits' });
    }
    const bare = Object.assign(Object.create(null) as object, { maxPages: 0 });
    expect((await errorOf(() => render(doc, { fonts, limits: bare }))).details).toEqual({ limit: 'maxPages', value: 0 });
  });

  it('reads every field of the options, each font and each asset exactly once', async () => {
    const reads = new Map<string, number>();
    const counted = <T extends object>(name: string, target: T): T =>
      new Proxy(target, {
        get(object, key, receiver) {
          if (typeof key === 'string') reads.set(`${name}.${key}`, (reads.get(`${name}.${key}`) ?? 0) + 1);
          return Reflect.get(object, key, receiver) as unknown;
        },
      });
    const { document, assets } = letter();
    let listed = 0;
    const assetEntries = { logo: counted('logo', { ...assets.logo! }), stamp: counted('stamp', { ...assets.stamp! }) };
    const listedAssets = new Proxy(assetEntries, {
      ownKeys(target) {
        listed += 1;
        return Reflect.ownKeys(target);
      },
    });
    const options = counted('options', {
      fonts: counted('fonts', fonts.map((font, i) => counted(`font${i}`, { ...font }))),
      assets: counted('assets', listedAssets),
      limits: counted('limits', { maxPages: 50 }),
      timeoutMs: 60_000,
      signal: new AbortController().signal,
    });
    await render(document, options);
    for (const [key, count] of reads) expect(count, key).toBe(1);
    expect(reads.get('font0.data')).toBe(1);
    expect(reads.get('logo.data')).toBe(1);
    expect(reads.get('fonts.length')).toBe(1);
    expect(listed).toBe(1);
  });

  it('uses only private copies of the bytes, counted with the built-in length', async () => {
    const reference = await render(doc, { fonts });
    class Lying extends Uint8Array {
      override get byteLength(): number {
        return 0;
      }
    }
    class Throwing extends Uint8Array {
      override get byteLength(): number {
        throw new Error('read failed');
      }
    }
    const withData = (data: unknown): FontInput[] => [{ ...fonts[0]!, data } as FontInput, ...fonts.slice(1)];
    // A subclass is a Uint8Array: its own byteLength is ignored.
    expect((await render(doc, { fonts: withData(new Throwing(fonts[0]!.data)) })).sha256).toBe(reference.sha256);
    expect((await render(doc, { fonts: withData(Buffer.from(fonts[0]!.data)) })).sha256).toBe(reference.sha256);
    const stamp = (data: unknown): Assets => ({ stamp: { type: 'png', data } as never });
    await expect(render(doc, { fonts, assets: stamp(new Throwing(stampPng)) })).resolves.toBeDefined();
    await expect(render(doc, { fonts, assets: stamp(new Lying(stampPng)) })).resolves.toBeDefined();
    // A lying length does not hide bytes from the size check.
    const exact = readInput(doc, fontBytes, Infinity).bytes;
    const hidden = await errorOf(() => render(doc, { fonts, assets: stamp(new Lying(stampPng)), limits: { maxInputBytes: exact + 10 } }));
    expect(hidden.details).toEqual({ limit: 'maxInputBytes', value: exact + 10 });

    // Look-alikes are refused with the path.
    const fakes: [string, unknown][] = [
      ['an object made from the prototype', Object.create(Uint8Array.prototype)],
      ['a proxy over bytes', new Proxy(fonts[0]!.data, {})],
      ['another typed array', new Uint16Array(4)],
      ['a DataView', new DataView(new ArrayBuffer(4))],
    ];
    for (const [name, data] of fakes) {
      const font = await errorOf(() => render(doc, { fonts: withData(data) }));
      expect(font.details, name).toEqual({ path: 'options.fonts[0].data' });
      const asset = await errorOf(() => render(doc, { fonts, assets: stamp(data) }));
      expect(asset.code, name).toBe('ASSET_INVALID');
      expect(asset.details.asset, name).toBe('stamp');
    }
  });

  it('refuses containers that are not plain objects instead of reading them', async () => {
    let dataReads = 0;
    const arrayEntry = Object.assign([], { type: 'png' });
    withGetter(arrayEntry, 'data', () => (dataReads++ === 0 ? new Uint8Array(0) : stampPng));
    const cases: [string, unknown, string][] = [
      ['an array as an asset', { stamp: arrayEntry }, 'options.assets.stamp'],
      ['a proxy over an array as an asset', { stamp: new Proxy([], { get: throwing }) }, 'options.assets.stamp'],
      ['a proxy over an array as assets', new Proxy([], { ownKeys: throwing }), 'options.assets'],
      ['an array as assets', [], 'options.assets'],
      ['a Map as assets', new Map(), 'options.assets'],
    ];
    for (const [name, assets, path] of cases) {
      const error = await errorOf(() => render(doc, { fonts, assets: assets as never }));
      expect(error.code, name).toBe('DOCUMENT_INVALID');
      expect(error.details, name).toEqual({ path });
    }
    expect(dataReads).toBe(0);
    class Settings {
      fonts = fonts;
    }
    expect((await errorOf(() => render(doc, new Settings() as never))).details).toEqual({ path: 'options' });
  });

  it('bounds the number of fonts and assets before reading any of them', async () => {
    let entries = 0;
    const listOf = (length: number): FontInput[] =>
      new Proxy([] as FontInput[], {
        get(target, key) {
          if (key === 'length') return length;
          if (typeof key === 'string' && /^\d+$/.test(key)) {
            entries += 1;
            return fonts[0];
          }
          return Reflect.get(target, key) as unknown;
        },
        has: () => true,
      });
    for (const length of [10_000_000, Number.POSITIVE_INFINITY, 65]) {
      const error = await errorOf(() => render(doc, { fonts: listOf(length) }));
      expect(error.details).toEqual({ limit: 'maxFonts', value: 64 });
    }
    expect(entries).toBe(0);
    for (const length of [-1, 2.5, Number.NaN]) {
      expect((await errorOf(() => render(doc, { fonts: listOf(length) }))).details).toEqual({ path: 'options.fonts' });
    }
    const many = Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`a${i}`, { type: 'png', data: stampPng }]));
    expect((await errorOf(() => render(doc, { fonts, assets: many as Assets }))).details).toEqual({ limit: 'maxAssets', value: 256 });
  });

  it('is not affected by bytes that change after it started', async () => {
    const reference = await render(doc, { fonts, assets: { stamp: { type: 'png', data: stampPng } } });
    // Shared memory, rewritten once the render has taken its copy.
    const shared = new Uint8Array(new SharedArrayBuffer(fonts[0]!.data.byteLength));
    shared.set(fonts[0]!.data);
    const png = new Uint8Array(stampPng);
    const pending = render(doc, { fonts: [{ ...fonts[0]!, data: shared }, ...fonts.slice(1)], assets: { stamp: { type: 'png', data: png } } });
    shared.fill(0);
    png.fill(0);
    expect((await pending).sha256).toBe(reference.sha256);

    // A resizable buffer that grows to the real font only after the size check: the render never uses more
    // than it counted, so it fails reading the empty font it copied.
    const buffer = Reflect.construct(ArrayBuffer, [0, { maxByteLength: fonts[0]!.data.byteLength }]) as ArrayBuffer & {
      resize(length: number): void;
    };
    const growing = new Uint8Array(buffer);
    let reads = 0;
    const signal = withGetter({ addEventListener: () => {} }, 'aborted', () => {
      reads += 1;
      if (reads === 2) {
        buffer.resize(fonts[0]!.data.byteLength);
        growing.set(fonts[0]!.data);
      }
      return false;
    });
    const error = await errorOf(() => render(doc, { fonts: [{ ...fonts[0]!, data: growing }, ...fonts.slice(1)], signal: signal as never }));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details.family).toBe('Inter');
  });

  it('measures the bytes it uses, however often a getter would answer differently', async () => {
    const others = fonts.slice(1).reduce((n, font) => n + font.data.byteLength, 0);
    let fontReads = 0;
    // Empty on the first read, the real font afterwards: the size check must see what is used.
    const sneaky = withGetter({ ...fonts[0]! }, 'data', () => (fontReads++ === 0 ? new Uint8Array(0) : fonts[0]!.data));
    const error = await errorOf(() => render(doc, { fonts: [sneaky, ...fonts.slice(1)], limits: { maxInputBytes: others + 20_000 } }));
    expect(error.code).not.toBe('LIMIT_EXCEEDED');
    expect(fontReads).toBe(1);

    let assetReads = 0;
    const huge = new Uint8Array(50_000_000);
    const asset = withGetter({ type: 'png' }, 'data', () => (assetReads++ === 0 ? stampPng : huge));
    const result = await render(doc, { fonts, assets: { stamp: asset as never } });
    expect(result.pageCount).toBe(1);
    expect(assetReads).toBe(1);
  });
});

describe('maxInputBytes', () => {
  it('counts 8 bytes per value and the UTF-8 length of every string and key', () => {
    // Root 8; a: 1 + 8 + 2; b: 1 + 8 + 3 * 8; c: 1 + 8 + (2 + 3 + 4).
    expect(readInput({ a: 'xy', b: [1, true, null], c: 'ä€😀' }, 0, Infinity).bytes).toBe(70);
  });

  it('adds the bytes of every font and asset', () => {
    const tree = readInput({ a: 1 }, 0, Infinity).bytes;
    expect(readInput({ a: 1 }, 157, Infinity).bytes).toBe(tree + 157);
    const font = { family: 'X', weight: 400, style: 'normal', data: new Uint8Array(100) } as FontInput;
    const assets: Assets = { a: { type: 'png', data: new Uint8Array(50) }, b: { type: 'svg', data: new Uint8Array(7) } };
    expect(readOptions({ fonts: [font], assets }).inputBytes).toBe(157);
  });

  it('returns a copy that keeps keys and values', () => {
    const bare = Object.assign(Object.create(null) as object, { d: 1 });
    const input = { a: [1, 'x'], ['__proto__']: { b: true }, c: undefined, bare };
    const { document } = readInput(input, 0, Infinity) as { document: Record<string, unknown> };
    expect(document).not.toBe(input);
    expect(Object.keys(document)).toEqual(['a', '__proto__', 'c', 'bare']);
    expect(Object.getPrototypeOf(document)).toBe(Object.prototype);
    expect(document.a).toEqual(input.a);
    expect(document.bare).toEqual({ d: 1 });
  });

  it('refuses what has no place in a document tree before looking at its keys', async () => {
    class Note {
      text = 'x';
    }
    const big = new Uint8Array(50_000_000);
    const keys = vi.spyOn(Object, 'keys');
    // oxlint-disable-next-line no-sparse-arrays
    const sparse = [p('a'), , p('b')];
    const cases: [string, unknown, string][] = [
      ['a typed array', documentOf([big]), 'content[0]'],
      ['an ArrayBuffer', documentOf([new ArrayBuffer(8)]), 'content[0]'],
      ['a Map', documentOf([new Map([['type', 'line']])]), 'content[0]'],
      ['a Set', documentOf([new Set([1])]), 'content[0]'],
      ['a Date', documentOf([new Date(0)]), 'content[0]'],
      ['a class instance', documentOf([new Note()]), 'content[0]'],
      // oxlint-disable-next-line no-new-wrappers
      ['a boxed string', documentOf([new String('x'.repeat(1_000))]), 'content[0]'],
      ['a function', documentOf([() => {}]), 'content[0]'],
      ['a symbol', documentOf([Symbol('x')]), 'content[0]'],
      ['a hole', documentOf(sparse), 'content[1]'],
    ];
    for (const [name, input, path] of cases) {
      const error = await errorOf(() => render(input as DocumentNode, { fonts }));
      expect(error.code, name).toBe('DOCUMENT_INVALID');
      expect(error.details, name).toEqual({ path });
    }
    expect(keys.mock.calls.some(([value]) => value === big || value instanceof String)).toBe(false);
  });

  it('refuses a document over the limit', async () => {
    const { document } = basicFixture();
    const error = await errorOf(() => render(document, { fonts, limits: { maxInputBytes: 1000 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxInputBytes', value: 1000 });
  });

  it('counts the tree, the fonts and the assets together', async () => {
    const document = documentOf([p('Text')]);
    const exact = readInput(document, fontBytes, Infinity).bytes;
    await expect(render(document, { fonts, limits: { maxInputBytes: exact } })).resolves.toBeDefined();
    const over = await errorOf(() => render(document, { fonts, limits: { maxInputBytes: exact - 1 } }));
    expect(over.details).toEqual({ limit: 'maxInputBytes', value: exact - 1 });
    // One byte of asset data, never read: it is counted before assets are checked.
    const assets: Assets = { unused: { type: 'png', data: new Uint8Array(1) } };
    const withAsset = await errorOf(() => render(document, { fonts, assets, limits: { maxInputBytes: exact } }));
    expect(withAsset.code).toBe('LIMIT_EXCEEDED');
  });

  it('is checked before the document is validated and before fonts are read', async () => {
    const huge = { meta: 'not an object', content: Array.from({ length: 1_100_000 }, () => 'x') };
    expect((await errorOf(() => render(huge as never, { fonts }))).code).toBe('LIMIT_EXCEEDED');
    const garbage = [{ family: 'Inter', weight: 400, style: 'normal', data: new Uint8Array(8_000_001) }] as FontInput[];
    const error = await errorOf(() => render(documentOf([p('Text')]), { fonts: garbage }));
    expect(error.details).toEqual({ limit: 'maxInputBytes', value: 8_000_000 });
  });

  it('stops counting a tree that shares its parts exponentially', async () => {
    let block: Block = p('Blatt');
    for (let level = 0; level < 40; level += 1) block = group([block, block]);
    const error = await errorOf(() => render(documentOf([block]), { fonts }));
    expect(error.details).toEqual({ limit: 'maxInputBytes', value: 8_000_000 });
  });

  it('renders a block used twice', async () => {
    const shared = p('Zweimal');
    const result = await render(documentOf([shared, shared]), { fonts });
    expect(result.pageCount).toBe(1);
  });
});

describe('maxItems', () => {
  /** An SVG of `n` squares in a row. */
  const squares = (n: number): Uint8Array =>
    new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} 1">${Array.from({ length: n }, (_, i) => `<rect x="${i}" width="0.5" height="1"/>`).join('')}</svg>`,
    );

  it('defaults to 30,000, which the examples, a 200-row table and 200 pages of prose stay well under', () => {
    expect(DEFAULT_LIMITS.maxItems).toBe(30_000);
  });

  it('refuses a document with more items and tags than the limit, before the writer runs', async () => {
    const write = vi.spyOn(PdfkitWriter.prototype, 'write');
    const rows = Array.from({ length: 300 }, (_, i) => [p(`Zeile ${i}`)]);
    const error = await errorOf(() => render(documentOf([table({ columns: [{ fr: 1 }], rows })]), { fonts, limits: { maxItems: 500 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxItems', value: 500 });
    expect(write).not.toHaveBeenCalled();
  });

  it('counts tags too, so rows with nothing visible are bounded', () => {
    const rows = Array.from({ length: 1_000 }, () => [paragraph([])]);
    const doc = validateDocument(documentOf([table({ columns: [{ fr: 1 }], rows, inset: 0 })]));
    const ctx = createLayoutContext(doc, book, { limits: { maxItems: 1_500 } });
    expect(() => paginate(doc, ctx, { maxPages: Infinity })).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED', details: { limit: 'maxItems', value: 1_500 } }) as Error);
    // Each row is a TR and a TD element and nothing else: the layout stopped at the limit.
    expect(ctx.tags.length).toBeLessThanOrEqual(1_501);
    expect(ctx.budget.items).toBe(1_501);
  });

  it('counts every item that reaches a page, the repeated ones on every page, and every tag', async () => {
    const { document, assets } = letter();
    const placedOnAll = placed({ x: 10, y: 10, width: 100, height: 20, pages: 'all', content: [image({ asset: 'logo', maxWidth: 40, maxHeight: 15, alt: 'Logo' })] });
    for (const doc of [document, { ...document, content: [placedOnAll, ...(document.content as Block[])] }]) {
      const valid = validateDocument(doc);
      const resolved = await resolveAssets(assets as never);
      const ctx = createLayoutContext(valid, book, { assets: resolved });
      const laidOut = paginate(valid, ctx);
      expect(laidOut.pages.length).toBeGreaterThan(1);
      const onPages = laidOut.pages.reduce((n, page) => n + page.items.length, 0);
      expect(ctx.budget.items).toBeGreaterThanOrEqual(onPages + laidOut.tags.length);
      expect(ctx.budget.items).toBeLessThan(2 * (onPages + laidOut.tags.length));
    }
  });

  it('charges the shapes and path segments of an SVG before each placement is copied', () => {
    const drawing = readSvg(squares(1_000), 'logo');
    const images = Array.from({ length: 700 }, () => image({ asset: 'logo', maxWidth: 0.001, maxHeight: 0.001, alt: 'Logo' }));
    const doc = validateDocument(documentOf(images));
    for (const [limits, limit] of [
      [{ maxPathSegments: 50_000 }, 'maxPathSegments'],
      [{ maxItems: 10_000 }, 'maxItems'],
    ] as const) {
      let checks = 0;
      const ctx = createLayoutContext(doc, book, { assets: { logo: { type: 'svg', drawing } }, checkpoint: () => (checks += 1), limits });
      expect(() => paginate(doc, ctx)).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED', details: { limit, value: Object.values(limits)[0], asset: 'logo' } }) as Error);
      // About ten placements were copied, a check for each of their shapes, not 700.
      expect(checks).toBeLessThan(15 * 1_000);
    }
    expect(drawing.segments).toBe(1_000 * 5 + 5);
  });

  it('refuses a QR code whose modules would be smaller than 0.1 pt, naming its size', async () => {
    // 'x' is a version 1 code: 21 modules and a quiet zone of 4 on each side, 29 in all.
    const ok = await render(documentOf([qr({ payload: 'x', size: 2.9, alt: 'Code' })]), { fonts });
    expect(ok.pageCount).toBe(1);
    const error = await errorOf(() => render(documentOf([p('Text'), qr({ payload: 'x', size: 2.89, alt: 'Code' })]), { fonts }));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ path: 'content[1].size' });
    expect(error.message).toContain('2.9');
    const zone = await errorOf(() => render(documentOf([qr({ payload: 'x', size: 2.9, quietZone: 5, alt: 'Code' })]), { fonts }));
    expect(zone.details).toEqual({ path: 'content[0].size' });
  });

  it('counts the rectangles of a QR code as items', () => {
    const doc = validateDocument(documentOf([qr({ payload: 'https://example.org/', size: 100, alt: 'Code' })]));
    const ctx = createLayoutContext(doc, book);
    const laidOut = paginate(doc, ctx);
    const rects = laidOut.pages[0]!.items.filter((item) => item.kind === 'rect').length;
    expect(rects).toBeGreaterThan(20);
    // The Document element at the root is there before anything is laid out, and is not charged.
    expect(ctx.budget.items).toBe(rects + laidOut.tags.length - 1);
  });
});

describe('maxShapedCharacters', () => {
  it('defaults to 5,000,000', () => {
    expect(DEFAULT_LIMITS.maxShapedCharacters).toBe(5_000_000);
  });

  it('refuses a render that hands more characters to the shaper than the limit', async () => {
    const doc = documentOf([p('Sehr geehrte Frau Beispiel, die Abrechnung liegt bei.')]);
    await expect(render(doc, { fonts, limits: { maxShapedCharacters: 1_000 } })).resolves.toBeDefined();
    const error = await errorOf(() => render(doc, { fonts, limits: { maxShapedCharacters: 20 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxShapedCharacters', value: 20 });
  });
});

describe('maxPages', () => {
  it('refuses a document that lays out to 201 pages before the writer runs', async () => {
    const write = vi.spyOn(PdfkitWriter.prototype, 'write');
    const error = await errorOf(() => render(documentOf(pages(201)), { fonts }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxPages', value: 200 });
    expect(write).not.toHaveBeenCalled();
  });

  it('allows exactly maxPages pages, a trailing page break included', async () => {
    const limits = { maxPages: 3 };
    expect((await render(documentOf([...pages(3), pageBreak()]), { fonts, limits })).pageCount).toBe(3);
    const error = await errorOf(() => render(documentOf(pages(4)), { fonts, limits }));
    expect(error.details).toEqual({ limit: 'maxPages', value: 3 });
    const none = await errorOf(() => render(documentOf([]), { fonts, limits: { maxPages: 0 } }));
    expect(none.details).toEqual({ limit: 'maxPages', value: 0 });
  });

  /** Counts fontkit's text layout on every font (they share one class). */
  const countLayouts = (): { count: number } => {
    const counter = { count: 0 };
    const proto = Object.getPrototypeOf(book.face('Inter', 400, false)._font) as { layout: (...args: unknown[]) => unknown };
    const layout = proto.layout;
    vi.spyOn(proto, 'layout').mockImplementation(function (this: unknown, ...args: unknown[]) {
      counter.count += 1;
      return layout.apply(this, args);
    });
    return counter;
  };
  // 30,000 different words: about 4,000 lines of 14 pt, hundreds of small pages, no two lines alike.
  const huge = Array.from({ length: 30_000 }, (_, i) => `Wort${i}`).join(' ');

  it('stops breaking a paragraph once its lines alone need more than maxPages pages', async () => {
    const layouts = countLayouts();
    const error = await errorOf(() => render(documentOf([p(huge)]), { fonts, limits: { maxPages: 3 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxPages', value: 3 });
    // About 35 lines broken (three bodies of 11 lines), not 4,000.
    expect(layouts.count).toBeLessThan(300);
  });

  it('renders a paragraph that needs exactly maxPages pages and refuses one more line', async () => {
    // A body of 160 pt holds 11 lines of 14 pt.
    const lines = (n: number): Block => p(Array.from({ length: n }, (_, i) => `Zeile ${i + 1}`).join('\n'));
    expect((await render(documentOf([lines(22)]), { fonts, limits: { maxPages: 2 } })).pageCount).toBe(2);
    const error = await errorOf(() => render(documentOf([lines(23)]), { fonts, limits: { maxPages: 2 } }));
    expect(error.details).toEqual({ limit: 'maxPages', value: 2 });
  });

  it('stops breaking a paragraph in a table cell, a box, a grid or a placed block once it is too tall', { timeout: 15_000 }, async () => {
    const cases: [Block, string, string][] = [
      [table({ columns: [{ fr: 1 }], rows: [[p('kurz')], [p(huge)]] }), 'content[0].rows[1]', 'a part of the content is taller than the page body'],
      [box([p('kurz'), p(huge)]), 'content[0]', 'a part of the content is taller than the page body'],
      [box([table({ columns: [{ fr: 1 }], rows: [[p(huge)]] })]), 'content[0]', 'a part of the content is taller than the page body'],
      [grid({ columns: [{ fr: 1 }, { fr: 1 }], cells: [[p('kurz'), p('kurz')], [p('kurz'), p(huge)]] }), 'content[0]', 'a part of the content is taller than the page body'],
      [placed({ x: 20, y: 20, width: 200, height: 100, content: [p(huge)] }), 'content[0]', 'the content of a placed block is taller than its height'],
    ];
    for (const [block, path, message] of cases) {
      const layouts = countLayouts();
      const error = await errorOf(() => render(documentOf([block]), { fonts }));
      expect(error.code).toBe('LAYOUT_IMPOSSIBLE');
      expect(error.details).toEqual({ path });
      expect(error.message).toBe(message);
      expect(layouts.count).toBeLessThan(300);
      vi.restoreAllMocks();
    }
  });

  it('stops paginating as soon as the limit is passed', () => {
    // 10,000 blocks that would make 5,000 pages.
    const content = Array.from({ length: 5_000 }, () => [line(), pageBreak()]).flat();
    const doc = validateDocument(documentOf(content));
    let full = 0;
    expect(paginate(doc, createLayoutContext(doc, book, { checkpoint: () => (full += 1) })).pages).toHaveLength(5_000);
    let limited = 0;
    const ctx = createLayoutContext(doc, book, { checkpoint: () => (limited += 1) });
    expect(() => paginate(doc, ctx, { maxPages: 10 })).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }) as Error);
    // Every block is laid out once, then pagination stops after the eleventh page instead of making 5,000.
    expect(full).toBeGreaterThanOrEqual(10_000 + 5_000);
    expect(limited).toBeLessThan(100);
  });

  it('lays out the same pages when blocks are laid out as pagination needs them', { timeout: 120_000 }, () => {
    // A small generator of mixed documents with keeps, breaks, spacers and tables across pages.
    let seed = 7;
    const random = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    const words = (n: number): string => Array.from({ length: n }, (_, i) => ['Haus', 'Garten', 'Rechnung', 'Weg'][(i + random(4)) % 4]).join(' ');
    const block = (depth: number): Block => {
      switch (random(depth > 1 ? 9 : 13)) {
        case 0:
          return heading(1 + random(2) as 1 | 2, [words(2 + random(4))]);
        case 1:
          return spacer(random(4) === 0 ? 400 : random(60));
        case 2:
          return pageBreak();
        case 3:
          return line();
        case 4:
          return checkbox({ checked: random(2) === 0, label: [words(3)] });
        case 5:
          return box([p(words(5 + random(15)))], { inset: 4 });
        case 6:
          return p(words(1 + random(40)));
        case 7:
          return p(words(3 + random(10)));
        case 8: {
          const rows = Array.from({ length: 1 + random(25) }, () => [p(words(1 + random(6))), p(words(1 + random(3)))]);
          return table({ columns: [{ fr: 1 }, { auto: true }], header: random(2) ? [[p('Name'), p('Wert')]] : [], rows, keepLastRows: random(4), rules: true });
        }
        case 9:
          return group(Array.from({ length: 1 + random(4) }, () => block(depth + 1)), { keepTogether: random(2) === 0, keepWithNext: random(2) === 0 });
        case 10:
          return section(Array.from({ length: 1 + random(4) }, () => block(depth + 1)));
        case 11: {
          const pick = random(4);
          if (pick === 0) return qr({ payload: `https://example.com/${words(2)}`, size: 60, alt: 'Code' });
          if (pick === 1) return image({ asset: 'logo', maxWidth: 120, maxHeight: 40, alt: 'Logo' });
          if (pick === 2) return image({ asset: 'stamp', maxWidth: 40, maxHeight: 20, decorative: true });
          return paragraph([`${words(3)} `, pageNumber(), ' / ', pageCount()]);
        }
        default:
          return group([p(words(4))], { keepWithNext: true });
      }
    };
    const assets: ResolvedAssets = {
      logo: { type: 'svg', drawing: readSvg(logoSvg, 'logo') },
      stamp: { type: 'png', width: 20, height: 10, data: stampPng },
    };
    const footer = { content: [paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { align: 'right' as const })], offset: 2 };
    const outcome = (content: Block[], page: Partial<PageSetup>, maxPages: number | undefined, layoutAllFirst: boolean): unknown => {
      const doc = validateDocument(documentOf(content, page));
      try {
        return paginate(doc, createLayoutContext(doc, book, { assets }), { maxPages, layoutAllFirst });
      } catch (error) {
        return { code: (error as RenderError).code, details: (error as RenderError).details };
      }
    };
    let laidOut = 0;
    const codes = new Set<string>();
    for (let n = 0; n < 30; n += 1) {
      const content: Block[] = n === 0 ? [] : Array.from({ length: 5 + random(25) }, () => block(1));
      if (random(3) === 0) {
        const pages = random(2) === 0 ? 'all' : 'first';
        content.splice(random(content.length + 1), 0, placed({ x: 150, y: 5, width: 120, height: 14, pages, content: [p(words(2))] }));
      }
      const page = random(2) === 0 ? { footer, margins: { top: 20, right: 20, bottom: 30, left: 20 } } : {};
      const maxPages = random(3) === 0 ? 1 + random(6) : undefined;
      const eager = outcome(content, page, maxPages, true);
      expect(outcome(content, page, maxPages, false)).toEqual(eager);
      if ('pages' in (eager as object)) laidOut += 1;
      else codes.add((eager as { code: string }).code);
    }
    // The page limit is reached in some of them.
    expect(codes.has('LIMIT_EXCEEDED')).toBe(true);
    // Most generated documents lay out; the rest fail the same way both ways.
    expect(laidOut).toBeGreaterThan(12);
  });
});

describe('image pixels', () => {
  const imageBlock = (asset: string): Block => image({ asset, maxWidth: 100, maxHeight: 50, alt: 'Bild' });
  /** A PNG header that claims `width` by `height` pixels, with image data that is not even compressed. */
  const claimed = (width: number, height: number): Uint8Array =>
    concat([PNG_SIGNATURE, chunk('IHDR', ihdr(width, height, 8, 6)), chunk('IDAT', Uint8Array.of(1, 2, 3)), chunk('IEND')]);

  it('accepts a 2048 by 2048 logo and ten 800 by 300 signatures with the default limits', { timeout: 60_000 }, async () => {
    const assets: Assets = { logo: { type: 'png', data: encodeLargePng(2048, 2048, 6) } };
    for (let i = 0; i < 10; i += 1) assets[`signature${i}`] = { type: 'png', data: encodeLargePng(800, 300, 6, i + 1) };
    const content = Object.keys(assets).map(imageBlock);
    const result = await render(documentOf(content, { height: 2000 }), { fonts, assets });
    expect(result.pageCount).toBe(1);
  });

  it('refuses an image with more than 2048 by 2048 pixels by default, before reading its image data', async () => {
    const error = await errorOf(() => render(documentOf([imageBlock('logo')]), { fonts, assets: { logo: { type: 'png', data: claimed(2049, 2048) } } }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'logo', reason: 'more than 4194304 pixels (maxImagePixels)' });
  });

  it('takes maxImagePixels from the caller', async () => {
    const assets: Assets = { stamp: { type: 'png', data: stampPng } };
    await expect(render(documentOf([imageBlock('stamp')]), { fonts, assets, limits: { maxImagePixels: 200 } })).resolves.toBeDefined();
    const error = await errorOf(() => render(documentOf([imageBlock('stamp')]), { fonts, assets, limits: { maxImagePixels: 199 } }));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.details).toEqual({ asset: 'stamp', reason: 'more than 199 pixels (maxImagePixels)' });
  });

  it('counts the pixels of every distinct PNG asset, used or not, against maxDocumentImagePixels', async () => {
    const other = encodePng({ width: 20, height: 10, colorType: 2, pixel: (x, y) => [x, y, 0] });
    const doc = documentOf([imageBlock('stamp')]);
    const limits = { maxDocumentImagePixels: 399 };
    // The same bytes under two names are one image.
    const same: Assets = { stamp: { type: 'png', data: stampPng }, copy: { type: 'png', data: stampPng.slice() } };
    await expect(render(doc, { fonts, assets: same, limits })).resolves.toBeDefined();
    const two: Assets = { stamp: { type: 'png', data: stampPng }, unused: { type: 'png', data: other } };
    await expect(render(doc, { fonts, assets: two, limits: { maxDocumentImagePixels: 400 } })).resolves.toBeDefined();
    const error = await errorOf(() => render(doc, { fonts, assets: two, limits }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxDocumentImagePixels', value: 399 });
  });

  it('refuses a third distinct 2048 by 2048 image by default before reading its image data', { timeout: 60_000 }, async () => {
    const first = encodeLargePng(2048, 2048, 0);
    const assets: Assets = {
      first: { type: 'png', data: first },
      // The same bytes again are the same image.
      again: { type: 'png', data: first.slice() },
      second: { type: 'png', data: encodeLargePng(2048, 2047, 0) },
      third: { type: 'png', data: claimed(2048, 2048) },
    };
    const error = await errorOf(() => render(documentOf([p('Text')]), { fonts, assets }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxDocumentImagePixels', value: 8_388_608 });
  });
});

describe('converted PNG', () => {
  /** The most memory-hungry case measured at the default limits: 2048 by 2048 16-bit RGBA, interlaced, two-valued. */
  const heavy = encodeTwoValued16BitPng(2048, 2048);
  /**
   * The costliest case to compress: two-valued pixels at the pixel limit, cheap to decode, rewritten as 12 MB
   * of two-valued RGB. zlib at level 9, in a single call, took over 8 seconds on one such image.
   */
  const twoValued = [encodeTwoValuedPalettePng(2048, 2048, 5), encodeTwoValuedPalettePng(2048, 2048, 6)];

  it('converts a 2048 by 2048 16-bit RGBA interlaced PNG holding less than 1.6 times its decoded pixels at once, and renders it holding less than 3.5 times', { timeout: 120_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'inkvero-png-'));
    try {
      const file = join(dir, 'logo.png');
      await writeFile(file, heavy);
      const script = fileURLToPath(new URL('./support/png-memory.ts', import.meta.url));
      // Two children measure what the work still references after a full collection, at each of its checkpoints
      // (see png-memory.ts): the conversion alone, through the converter's own checkpoint, and the whole render,
      // through the clock it reads at every checkpoint. That is fixed by the code, the input and the measurement's
      // own schedule of collections, not by when the collector would have run: the render's value moves from
      // 46.5 MiB, collecting only past a slack of 4 MiB, to 47.2 MiB, collecting at every checkpoint, and not at
      // all with the machine's load. Not counted: native memory outside ArrayBuffers (zlib's state, WebAssembly
      // memory), and what is held only between two checkpoints, inside one synchronous call. The peak resident
      // memory of the process, bounded here before, does follow the load: for the same build it was measured from
      // 261 to 312 MiB alone and under load, and at 330 MiB once in a full suite. The V8 flags fix what is left:
      // - --single-threaded: the collector and the compilers work on the main thread, at points set by the work
      //   done, not by how other processes share the cores;
      // - --no-use-osr: a function is not optimized in the middle of a call, so one that holds an image while it
      //   runs (the conversion, the writer's split of colour and alpha) keeps what it references until it returns.
      //   That makes the values upper estimates: optimized code drops a buffer it no longer reads, and with
      //   optimization in a running loop the render holds 30.5 MiB instead of 46.5, the writer's decoded pixels
      //   being let go early. But when a long loop gets optimized depends on timing and on the V8 version: with
      //   the default flags the same render, under load, was measured holding from 26 to 61 MiB.
      const flags = ['--no-warnings', '--expose-gc', '--single-threaded', '--no-use-osr'];
      if (!process.features.typescript) flags.push('--experimental-strip-types');
      const measure = (mode: 'convert' | 'render'): Promise<string> =>
        new Promise((resolve, reject) => {
          execFile(process.execPath, [...flags, script, mode, file], { encoding: 'utf8' }, (error, stdout, stderr) => {
            if (error) reject(new Error(`${error.message}\n${stderr}`));
            else resolve(stdout);
          });
        });
      interface Measured {
        held: number;
        readings: number;
      }
      const [conversion, rendering] = (await Promise.all([measure('convert'), measure('render')])).map((output) => JSON.parse(output)) as [
        Measured,
        Measured & { embedding: Measured | null },
      ];
      const decoded = 2048 * 2048 * 4;
      const embedding = rendering.embedding ?? { held: 0, readings: 0 };
      const mib = (bytes: number): string => (bytes / 2 ** 20).toFixed(1);
      console.info(
        `a 2048 by 2048 16-bit PNG: converting holds at most ${mib(conversion.held)} MiB at once (${(conversion.held / decoded).toFixed(2)} times its decoded pixels, ` +
          `${conversion.readings} checkpoints), rendering ${mib(rendering.held)} MiB (${(rendering.held / decoded).toFixed(2)} times, ${rendering.readings} checkpoints, ` +
          `${embedding.readings} of them while the writer embeds it)`,
      );
      // Memory is measured only at the checkpoints the children reach. Today the converter calls its checkpoint
      // 5,962 times (every row converted and every piece decompressed or compressed), the render reads its clock
      // 6,235 times (the same, and about 20 more outside the work on the image), and 257 of those come after the
      // writer has opened the image: one per 64 KB piece of pixels it compresses. Each floor is far below today's
      // count, so that working in larger pieces still passes (pieces four times larger leave 65 in the embedding,
      // a clock read at every eighth checkpoint 32), and far above none, so that a measurement that no longer
      // reaches the checkpoints, all of them or only the writer's, fails here instead of passing the bounds below
      // unmeasured.
      expect(conversion.readings).toBeGreaterThan(500);
      expect(rendering.readings).toBeGreaterThan(500);
      expect(embedding.readings).toBeGreaterThan(16);
      // The decoded image, 8-bit RGBA, is 16 MiB. The conversion holds the rewritten rows (one decoded image),
      // two scanlines, and at its end the compressed rows: 18.8 MiB on Node 24 and 26, 19.8 MiB on Node 22, 1.17
      // to 1.24 times the decoded pixels. One more copy of the decoded image while it converts makes it 32.1 to
      // 32.6 MiB, 2.01 to 2.04 times; every scanline kept instead of two, or a 16-bit image in between, 48.2 to
      // 49.1 MiB. The bound lies between, about 6 MiB from good and from one more copy.
      expect(conversion.held).toBeLessThan(1.6 * decoded);
      // The render holds the most while the writer embeds the image: the decoded pixels, their colour and their
      // alpha (as much again), the compressed colour, the rewritten file, the writer's copy of its image data and
      // the render's copy of the input: 46.4 to 46.5 MiB on Node 24 and 26, 47.3 MiB on Node 22, 2.90 to 2.95 times
      // the decoded pixels, the same in every run, alone and under load. One more copy of the decoded image kept
      // through the render, or made by the writer, makes it 62.4 to 63.3 MiB, 3.90 to 3.95 times. The bound lies
      // between, 8.7 MiB above good on Node 22 and 6.4 MiB below one more copy on Node 24. Neither bound is a
      // documented figure.
      expect(rendering.held).toBeLessThan(3.5 * decoded);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('stops converting at a checkpoint', { timeout: 60_000 }, async () => {
    let calls = 0;
    const stop = new RenderError('TIMEOUT', 'too slow');
    const stopping = (): void => {
      calls += 1;
      if (calls === 500) throw stop;
    };
    // Far fewer checkpoints than rows: the stop comes in the middle of the conversion.
    await expect(readPng(heavy, 'logo', stopping)).rejects.toBe(stop);
  });

  it('reaches a checkpoint within a bounded time while it converts and compresses', { timeout: 60_000 }, async () => {
    let last = performance.now();
    let longest = 0;
    await readPng(twoValued[0]!, 'logo', () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    });
    console.info(`converting a 2048 by 2048 PNG: at most ${longest.toFixed(0)} ms between two checkpoints`);
    // One zlib call at level 9 over the whole rewritten file went over 8 seconds without a checkpoint; in slices,
    // the longest stretch measured is under 50 ms. A latency, so a fixed bound: far above a machine ten times
    // slower and under load, and still well below one call over the whole file.
    expect(longest).toBeLessThan(3_000);
  });

  it('stops a render at its time limit while it converts, at the first check past the limit', { timeout: 60_000 }, async () => {
    const doc = documentOf([image({ asset: 'a', maxWidth: 100, maxHeight: 100, alt: 'A' }), image({ asset: 'b', maxWidth: 100, maxHeight: 100, alt: 'B' })]);
    const assets: Assets = { a: { type: 'png', data: twoValued[0]! }, b: { type: 'png', data: twoValued[1]! } };
    // A clock for the time limit that moves one millisecond each time it is read: read once when the render starts
    // and once at every checkpoint, so that a limit is a number of checks and how fast the machine is plays no part.
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 1));
    try {
      await render(doc, { fonts, assets, timeoutMs: 1e9 });
      const checks = now - 1;
      // The conversion checks once per slice of rows, the compression once per piece.
      expect(checks).toBeGreaterThan(64);
      now = 0;
      const timeoutMs = Math.ceil(checks / 3);
      const error = await errorOf(() => render(doc, { fonts, assets, timeoutMs }));
      expect(error.code).toBe('TIMEOUT');
      // The check that finds the limit passed is the last.
      expect(now).toBe(timeoutMs + 2);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('deep and cyclic trees', () => {
  const nested = (depth: number): Block => {
    let block: Block = p('Innen');
    for (let level = 1; level < depth; level += 1) block = group([block]);
    return block;
  };

  it('allows 64 levels of blocks and refuses a 65th, naming it', () => {
    expect(() => validateDocument(documentOf([nested(64)]))).not.toThrow();
    try {
      validateDocument(documentOf([nested(65)]));
      throw new Error('expected a RenderError');
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
      expect((error as RenderError).details).toEqual({ path: `content[0]${'.content[0]'.repeat(64)}` });
    }
  });

  it('refuses a block that contains itself', () => {
    const loop = group([p('Text')]) as { content: unknown[] };
    loop.content.push(loop);
    expect(() => validateDocument(documentOf([loop]))).toThrow(expect.objectContaining({ code: 'DOCUMENT_INVALID', details: { path: 'content[0].content[1]' } }) as Error);
  });

  it('refuses a 100,000-level tree in validateDocument without overflowing the stack', () => {
    expect(() => validateDocument(documentOf([nested(100_000)]))).toThrow(expect.objectContaining({ code: 'DOCUMENT_INVALID' }) as Error);
  });

  it('turns a throwing getter into DOCUMENT_INVALID in validateDocument', () => {
    const block = p('Text');
    Object.defineProperty(block, 'content', { enumerable: true, get: () => { throw new Error('read failed'); } });
    expect(() => validateDocument(documentOf([block]))).toThrow(
      expect.objectContaining({ code: 'DOCUMENT_INVALID', details: { path: 'content[0].content' } }) as Error,
    );
  });

  it('only ever rejects with a RenderError, quickly, for hostile trees', async () => {
    const cyclic = documentOf([p('Text')]);
    (cyclic.content as unknown[]).push(cyclic);

    const getter = p('Text');
    Object.defineProperty(getter, 'content', { enumerable: true, get: () => { throw new Error('read failed'); } });

    const keys = new Proxy({}, { ownKeys: () => { throw new Error('no keys'); } });
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();

    const cases: [string, unknown, string | undefined][] = [
      ['a cyclic tree', cyclic, 'content[1]'],
      ['a 100,000-level tree', documentOf([nested(100_000)]), undefined],
      ['a throwing getter', documentOf([getter]), 'content[0].content'],
      ['a proxy that refuses its keys', documentOf([keys]), 'content[0]'],
      ['a revoked proxy', documentOf([revocable.proxy]), 'content[0]'],
    ];
    // The test's own time limit catches a hang.
    for (const [, input, path] of cases) {
      const error = await errorOf(() => render(input as DocumentNode, { fonts }));
      expect(error.code).toBe('DOCUMENT_INVALID');
      if (path !== undefined) expect(error.details.path).toBe(path);
    }
  });
});

describe('time limit and abort', () => {
  it('rejects with ABORTED before any work when the signal is already aborted', async () => {
    // Neither the document, nor the fonts, nor the limits are looked at.
    const options = { fonts: 'none', limits: { unknown: 1 }, signal: AbortSignal.abort() } as never;
    const error = await errorOf(() => render('not a document' as never, options));
    expect(error.code).toBe('ABORTED');
  });

  it('stops a 150-page document with TIMEOUT', async () => {
    const error = await errorOf(() => render(documentOf(pages(150)), { fonts, timeoutMs: 1 }));
    expect(error.code).toBe('TIMEOUT');
    expect(error.details).toEqual({ timeoutMs: 1 });
  });

  it('stops inside one very large table', { timeout: 60_000 }, async () => {
    const rows = Array.from({ length: 30_000 }, (_, i) => [p(`Zeile ${i}`), p('Wert')]);
    const document = documentOf([table({ columns: [{ fr: 1 }, { auto: true }], rows })]);
    const started = performance.now();
    const error = await errorOf(() => render(document, { fonts, timeoutMs: 50, limits: { maxPages: 1_000_000 } }));
    expect(error.code).toBe('TIMEOUT');
    // Generous, so a loaded machine does not fail it: the counters below show how densely it checks.
    expect(performance.now() - started).toBeLessThan(50 + 5_000);
  });

  it('stops inside one very long paragraph', { timeout: 60_000 }, async () => {
    const document = documentOf([p('Wort '.repeat(300_000))]);
    const started = performance.now();
    const error = await errorOf(() => render(document, { fonts, timeoutMs: 50, limits: { maxPages: 1_000_000 } }));
    expect(error.code).toBe('TIMEOUT');
    // Generous, so a loaded machine does not fail it: the counters below show how densely it checks.
    expect(performance.now() - started).toBeLessThan(50 + 5_000);
  });

  it('observes an abort fired from a timer while it renders', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20);
    try {
      const error = await errorOf(() => render(documentOf(pages(900)), { fonts, signal: controller.signal, limits: { maxPages: 1_000 } }));
      expect(error.code).toBe('ABORTED');
    } finally {
      clearTimeout(timer);
    }
  });

  it('checks inside every line of a paragraph and every row of a table', () => {
    const count = (content: Block[]): number => {
      const doc = validateDocument(documentOf(content));
      let calls = 0;
      paginate(doc, createLayoutContext(doc, book, { checkpoint: () => (calls += 1) }), { maxPages: Infinity });
      return calls;
    };
    // At least one check per break opportunity of one paragraph: 600 words.
    expect(count([p('Wort '.repeat(600))])).toBeGreaterThan(600);
    // A table whose rows hold nothing visible.
    const empty = table({ columns: [{ fr: 1 }], rows: Array.from({ length: 1_000 }, () => [paragraph([])]), inset: 0 });
    expect(count([empty])).toBeGreaterThan(1_000);
  });

  it('checks for every item the writer draws and every structure element it makes', async () => {
    const doc = validateDocument(documentOf(pages(5)));
    const laidOut = paginate(doc, createLayoutContext(doc, book));
    const items = laidOut.pages.reduce((n, page) => n + page.items.length, 0);
    let calls = 0;
    const writer = new PdfkitWriter({ guard: { checkpoint: () => (calls += 1), pause: () => undefined } });
    await writer.write(laidOut, { title: 'T', author: 'A', lang: 'de', creationDate: '2026-12-01', producer: 'test' });
    expect(calls).toBeGreaterThanOrEqual(items + laidOut.tags.length);
  });

  it('checks while it reads SVG and PNG assets and fonts', async () => {
    let svgCalls = 0;
    readSvg(logoSvg, 'logo', () => (svgCalls += 1));
    expect(svgCalls).toBeGreaterThan(10);
    let pngCalls = 0;
    await readPng(stampPng, 'stamp', () => (pngCalls += 1));
    // Signature aside, one per chunk (IHDR, IDAT, IEND) and one per piece of decompressed data.
    expect(pngCalls).toBeGreaterThanOrEqual(4);
    let fontCalls = 0;
    new FontBook(fonts, { checkpoint: () => (fontCalls += 1) });
    // One for each font, and the looks at the clock while the tables read when a font is registered are read.
    expect(fontCalls).toBe(6);
  });

  it('checks for every row of QR modules', () => {
    let calls = 0;
    const { modules } = qrRects('https://example.com/'.repeat(20), 'H', 0, () => (calls += 1));
    expect(calls).toBeGreaterThanOrEqual(modules);
  });

  it('lets a TIMEOUT thrown while reading a PNG through', async () => {
    const timeout = (): never => {
      throw new RenderError('TIMEOUT', 'too slow', { timeoutMs: 1 });
    };
    const error = await errorOf(() => readPng(stampPng, 'stamp', timeout));
    expect(error.code).toBe('TIMEOUT');
  });
});

describe('parallel renders', () => {
  it('gives each of six renders started together the bytes of a render run alone', { timeout: 60_000 }, async () => {
    const { document, assets } = letter();
    const alone = await render(document, { fonts, assets });
    expect(alone.pageCount).toBeGreaterThanOrEqual(2);
    const yields = vi.spyOn(globalThis, 'setImmediate');
    const results = await Promise.all(Array.from({ length: 6 }, () => render(letter().document, { fonts, assets })));
    // The renders gave way to each other.
    expect(yields.mock.calls.length).toBeGreaterThan(6);
    for (const result of results) expect(result.sha256).toBe(alone.sha256);
  });

  it('renders correctly after failed renders on the same fonts and assets', { timeout: 60_000 }, async () => {
    const { document, assets } = letter();
    const reference = await render(document, { fonts, assets });
    // Fails in the writer, after layout.
    const withGradient: Assets = { ...assets, logo: { type: 'svg', data: gradientSvg } };
    expect((await errorOf(() => render(document, { fonts, assets: withGradient, limits: { maxGradients: 0 } }))).code).toBe('LIMIT_EXCEEDED');
    expect((await errorOf(() => render(document, { fonts, assets, timeoutMs: 1 }))).code).toBe('TIMEOUT');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 5);
    const big = documentOf(pages(900));
    expect((await errorOf(() => render(big, { fonts, signal: controller.signal, limits: { maxPages: 1_000 } }))).code).toBe('ABORTED');
    expect((await render(document, { fonts, assets })).sha256).toBe(reference.sha256);
  });

  it('leaves no handle, timer or listener behind after a failure', { timeout: 60_000 }, async () => {
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));
    await settle();
    const before = process.getActiveResourcesInfo();
    const controller = new AbortController();
    const added = vi.spyOn(controller.signal, 'addEventListener');
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const big = documentOf(pages(900));
    const options = { fonts, signal: controller.signal, limits: { maxPages: 1_000 } };
    expect((await errorOf(() => render(big, { ...options, timeoutMs: 30 }))).code).toBe('TIMEOUT');
    const timer = setTimeout(() => controller.abort(), 20);
    expect((await errorOf(() => render(big, options))).code).toBe('ABORTED');
    clearTimeout(timer);
    await settle();
    // Nothing new: every kind of resource is there at most as often as before (a timer of the test runner
    // may have finished in between).
    const after = process.getActiveResourcesInfo();
    for (const kind of new Set(after)) {
      expect(after.filter((k) => k === kind).length).toBeLessThanOrEqual(before.filter((k) => k === kind).length);
    }
    expect(added).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
  });

  it('closes the writer when it is stopped half way', async () => {
    const doc = validateDocument(documentOf(pages(20)));
    const laidOut = paginate(doc, createLayoutContext(doc, book));
    let calls = 0;
    const guard = {
      checkpoint: () => {
        calls += 1;
        if (calls > 50) throw new RenderError('TIMEOUT', 'too slow', { timeoutMs: 1 });
      },
      pause: () => undefined,
    };
    const writer = new PdfkitWriter({ guard });
    const error = await errorOf(() => writer.write(laidOut, { title: 'T', author: 'A', lang: 'de', creationDate: '2026-12-01', producer: 'test' }));
    expect(error.code).toBe('TIMEOUT');
  });
});
