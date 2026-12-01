// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';
import { FontBook } from './fonts.ts';
import type { FontInput } from './fonts.ts';
import { sha256 } from './hash.ts';
import { createLayoutContext } from './layout/blocks.ts';
import type { ResolvedAssets } from './layout/items.ts';
import { paginate } from './layout/paginate.ts';
import { readPng } from './png.ts';
import { readSvg } from './svg.ts';
import { validateDocument } from './validate.ts';
import { renderer } from './version.ts';
import { PdfkitWriter } from './writer-pdfkit.ts';

export interface Limits {
  maxPages: number;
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
   * is one, unless the same one is drawn again on the same page with the same transform. Default 4,000. A
   * logo with gradients repeated on every page counts once per page.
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

const DEFAULT_MAX_GRADIENT_STOPS = 20_000;
const DEFAULT_MAX_GRADIENTS = 4_000;

/** A gradient limit from `options.limits`: a whole number of at least 0, or the default when undefined. */
function gradientLimit(limits: RenderOptions['limits'], key: 'maxGradientStops' | 'maxGradients', fallback: number): number {
  const value: unknown = limits?.[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RenderError('DOCUMENT_INVALID', `limits.${key}: must be a whole number of at least 0`, { path: `limits.${key}` });
  }
  return value;
}

const ASSET_SHAPE = 'must be { type: "png" | "svg", data: Uint8Array }';

/**
 * Checks and decodes every provided asset, used or not. Throws `RenderError('ASSET_INVALID', ...,
 * { asset, reason })` naming the first asset that fails.
 */
export async function resolveAssets(assets: RenderOptions['assets']): Promise<ResolvedAssets> {
  const resolved: ResolvedAssets = Object.create(null) as ResolvedAssets;
  if (assets === undefined) return resolved;
  if (typeof assets !== 'object' || assets === null || Array.isArray(assets)) {
    throw new RenderError('ASSET_INVALID', 'options.assets must be an object of named assets', { reason: 'not an object' });
  }
  for (const [name, asset] of Object.entries(assets)) {
    const valid =
      typeof asset === 'object' && asset !== null && (asset.type === 'png' || asset.type === 'svg') && asset.data instanceof Uint8Array;
    if (!valid) throw new RenderError('ASSET_INVALID', `asset "${name}": ${ASSET_SHAPE}`, { asset: name, reason: ASSET_SHAPE });
    if (asset.type === 'png') resolved[name] = { type: 'png', ...(await readPng(asset.data, name)), data: asset.data };
    else resolved[name] = { type: 'svg', drawing: readSvg(asset.data, name) };
  }
  return resolved;
}

/** Lays out a document description and writes it as tagged PDF/A-2a. The same input gives the same bytes. */
export async function render(document: unknown, options: RenderOptions): Promise<RenderResult> {
  const doc = validateDocument(document);
  const gradientLimits = {
    maxGradientStops: gradientLimit(options.limits, 'maxGradientStops', DEFAULT_MAX_GRADIENT_STOPS),
    maxGradients: gradientLimit(options.limits, 'maxGradients', DEFAULT_MAX_GRADIENTS),
  };
  const book = new FontBook(options.fonts);
  const assets = await resolveAssets(options.assets);
  // Glyphs are checked as text is laid out, on exactly the text that is drawn.
  const ctx = createLayoutContext(doc, book, { assets, checkpoint: () => {} });
  const laidOut = paginate(doc, ctx);
  const writer = new PdfkitWriter(gradientLimits);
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
