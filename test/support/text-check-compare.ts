// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What a render and a text check are compared on, and the known differences between them. A render refuses a
// paragraph's text, or accepts it; the check says the same for the paragraph alone. The two agree when they have
// the same code and the same details that name the character and the face. A difference is one of the documented
// ones (K1 to K5, see `classify`) or it is not, and then it is a defect.

import { paragraphLevels } from '../../src/text/bidi.ts';
import type { TextCheckItem } from './text-check-documents.ts';

/** What was thrown by a render or a check, or that nothing was. */
export type Outcome =
  | { ok: true }
  | { code: string; details: Record<string, unknown>; message: string; source?: Source }
  | { thrown: { name: string; message: string } };

/**
 * Where a `maxItems` refusal was thrown. The document's item charge and the limit on the pieces of one paragraph
 * give the same details and the same message, so only the function that threw tells them apart: the top frame of
 * the stack is `charge` (the document's charge), or `fail` (the piece limit). Any other frame, or none, is
 * `unknown`, which is never taken to be the charge.
 */
export type Source = 'charge' | 'piece' | 'unknown';

const sourceOf = (stack: unknown): Source => {
  const top = String(stack ?? '').split('\n').find((line) => /^\s*at /.test(line));
  const name = top ? /^\s*at (?:async )?(?:[\w$]+\.)*([\w$]+) \(/.exec(top)?.[1] : undefined;
  return name === 'charge' ? 'charge' : name === 'fail' ? 'piece' : 'unknown';
};

export const outcomeOfError = (error: unknown): Outcome => {
  const e = error as { name?: string; code?: string; details?: Record<string, unknown>; message?: string; stack?: string } | null;
  if (!e || e.name !== 'RenderError') return { thrown: { name: e?.name ?? typeof error, message: String(e?.message ?? error) } };
  const outcome: Outcome = { code: e.code as string, details: e.details ?? {}, message: e.message ?? '' };
  if (e.code === 'LIMIT_EXCEEDED' && e.details?.limit === 'maxItems') outcome.source = sourceOf(e.stack);
  return outcome;
};

type Side = 'render' | 'check';

/**
 * A path made comparable. A refusal of a block names the block (`content[0].rows[0][0]` in a render, `paragraph` in
 * a check); one of an inline names its index in the paragraph (`.content[1]` or `.label[1]`, `paragraph.content[1]`).
 */
const pathKey = (side: Side, details: Record<string, unknown>, kind: 'block' | 'inline'): string | null => {
  const path = details.path;
  if (typeof path !== 'string') return null;
  if (kind === 'block') return side === 'check' ? (path === 'paragraph' ? 'block' : `check:${path}`) : 'block';
  const match = side === 'check' ? /^paragraph\.content\[(\d+)\]$/.exec(path) : /\.(?:content|label)\[(\d+)\]$/.exec(path);
  return match ? `[${match[1]}]` : `${side}:${path}`;
};

/** The outcome reduced to what is compared: never a message. */
export const normal = (outcome: Outcome, side: Side): unknown => {
  if ('ok' in outcome) return 'accepted';
  if ('thrown' in outcome) return { thrown: outcome.thrown.name };
  const { code, details } = outcome;
  if (code === 'MISSING_GLYPH') {
    return { code, char: details.char, reason: details.reason ?? null, font: details.font ?? null, path: pathKey(side, details, 'block') };
  }
  if (code === 'DOCUMENT_INVALID') {
    return { code, family: details.family ?? null, weight: details.weight ?? null, italic: details.italic ?? null, path: pathKey(side, details, 'inline') };
  }
  if (code === 'LIMIT_EXCEEDED') return { code, limit: details.limit, value: details.value };
  return { code };
};

export const sameVerdict = (render: Outcome, check: Outcome): boolean => JSON.stringify(normal(render, 'render')) === JSON.stringify(normal(check, 'check'));

/** Both have a path, and the two differ as written: a relative path, counted as K6 when the mapped paths agree. */
export const rawPathsDiffer = (render: Outcome, check: Outcome): boolean => {
  const r = 'details' in render ? render.details.path : undefined;
  const c = 'details' in check ? check.details.path : undefined;
  return typeof r === 'string' && typeof c === 'string' && r !== c;
};

export const textOf = (item: TextCheckItem): string =>
  item.paragraph.content.map((inline) => (typeof inline === 'string' ? inline : 'text' in inline ? inline.text : '')).join('');

const RIGHT_TO_LEFT_TEXT = /[\u0590-\u08ff\ufb1d-﷿\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/u;
/** Whether the text of the item takes the path for right-to-left text. */
export const hasRightToLeft = (item: TextCheckItem): boolean => RIGHT_TO_LEFT_TEXT.test(textOf(item));
/** A U+0020 directly before a newline or at the very end of the text: the space at the end of a line the check sees. */
const LINE_END_SPACE = / (?:\n|$)/;
/** A U+0020 that is not at such a line end: one a soft wrap can leave at the end of a rendered line. */
const INNER_SPACE = / (?!\n|$)/;
/**
 * Whether the character a `details.char` of the form `U+XXXX` names is one the glyph pass can meet in the text:
 * a character of the text, or the mirror image of one (a bracket on a right-to-left line is looked up mirrored).
 */
const textHolds = (text: string, char: unknown): boolean => {
  const match = typeof char === 'string' ? /^U\+([0-9A-F]{4,6})$/.exec(char) : null;
  if (match === null) return false;
  const codePoint = Number.parseInt(match[1]!, 16);
  const mirror = paragraphLevels().mirror(codePoint);
  return text.includes(String.fromCodePoint(codePoint)) || (mirror !== undefined && text.includes(String.fromCodePoint(mirror)));
};
const CHECK_CAPS = new Set(['maxCheckLength', 'maxCheckInlines']);
/** The limits of the whole document, which a check does not apply. */
const DOCUMENT_LIMITS = new Set(['maxPages', 'maxShapedCharacters', 'maxInputBytes', 'maxPathSegments']);
// A render's `INTERNAL` is a defect of the render, never a known difference: it is left out, so it is unexplained.
const OUT_OF_SCOPE_CODES = new Set(['LAYOUT_IMPOSSIBLE', 'TIMEOUT', 'ABORTED']);

export type Difference = 'K1' | 'K2' | 'K3' | 'K4' | 'K5' | 'unexplained';

const detail = (outcome: Outcome, name: string): unknown => ('details' in outcome ? outcome.details[name] : undefined);
const codeOf = (outcome: Outcome): string | undefined => ('code' in outcome ? outcome.code : undefined);

/**
 * The class of a difference between the verdicts of a render and a check of one item, which `sameVerdict` found
 * to differ:
 * K1 a hyphen a render adds at a break, in a text face without one: the render refuses U+002D, the check accepts;
 * K2 the space at the end of a line, in a text face without one: the check refuses U+0020 where a render never
 *    draws it, or a render refuses it at a soft wrap and the check accepts;
 * K3 the order of the characters only the glyph pass finds on one right-to-left line: the same code and reason,
 *    another `char` or `font`;
 * K4 a render refuses first, or instead, with what a check leaves out (geometry, the limits of the document, its
 *    item charge);
 * K5 the text is over a cap of the check, which refuses it whatever a render does.
 * Anything else is a defect, `unexplained`.
 */
export const classify = (item: TextCheckItem, render: Outcome, check: Outcome): Difference => {
  const text = textOf(item);
  const rc = codeOf(render);
  const cc = codeOf(check);
  if (cc === 'LIMIT_EXCEEDED' && CHECK_CAPS.has(detail(check, 'limit') as string)) return item.marks.overCap ? 'K5' : 'unexplained';
  if (item.marks.overCap) return 'unexplained';
  if ('thrown' in render || 'thrown' in check) return 'unexplained';
  if ((rc && OUT_OF_SCOPE_CODES.has(rc)) || (rc === 'LIMIT_EXCEEDED' && DOCUMENT_LIMITS.has(detail(render, 'limit') as string))) return 'K4';
  // The document's item charge is out of the check's reach (K4); the limit on the pieces of one paragraph is not.
  // Where it was thrown comes from the stack, never from the outcome, and what cannot be told is not the charge.
  if (rc === 'LIMIT_EXCEEDED' && detail(render, 'limit') === 'maxItems' && 'source' in render && render.source === 'charge') return 'K4';
  if (rc === 'MISSING_GLYPH' && detail(render, 'char') === 'U+002D' && !detail(render, 'reason') && 'ok' in check && !text.includes('-') && (item.paragraph.hyphenate === true || text.includes('\u00ad'))) return 'K1';
  // K2, check side: the check refuses a U+0020 (no reason) that sits directly before a newline or at the very end,
  // where a render drops it and never looks it up.
  if (cc === 'MISSING_GLYPH' && detail(check, 'char') === 'U+0020' && !detail(check, 'reason') && LINE_END_SPACE.test(text)) return 'K2';
  // K2, render side: a render refuses a U+0020 (no reason) that the check accepts, and the text holds a space that
  // is not at a line end, which a soft wrap can leave at the end of a line.
  if (rc === 'MISSING_GLYPH' && detail(render, 'char') === 'U+0020' && !detail(render, 'reason') && 'ok' in check && INNER_SPACE.test(text)) return 'K2';
  // Only the glyph pass runs on a line's runs in visual order: a character no font has, or a private-use character.
  const glyphPass = (outcome: Outcome): boolean => !detail(outcome, 'path') && [null, 'private use'].includes((detail(outcome, 'reason') ?? null) as string | null);
  // K3: both refuse through the glyph pass with the same reason, in right-to-left text, with another `char` or `font`,
  // and both characters are in the text or mirror images of characters in it.
  if (
    rc === 'MISSING_GLYPH' && cc === 'MISSING_GLYPH' && glyphPass(render) && glyphPass(check) &&
    (detail(render, 'reason') ?? null) === (detail(check, 'reason') ?? null) && RIGHT_TO_LEFT_TEXT.test(text) &&
    (detail(render, 'char') !== detail(check, 'char') || detail(render, 'font') !== detail(check, 'font')) &&
    textHolds(text, detail(render, 'char')) && textHolds(text, detail(check, 'char'))
  ) return 'K3';
  return 'unexplained';
};
