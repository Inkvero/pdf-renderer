// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { Font } from 'fontkit';
import type { Shaping, ShapedRun } from '../fonts.ts';

/**
 * In the shaper's buffer for a Hebrew or Arabic piece: a run of isolate characters (in Arabic as one zero-width
 * non-joiner, so that letters do not join across it, in Hebrew as U+034F), and the characters that are not drawn
 * but must not move a mark or end a word for the font's lookups (soft hyphen, zero-width space, word joiner, the
 * direction marks LRM, RLM and ALM) as U+034F COMBINING GRAPHEME JOINER, a mark the lookups pass over.
 */
const ISOLATES = /[\u2066-\u2069]+/gu;
const STAND_IN = /[\u00ad\u200b\u2060\u200e\u200f\u061c]/gu;
/** Characters in the buffer that draw nothing: the zero-width joiner and non-joiner, and the stand-in U+034F. */
const UNDRAWN = /\u200c|\u200d|\u034f/u;

/**
 * The one place where a piece of a paragraph with right-to-left text is shaped: measuring, the fit check of a
 * table cell and drawing all call it, so what is drawn is what was measured. The piece is shaped with its
 * direction and, for Hebrew and Arabic, its script, never with what the shaper would take from the text; a
 * right-to-left piece comes back in the order it is drawn. A Hebrew or Arabic piece holds every typed character;
 * what the shaper sees for those that are not drawn is put here alone (see `STAND_IN`), never in the text that is
 * laid out, checked or read back. The glyphs the shaper makes for them, an empty space without advance, are taken
 * out.
 */
export function shapeRun(font: Font, text: string, features: string[], shaping: Shaping): ShapedRun {
  const input = shaping.script === 'arab' || shaping.script === 'hebr' ? text.replace(ISOLATES, shaping.script === 'arab' ? '\u200c' : '\u034f').replace(STAND_IN, '\u034f') : text;
  const run = font.layout(input, features, shaping.script, undefined, shaping.direction);
  if (!UNDRAWN.test(input)) return run;
  const space = font.glyphForCodePoint(0x20).id;
  const glyphs: ShapedRun['glyphs'][number][] = [];
  const positions: ShapedRun['positions'][number][] = [];
  run.glyphs.forEach((glyph, i) => {
    const position = run.positions[i]!;
    if (glyph.id === space && position.xAdvance === 0) return;
    glyphs.push(glyph);
    positions.push(position);
  });
  run.glyphs.splice(0, run.glyphs.length, ...(glyphs as typeof run.glyphs));
  run.positions.splice(0, run.positions.length, ...(positions as typeof run.positions));
  return run;
}
