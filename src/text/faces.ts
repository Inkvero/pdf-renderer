// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { Face, FontBook } from '../fonts.ts';

/** A piece of a text, drawn in one face. */
export interface FacePiece {
  face: Face;
  text: string;
  /** Set on a piece in a fallback face that has no hyphen (U+002D): no line may end there with an added hyphen. */
  noHyphen?: true;
}

/** How many more pieces the texts of one block may be cut into; past it, `fail` makes the error. */
export interface PieceLimit {
  left: number;
  fail: () => Error;
}

/** A combining mark or a variation selector: it belongs to the character before it. */
const FOLLOWER = /\p{M}|[\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/u;
/** Drawn as nothing (the characters the font book removes before drawing), or a line break: no glyph to look for. */
const NO_GLYPH = /[\n\u00ad\u200b-\u200d\u2060]/;

/**
 * A character of a right-to-left script (Hebrew, Arabic, Syriac, Thaana, N'Ko and the other blocks of the
 * bidirectional classes R and AL). Right-to-left text is not supported: the shaper would reorder a piece
 * that holds one, with the symbols and digits next to it. So no fallback face ever supplies one; it stays in
 * the face of the text, as it is without fallback fonts.
 */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/**
 * A character that is to be ignored when it cannot be shown (a direction mark or embedding, a byte order
 * mark, a filler and the like), other than a variation selector. A font that has a glyph for one draws
 * an empty glyph that reads back as a space, so no fallback face supplies one either: it stays in the face
 * of the text, as it is without fallback fonts.
 */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
const VARIATION_SELECTOR = /[\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/u;
/** The characters no fallback face ever supplies. Tested before every rule that can place a character. */
const neverFromFallback = (ch: string): boolean => RIGHT_TO_LEFT.test(ch) || (IGNORABLE.test(ch) && !VARIATION_SELECTOR.test(ch));

/**
 * Cuts `text` into pieces by the face each character is drawn in: the first face of the chain of `face`
 * (the face itself, then the fallback fonts in their order) that has the character. A mark or a variation
 * selector stays in the face of the character before it, in the same text, when that face has it. A character that
 * is not drawn (a soft hyphen, a zero-width character, a newline) stays where the character before it is.
 * A character no face has stays in `face`, where the glyph check reports it, and so does every character
 * of a right-to-left script and every ignorable character such as a direction mark, whatever the fallback
 * fonts have. Nothing is added, removed or
 * reordered: the pieces joined are `text`. Without fallback fonts the text is one piece.
 *
 * Linear in the text: at most one glyph lookup per face of the chain for each character. `checkpoint` is
 * called once per character and may throw to stop. `limit` bounds the pieces, and so the memory, before
 * they are made: without it a text that changes face at every character costs an object per character.
 */
export function splitByFace(book: FontBook, face: Face, text: string, checkpoint?: () => void, limit?: PieceLimit): FacePiece[] {
  if (text === '') return [];
  const chain = book.chain(face);
  if (chain.length === 1) return [{ face, text }];
  const pieces: FacePiece[] = [];
  let current = face;
  let start = 0;
  let at = 0;
  const close = (end: number): void => {
    if (end === start) return;
    if (limit) {
      // Before the piece is made: a text of very many pieces stops here, holding only the pieces so far.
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
    if (NO_GLYPH.test(ch)) {
      // Stays where it is.
    } else if (neverFromFallback(ch)) {
      // First of the rules that place a character: no other rule may put one into a fallback face.
      next = face;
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
