// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';
import { FontBook } from './fonts.ts';
import type { FontInput } from './fonts.ts';
import { createGuard, drive } from './guard.ts';
import type { Guard } from './guard.ts';
import { sha256 } from './hash.ts';
import { readInput } from './input.ts';
import { createLayoutContext } from './layout/blocks.ts';
import type { ResolvedAssets } from './layout/items.ts';
import { paginateSteps } from './layout/paginate.ts';
import { readPng } from './png.ts';
import { readSvg } from './svg.ts';
import { validateDocument } from './validate.ts';
import { renderer } from './version.ts';
import { PdfkitWriter } from './writer-pdfkit.ts';

/**
 * Bounds on the work and memory of one render. Each is a whole number of at least 0; past one, `render`
 * rejects with `RenderError('LIMIT_EXCEEDED', ..., { limit, value })`, `limit` naming the field and
 * `value` the limit in force.
 */
export interface Limits {
  /** Pages the document may have. Default 200. Pagination stops as soon as content reaches the next page. */
  maxPages: number;
  /**
   * Size of the input: the bytes of every font and asset plus the document tree, counted as 8 bytes for
   * every value (object, array, string, number, boolean, null, and each hole in an array) plus the UTF-8
   * length of every string and object key. Default 8,000,000. Checked first, before the document is
   * validated, fonts are read or assets are checked.
   */
  maxInputBytes: number;
  /**
   * Gradient stops the PDF may hold, counted for every gradient the writer makes; a gradient drawn again on
   * the same page with the same transform counts once. Default 20,000. Gradients are written once per
   * page, so a logo with gradients repeated on every page (a header or footer, or a placed block with
   * `pages: 'all'`) counts once per page.
   */
  maxGradientStops: number;
  /**
   * Gradients the PDF may hold, counted like `maxGradientStops`: every SVG shape painted with a gradient
   * is one, unless the same one is drawn again on the same page with the same transform. Default 3,000,
   * which keeps the memory of the largest accepted case under about 300 MB. A logo with gradients
   * repeated on every page counts once per page.
   */
  maxGradients: number;
}

export interface RenderOptions {
  fonts: FontInput[];
  assets?: Record<string, { type: 'png' | 'svg'; data: Uint8Array }>;
  signal?: AbortSignal;
  timeoutMs?: number;
  limits?: Partial<Limits>;
}

export interface RenderResult {
  pdf: Uint8Array;
  /** SHA-256 of `pdf`, lower-case hex. */
  sha256: string;
  pageCount: number;
  /** Names the renderer, version and conformance level; also written as the PDF producer. */
  renderer: string;
  /** `meta.templateVersion` of the document, when it has one. */
  templateVersion?: string;
}

const DEFAULT_LIMITS: Limits = {
  maxPages: 200,
  maxInputBytes: 8_000_000,
  maxGradientStops: 20_000,
  maxGradients: 3_000,
};

const invalidOption = (path: string, message: string): RenderError =>
  new RenderError('DOCUMENT_INVALID', `${path}: ${message}`, { path });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `options.limits` with the defaults filled in: each limit a whole number of at least 0, no unknown key. */
function readLimits(value: unknown): Limits {
  if (value === undefined) return { ...DEFAULT_LIMITS };
  if (!isRecord(value)) throw invalidOption('limits', 'must be an object');
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) throw invalidOption(`limits.${key}`, 'unknown limit');
  }
  const limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof Limits)[]) {
    const limit = Object.hasOwn(value, key) ? value[key] : undefined;
    if (limit === undefined) continue;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
      throw invalidOption(`limits.${key}`, 'must be a whole number of at least 0');
    }
    limits[key] = limit;
  }
  return limits;
}

/** An `AbortSignal`, recognised by its shape so that one from another realm or library is accepted too. */
function readSignal(value: unknown): AbortSignal | undefined {
  if (value === undefined) return undefined;
  const signal = value as { aborted?: unknown; addEventListener?: unknown } | null;
  if (typeof signal !== 'object' || signal === null || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function') {
    throw invalidOption('signal', 'must be an AbortSignal');
  }
  return value as AbortSignal;
}

function readTimeout(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalidOption('timeoutMs', 'must be a finite number greater than 0');
  }
  return value;
}

/** The shape of each font entry; its bytes are read later. */
function checkFonts(fonts: unknown): FontInput[] {
  if (!Array.isArray(fonts)) throw invalidOption('fonts', 'must be a list of fonts');
  for (let i = 0; i < fonts.length; i += 1) {
    const font: unknown = fonts[i];
    const path = `fonts[${i}]`;
    if (!isRecord(font)) throw invalidOption(path, 'must be { family, weight, style, data }');
    if (typeof font.family !== 'string') throw invalidOption(`${path}.family`, 'must be a string');
    if (font.weight !== 400 && font.weight !== 600 && font.weight !== 700) throw invalidOption(`${path}.weight`, 'must be 400, 600 or 700');
    if (font.style !== 'normal' && font.style !== 'italic') throw invalidOption(`${path}.style`, 'must be "normal" or "italic"');
    if (!(font.data instanceof Uint8Array)) throw invalidOption(`${path}.data`, 'must be a Uint8Array');
  }
  return fonts as FontInput[];
}

const ASSET_SHAPE = 'must be { type: "png" | "svg", data: Uint8Array }';

/**
 * Checks and decodes every provided asset, used or not. Throws `RenderError('ASSET_INVALID', ...,
 * { asset, reason })` naming the first asset that fails. `guard` is checked while each asset is read and
 * may pause between assets.
 */
export async function resolveAssets(assets: RenderOptions['assets'], guard?: Guard): Promise<ResolvedAssets> {
  const resolved: ResolvedAssets = Object.create(null) as ResolvedAssets;
  if (assets === undefined) return resolved;
  if (typeof assets !== 'object' || assets === null || Array.isArray(assets)) {
    throw new RenderError('ASSET_INVALID', 'options.assets must be an object of named assets', { reason: 'not an object' });
  }
  const checkpoint = (): void => guard?.checkpoint();
  for (const [name, asset] of Object.entries(assets)) {
    const valid =
      typeof asset === 'object' && asset !== null && (asset.type === 'png' || asset.type === 'svg') && asset.data instanceof Uint8Array;
    if (!valid) throw new RenderError('ASSET_INVALID', `asset "${name}": ${ASSET_SHAPE}`, { asset: name, reason: ASSET_SHAPE });
    if (asset.type === 'png') resolved[name] = { type: 'png', ...(await readPng(asset.data, name, checkpoint)), data: asset.data };
    else resolved[name] = { type: 'svg', drawing: readSvg(asset.data, name, checkpoint) };
    const pause = guard?.pause();
    if (pause) await pause;
  }
  return resolved;
}

/**
 * Lays out a document description and writes it as tagged PDF/A-2a. The same input gives the same bytes,
 * whether the render runs alone or next to others.
 *
 * `timeoutMs` and `signal` are checked at checkpoints all through the work: past the time limit the
 * render rejects with `TIMEOUT`, after an abort with `ABORTED`. The render gives way to the event loop
 * every 50 checkpoints, between top-level blocks, pages and assets, so several renders interleave and an
 * abort from a timer is seen; one very large block is laid out without giving way, but still stops on
 * the time limit. A failed render leaves nothing running and no listener on the signal.
 */
export async function render(document: unknown, options: RenderOptions): Promise<RenderResult> {
  const started = performance.now();
  if (!isRecord(options)) throw invalidOption('options', 'must be an object');
  const signal = readSignal(options.signal);
  if (signal?.aborted) throw new RenderError('ABORTED', 'the render was aborted');
  const timeoutMs = readTimeout(options.timeoutMs);
  const limits = readLimits(options.limits);
  const fonts = checkFonts(options.fonts);
  const guard = createGuard({ signal, timeoutMs, started });

  // The size check bounds everything after it, so it runs before the tree is validated or anything is read.
  const input = readInput(document, fonts, options.assets, limits.maxInputBytes, guard.checkpoint);
  const doc = validateDocument(input.document, { checkpoint: guard.checkpoint });
  const book = new FontBook(fonts, { checkpoint: guard.checkpoint });
  const assets = await resolveAssets(options.assets, guard);
  // Glyphs are checked as text is laid out, on exactly the text that is drawn.
  const ctx = createLayoutContext(doc, book, { assets, checkpoint: guard.checkpoint });
  const laidOut = await drive(paginateSteps(doc, ctx, { maxPages: limits.maxPages }), guard);
  const writer = new PdfkitWriter({ maxGradientStops: limits.maxGradientStops, maxGradients: limits.maxGradients, guard });
  const pdf = await writer.write(laidOut, {
    title: doc.meta.title,
    author: doc.meta.author,
    lang: doc.meta.lang,
    creationDate: doc.meta.creationDate,
    producer: renderer,
  });
  return {
    pdf,
    sha256: sha256(pdf),
    pageCount: laidOut.pages.length,
    renderer,
    ...(doc.meta.templateVersion !== undefined ? { templateVersion: doc.meta.templateVersion } : {}),
  };
}
