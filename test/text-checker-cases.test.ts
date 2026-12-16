// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The text checker on the cases that matter in a form: an emoji typed into an answer, a private-use character,
// a direction override in a name, a script no font has. Each is placed in a paragraph, a table cell, a checkbox
// label and a footer band, with and without fallback fonts. The check must equal `render` on a document that
// holds the same paragraph, and the error is pinned. The last two groups hold the fallback order and the face
// that a weight or an italic selects.

import { describe, expect, it } from 'vitest';
import { RenderError, createTextChecker, render } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, Inline, ParagraphStyle } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';
import { scaledFont } from './support/scaled-fonts.ts';

type Where = 'paragraph' | 'table cell' | 'checkbox label' | 'footer band';
const WHERE: Where[] = ['paragraph', 'table cell', 'checkbox label', 'footer band'];

const face = (family: string, weight: 400 | 600 | 700, style: 'normal' | 'italic', file: string, drop?: string[]): FontInput => ({
  family,
  weight,
  style,
  data: drop ? scaledFont(loadFont(file), { drop }) : loadFont(file),
});

/** The four faces of Inter, each with the characters in `drops` taken out of its character map. */
const inter = (drops: { 400?: string[]; 600?: string[]; 700?: string[]; italic?: string[] } = {}): FontInput[] => [
  face('Inter', 400, 'normal', 'Inter-Regular.ttf', drops[400]),
  face('Inter', 600, 'normal', 'Inter-SemiBold.ttf', drops[600]),
  face('Inter', 700, 'normal', 'Inter-Bold.ttf', drops[700]),
  face('Inter', 400, 'italic', 'Inter-Italic.ttf', drops.italic),
];
const fallbacks = (): FontInput[] => [
  face('DejaVu Sans Mono', 400, 'normal', 'DejaVuSansMono.ttf'),
  face('Noto Sans Hebrew', 400, 'normal', 'NotoSansHebrew-Regular.ttf'),
  face('Noto Sans Arabic', 400, 'normal', 'NotoSansArabic-Regular.ttf'),
];
const FALLBACK_FAMILIES = ['DejaVu Sans Mono', 'Noto Sans Hebrew', 'Noto Sans Arabic'];

interface Options {
  fonts: FontInput[];
  fallbackFonts?: string[];
}
const withFallbacks = (): Options => ({ fonts: [...inter(), ...fallbacks()], fallbackFonts: FALLBACK_FAMILIES });
const withoutFallbacks = (): Options => ({ fonts: inter() });

type Paragraph = Block & { type: 'paragraph' | 'heading' };
interface Placed {
  document: DocumentNode;
  /** What the check is given: the paragraph as the document holds it (a label as a paragraph of its own). */
  paragraph: Paragraph;
  style: DocumentNode['style'];
  lang: string;
}

/** A document that holds `content` in `where`, in a made-up shop's order form. */
const place = (where: Where, content: Inline[], style: ParagraphStyle = {}, docStyle: Partial<DocumentNode['style']> = {}, level?: 1 | 2): Placed => {
  const paragraph: Paragraph = level ? { type: 'heading', level, content, ...style } : { type: 'paragraph', content, ...style };
  const label = where === 'checkbox label';
  const block: Block = label ? { type: 'checkbox', label: content } : paragraph;
  const documentStyle = { font: 'Inter', size: 11, ...docStyle };
  const page = { width: 400, height: 500, margins: { top: 80, right: 40, bottom: 80, left: 40 } };
  const meta = { title: 'Order form', author: 'Example Shop', lang: 'en', creationDate: '2026-12-01' };
  const filler: Block = { type: 'spacer', height: 10 };
  const document: DocumentNode =
    where === 'footer band'
      ? { meta, page: { ...page, footer: { content: [block] } }, style: documentStyle, content: [filler] }
      : where === 'table cell'
        ? { meta, page, style: documentStyle, content: [{ type: 'table', columns: [{ width: 300 }], rows: [[block]] }] }
        : { meta, page, style: documentStyle, content: [block] };
  return { document, paragraph: label ? { type: 'paragraph', content } : paragraph, style: documentStyle, lang: 'en' };
};

/** What is compared: the code and the details named for it, never the message, and for a path only that it is there. */
type Verdict = 'accepted' | Record<string, unknown>;
const verdictOf = (error: unknown): Verdict => {
  expect(error).toBeInstanceOf(RenderError);
  const { code, details } = error as RenderError;
  switch (code) {
    case 'MISSING_GLYPH':
      return { code, char: details.char, reason: details.reason, font: details.font, path: typeof details.path === 'string' };
    case 'DOCUMENT_INVALID':
      return { code, family: details.family, weight: details.weight, italic: details.italic, path: typeof details.path === 'string' };
    case 'LIMIT_EXCEEDED':
      return { code, limit: details.limit, value: details.value };
    default:
      return { code, details };
  }
};

const renderVerdict = async (placed: Placed, options: Options): Promise<Verdict> => {
  try {
    await render(placed.document, options);
    return 'accepted';
  } catch (error) {
    return verdictOf(error);
  }
};
const checkVerdict = async (placed: Placed, options: Options): Promise<{ verdict: Verdict; error?: RenderError }> => {
  const checker = await createTextChecker(options);
  try {
    checker.check(placed.paragraph, { style: placed.style, lang: placed.lang });
    return { verdict: 'accepted' };
  } catch (error) {
    return { verdict: verdictOf(error), error: error as RenderError };
  }
};

/** `render` gives `expected`, and the check gives the same. */
const expectSame = async (placed: Placed, options: Options, expected: Verdict): Promise<void> => {
  expect(await renderVerdict(placed, options), 'render').toEqual(expected);
  expect((await checkVerdict(placed, options)).verdict, 'check').toEqual(expected);
};

const glyph = (char: string, font = 'Inter-400-normal', reason?: string): Verdict => ({
  code: 'MISSING_GLYPH',
  char,
  font,
  reason,
  path: false,
});

describe('the four cases of a form, in a paragraph, a table cell, a checkbox label and a footer band', () => {
  for (const where of WHERE) {
    describe(where, () => {
      describe('an emoji typed into an answer', () => {
        const content = ['Name: Ada \u{1f600}'];
        it('is refused in the face of the text, with fallback fonts', async () => {
          await expectSame(place(where, content), withFallbacks(), glyph('U+1F600'));
        });
        it('is refused in the face of the text, without fallback fonts', async () => {
          await expectSame(place(where, content), withoutFallbacks(), glyph('U+1F600'));
        });
        it('is refused when it follows a variation selector, which is removed', async () => {
          await expectSame(place(where, ['Name: Ada \u{1f600}\ufe0f']), withFallbacks(), glyph('U+1F600'));
        });
        it('is accepted as a ballot box with U+FE0F when a fallback draws the box', async () => {
          await expectSame(place(where, ['Newsletter ☑\ufe0f']), withFallbacks(), 'accepted');
        });
        it('is refused as a ballot box without fallback fonts', async () => {
          await expectSame(place(where, ['Newsletter ☑\ufe0f']), withoutFallbacks(), glyph('U+2611'));
        });
      });

      describe('a private-use character in an order form', () => {
        const content = ['Blue notebook \ue000 x 3'];
        for (const [name, options] of [['with', withFallbacks()], ['without', withoutFallbacks()]] as const) {
          it(`is refused with the reason 'private use', ${name} fallback fonts`, async () => {
            await expectSame(place(where, content), options, glyph('U+E000', 'Inter-400-normal', 'private use'));
          });
        }
      });

      describe('a direction override in a name', () => {
        const hebrew = '\u05e9\u05dc\u05d5\u05dd';
        for (const [name, options] of [['with', withFallbacks()], ['without', withoutFallbacks()]] as const) {
          it(`next to Hebrew is refused with the reason 'direction override' and a path, ${name} fallback fonts`, async () => {
            const placed = place(where, [`${hebrew} \u202eAda Lovelace`]);
            await expectSame(placed, options, { code: 'MISSING_GLYPH', char: 'U+202E', reason: 'direction override', font: undefined, path: true });
            // The check's path starts at the paragraph it was given.
            expect((await checkVerdict(placed, options)).error?.details.path).toBe('paragraph');
          });
          it(`alone is an ordinary character, refused in the face of the text, ${name} fallback fonts`, async () => {
            await expectSame(place(where, ['Ada \u202eLovelace']), options, glyph('U+202E'));
          });
        }
      });

      describe('a script no font has, in the closing line of a business letter', () => {
        for (const [name, options] of [['with', withFallbacks()], ['without', withoutFallbacks()]] as const) {
          it(`a Thai word is refused with no reason, ${name} fallback fonts`, async () => {
            await expectSame(place(where, ['Yours sincerely, ขอบค\u0e38ณ']), options, glyph('U+0E02'));
          });
          it(`a CJK ideograph is refused with no reason, ${name} fallback fonts`, async () => {
            await expectSame(place(where, ['Yours sincerely, 中']), options, glyph('U+4E2D'));
          });
          it(`a Syriac letter is refused as a script that is not accepted, ${name} fallback fonts`, async () => {
            await expectSame(place(where, ['Yours sincerely, \u0710']), options, {
              code: 'MISSING_GLYPH',
              char: 'U+0710',
              reason: 'script not accepted',
              font: undefined,
              path: true,
            });
          });
        }
      });
    });
  }
});

describe('the fallback order is applied as in render', () => {
  const symbols = (drop: string[] = ['☃']): FontInput => face('Symbols', 400, 'normal', 'DejaVuSansMono.ttf', drop);
  const arabic = face('Noto Sans Arabic', 400, 'normal', 'NotoSansArabic-Regular.ttf');
  const hebrewFace = face('Noto Sans Hebrew', 400, 'normal', 'NotoSansHebrew-Regular.ttf');

  /** Default-ignorable characters that a fallback has glyphs for: DejaVu Sans Mono has the byte order mark, Noto Sans Hebrew the grapheme joiner. */
  const IGNORABLE: [string, string][] = [
    ['\ufeff', 'U+FEFF'],
    ['\u034f', 'U+034F'],
  ];

  for (const where of WHERE) {
    describe(where, () => {
      it('takes a character from a symbols fallback that stands before the others', async () => {
        const options = { fonts: [...inter(), symbols(), arabic, hebrewFace], fallbackFonts: ['Symbols', 'Noto Sans Arabic', 'Noto Sans Hebrew'] };
        await expectSame(place(where, ['Done ✔ and ☐ and ♠']), options, 'accepted');
        await expectSame(place(where, ['Done ✔']), withoutFallbacks(), glyph('U+2714'));
      });

      it('takes a character from a later fallback when the earlier ones lack it', async () => {
        const options = { fonts: [...inter(), symbols(['✔']), arabic, face('Backup', 400, 'normal', 'DejaVuSansMono.ttf')], fallbackFonts: ['Symbols', 'Noto Sans Arabic', 'Backup'] };
        await expectSame(place(where, ['Done ✔']), options, 'accepted');
        const missing = { fonts: [...inter(), symbols(['✔']), arabic], fallbackFonts: ['Symbols', 'Noto Sans Arabic'] };
        await expectSame(place(where, ['Done ✔']), missing, glyph('U+2714'));
      });

      it('does not take a default-ignorable character from any fallback, even one that has a glyph for it', async () => {
        for (const [ch, code] of IGNORABLE) {
          // Inter is given without it, so that only a fallback could draw it.
          const options = { fonts: [...inter({ 400: [ch] }), ...fallbacks()], fallbackFonts: FALLBACK_FAMILIES };
          await expectSame(place(where, [`Ada${ch}Lovelace`]), options, glyph(code));
        }
      });

      it('takes Hebrew from a Hebrew fallback and refuses it when there is none', async () => {
        await expectSame(place(where, ['Name: \u05e9\u05dc\u05d5\u05dd ☑']), withFallbacks(), 'accepted');
        const noHebrew = { fonts: [...inter(), symbols(), arabic], fallbackFonts: ['Symbols', 'Noto Sans Arabic'] };
        await expectSame(place(where, ['Name: \u05e9\u05dc\u05d5\u05dd']), noHebrew, glyph('U+05E9'));
      });
    });
  }
});

describe('the weight and the italic select the face as render does', () => {
  // Each face lacks one character the face of weight 400 has: 600 lacks ä, 700 lacks ö, the italic lacks ß.
  const gapped = (): Options => ({ fonts: inter({ 600: ['ä'], 700: ['ö'], italic: ['ß'] }) });
  const WORD = { ö: 'Löwe', ä: 'Bär', ß: 'Straße' };

  for (const where of WHERE) {
    const label = where === 'checkbox label';
    describe(where, () => {
      it('uses the face of weight 700 for an inline of weight 700, and that of weight 400 beside it', async () => {
        await expectSame(place(where, [{ text: WORD.ö, weight: 700 }]), gapped(), glyph('U+00F6', 'Inter-700-normal'));
        await expectSame(place(where, [WORD.ö]), gapped(), 'accepted');
        await expectSame(place(where, [{ text: WORD.ä, weight: 600 }]), gapped(), glyph('U+00E4', 'Inter-600-normal'));
        await expectSame(place(where, [{ text: WORD.ä, weight: 700 }]), gapped(), 'accepted');
      });

      it('uses the italic face for an inline in italic', async () => {
        await expectSame(place(where, [{ text: WORD.ß, italic: true }]), gapped(), glyph('U+00DF', 'Inter-400-italic'));
        await expectSame(place(where, [WORD.ß]), gapped(), 'accepted');
      });

      it('takes the weight from the document style', async () => {
        await expectSame(place(where, [WORD.ö], {}, { weight: 700 }), gapped(), glyph('U+00F6', 'Inter-700-normal'));
        await expectSame(place(where, [WORD.ß], {}, { italic: true }), gapped(), glyph('U+00DF', 'Inter-400-italic'));
      });

      it('lets an inline of weight 400 override the document style', async () => {
        await expectSame(place(where, [{ text: WORD.ö, weight: 400 }], {}, { weight: 700 }), gapped(), 'accepted');
      });

      if (!label) {
        it('takes the weight and the italic from the paragraph', async () => {
          await expectSame(place(where, [WORD.ö], { weight: 700 }), gapped(), glyph('U+00F6', 'Inter-700-normal'));
          await expectSame(place(where, [WORD.ä], { weight: 600 }), gapped(), glyph('U+00E4', 'Inter-600-normal'));
          await expectSame(place(where, [WORD.ß], { italic: true }), gapped(), glyph('U+00DF', 'Inter-400-italic'));
          await expectSame(place(where, [WORD.ö], { weight: 400 }), gapped(), 'accepted');
        });

        it('uses the face of weight 700 for a heading of level 1 and 600 for level 2', async () => {
          await expectSame(place(where, [WORD.ö], {}, {}, 1), gapped(), glyph('U+00F6', 'Inter-700-normal'));
          await expectSame(place(where, [WORD.ä], {}, {}, 2), gapped(), glyph('U+00E4', 'Inter-600-normal'));
          await expectSame(place(where, [WORD.ä], {}, {}, 1), gapped(), 'accepted');
          await expectSame(place(where, [WORD.ö], {}, {}, 2), gapped(), 'accepted');
        });

        it('draws the inlines of a heading in their own face, whatever the heading looks up', async () => {
          await expectSame(place(where, [{ text: WORD.ö, weight: 400 }], {}, {}, 1), gapped(), 'accepted');
          await expectSame(place(where, [{ text: WORD.ö, weight: 700 }], {}, {}, 2), gapped(), glyph('U+00F6', 'Inter-700-normal'));
        });

        it('refuses a heading whose face is not among the fonts, even when its inlines set another weight', async () => {
          const without700 = { fonts: inter().filter((font) => font.weight !== 700) };
          const expected = { code: 'DOCUMENT_INVALID', family: 'Inter', weight: 700, italic: false, path: false };
          await expectSame(place(where, [{ text: 'Order', weight: 400 }], {}, {}, 1), without700, expected);
          // A heading that sets its own weight looks up that weight.
          await expectSame(place(where, ['Order'], { weight: 600 }, {}, 1), without700, 'accepted');
          const without600 = { fonts: inter().filter((font) => font.weight !== 600) };
          await expectSame(place(where, ['Order'], {}, {}, 2), without600, { ...expected, weight: 600 });
        });
      }

      it('refuses a face that is not among the fonts, with its family, weight and italic', async () => {
        await expectSame(place(where, [{ text: 'Order', weight: 600, italic: true }]), withoutFallbacks(), {
          code: 'DOCUMENT_INVALID',
          family: 'Inter',
          weight: 600,
          italic: true,
          path: false,
        });
      });
    });
  }
});

describe('the language of the paragraph', () => {
  // A Hebrew word cut in two inlines that differ only by `lang`. Whether they differ depends on the language the
  // paragraph inherits: the word is one style only when the language of the second inline is the inherited one.
  const word: Inline[] = ['\u05e9\u05dc\u05d5', { text: '\u05dd', lang: 'en' }];
  const paragraph: Paragraph = { type: 'paragraph', content: word };
  const pageSetup = { width: 400, height: 500, margins: { top: 60, right: 40, bottom: 60, left: 40 } };
  const documentOf = (meta: string, style: DocumentNode['style'], inSection: boolean): DocumentNode => ({
    meta: { title: 'Registration form', author: 'Example Club', lang: meta, creationDate: '2026-12-01' },
    page: pageSetup,
    style,
    content: inSection ? [{ type: 'section', lang: 'en', content: [paragraph] }] : [paragraph],
  });
  const refused = { code: 'DOCUMENT_INVALID', family: undefined, weight: undefined, italic: undefined, path: true };

  const checkWith = async (style: DocumentNode['style'], lang: string): Promise<Verdict> => {
    const checker = await createTextChecker(withFallbacks());
    try {
      checker.check(paragraph, { style, lang });
      return 'accepted';
    } catch (error) {
      return verdictOf(error);
    }
  };
  const renderOf = async (document: DocumentNode): Promise<Verdict> => {
    try {
      await render(document, withFallbacks());
      return 'accepted';
    } catch (error) {
      return verdictOf(error);
    }
  };

  it('is that of the section, passed as the language of the style, under a document style that has one', async () => {
    const style = { font: 'Inter', size: 11, lang: 'de' };
    // In the section the paragraph is in English, so the second inline does not differ from the first.
    expect(await renderOf(documentOf('de', style, true))).toBe('accepted');
    expect(await checkWith({ ...style, lang: 'en' }, 'de')).toBe('accepted');
    // Passed as `lang`, the English of the section loses against the German of the style, as `meta.lang` does in a render.
    expect(await checkWith(style, 'en')).toEqual(refused);
    // Without the section the paragraph is in German and the word is cut by the change of language.
    expect(await renderOf(documentOf('de', style, false))).toEqual(refused);
    expect(await checkWith(style, 'de')).toEqual(refused);
  });

  it('is that of the style when the style has one, and `lang` of the document when it has none', async () => {
    // The style says English, the document German: a render takes the style.
    const style = { font: 'Inter', size: 11, lang: 'en' };
    expect(await renderOf(documentOf('de', style, false))).toBe('accepted');
    expect(await checkWith(style, 'de')).toBe('accepted');
    // Without a language in the style, the language of the document is the one: German, so the word is cut.
    const plain = { font: 'Inter', size: 11 };
    expect(await renderOf(documentOf('de', plain, false))).toEqual(refused);
    expect(await checkWith(plain, 'de')).toEqual(refused);
    // And English as the language of the document gives the word whole.
    expect(await renderOf(documentOf('en', plain, false))).toBe('accepted');
    expect(await checkWith(plain, 'en')).toBe('accepted');
  });
});
