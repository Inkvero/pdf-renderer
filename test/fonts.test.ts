// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/index.ts';
import { FontBook, NEVER_DRAWN } from '../src/fonts.ts';
import type { FontInput } from '../src/index.ts';

const load = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fonts/${name}`, import.meta.url)));

const inter = (): FontInput[] => [
  { family: 'Inter', weight: 400, style: 'normal', data: load('Inter-Regular.ttf') },
  { family: 'Inter', weight: 600, style: 'normal', data: load('Inter-SemiBold.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: load('Inter-Bold.ttf') },
  { family: 'Inter', weight: 400, style: 'italic', data: load('Inter-Italic.ttf') },
  { family: 'Inter', weight: 700, style: 'italic', data: load('Inter-BoldItalic.ttf') },
];

const catchError = (fn: () => unknown): RenderError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

describe('FontBook', () => {
  const book = new FontBook(inter());
  const regular = book.face('Inter', 400, false);

  it('builds face keys', () => {
    expect(regular.key).toBe('Inter-400-normal');
    expect(book.face('Inter', 700, true).key).toBe('Inter-700-italic');
    expect(regular.data).toBeInstanceOf(Uint8Array);
  });

  it('reports ascent and descent in points', () => {
    expect(regular.ascent(10)).toBeGreaterThan(5);
    expect(regular.descent(10)).toBeGreaterThan(0);
    expect(regular.ascent(20)).toBeCloseTo(regular.ascent(10) * 2, 6);
  });

  it('applies kerning', () => {
    const pair = book.measure(regular, 'AV', 10);
    const single = book.measure(regular, 'A', 10) + book.measure(regular, 'V', 10);
    expect(pair).toBeLessThan(single);
  });

  it('scales with size and measures empty text as 0', () => {
    expect(book.measure(regular, 'Hello', 20)).toBeCloseTo(book.measure(regular, 'Hello', 10) * 2, 6);
    expect(book.measure(regular, '', 10)).toBe(0);
  });

  it('turns on tabular figures on request', () => {
    expect(book.measure(regular, '1111', 10)).not.toBeCloseTo(book.measure(regular, '0000', 10), 4);
    const a = book.measure(regular, '1111', 10, ['tnum']);
    const b = book.measure(regular, '0000', 10, ['tnum']);
    expect(a).toBeCloseTo(b, 6);
  });

  it('accepts accented and typographic characters', () => {
    expect(() => book.assertGlyphs(regular, 'äöüß€ğşıİčćđšž„“–')).not.toThrow();
  });

  it('reports the first missing glyph', () => {
    const error = catchError(() => book.assertGlyphs(regular, 'ab\u{1F600}c\u{1F601}'));
    expect(error.code).toBe('MISSING_GLYPH');
    expect(error.details).toEqual({ char: 'U+1F600', font: 'Inter-400-normal' });
  });

  it('refuses a private-use character by rule, whether or not the face has a glyph for it', () => {
    // Inter has a glyph for U+E088 and none for U+F8FF.
    expect(book.has(regular, 0xe088)).toBe(true);
    const error = catchError(() => book.assertGlyphs(regular, 'ab\u{e088}c\u{1F600}'));
    expect(error.code).toBe('MISSING_GLYPH');
    expect(error.details).toEqual({ char: 'U+E088', font: 'Inter-400-normal', reason: 'private use' });
    expect(error.message).toBe('Font Inter-400-normal: the character U+E088 is not drawn (private use)');
    expect(catchError(() => book.assertGlyphs(regular, '\u{f8ff}')).details).toEqual({ char: 'U+F8FF', font: 'Inter-400-normal', reason: 'private use' });
    // The first of the two in the text is named.
    expect(catchError(() => book.assertGlyphs(regular, 'a\u{1F600}\u{e088}')).details).toEqual({ char: 'U+1F600', font: 'Inter-400-normal' });
  });

  it('pads short code points to four hex digits', () => {
    const error = catchError(() => book.assertGlyphs(regular, '\u{378}'));
    expect(error.details['char']).toBe('U+0378');
  });

  it('treats soft hyphen and zero-width characters as width 0 and present', () => {
    for (const ch of ['­', '​', '‌', '‍', '⁠']) {
      expect(() => book.assertGlyphs(regular, ch)).not.toThrow();
      expect(book.measure(regular, ch, 10)).toBe(0);
    }
    expect(book.measure(regular, 'a­b', 10)).toBeCloseTo(book.measure(regular, 'ab', 10), 6);
  });

  it('removes the invisible characters from visible text', () => {
    expect(book.visibleText('a­b​c‌d‍e⁠f')).toBe('abcdef');
    expect(book.visibleText('10 000 km\n')).toBe('10 000 km\n');
    expect(book.visibleText('')).toBe('');
    const text = 'Be­triebs​kosten';
    expect(book.measure(regular, text, 10)).toBe(book.measure(regular, book.visibleText(text), 10));
  });

  it('removes the variation selectors U+FE0E and U+FE0F when it cleans text, and no other character', () => {
    expect(book.cleanText('\u2611\ufe0f erledigt \u26a0\ufe0e\ufe0f')).toBe('\u2611 erledigt \u26a0');
    expect(book.cleanText('\ufe0f\ufe0e')).toBe('');
    expect(book.cleanText('a\ufe0f\tb\r\u00ad\ufe0e\u200d')).toBe('a b\n\u00ad\u200d');
    // Other variation selectors, a Mongolian one and the ignorable characters stay, as before.
    for (const ch of ['\ufe00', '\ufe0d', '\u{e0100}', '\u{e01ef}', '\u180b', '\u200e', '\ufeff', '\u034f']) {
      expect(book.cleanText(`a${ch}b`)).toBe(`a${ch}b`);
    }
    // The characters that are never drawn are the five they were.
    expect([...NEVER_DRAWN].sort((a, b) => a - b)).toEqual([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060]);
  });

  it('cleans text', () => {
    expect(book.cleanText('a\tb\r\nc')).toBe('a b\nc');
    expect(book.cleanText('a\u0000b\u0007c\u001Fd')).toBe('abcd');
  });

  it('cleans every kind of line end to one newline', () => {
    for (const end of ['\n', '\r', '\r\n', '\u000b', '\u000c', '\u0085', '\u2028', '\u2029']) {
      const label = JSON.stringify(end);
      expect(book.cleanText(`a${end}b`), label).toBe('a\nb');
      expect(book.cleanText(`${end}a${end}`), label).toBe('\na\n');
      expect(book.cleanText(`a${end}${end}b`), label).toBe('a\n\nb');
      expect(book.cleanText(end), label).toBe('\n');
    }
    // Only a carriage return directly before a newline is one line end with it.
    expect(book.cleanText('a\r\r\nb')).toBe('a\n\nb');
    expect(book.cleanText('a\n\rb')).toBe('a\n\nb');
    expect(book.cleanText('a\r\u200b\nb')).toBe('a\n\u200b\nb');
    expect(book.cleanText('a\r\t\nb')).toBe('a\n \nb');
    expect(book.cleanText('a\r\u000b\u2028\nb')).toBe('a\n\n\n\nb');
    // Characters that are removed do not stand between the two.
    for (const removed of ['\ufe0e', '\ufe0f', '\u0000', '\u001f\ufe0f']) expect(book.cleanText(`a\r${removed}\nb`)).toBe('a\nb');
  });

  it('removes or keeps every other control character as before', () => {
    const lineEnds = new Set([0x0a, 0x0b, 0x0c, 0x0d, 0x85]);
    for (let code = 0; code <= 0x9f; code += 1) {
      if (lineEnds.has(code) || (code >= 0x20 && code < 0x7f)) continue;
      const ch = String.fromCharCode(code);
      const want = code === 0x09 ? 'a b' : code < 0x20 ? 'ab' : `a${ch}b`;
      expect(book.cleanText(`a${ch}b`), code.toString(16)).toBe(want);
    }
    for (const ch of ['\u2027', '\u202a', '\u00a0', '\u3000', '\ud800']) expect(book.cleanText(`a${ch}b`)).toBe(`a${ch}b`);
  });

  it('leaves text it has cleaned as it is', () => {
    const text = book.cleanText('\r\na\r\r\n\tb\u0085\u2028\ufe0fc\u0001\u2029\u000b\u000cd\r');
    expect(text).toBe('\na\n\n b\n\nc\n\n\nd\n');
    expect(book.cleanText(text)).toBe(text);
  });

  it('cleans a long text as it cleans a short one', () => {
    for (const length of [8190, 8191, 8192, 8193, 16384, 16385, 20000]) {
      const letters = 'abcdefghij'.repeat(Math.ceil(length / 10)).slice(0, length);
      for (const [end, clean] of [['\r', '\n'], ['\r\n', '\n'], ['\u2028', '\n'], ['\t', ' '], ['\ufe0f', '']] as const) {
        // Compared as a boolean: a failure would print two long texts.
        expect(book.cleanText(`${letters}${end}${letters}`) === `${letters}${clean}${letters}`, `${length} ${JSON.stringify(end)}`).toBe(true);
        expect(book.cleanText(`${end}${letters}`) === `${clean}${letters}`, `${length} ${JSON.stringify(end)} first`).toBe(true);
      }
    }
  });

  it('takes a carriage return and the newline that starts the next text as one line end', () => {
    const clean = (...texts: (string | null)[]): string[] => book.cleanTexts(texts);
    expect(clean()).toEqual([]);
    expect(clean('a\r', '\nb')).toEqual(['a', '\nb']);
    expect(clean('a', '\r', '\n', 'b')).toEqual(['a', '', '\n', 'b']);
    expect(clean('a\r', '', '\ufe0f\u0000', '\nb')).toEqual(['a', '', '', '\nb']);
    expect(clean('a\r', '\n', '\nb')).toEqual(['a', '\n', '\nb']);
    expect(clean('a\r', '\ufe0f\n\r', '\nb')).toEqual(['a', '\n', '\nb']);
    // Two line ends: a second carriage return, another line end, or anything that is not removed between the two.
    expect(clean('a\r', '\r\nb')).toEqual(['a\n', '\nb']);
    expect(clean('a\r', '\r', '\nb')).toEqual(['a\n', '', '\nb']);
    expect(clean('a\r', '\u000b', '\nb')).toEqual(['a\n', '\n', '\nb']);
    expect(clean('a\r', 'b', '\nc')).toEqual(['a\n', 'b', '\nc']);
    expect(clean('a\r', '\t', '\nb')).toEqual(['a\n', ' ', '\nb']);
    expect(clean('a\r', '\u200b', '\nb')).toEqual(['a\n', '\u200b', '\nb']);
    expect(clean('a\r', null, '\nb')).toEqual(['a\n', '', '\nb']);
    expect(clean('a\n', '\nb')).toEqual(['a\n', '\nb']);
    expect(clean('a\u2028', '\nb')).toEqual(['a\n', '\nb']);
    expect(clean('a\r', 'b')).toEqual(['a\n', 'b']);
    expect(clean('a\r')).toEqual(['a\n']);
  });

  it('refuses faces that were not registered, never substituting', () => {
    const only = new FontBook([inter()[1] as FontInput]);
    const error = catchError(() => only.face('Inter', 600, true));
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ family: 'Inter', weight: 600, italic: true });
    expect(only.face('Inter', 600, false).key).toBe('Inter-600-normal');
  });

  it('refuses a variable font', () => {
    const error = catchError(
      () =>
        new FontBook([
          { family: 'Inter', weight: 400, style: 'normal', data: load('InterVariable.ttf') },
        ]),
    );
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.details).toEqual({ family: 'Inter', reason: 'variable font' });
  });

  it('refuses a duplicate face', () => {
    const error = catchError(() => new FontBook([...inter(), ...inter().slice(0, 1)]));
    expect(error.code).toBe('DOCUMENT_INVALID');
  });

  it('refuses bytes that are not a font', () => {
    const error = catchError(
      () =>
        new FontBook([
          { family: 'X', weight: 400, style: 'normal', data: new Uint8Array([1, 2, 3, 4]) },
        ]),
    );
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(typeof error.details['reason']).toBe('string');
  });

  it('works with a monospaced font', () => {
    const mono = new FontBook([
      { family: 'Mono', weight: 400, style: 'normal', data: load('DejaVuSansMono.ttf') },
    ]);
    const face = mono.face('Mono', 400, false);
    expect(mono.measure(face, 'iiii', 10)).toBeCloseTo(mono.measure(face, 'MMMM', 10), 6);
  });
});
