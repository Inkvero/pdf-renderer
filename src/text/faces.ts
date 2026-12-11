// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import { DIRECTION_CHARACTER, NEVER_DRAWN } from '../fonts.ts';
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
export const RIGHT_TO_LEFT: RegExp = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
/**
 * A character that is ignored when it cannot be shown: a direction mark or embedding, a byte order mark, a
 * variation selector, a filler. A font that has a glyph for one draws an empty glyph that reads back as a
 * space.
 */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

/**
 * Whether a fallback face may supply the character: only what is listed here, never "everything but". In a
 * paragraph without right-to-left text, a text is cut for fallback fonts only when all its characters are of
 * these; a paragraph with right-to-left text is cut by `bidiRuns` (`bidi-runs.ts`), where every piece is
 * shaped with its own direction, and Hebrew and Arabic may come from a fallback face as well.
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
 * The right-to-left letters, marks, digits and punctuation this library lays out: Hebrew and Arabic, as far as
 * assigned in Unicode 13 (the Hebrew block, the Arabic block, Arabic Supplement and Arabic Extended-A). Every
 * other character of the right-to-left blocks is refused where it occurs in a paragraph that holds one of
 * these: other scripts, the presentation forms (letters already shaped, which would be shaped again) and
 * characters added later.
 */
// oxlint-disable-next-line no-misleading-character-class -- ranges of code points, marks among them
const ACCEPTED_RIGHT_TO_LEFT = /[\u0591-\u05c7\u05d0-\u05ea\u05ef-\u05f4\u0600-\u061c\u061e-\u06ff\u0750-\u077f\u08a0-\u08b4\u08b6-\u08c7\u08d3-\u08ff]/u;
/** The presentation forms of Hebrew and Arabic. */
const PRESENTATION_FORM = /[\ufb1d-\ufdff\ufe70-\ufefc]/u;
/** The overrides LRO and RLO, which make text show other than it is written: refused. */
const OVERRIDE = /[\u202d\u202e]/u;
/** Opening an isolate or an embedding: LRE, RLE, LRI, RLI, FSI. */
const OPENS = /[\u202a\u202b\u2066-\u2068]/u;

/**
 * Whether a paragraph takes the path for right-to-left text: it holds a character of a right-to-left block
 * (every character of Bidi_Class R, AL or AN is in one) or an accepted direction character. Text without
 * one is laid out exactly as before.
 */
export const needsBidi = (text: string): boolean => RIGHT_TO_LEFT.test(text) || DIRECTION_CHARACTER.test(text);

/** Hebrew or Arabic: a right-to-left character that a fallback face may supply in such a paragraph. */
export const acceptedRightToLeft = (ch: string): boolean => ACCEPTED_RIGHT_TO_LEFT.test(ch);

/**
 * Arabic letters that join to the letter after them (joining type D, or C such as the tatweel), and those that
 * join to the letter before them (D, R or C), as far as accepted; from ArabicShaping.txt.
 */
export const JOINS_NEXT: RegExp = /[\u0620\u0626\u0628\u062a-\u062e\u0633-\u0647\u0649-\u064a\u066e-\u066f\u0678-\u0687\u069a-\u06bf\u06c1-\u06c2\u06cc\u06ce\u06d0-\u06d1\u06fa-\u06fc\u06ff\u0750-\u0758\u075c-\u076a\u076d-\u0770\u0772\u0775-\u0777\u077a-\u077f\u08a0-\u08a9\u08af-\u08b0\u08b3-\u08b4\u08b6-\u08b8\u08ba-\u08c7]/u;
export const JOINS_PREVIOUS: RegExp = /[\u0620\u0622-\u064a\u066e-\u066f\u0671-\u0673\u0675-\u06d3\u06d5\u06ee-\u06ef\u06fa-\u06fc\u06ff\u0750-\u077f\u08a0-\u08ac\u08ae-\u08b4\u08b6-\u08c7]/u;

/** The most UTF-16 code units of a paragraph that holds right-to-left text: `details.limit` `maxBidiParagraphLength`. */
export const MAX_BIDI_PARAGRAPH = 65_536;
/** The most isolates and embeddings open at once, together: `details.limit` `maxBidiNesting`. */
export const MAX_BIDI_NESTING = 16;

/** A paragraph separator (Bidi_Class B): nothing stays open across it. */
// oxlint-disable-next-line no-control-regex -- the paragraph separators are control characters
const PARAGRAPH_SEPARATOR = /[\n\r\u001c-\u001e\u0085\u2029]/u;

/** The Hebrew and Arabic blocks: a character there that is not accepted was added after Unicode 13. */
const HEBREW_AND_ARABIC_BLOCKS = /[\u0590-\u06ff\u0750-\u077f\u0870-\u08ff]/u;

/**
 * Why a character is refused in a paragraph with right-to-left text, as `details.reason`: a fixed list.
 * - `direction override`: LRO or RLO, which make text show other than it is written;
 * - `presentation form`: an already shaped Hebrew or Arabic letter, which would be shaped again;
 * - `script not accepted`: a right-to-left script other than Hebrew and Arabic;
 * - `not in Unicode 13`: a Hebrew or Arabic character added later (or not assigned).
 */
export type CharacterRefusal = 'direction override' | 'presentation form' | 'script not accepted' | 'not in Unicode 13';

const hexOf = (codePoint: number): string => `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * The one way a character is refused: `MISSING_GLYPH`, as for a character no font has, with `details`
 * `{ path, char, reason }` (`char` as `U+XXXX`), where a missing glyph has `{ char, font }`. Every refusal of a
 * character goes through here, so its code is one line.
 */
export function refuseCharacter(path: string, codePoint: number, reason: CharacterRefusal): RenderError {
  const char = hexOf(codePoint);
  return new RenderError('MISSING_GLYPH', `${path}: the character ${char} is not drawn here (${reason})`, { path, char, reason });
}

/**
 * Checks the text of a paragraph that takes the path for right-to-left text, before any other work on it: at
 * most `MAX_BIDI_PARAGRAPH` code units and isolates and embeddings nested at most `MAX_BIDI_NESTING` deep
 * (`LIMIT_EXCEEDED`, a fixed bound in `details.limit`); no override, presentation form or right-to-left
 * character outside the accepted Hebrew and Arabic of Unicode 13 (`refuseCharacter`). A closing PDF or PDI with nothing to
 * close is ignored, as the algorithm ignores it. `checkpoint` is called for every character.
 */
export function checkRightToLeft(text: string, path: string, checkpoint: () => void = () => {}): void {
  const limit = (name: 'maxBidiParagraphLength' | 'maxBidiNesting', value: number, message: string): RenderError =>
    new RenderError('LIMIT_EXCEEDED', `${path}: ${message}`, { limit: name, value });
  if (text.length > MAX_BIDI_PARAGRAPH) {
    throw limit('maxBidiParagraphLength', MAX_BIDI_PARAGRAPH, `a paragraph with right-to-left text has more than ${MAX_BIDI_PARAGRAPH} UTF-16 code units`);
  }
  // What is open, innermost last: an isolate (true) or an embedding (false), as rules X1 to X8 keep it.
  const open: boolean[] = [];
  for (const ch of text) {
    checkpoint();
    const codePoint = ch.codePointAt(0) as number;
    if (OVERRIDE.test(ch)) throw refuseCharacter(path, codePoint, 'direction override');
    if (PRESENTATION_FORM.test(ch)) throw refuseCharacter(path, codePoint, 'presentation form');
    if (RIGHT_TO_LEFT.test(ch) && !ACCEPTED_RIGHT_TO_LEFT.test(ch)) {
      throw refuseCharacter(path, codePoint, HEBREW_AND_ARABIC_BLOCKS.test(ch) ? 'not in Unicode 13' : 'script not accepted');
    }
    if (PARAGRAPH_SEPARATOR.test(ch)) open.length = 0;
    else if (OPENS.test(ch)) {
      open.push(codePoint >= 0x2066);
      if (open.length > MAX_BIDI_NESTING) {
        throw limit('maxBidiNesting', MAX_BIDI_NESTING, `isolates and embeddings are nested more than ${MAX_BIDI_NESTING} deep`);
      }
    } else if (codePoint === 0x202c) {
      // PDF closes the innermost embedding, unless an isolate is open inside it.
      if (open.length > 0 && !open[open.length - 1]) open.pop();
    } else if (codePoint === 0x2069) {
      // PDI closes the innermost isolate and every embedding opened inside it; with no isolate open, nothing.
      const at = open.lastIndexOf(true);
      if (at !== -1) open.length = at;
    }
  }
}
