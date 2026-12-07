// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// checkAsset: the reader of a render on one file, without a document. It must agree with render.

import { describe, expect, it } from 'vitest';
import { RenderError, checkAsset, image, render } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { basicFixture } from './support/fixtures.ts';
import { encodeLargePng, encodePng } from './support/png.ts';

const { fonts } = basicFixture();
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const NS = 'xmlns="http://www.w3.org/2000/svg"';

const errorOf = async (run: () => Promise<unknown>): Promise<RenderError> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const rgba = (width: number, height: number, bitDepth: 8 | 16 = 8): Uint8Array =>
  encodePng({ width, height, colorType: 6, bitDepth, pixel: (x, y) => [x % 256, y % 256, 7, 200].map((v) => (bitDepth === 16 ? v * 257 : v)) });

/** A document that places the asset as the corpus checks do: one image in a 300 pt square. */
const documentOf = (): DocumentNode => ({
  meta: { title: 'Check', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 300, height: 300, margins: { top: 0, right: 0, bottom: 0, left: 0 } },
  style: { font: 'Inter', size: 10 },
  content: [image({ asset: 'logo', maxWidth: 300, maxHeight: 300, alt: 'Logo' })],
});

/** What render makes of the file as the kind its signature gives: accepted, or the error's code, reason and feature. */
const renderOutcome = async (data: Uint8Array, kind: 'png' | 'svg', maxImagePixels?: number): Promise<unknown> => {
  try {
    await render(documentOf(), { fonts, assets: { logo: { type: kind, data } }, ...(maxImagePixels !== undefined ? { limits: { maxImagePixels } } : {}) });
    return 'accepted';
  } catch (error) {
    const { code, details } = error as RenderError;
    return { code, reason: details.reason, feature: details.feature };
  }
};

const checkOutcome = async (data: Uint8Array, maxImagePixels?: number): Promise<unknown> => {
  try {
    await checkAsset(data, maxImagePixels !== undefined ? { maxImagePixels } : undefined);
    return 'accepted';
  } catch (error) {
    const { code, details } = error as RenderError;
    expect(details.asset).toBe('asset');
    return { code, reason: details.reason, feature: details.feature };
  }
};

describe('checkAsset', () => {
  it('resolves with the kind and size of a PNG, in pixels', async () => {
    await expect(checkAsset(rgba(40, 30))).resolves.toEqual({ kind: 'png', width: 40, height: 30 });
  });

  it('resolves with the kind and size of an SVG, in its own units', async () => {
    await expect(checkAsset(bytes(`<svg ${NS} viewBox="5 5 120 40"><rect width="10" height="10"/></svg>`))).resolves.toEqual({
      kind: 'svg',
      width: 120,
      height: 40,
    });
    await expect(checkAsset(bytes(`<svg ${NS} width="64px" height="32"/>`))).resolves.toEqual({ kind: 'svg', width: 64, height: 32 });
  });

  it('rejects with ASSET_INVALID naming the asset "asset", with the reason and, where it applies, the feature', async () => {
    const error = await errorOf(() => checkAsset(bytes(`<svg ${NS} viewBox="0 0 1 1"><text>Name</text></svg>`)));
    expect(error.code).toBe('ASSET_INVALID');
    expect(error.message).toBe('asset "asset": element <text> is not supported');
    expect(error.details).toEqual({ asset: 'asset', reason: 'element <text> is not supported', feature: 'text' });
    const plain = await errorOf(() => checkAsset(bytes('<html/>')));
    expect(plain.details).toEqual({ asset: 'asset', reason: 'the root element must be <svg>' });
  });

  it('reads a file without the PNG signature as SVG', async () => {
    const png = rgba(2, 2);
    expect((await errorOf(() => checkAsset(png.subarray(1)))).details.reason).toBe('not valid UTF-8');
    expect((await errorOf(() => checkAsset(png.subarray(0, 8)))).details.reason).toBe('missing IHDR');
  });

  it('applies maxImagePixels as render does', async () => {
    const error = await errorOf(() => checkAsset(rgba(40, 30), { maxImagePixels: 1_000 }));
    expect(error.details).toEqual({ asset: 'asset', reason: 'more than 1000 pixels (maxImagePixels)' });
    await expect(checkAsset(rgba(40, 30), { maxImagePixels: 1_200 })).resolves.toMatchObject({ kind: 'png' });
  });

  it('stops on the time limit and on an abort', async () => {
    const svg = bytes(`<svg ${NS} viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(5_000)}</svg>`);
    expect((await errorOf(() => checkAsset(svg, { timeoutMs: 1e-9 }))).code).toBe('TIMEOUT');
    const controller = new AbortController();
    controller.abort();
    expect((await errorOf(() => checkAsset(svg, { signal: controller.signal }))).code).toBe('ABORTED');
  });

  it('says a stopped check was a check', async () => {
    const svg = bytes(`<svg ${NS} viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(5_000)}</svg>`);
    const controller = new AbortController();
    controller.abort();
    expect((await errorOf(() => checkAsset(svg, { signal: controller.signal }))).message).toBe('the check was aborted');
    const timeout = await errorOf(() => checkAsset(svg, { timeoutMs: 1e-9 }));
    expect(timeout.message).toBe('the check took longer than 1e-9 ms');
    expect(timeout.details).toEqual({ timeoutMs: 1e-9 });
  });

  it('refuses a PNG over maxDocumentImagePixels with LIMIT_EXCEEDED when maxImagePixels is raised, as render does', async () => {
    const big = encodeLargePng(4096, 2049, 0);
    const error = await errorOf(() => checkAsset(big, { maxImagePixels: 16_777_216 }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxDocumentImagePixels', value: 8_388_608 });
    expect(await renderOutcome(big, 'png', 16_777_216)).toEqual({ code: 'LIMIT_EXCEEDED', reason: undefined, feature: undefined });
  });

    it('refuses malformed options and data as DOCUMENT_INVALID with a path, as render does', async () => {
    const svg = bytes(`<svg ${NS} viewBox="0 0 1 1"/>`);
    const cases: [unknown, unknown, string][] = [
      [svg, null, 'options'],
      [svg, [], 'options'],
      [svg, { maxPages: 1 }, 'options.maxPages'],
      [svg, { limits: {} }, 'options.limits'],
      [svg, { maxImagePixels: -1 }, 'options.maxImagePixels'],
      [svg, { maxImagePixels: 1.5 }, 'options.maxImagePixels'],
      [svg, { maxImagePixels: '5' }, 'options.maxImagePixels'],
      [svg, { timeoutMs: 0 }, 'options.timeoutMs'],
      [svg, { signal: {} }, 'options.signal'],
      ['<svg/>', undefined, 'data'],
      [[1, 2], undefined, 'data'],
      [new Uint16Array(4), undefined, 'data'],
    ];
    for (const [data, options, path] of cases) {
      const error = await errorOf(() => checkAsset(data as Uint8Array, options as never));
      expect(error.code, path).toBe('DOCUMENT_INVALID');
      expect(error.details, path).toEqual({ path });
    }
    // Absent values are the defaults, as in render.
    await expect(checkAsset(svg, { maxImagePixels: undefined, timeoutMs: undefined, signal: undefined })).resolves.toMatchObject({ kind: 'svg' });
  });

  it('refuses more bytes than render takes in all with LIMIT_EXCEEDED, as render does', async () => {
    const error = await errorOf(() => checkAsset(new Uint8Array(8_000_001)));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxInputBytes', value: 8_000_000 });
  });

  it('agrees with render on every file: accepted by both, or refused by both with the same reason and feature', { timeout: 60_000 }, async () => {
    const svg = (body: string, box = '0 0 100 50'): Uint8Array => bytes(`<svg ${NS} viewBox="${box}">${body}</svg>`);
    const files: [Uint8Array, 'png' | 'svg', number?][] = [
      [rgba(10, 10), 'png'],
      [rgba(10, 10), 'png', 99],
      [rgba(10, 10, 16), 'png'],
      [encodePng({ width: 4, height: 4, colorType: 2, interlace: true, pixel: () => [1, 2, 3] }), 'png'],
      [encodePng({ width: 4, height: 4, colorType: 0, trns: [0, 5], pixel: () => [5] }), 'png'],
      [rgba(10, 10).subarray(0, 40), 'png'],
      [svg('<rect width="10" height="10"/>'), 'svg'],
      [svg('<mask id="m"><rect width="9" height="9" fill="white"/></mask><rect mask="url(#m)" width="10" height="10"/>'), 'svg'],
      [svg('<filter id="f"/>'), 'svg'],
      [svg('<rect filter="url(#f)" width="1" height="1"/>'), 'svg'],
      [svg('<rect style="mix-blend-mode:screen" width="1" height="1"/>'), 'svg'],
      [svg('<tspan/>'), 'svg'],
      [svg('<use href="#a"/><g id="a"><use href="#a"/></g>'), 'svg'],
      [svg('<rect width="1" height="1"/>', '0 0 0 0'), 'svg'],
      [bytes('not an image'), 'svg'],
    ];
    for (const [data, kind, pixels] of files) {
      expect(await checkOutcome(data, pixels), new TextDecoder().decode(data.subarray(0, 80))).toEqual(await renderOutcome(data, kind, pixels));
    }
  });
});
