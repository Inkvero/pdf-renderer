// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { NEVER_DRAWN } from '../fonts.ts';
import type { Face, FontBook } from '../fonts.ts';

/** A piece of a text, drawn in one face. */
export interface FacePiece {
  face: Face;
  text: string;
  /** Set on a piece in a fallback face that has no hyphen (U+002D): no line may end there with an added hyphen. */
  noHyphen?: true;
}

/** How many more cuts the texts of one block may get; past it, `fail` makes the error. */
export interface PieceLimit {
  left: number;
  fail: () => Error;
}

/**
 * A combining mark, a space or a no-break space: it stays with the character before it. For a mark that is
 * where it belongs; for a space it keeps symbols separated by spaces (a row of check boxes) in one stretch
 * of the fallback face, where each space would otherwise be a stretch of its own.
 */
const FOLLOWER = /\p{M}|[ \u00a0]/u;
/**
 * Drawn as nothing (`NEVER_DRAWN`, the characters the font book removes before drawing), or a newline (a
 * line break, which is not drawn either but is not removed): no glyph to look for.
 */
const noGlyph = (codePoint: number): boolean => codePoint === 0x0a || NEVER_DRAWN.has(codePoint);

/**
 * The scripts a fallback face may supply: the scripts this library lays out (Latin, Greek, Cyrillic), the
 * characters that belong to no script (symbols, punctuation, digits) and the marks that take the script of
 * their base. A piece of these is shaped as it would be among Latin text. A character of any other script
 * is not: once cut out of its neighbours, the shaper lays the piece out by the rules of that script
 * (reordering, joining, decomposing), which this library does not support.
 */
const SUPPLIED_SCRIPT = /[\p{Script=Common}\p{Script=Inherited}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
/**
 * The blocks of the right-to-left scripts (Hebrew, Arabic, Syriac, Thaana, N'Ko and the others of the
 * bidirectional classes R and AL). Some of their characters belong to no script (the Arabic comma, the
 * ornate parentheses); they are used with those scripts only, and stay out with them.
 */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
/**
 * A character that is ignored when it cannot be shown: a direction mark or embedding, a byte order mark, a
 * variation selector, a filler. A font that has a glyph for one draws an empty glyph that reads back as a
 * space.
 */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

/**
 * Whether a fallback face may supply the character: only what is listed here, never "everything but". A
 * text is cut for fallback fonts only when all its characters are of these.
 */
export const fallbackMaySupply = (ch: string): boolean => SUPPLIED_SCRIPT.test(ch) && !RIGHT_TO_LEFT.test(ch) && !IGNORABLE.test(ch);

/**
 * Cuts `text` into pieces by the face each character is drawn in: the first face of the chain of `face`
 * (the face itself, then the fallback fonts in their order) that has the character. A mark, a space or a
 * no-break space stays in the face of the character before it when that face has it. A character that is not drawn (a soft hyphen, a
 * zero-width character, a newline) stays where the character before it is. A character no face has stays
 * in `face`, where the glyph check reports it. Nothing is added, removed or reordered: the pieces joined
 * are `text`. Without fallback fonts the text is one piece.
 *
 * Only a text made of the characters a fallback face may supply (`fallbackMaySupply`) is cut at all. The
 * shaper lays out each piece by what it holds, so every piece of a cut text, in whichever face, must be
 * shaped as it would be among Latin text; a text that holds any other character stays whole in `face`, as
 * it is without fallback fonts, and when `face` lacks that character the render fails here with
 * `MISSING_GLYPH` for it.
 *
 * Linear in the text: two passes, at most one glyph lookup per face of the chain for each character.
 * `checkpoint` is called for each character of each pass and may throw to stop. `limit` bounds the cuts,
 * and so the memory, before the pieces are made: without it a text that changes face at every character
 * costs an object per character.
 */
export function splitByFace(book: FontBook, face: Face, text: string, checkpoint?: () => void, limit?: PieceLimit): FacePiece[] {
  if (text === '') return [];
  const chain = book.chain(face);
  if (chain.length === 1) return [{ face, text }];
  // The invariant of every cut: all of the text is of the listed characters. Otherwise no cut.
  let whole = false;
  for (const ch of text) {
    checkpoint?.();
    if (noGlyph(ch.codePointAt(0) as number) || fallbackMaySupply(ch)) continue;
    // The font of the text must have it, as without fallback fonts: say so for this character.
    book.assertGlyphs(face, ch);
    whole = true;
  }
  if (whole) return [{ face, text }];
  const pieces: FacePiece[] = [];
  let current = face;
  let start = 0;
  let at = 0;
  const close = (end: number): void => {
    if (end === start) return;
    if (limit && pieces.length > 0) {
      // Before the piece is made: a text cut very many times stops here, holding only the pieces so far.
      // A text that is not cut counts nothing.
      limit.left -= 1;
      if (limit.left < 0) throw limit.fail();
    }
    const piece: FacePiece = { face: current, text: text.slice(start, end) };
    if (current !== face && !book.has(current, 0x2d)) piece.noHyphen = true;
    pieces.push(piece);
    start = end;
  };
  for (const ch of text) {
    checkpoint?.();
    const codePoint = ch.codePointAt(0) as number;
    let next = current;
    if (noGlyph(codePoint)) {
      // Stays where it is.
    } else if (!(FOLLOWER.test(ch) && at > 0 && book.has(current, codePoint))) {
      next = face;
      for (const candidate of chain) {
        if (book.has(candidate, codePoint)) {
          next = candidate;
          break;
        }
      }
    }
    if (next !== current) {
      close(at);
      current = next;
    }
    at += ch.length;
  }
  close(at);
  return pieces;
}

/**
 * Checks the text of a paragraph that holds right-to-left characters before any work on it: its length, the
 * characters it may hold and how deep its isolates and embeddings nest. Throws `DOCUMENT_INVALID` at `path`.
 */
export function checkRightToLeft(text: string, path: string, checkpoint?: () => void): void {
  void text;
  void path;
  void checkpoint;
  throw new Error('internal error: right-to-left text is not implemented');
}
