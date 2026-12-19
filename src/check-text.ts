// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Checks the text of one paragraph or heading the way a render takes it before its lines are broken, without a
// document: for a form that wants to know, while an answer is typed, whether a render would refuse it for its text.
// Every rule is the layout's own (`textRuns`, `assertRunGlyphs`); this module adds only the bounds of a check.

import { asCheck } from './check.ts';
import { RenderError } from './errors.ts';
import { tally } from './font-limits.ts';
import { FontSession } from './font-reader.ts';
import { FontBook, fontMemory } from './fonts.ts';
import type { FontBookOptions, FontInput } from './fonts.ts';
import { createGuard } from './guard.ts';
import { readInput } from './input.ts';
import { documentStyle } from './layout/style.ts';
import { assertRunGlyphs, textRuns } from './layout/text-verdict.ts';
import type { TextContext } from './layout/text-verdict.ts';
import { readCheckerOptions, readTextCheckOptions } from './options.ts';
import { typed } from './render.ts';
import type { RenderOptions } from './render.ts';
import type { Block, DocumentNode } from './tree.ts';
import { checkTextInput } from './validate.ts';
import type { TextCheckInput } from './validate.ts';

/** UTF-16 code units of text one check takes, a page token counting as `TOKEN_LENGTH`; more is `LIMIT_EXCEEDED`. */
const MAX_CHECK_LENGTH = 16_384;
/** Inlines one check takes; more is `LIMIT_EXCEEDED`. */
const MAX_CHECK_INLINES = 4_096;
/** What a page token counts for in the text: the digits of its placeholder. */
const TOKEN_LENGTH = 3;

/** Checks paragraphs and headings in the fonts it was made with. Made by `createTextChecker`. */
export interface TextChecker {
  /**
   * Throws the `RenderError` that `render` refuses a paragraph or heading with for its text, and returns when it
   * would not refuse it for its text: the paragraph as built, in a document whose style is `style` and whose
   * `meta.lang` is `lang`, rendered with the fonts, fallback fonts and `maxItems` of this checker. A `lang` in
   * `style` wins over `lang`, as it wins over `meta.lang` in `render`; for a paragraph in a section with a language
   * of its own, pass that language as `style.lang`. The code and the details are those of `render`, and
   * `details.path` starts at `paragraph`; the first refusal is reported, as `render` reports it.
   *
   * It throws `MISSING_GLYPH`, with a `reason` for a character the rules of right-to-left text do not accept;
   * `DOCUMENT_INVALID` for a malformed paragraph, style or language (paths rooted at `paragraph`, `options.style`
   * and `options.lang`; a block of another type is refused at `paragraph.type`), a face the text needs that is not
   * registered, and a style change inside a Hebrew or Arabic word; `LIMIT_EXCEEDED` for `maxItems` as the bound on
   * the pieces of one paragraph, for the bounds of right-to-left text on isolates and embeddings
   * (`maxBidiNesting`, `maxBidiInitiators`), for `maxInputBytes` with the paragraph and its options counted after
   * the fonts, for more than 16,384 UTF-16 code units of text, a page token counting 3
   * (`{ limit: 'maxCheckLength', value: 16384 }`), and for more than 4,096 inlines
   * (`{ limit: 'maxCheckInlines', value: 4096 }`); `TIMEOUT` and `ABORTED`. Anything else thrown is a defect,
   * `INTERNAL`. The check runs synchronously: an already aborted `signal` stops it before any work, and only
   * `timeoutMs` stops a check under way.
   *
   * Not covered, found by `render` only: what depends on the lines the text is broken into (a hyphen added at a
   * break, the space at the end of a line, the visual order of the runs on one right-to-left line), the geometry of
   * the page, and the limits of the whole document.
   */
  check(
    paragraph: Extract<Block, { type: 'paragraph' | 'heading' }>,
    options: { style: DocumentNode['style']; lang: string; signal?: AbortSignal; timeoutMs?: number },
  ): void;
}

/** What each check of a checker takes from its options. */
interface CheckerBounds {
  /** The bytes of the fonts, counted against `maxInputBytes` before the input of a check. */
  inputBytes: number;
  maxInputBytes: number;
  maxItems: number;
}

/**
 * Reads the fonts as `render` reads them and resolves with a checker for paragraphs and headings drawn in them.
 * It takes the options of `render` but `assets`, `rememberText` and `rememberPictures` (it shapes no text and reads
 * no picture), read by the same readers: a key it does not know, those three among them, is `DOCUMENT_INVALID`, and
 * it rejects with the `RenderError` that `render` rejects with for the
 * same fonts, fallback fonts and limits (`maxFonts`, `maxInputBytes`, a font that cannot be read or is registered
 * twice, a fallback family that cannot be one). `signal` and `timeoutMs` bound the reading of the fonts; each
 * check has its own. The checker holds its fonts until it is dropped.
 */
export async function createTextChecker(options: Omit<RenderOptions, 'assets' | 'rememberText' | 'rememberPictures'>): Promise<TextChecker> {
  try {
    const started = performance.now();
    const { signal, timeoutMs, limits, fonts, fallbackFonts, rememberFonts, inputBytes } = readCheckerOptions(options);
    const guard = createGuard({ signal, timeoutMs, started });
    // As `render` builds it, but for the bound on shaped text: a check shapes nothing.
    const bookOptions: FontBookOptions = { checkpoint: guard.checkpoint, fallbackFonts, maxInputBytes: limits.maxInputBytes };
    let book = openBook(fonts, bookOptions, rememberFonts);
    const bounds: CheckerBounds = { inputBytes, maxInputBytes: limits.maxInputBytes, maxItems: limits.maxItems };
    return {
      check: (paragraph, checkOptions) => {
        try {
          checkText(book, bounds, paragraph, checkOptions);
        } catch (error) {
          // As in a render: what others read of the fonts does not count.
          if (!book.session.stop || !book.session.counted || !book.session.shared) throw error;
          tally('secondRuns');
          book = openBook(fonts, { ...bookOptions, checkpoint: () => {} }, false);
          checkText(book, bounds, paragraph, checkOptions);
        }
      },
    };
  } catch (error) {
    throw asCheck(typed(error));
  }
}

/** The font book of a checker; as in `render`, on fonts read for it alone when what others read of them passes a bound. */
function openBook(fonts: FontInput[], options: FontBookOptions, remember: boolean): FontBook {
  const session = new FontSession(options.maxInputBytes ?? Infinity, options.checkpoint);
  try {
    return new FontBook(fonts, { ...options, session, ...(remember ? { memory: fontMemory } : {}) });
  } catch (error) {
    if (error !== session.stop || !session.counted || !session.shared || !remember) throw error;
    tally('secondRuns');
    return openBook(fonts, options, false);
  }
}

/** One check: the options, the copy, the caps, the checks of the input, then the text as the layout takes it. */
function checkText(book: FontBook, bounds: CheckerBounds, paragraph: unknown, options: unknown): void {
  try {
    const started = performance.now();
    const { signal, timeoutMs, style, lang } = readTextCheckOptions(options);
    const guard = createGuard({ signal, timeoutMs, started });
    book.session.renew(guard.checkpoint);
    // The caller's objects are read here, once, within what the fonts leave of `maxInputBytes`; everything after
    // works on this copy (except `signal.aborted`).
    const copy = readInput({ paragraph, options: { style, lang } }, bounds.inputBytes, bounds.maxInputBytes, guard.checkpoint)
      .document as TextCheckInput;
    refuseOverCaps(copy.paragraph, guard.checkpoint);
    const input = checkTextInput(copy, guard.checkpoint);
    const ctx: TextContext = {
      book,
      style: documentStyle({ style: input.style, meta: { lang: input.lang } }),
      budget: { items: 0, segments: 0, maxItems: bounds.maxItems },
      checkpoint: guard.checkpoint,
      path: 'paragraph',
    };
    const { runs } = textRuns(input.paragraph, ctx, 'paragraph.content');
    assertRunGlyphs(runs, book, guard.checkpoint);
  } catch (error) {
    throw asCheck(typed(error));
  }
}

/** The code units an inline of a copied paragraph counts for; 0 for anything that is not an inline. */
function lengthOf(inline: unknown): number {
  if (typeof inline === 'string') return inline.length;
  if (typeof inline !== 'object' || inline === null) return 0;
  if (Object.hasOwn(inline, 'pageNumber') || Object.hasOwn(inline, 'pageCount')) return TOKEN_LENGTH;
  const text: unknown = (inline as { text?: unknown }).text;
  return typeof text === 'string' ? text.length : 0;
}

/**
 * Refuses a copied paragraph with more inlines or more text than a check takes, before it is checked or any of
 * its text is read: the inlines are counted first, then their lengths are added up inline by inline, with a
 * checkpoint for each, until the cap is passed. Anything that is not a paragraph with a list of inlines is left to
 * `checkTextInput`.
 */
function refuseOverCaps(paragraph: unknown, checkpoint: () => void): void {
  if (typeof paragraph !== 'object' || paragraph === null || !Object.hasOwn(paragraph, 'content')) return;
  const content: unknown = (paragraph as { content: unknown }).content;
  if (!Array.isArray(content)) return;
  if (content.length > MAX_CHECK_INLINES) {
    throw new RenderError('LIMIT_EXCEEDED', `the paragraph has more than ${MAX_CHECK_INLINES} inlines`, {
      limit: 'maxCheckInlines',
      value: MAX_CHECK_INLINES,
    });
  }
  let length = 0;
  for (const inline of content) {
    checkpoint();
    length += lengthOf(inline);
    if (length > MAX_CHECK_LENGTH) {
      throw new RenderError('LIMIT_EXCEEDED', `the text is longer than ${MAX_CHECK_LENGTH} UTF-16 code units`, {
        limit: 'maxCheckLength',
        value: MAX_CHECK_LENGTH,
      });
    }
  }
}
