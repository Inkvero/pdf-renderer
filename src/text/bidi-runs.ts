// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { DIRECTION_CHARACTER, NEVER_DRAWN } from '../fonts.ts';
import type { Face, FontBook, Shaping } from '../fonts.ts';
import { paragraphLevels } from './bidi.ts';
import { acceptedRightToLeft, checkRightToLeft, fallbackMaySupply, JOINS_NEXT, JOINS_PREVIOUS } from './faces.ts';
import type { PieceLimit } from './faces.ts';
import type { Run } from './lines.ts';

/** The shaping script of a character: Hebrew, Arabic, any other script, or none (it takes its neighbours'). */
type Script = 'hebr' | 'arab' | 'other' | null;

const HEBREW = /\p{Script=Hebrew}/u;
const ARABIC = /\p{Script=Arabic}/u;
const NO_SCRIPT = /[\p{Script=Common}\p{Script=Inherited}]/u;
/** A combining mark, a space or a no-break space: it stays in the face of the character before it. */
const FOLLOWER = /\p{M}|[ \u00a0]/u;
/** Marks, which do not take part in joining, and characters that draw nothing. */
const TRANSPARENT = /\p{Mn}|\p{Me}/u;

const scriptOf = (ch: string): Script => {
  if (DIRECTION_CHARACTER.test(ch) || NEVER_DRAWN.has(ch.codePointAt(0) as number) || ch === '\n') return null;
  if (HEBREW.test(ch)) return 'hebr';
  if (ARABIC.test(ch)) return 'arab';
  return NO_SCRIPT.test(ch) ? null : 'other';
};

/** Drawn as nothing: a direction character, a character never drawn, a newline. No glyph to look for. */
const noGlyph = (ch: string): boolean => ch === '\n' || DIRECTION_CHARACTER.test(ch) || NEVER_DRAWN.has(ch.codePointAt(0) as number);

/**
 * The runs of a paragraph that holds right-to-left text, cut into the pieces it is shaped and drawn in. The
 * paragraph's text (all its runs, a page token as `000`) is first checked (`checkRightToLeft`), then given
 * its embedding levels for a left-to-right paragraph. Every character gets a shaping script: Hebrew, Arabic,
 * or another; a character of no script (spaces, digits, punctuation, marks) takes the script of the character
 * before it at the same level, else of the one after it. Each stretch of Hebrew or of Arabic at one level in
 * one style is drawn in one face: the first of the style's chain (its face, then the fallback fonts) that has
 * all its letters, so no word is cut between fonts; other characters get their face as `splitByFace` gives it.
 * A piece is a stretch of one style, face, level and script; it is shaped with its direction and, for Hebrew
 * and Arabic, its script (`Shaping`), and at an odd level its mirrored characters are replaced by their
 * mirror images (rule L4). Where a change of style cuts an Arabic word between two letters that join, both
 * pieces are marked to be shaped as joined there. Nothing is added, removed or reordered: the pieces' typed
 * texts (`source`) joined are the paragraph's text.
 *
 * Linear in the text; `checkpoint` is called for every character of every pass; `limit` bounds the pieces
 * before they are made.
 */
export function bidiRuns(runs: Run[], book: FontBook, path: string, checkpoint: () => void, limit: PieceLimit): Run[] {
  const texts = runs.map((run) => (run.token ? '000' : run.text));
  const all = texts.join('');
  checkRightToLeft(all, path, checkpoint);
  const algorithm = paragraphLevels();
  const levels = algorithm.levels(all, checkpoint);

  // The shaping script of every code unit: its own, else the one before it at the same level, else the one after.
  const scripts: Script[] = new Array<Script>(all.length).fill(null);
  for (let i = 0; i < all.length; ) {
    checkpoint();
    const ch = String.fromCodePoint(all.codePointAt(i) as number);
    const own = scriptOf(ch);
    for (let k = 0; k < ch.length; k += 1) scripts[i + k] = own;
    i += ch.length;
  }
  for (let i = 1; i < all.length; i += 1) {
    checkpoint();
    if (scripts[i] === null && levels[i] === levels[i - 1]) scripts[i] = scripts[i - 1]!;
  }
  for (let i = all.length - 2; i >= 0; i -= 1) {
    checkpoint();
    if (scripts[i] === null && levels[i] === levels[i + 1]) scripts[i] = scripts[i + 1]!;
  }

  // The face of every code unit.
  const faces: Face[] = new Array<Face>(all.length);
  let offset = 0;
  runs.forEach((run, r) => {
    const text = texts[r]!;
    if (run.token) {
      faces.fill(run.face, offset, offset + text.length);
      offset += text.length;
      return;
    }
    const chain = book.chain(run.face);
    let previous: Face | undefined;
    const faceOf = (ch: string): Face => {
      const codePoint = ch.codePointAt(0) as number;
      if (noGlyph(ch)) return previous ?? run.face;
      if (previous && FOLLOWER.test(ch) && book.has(previous, codePoint)) return previous;
      if (chain.length === 1 || !fallbackMaySupply(ch)) return run.face;
      return chain.find((face) => book.has(face, codePoint)) ?? run.face;
    };
    for (let i = 0; i < text.length; ) {
      checkpoint();
      const at = offset + i;
      const script = scripts[at];
      if (script === 'hebr' || script === 'arab') {
        // A stretch of Hebrew or Arabic at one level in this run: one face for all its letters.
        let end = i;
        while (end < text.length && scripts[offset + end] === script && levels[offset + end] === levels[at]) end += 1;
        const stretch = text.slice(i, end);
        const letters = [...stretch].filter((ch) => scriptOf(ch) === script);
        // A stretch without letters (a combining mark in a style of its own): the first face with its marks.
        const needed = letters.length > 0 ? letters : [...stretch].filter((ch) => !noGlyph(ch));
        const face = chain.find((candidate) => needed.every((ch) => book.has(candidate, ch.codePointAt(0) as number)));
        if (face === undefined) {
          // No face has all of them: the first character of the paragraph that cannot be drawn is reported, in
          // the order of the text, as the glyph check does where nothing is reordered.
          firstMissing(runs, texts, book);
          for (const ch of needed) book.assertGlyphs(run.face, ch);
        }
        const drawn = face ?? run.face;
        for (let k = i; k < end; ) {
          checkpoint();
          const ch = String.fromCodePoint(text.codePointAt(k) as number);
          const own = scriptOf(ch) === script || noGlyph(ch) || book.has(drawn, ch.codePointAt(0) as number) ? drawn : faceOf(ch);
          faces.fill(own, offset + k, offset + k + ch.length);
          previous = own;
          k += ch.length;
        }
        i = end;
      } else {
        const ch = String.fromCodePoint(text.codePointAt(i) as number);
        // A Hebrew or Arabic character outside such a stretch (punctuation of those blocks between numbers, say)
        // may come from a fallback face too; anything else as `splitByFace` gives it.
        const codePoint = ch.codePointAt(0) as number;
        const face = acceptedRightToLeft(ch) ? (book.has(run.face, codePoint) ? run.face : (chain.find((f) => book.has(f, codePoint)) ?? run.face)) : faceOf(ch);
        faces.fill(face, at, at + ch.length);
        previous = face;
        i += ch.length;
      }
    }
    offset += text.length;
  });

  // The pieces.
  const pieces: Run[] = [];
  offset = 0;
  runs.forEach((run, r) => {
    const text = texts[r]!;
    let start = 0;
    for (let k = 1; k <= text.length; k += 1) {
      checkpoint();
      const at = offset + k;
      if (k < text.length && faces[at] === faces[at - 1] && levels[at] === levels[at - 1] && scripts[at] === scripts[at - 1]) continue;
      const first = offset + start;
      if (pieces.length > 0) {
        // Before the piece is made: a paragraph cut very many times stops here.
        limit.left -= 1;
        if (limit.left < 0) throw limit.fail();
      }
      const level = levels[first]!;
      const script = scripts[first];
      const shaping: Shaping = {
        ...(script === 'hebr' || script === 'arab' ? { script } : {}),
        direction: level % 2 === 1 ? 'rtl' : 'ltr',
        level,
      };
      const source = text.slice(start, k);
      let drawn = source;
      if (level % 2 === 1 && !run.token) {
        drawn = '';
        for (const ch of source) {
          const mirror = algorithm.mirror(ch.codePointAt(0) as number);
          const image = mirror === undefined ? ch : String.fromCodePoint(mirror);
          drawn += image.length === ch.length ? image : ch;
        }
      }
      pieces.push({ ...run, ...(run.token ? {} : { text: drawn, source }), face: faces[first]!, shaping });
      start = k;
    }
    offset += text.length;
  });

  // Joining across a change of style inside an Arabic word.
  for (let p = 1; p < pieces.length; p += 1) {
    checkpoint();
    const [before, after] = [pieces[p - 1]!, pieces[p]!];
    if (before.token || after.token || before.shaping!.script !== 'arab' || after.shaping!.script !== 'arab') continue;
    // At one level two Arabic pieces are cut apart by a change of style, or by a character of no script that
    // the stretch's face lacks; across such a character nothing joins, which the letters below tell.
    if (before.shaping!.level !== after.shaping!.level) continue;
    if (joinsNext(before.source!) && joinsPrevious(after.source!)) {
      before.shaping = { ...before.shaping!, joinAfter: true };
      after.shaping = { ...after.shaping!, joinBefore: true };
    }
  }
  return pieces;
}

/**
 * Throws `MISSING_GLYPH` for the first character of the paragraph, in the order of the text, that no face it may
 * come from has: its run's face, or for a character a fallback face may supply (and Hebrew and Arabic), any
 * face of the run's chain. Returns when there is none.
 */
const firstMissing = (runs: Run[], texts: string[], book: FontBook): void => {
  runs.forEach((run, r) => {
    if (run.token) return;
    const chain = book.chain(run.face);
    for (const ch of texts[r]!) {
      if (noGlyph(ch)) continue;
      const codePoint = ch.codePointAt(0) as number;
      const faces = fallbackMaySupply(ch) || acceptedRightToLeft(ch) ? chain : [run.face];
      if (!faces.some((face) => book.has(face, codePoint))) book.assertGlyphs(run.face, ch);
    }
  });
};

/** Whether the last letter of `text` (marks and direction characters skipped) joins to what follows. */
const joinsNext = (text: string): boolean => {
  const chars = [...text];
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i]!;
    if (TRANSPARENT.test(ch) || DIRECTION_CHARACTER.test(ch)) continue;
    return ch === '\u200d' || JOINS_NEXT.test(ch);
  }
  return false;
};

/** Whether the first letter of `text` (marks and direction characters skipped) joins to what precedes it. */
const joinsPrevious = (text: string): boolean => {
  for (const ch of text) {
    if (TRANSPARENT.test(ch) || DIRECTION_CHARACTER.test(ch)) continue;
    return ch === '\u200d' || JOINS_PREVIOUS.test(ch);
  }
  return false;
};
