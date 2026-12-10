// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { Font } from 'fontkit';
import type { Shaping, ShapedRun } from '../fonts.ts';

/** The zero-width joiner and non-joiner, which steer Arabic joining and draw nothing. */
const JOINER = /[\u200c\u200d]/u;

/**
 * The one place where a piece of a paragraph with right-to-left text is shaped: measuring, the fit check of a
 * table cell and drawing all call it, so what is drawn is what was measured. The piece is shaped with its
 * direction and, for Hebrew and Arabic, its script, never with what the shaper would take from the text; a
 * right-to-left piece comes back in the order it is drawn. Across a change of style inside an Arabic word the
 * piece is shaped with a zero-width joiner on that side (`joinBefore`, `joinAfter`), so its letters take their
 * joined forms. The glyphs of zero-width joiners and non-joiners, which the shaper turns into an empty space,
 * are taken out: they steer the shapes and draw nothing.
 */
export function shapeRun(font: Font, text: string, features: string[], shaping: Shaping): ShapedRun {
  const input = `${shaping.joinBefore ? '\u200d' : ''}${text}${shaping.joinAfter ? '\u200d' : ''}`;
  const run = font.layout(input, features, shaping.script, undefined, shaping.direction);
  if (!JOINER.test(input)) return run;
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
