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

/**
 * Why a character that is drawn is refused by rule, in `details.reason` of a `MISSING_GLYPH`, whatever glyphs
 * the fonts have: a fixed list.
 * - `private use`: a private-use character (U+E000 to U+F8FF, U+F0000 to U+FFFFD, U+100000 to U+10FFFD),
 *   which has no meaning but what a font gives it and which a PDF/A file may not draw without a replacement text.
 * - `direction override`: the overrides LRO and RLO, in a paragraph with right-to-left text, which make a line show
 *   other text than it holds.
 * - `presentation form`: a Hebrew or Arabic presentation form in such a paragraph, a letter already shaped.
 * - `script not accepted`: a right-to-left script other than Hebrew and Arabic in such a paragraph.
 * - `not in Unicode 13`: a Hebrew or Arabic character assigned after Unicode 13, the version of the algorithm's data.
 * - `joining not supported`: a Hebrew or Arabic letter of Unicode 13 that the shaper does not join as Unicode 13
 *   says it joins (U+08BE to U+08C7, which its data predates), in such a paragraph.
 *
 * A `MISSING_GLYPH` without `reason` is a character that no font used for it has.
 */
export type CharacterRefusal = 'private use' | 'direction override' | 'presentation form' | 'script not accepted' | 'not in Unicode 13' | 'joining not supported';

/** The error thrown for every problem the renderer reports. */
export class RenderError extends Error {
  readonly code: RenderErrorCode;
  /**
   * Extra context, for example `{ path: 'content[3].rows[0]' }` or `{ asset: 'logo', reason: '...' }`. An SVG
   * refused for a filter, live text or a blend mode also has `feature` (see `RefusedFeature`); a character
   * refused by rule has `char`, `reason` and its place, `font` or `path` (see `CharacterRefusal`). A
   * `LIMIT_EXCEEDED` has `limit` and `value`, and `asset`, the key of an SVG asset, when `maxItems`,
   * `maxPathSegments`, `maxGradients` or `maxGradientStops` was passed while that asset's drawing was counted:
   * the drawing being counted then, not the asset that used the most.
   */
  readonly details: Record<string, unknown> & { feature?: RefusedFeature };

  constructor(code: RenderErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'RenderError';
    this.code = code;
    this.details = details as RenderError['details'];
  }
}

/**
 * The `details` of a `LIMIT_EXCEEDED` for a count of the render: the option's name and its value, and `asset`, the
 * key of the SVG asset in `options.assets`, when the count that passed the limit was that of its drawing. Without
 * `asset`, the key is absent.
 * @internal
 */
export function limitDetails(limit: string, value: number, asset?: string): { limit: string; value: number; asset?: string } {
  return asset === undefined ? { limit, value } : { limit, value, asset };
}

/**
 * The one way a character is refused by rule: `MISSING_GLYPH`, as for a character no font has, with `details`
 * the place (`font`, the face of the text, or `path`), `char` as `U+XXXX` and `reason`.
 */
export function refuseCharacter(place: { font: string } | { path: string }, codePoint: number, reason: CharacterRefusal): RenderError {
  const char = `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
  const where = 'path' in place ? place.path : `Font ${place.font}`;
  return new RenderError('MISSING_GLYPH', `${where}: the character ${char} is not drawn (${reason})`, { ...place, char, reason });
}

/**
 * Reads the stack trace of `error` once, so that it is text from then on: until it is first read, it holds the functions
 * the error was thrown through, and with them what they were working on (the fonts of a render and their tables), for as
 * long as the caller keeps the error. Nothing the read does reaches the caller (a host's `Error.prepareStackTrace` may
 * throw): `error` is returned as it was given.
 * @internal
 */
export function withStackRead<T>(error: T): T {
  try {
    void (error as { stack?: unknown }).stack;
  } catch {
    // The stack stays as the host left it; the error is rejected all the same.
  }
  return error;
}
