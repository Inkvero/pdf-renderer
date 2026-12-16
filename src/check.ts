// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Checks one asset file the way a render checks the assets it is given, without a document: for an upload
// form that wants to know at once whether a logo can be printed.

import { createGuard } from './guard.ts';
import { DEFAULT_LIMITS, readCheckOptions } from './options.ts';
import { RenderError } from './errors.ts';
import { resolveAssets, typed } from './render.ts';

/** The name the asset has in the errors of `checkAsset`: `details.asset` and the message. */
const ASSET_NAME = 'asset';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** An error about stopping the work, worded for a check instead of a render; the code and details stay. */
export function asCheck(error: RenderError): RenderError {
  if (error.code === 'ABORTED') return new RenderError('ABORTED', 'the check was aborted', error.details);
  if (error.code === 'TIMEOUT') return new RenderError('TIMEOUT', error.message.replace('the render took', 'the check took'), error.details);
  return error;
}

/**
 * Checks a PNG or SVG file as `render` checks an asset, and resolves with its kind and size: pixels for a
 * PNG, the drawing's own units for an SVG (its view box, or else its width and height). A file that starts
 * with the PNG signature is read as PNG, anything else as SVG.
 *
 * It runs the reader `render` runs for an asset, with the same bounds and checkpoints, and rejects with the
 * same `RenderError` as `render` would for the same bytes and options: `ASSET_INVALID` with `details`
 * `{ asset: 'asset', reason }` (and `feature` for a filter, live text or a blend mode), `TIMEOUT`, `ABORTED`,
 * `DOCUMENT_INVALID` for malformed options or data (`path` `options`, `options.<key>` or `data`), and
 * `LIMIT_EXCEEDED` where a render with the default limits stops on this file alone: more bytes than
 * `maxInputBytes` (8,000,000), or a PNG with more pixels than `maxDocumentImagePixels` when `maxImagePixels`
 * is raised above it. Anything else thrown is a defect, `INTERNAL`.
 *
 * Not covered, found by `render` only: refusals that depend on where the image is placed (a drawing too
 * large or too small for its image block) and the limits of the whole document (`maxPathSegments`,
 * `maxGradients`, `maxGradientStops`, `maxItems`, `maxPages`, and `maxInputBytes` with the fonts and the
 * other assets counted).
 */
export async function checkAsset(
  data: Uint8Array,
  options?: { maxImagePixels?: number; timeoutMs?: number; signal?: AbortSignal },
): Promise<{ kind: 'png' | 'svg'; width: number; height: number }> {
  try {
    const started = performance.now();
    const input = readCheckOptions(data, options);
    const guard = createGuard({ signal: input.signal, timeoutMs: input.timeoutMs, started });
    const kind = PNG_SIGNATURE.every((b, i) => input.data[i] === b) ? 'png' : 'svg';
    const limits = { maxImagePixels: input.maxImagePixels, maxDocumentImagePixels: DEFAULT_LIMITS.maxDocumentImagePixels };
    const asset = (await resolveAssets({ [ASSET_NAME]: { type: kind, data: input.data } }, guard, limits))[ASSET_NAME]!;
    return asset.type === 'png'
      ? { kind: 'png', width: asset.width, height: asset.height }
      : { kind: 'svg', width: asset.drawing.width, height: asset.drawing.height };
  } catch (error) {
    throw asCheck(typed(error));
  }
}
