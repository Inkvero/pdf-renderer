// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from '../errors.ts';
import { DIRECTION_CHARACTER, NEVER_DRAWN } from '../fonts.ts';
import type { Face, FontBook, Shaping } from '../fonts.ts';
import { paragraphLevels } from './bidi.ts';
import { acceptedRightToLeft, checkRightToLeft, fallbackMaySupply } from './faces.ts';
import type { PieceLimit } from './faces.ts';
import type { Run } from './lines.ts';
import { WORD_FORMAT, WORD_LETTER, WORD_MARK } from './word-class.ts';

/** The shaping script of a character: Hebrew, Arabic, any other script, or none (it takes its neighbours'). */
type Script = 'hebr' | 'arab' | 'other' | null;

const HEBREW = /\p{Script=Hebrew}/u;
const ARABIC = /\p{Script=Arabic}/u;
const NO_SCRIPT = /[\p{Script=Common}\p{Script=Inherited}]/u;
const TATWEEL = '\u0640';
/** Characters removed by rule X9 of the algorithm that draw nothing: ZWJ, ZWNJ, soft hyphen, ZWSP, word joiner, BOM. */
const REMOVED = /[\u00ad\u200b-\u200d\u2060\ufeff]/u;
/** A combining mark, a space or a no-break space: it stays in the face of the character before it. */
const FOLLOWER = /\p{M}|[ \u00a0]/u;

const scriptOf = (ch: string): Script => {
  if (DIRECTION_CHARACTER.test(ch) || NEVER_DRAWN.has(ch.codePointAt(0) as number) || ch === '\n') return null;
  if (HEBREW.test(ch)) return 'hebr';
  // Tatweel is of no script by Unicode's Script property, but only Arabic uses it (Script_Extensions).
  if (ARABIC.test(ch) || ch === TATWEEL) return 'arab';
  return NO_SCRIPT.test(ch) ? null : 'other';
};

/** Drawn as nothing: a direction character, a character never drawn, a newline. No glyph to look for. */
const noGlyph = (ch: string): boolean => ch === '\n' || DIRECTION_CHARACTER.test(ch) || NEVER_DRAWN.has(ch.codePointAt(0) as number);

/**
 * The runs of a paragraph that holds right-to-left text, cut into the pieces it is shaped and drawn in. The
 * paragraph's text (all its runs, a page token as `000`) is first checked (`checkRightToLeft`), then given
 * its embedding levels for a left-to-right paragraph. Every character gets a shaping script: Hebrew, Arabic,
 * or another; a character of no script (spaces, digits, punctuation, marks) takes the script of the character
 * before it at the same level, else of the one after it. The style does not change inside a Hebrew or Arabic
 * word (`checkWordStyles`), and neighbouring runs of the same style are one run, so that every word is shaped at
 * once. Each stretch of Hebrew or of Arabic at one level in one style is drawn in one face: the first of the
 * style's chain (its face, then the fallback fonts) that has all its letters and marks, so no word is cut between
 * fonts; other characters get their face as `splitByFace` gives it. A piece is a stretch of one style, face,
 * level and script; it is shaped with its direction and, for Hebrew and Arabic, its script (`Shaping`), and at an
 * odd level its mirrored characters are replaced by their mirror images (rule L4). Nothing is added, removed or
 * reordered: the pieces' typed texts (`source`) joined are the paragraph's text.
 *
 * Linear in the text; `checkpoint` is called for every character of every pass; `limit` bounds the pieces
 * before they are made. `inlines` is the path of the block's inlines, for an error that names one.
 */
export function bidiRuns(typedRuns: Run[], book: FontBook, path: string, inlines: string, checkpoint: () => void, limit: PieceLimit): Run[] {
  checkRightToLeft(typedRuns.map((run) => (run.token ? '000' : run.text)).join(''), path, checkpoint);
  checkWordStyles(typedRuns, inlines, checkpoint);
  const runs = mergeSameStyle(typedRuns, checkpoint);
  const texts = runs.map((run) => (run.token ? '000' : run.text));
  const all = texts.join('');
  const algorithm = paragraphLevels();
  const levels = algorithm.levels(all, checkpoint);
  keepInWord(all, levels, checkpoint);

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
        // Its letters and marks come from one face; punctuation, spaces and symbols in it take their own. A stretch
        // of neither (punctuation of those scripts in a style of its own): the first face with what it draws.
        const word = [...stretch].filter((ch) => scriptOf(ch) === script || WORD_MARK.test(ch));
        const needed = word.length > 0 ? word : [...stretch].filter((ch) => !noGlyph(ch));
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
          const own = scriptOf(ch) === script || WORD_MARK.test(ch) || noGlyph(ch) || book.has(drawn, ch.codePointAt(0) as number) ? drawn : faceOf(ch);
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
      const face = faces[first]!;
      // A stretch from a fallback face (a Hebrew or Arabic one included) takes its style face's metrics for its
      // line (`Run.styleFace`). This is the place to leave right-to-left stretches out of that rule.
      pieces.push({ ...run, ...(run.token ? {} : { text: drawn, source }), face, ...(face === run.face ? {} : { styleFace: run.face }), shaping });
      start = k;
    }
    offset += text.length;
  });

  return pieces;
}

/**
 * Throws `MISSING_GLYPH` for the first character of the paragraph, in the order of the text, that no face it may
 * come from has: its run's face, or for a character a fallback face may supply (and Hebrew and Arabic), any
 * face of the run's chain. Returns when there is none.
 */
export const firstMissing = (runs: Run[], texts: string[], book: FontBook): void => {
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

/**
 * The style of a run as it is drawn: two neighbours alike in all of it are one run. Runs of one inline, and inlines
 * that take the features of their style, share one `features` array, so the same array is equal without a look at
 * its entries: the entries are compared only for arrays of their own, which the input bytes bound.
 */
const sameStyle = (a: Run, b: Run): boolean =>
  a.face === b.face &&
  a.size === b.size &&
  a.color === b.color &&
  a.lang === b.lang &&
  (a.features === b.features || (a.features.length === b.features.length && a.features.every((f, i) => f === b.features[i])));

/** A character of a Hebrew or Arabic word: a letter of those scripts, a combining mark, a format character. */
const inWord = (ch: string): boolean => WORD_LETTER.test(ch) || WORD_MARK.test(ch) || WORD_FORMAT.test(ch);

/**
 * Throws `DOCUMENT_INVALID` at the inline where the style changes strictly inside a word: a longest run of
 * letters of Hebrew or Arabic script (tatweel included), combining marks and format characters other than the
 * isolate and embedding characters, that holds such a letter. Such a word is shaped at once, in one style. One
 * pass over the text.
 */
function checkWordStyles(runs: Run[], inlines: string, checkpoint: () => void): void {
  let letter = false;
  let change: { run: number; codePoint: number } | undefined;
  let previous: number | undefined;
  const end = (): void => {
    if (letter && change) {
      const where = `${inlines}[${change.run}]`;
      const char = `U+${change.codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
      throw new RenderError('DOCUMENT_INVALID', `${where}: the style changes inside a word, before ${char}; a Hebrew or Arabic word is drawn in one style`, { path: where });
    }
    letter = false;
    change = undefined;
    previous = undefined;
  };
  runs.forEach((run, r) => {
    const text = run.token ? '000' : run.text;
    for (const ch of text) {
      checkpoint();
      if (!inWord(ch)) {
        end();
        continue;
      }
      if (previous !== undefined && previous !== r && change === undefined && !sameStyle(runs[previous]!, run)) change = { run: r, codePoint: ch.codePointAt(0) as number };
      if (WORD_LETTER.test(ch)) letter = true;
      previous = r;
    }
  });
  end();
}

/** The runs with neighbours of the same style made one (page tokens stay apart). */
function mergeSameStyle(runs: Run[], checkpoint: () => void): Run[] {
  const out: Run[] = [];
  for (const run of runs) {
    checkpoint();
    const last = out[out.length - 1];
    if (last && !last.token && !run.token && sameStyle(last, run)) out[out.length - 1] = { ...last, text: last.text + run.text };
    else out.push(run);
  }
  return out;
}

/**
 * Gives a character removed by rule X9 that draws nothing (a zero-width joiner, say) inside a word the level of its
 * word's nearest letter or mark: the one before it, else the one after it, looking through format characters. Its
 * own level would follow the space or the paragraph's edge next to it, which cuts it off its word's piece, so that
 * a joiner at a word's edge could not give its letter the joined form (UAX #9, 5.2, on retaining such characters).
 * One pass: the last letter or mark of the current word is carried, and those before the word's first wait for it.
 */
function keepInWord(all: string, levels: { [i: number]: number }, checkpoint: () => void): void {
  let last: number | undefined;
  let waiting: number[] = [];
  for (let i = 0; i < all.length; i += 1) {
    checkpoint();
    const ch = all[i]!;
    if (WORD_LETTER.test(ch) || WORD_MARK.test(ch)) {
      for (const k of waiting) levels[k] = levels[i]!;
      waiting = [];
      last = i;
    } else if (REMOVED.test(ch)) {
      if (last !== undefined) levels[i] = levels[last]!;
      else waiting.push(i);
    } else if (!WORD_FORMAT.test(ch)) {
      last = undefined;
      waiting = [];
    }
  }
}
