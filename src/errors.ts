// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

export type RenderErrorCode =
  | 'DOCUMENT_INVALID'
  | 'MISSING_GLYPH'
  | 'ASSET_INVALID'
  | 'LIMIT_EXCEEDED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'LAYOUT_IMPOSSIBLE'
  /**
   * A defect in the renderer or one of its dependencies, not a problem with the input: please report it.
   * `details.cause` holds the message of the original error as a string.
   */
  | 'INTERNAL';

/**
 * The kind of SVG feature an `ASSET_INVALID` refusal is about, in `details.feature`: `'filter'` for a `filter`
 * element, any filter primitive (`fe*`) or a `filter` property other than `none`; `'text'` for `text`,
 * `tspan`, `textPath` and `tref`; `'blend-mode'` for a `mix-blend-mode` other than `normal`. No other
 * refusal has the key.
 */
export type RefusedFeature = 'filter' | 'text' | 'blend-mode';

/** The error thrown for every problem the renderer reports. */
export class RenderError extends Error {
  readonly code: RenderErrorCode;
  /**
   * Extra context, for example `{ path: 'content[3].rows[0]' }` or `{ asset: 'logo', reason: '...' }`. An SVG
   * refused for a filter, live text or a blend mode also has `feature` (see `RefusedFeature`).
   */
  readonly details: Record<string, unknown> & { feature?: RefusedFeature };

  constructor(code: RenderErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'RenderError';
    this.code = code;
    this.details = details as RenderError['details'];
  }
}
