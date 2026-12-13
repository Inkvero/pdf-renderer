// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * A character of a script of its own: anything but Common (digits, punctuation, spaces, symbols), Inherited
 * (combining marks) and Unknown (unassigned and private-use code points). The shaper picks a script from the first
 * such character of a text, and takes the font's default script for a text without one.
 */
const OWN_SCRIPT = /[^\p{Script=Common}\p{Script=Inherited}\p{Script=Unknown}]/u;

/**
 * Whether `text` has no character of a script of its own, so that the shaper, left to itself, would shape it under
 * the font's default script.
 * @internal
 */
export const hasNoScript = (text: string): boolean => !OWN_SCRIPT.test(text);

/** The script a piece without one is shaped with: one of the scripts this library lays out. */
export type NeutralScript = 'latn' | 'grek' | 'cyrl';

const LATIN = /\p{Script=Latin}/u;
const GREEK = /\p{Script=Greek}/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const SCRIPTS: readonly NeutralScript[] = ['latn', 'grek', 'cyrl'];

/** 1, 2 or 3 for a Latin, Greek or Cyrillic character; 0 for any other. */
const codeOf = (ch: string): number => (LATIN.test(ch) ? 1 : GREEK.test(ch) ? 2 : CYRILLIC.test(ch) ? 3 : 0);

/** The languages written in Greek or Cyrillic, by their primary subtag; every other language gives `latn`. */
const BY_LANGUAGE: ReadonlyMap<string, NeutralScript> = new Map([
  ['el', 'grek'],
  ['ru', 'cyrl'],
  ['uk', 'cyrl'],
  ['be', 'cyrl'],
  ['bg', 'cyrl'],
  ['mk', 'cyrl'],
]);

/** The script of a language tag, by its primary subtag: `grek`, `cyrl`, else `latn`. */
export const scriptOfLanguage = (lang: string): NeutralScript => BY_LANGUAGE.get(lang.split('-')[0]!.toLowerCase()) ?? 'latn';

/**
 * The script for a piece without one, at `[from, to)` of the text of a paragraph: the nearest Latin, Greek or Cyrillic
 * character before it, else the nearest after it (across runs and lines; characters of other scripts are passed
 * over), else the script of the language of the piece's run. The nearest characters are found in one pass in each
 * direction over the paragraph, made the first time a piece asks; `checkpoint` is called for each character.
 */
export class NeutralScripts {
  private before: Uint8Array | undefined;
  private after: Uint8Array | undefined;
  private readonly text: string;
  private readonly checkpoint: () => void;

  constructor(text: string, checkpoint: () => void) {
    this.text = text;
    this.checkpoint = checkpoint;
  }

  at(from: number, to: number, lang: string): NeutralScript {
    if (this.before === undefined) this.scan();
    const code = this.before![from]! || this.after![to]!;
    return code === 0 ? scriptOfLanguage(lang) : SCRIPTS[code - 1]!;
  }

  private scan(): void {
    const { text } = this;
    const own = new Uint8Array(text.length);
    for (let i = 0; i < text.length; ) {
      this.checkpoint();
      const codePoint = text.codePointAt(i) as number;
      const length = codePoint > 0xffff ? 2 : 1;
      own[i] = codeOf(String.fromCodePoint(codePoint));
      i += length;
    }
    // before[i]: the nearest at an index below i; after[i]: the nearest at i or above.
    const before = new Uint8Array(text.length + 1);
    const after = new Uint8Array(text.length + 1);
    for (let i = 0; i < text.length; i += 1) before[i + 1] = own[i]! || before[i]!;
    for (let i = text.length - 1; i >= 0; i -= 1) after[i] = own[i]! || after[i + 1]!;
    this.before = before;
    this.after = after;
  }
}
