// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The first steps of laying out a paragraph or heading, before any line is broken: the runs of its text, each in
// the face it is drawn in, and the refusals of these steps, none of which depends on the width of the block.

import { RenderError } from '../errors.ts';
import type { Face, FontBook } from '../fonts.ts';
import { bidiRuns, firstMissing } from '../text/bidi-runs.ts';
import { checkRightToLeft, needsBidi, splitByFace } from '../text/faces.ts';
import type { Run } from '../text/lines.ts';
import type { Block, Inline } from '../tree.ts';
import type { LayoutContext } from './blocks.ts';
import { resolveStyle } from './style.ts';
import type { ResolvedStyle } from './style.ts';

export type TextBlock = Extract<Block, { type: 'paragraph' | 'heading' }>;

/** The fields of a layout context that the steps of a text block read. */
export type TextContext = Pick<LayoutContext, 'book' | 'style' | 'budget' | 'checkpoint' | 'path'>;

export const DIGITS = '0123456789';

export const faceOf = (book: FontBook, style: ResolvedStyle): Face => book.face(style.font, style.weight, style.italic);

/** The runs of a text block, text cleaned, each in its resolved style; `inlines` is the path of its inlines. */
export function runsOf(block: TextBlock, ctx: TextContext, inlines: string): Run[] {
  const { book } = ctx;
  const blockStyle = resolveStyle(ctx.style, block);
  // With fallback fonts, the texts of one block are cut into at most `maxItems` pieces: nearly every piece
  // becomes an item or more, so a block of more could not be drawn anyway, and the bound holds before the
  // pieces are made, not after the lines are.
  const { maxItems } = ctx.budget;
  const pieceLimit = {
    left: maxItems,
    fail: () => new RenderError('LIMIT_EXCEEDED', `the document needs more than ${maxItems} items`, { limit: 'maxItems', value: maxItems }),
  };
  // A paragraph with right-to-left text is cut by its levels and scripts as well (see `bidiRuns`); every other
  // paragraph as it always was.
  const isToken = (inline: Inline): boolean => typeof inline === 'object' && !('text' in inline);
  const texts = block.content.map((inline) => (typeof inline === 'string' ? book.cleanText(inline) : 'text' in inline ? book.cleanText(inline.text) : ''));
  if (needsBidi(texts.join(''))) {
    // The errors in this order: first a character refused by the rules of right-to-left text, then inline by inline
    // its face and a character no font it may come from has (with a private-use character the font of its text does
    // not map); a style change inside a word (`bidiRuns`) after these, and a private-use character that this font maps
    // only when the lines are laid out.
    checkRightToLeft(block.content.map((inline, i) => (isToken(inline) ? '000' : texts[i])).join(''), ctx.path, ctx.checkpoint);
    const styled = block.content.map((inline, i): Run => {
      const style = typeof inline === 'object' && 'text' in inline ? resolveStyle(ctx.style, block, inline) : blockStyle;
      const run = { face: faceOf(book, style), size: style.size, color: style.color, features: style.features, lang: style.lang };
      if (typeof inline === 'object' && !('text' in inline)) return { ...run, text: '', token: 'pageNumber' in inline ? 'pageNumber' : 'pageCount' };
      const typed = { ...run, text: texts[i]! };
      firstMissing([typed], [typed.text], book);
      return typed;
    });
    return bidiRuns(styled, book, ctx.path, inlines, ctx.checkpoint, pieceLimit);
  }
  return block.content.flatMap((inline, i): Run[] => {
    const style = typeof inline === 'object' && 'text' in inline ? resolveStyle(ctx.style, block, inline) : blockStyle;
    const run = { face: faceOf(book, style), size: style.size, color: style.color, features: style.features, lang: style.lang };
    // A page token is never cut: its digits are drawn in the face of the run.
    if (typeof inline === 'object' && !('text' in inline)) return [{ ...run, text: '', token: 'pageNumber' in inline ? 'pageNumber' : 'pageCount' }];
    const text = texts[i]!;
    // Without fallback fonts the run is as it always was. With them, this is the one place a character
    // gets the face it is drawn in.
    if (book.chain(run.face).length === 1) return [{ ...run, text }];
    const pieces = splitByFace(book, run.face, text, ctx.checkpoint, pieceLimit);
    if (pieces.length === 0) return [{ ...run, text }];
    // A piece in a fallback face keeps the face its style names for the line's metrics (`Run.styleFace`).
    return pieces.map((piece) => (piece.face === run.face ? { ...run, ...piece } : { ...run, ...piece, styleFace: run.face }));
  });
}

/**
 * The runs a text block is laid out from, and the face of the block's own style, which its lines fall back on:
 * `runsOf`, then no runs at all when nothing in them is visible, then that face, which must be registered even
 * when every inline names another. `inlines` is the path of its inlines.
 */
export function textRuns(block: TextBlock, ctx: TextContext, inlines: string): { runs: Run[]; face: Face } {
  const { book } = ctx;
  const style = resolveStyle(ctx.style, block);
  let runs = runsOf(block, ctx, inlines);
  // Nothing visible: one empty line of the paragraph's line height.
  if (runs.every((run) => !run.token && book.visibleText(run.text).trim() === '')) runs = [];
  return { runs, face: faceOf(book, style) };
}

/**
 * Throws `MISSING_GLYPH` for the first character, run by run, that is a private-use character or that the face of
 * its run has no glyph for. A page token is checked for its digits, any other run for the characters it draws,
 * without newlines. `checkpoint` is called once for every run and may throw to stop.
 */
export function assertRunGlyphs(runs: Run[], book: FontBook, checkpoint: () => void): void {
  for (const run of runs) {
    checkpoint();
    book.assertGlyphs(run.face, run.token ? DIGITS : (run.shaping ? book.checkedText(run.text, run.shaping) : book.visibleText(run.text)).replace(/\n/g, ''));
  }
}
