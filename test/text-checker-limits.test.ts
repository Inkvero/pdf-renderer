// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// createTextChecker: the bounds of a check (its caps, the input size, the time limit and the signal) and the shape
// of its input and options. Each cap refuses before the work it bounds.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createTextChecker, heading, pageNumber, paragraph, render, RenderError, text } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, TextChecker } from '../src/index.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';

type TextBlock = Extract<Block, { type: 'paragraph' | 'heading' }>;

const inter = basicFixture().fonts;
const MONO = 'DejaVu Sans Mono';
const mono: FontInput = { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') };
const HEBREW = 'Noto Sans Hebrew';
const hebrew: FontInput[] = [
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
  { family: HEBREW, weight: 700, style: 'normal', data: loadFont('NotoSansHebrew-Bold.ttf') },
];
const fontBytes = (fonts: FontInput[]): number => fonts.reduce((sum, font) => sum + font.data.byteLength, 0);

const STYLE: DocumentNode['style'] = { font: 'Inter', size: 10 };
const OPTIONS = { style: STYLE, lang: 'en' };
/** Drawn from DejaVu Sans Mono only: Inter has no glyph for it. */
const BOX = '☐';
/** In none of these fonts. */
const NOWHERE = '中';

/** A paragraph with any content, for input the types do not allow. */
const loose = (content: unknown[]): TextBlock => ({ type: 'paragraph', content }) as unknown as TextBlock;

const errorOf = (run: () => unknown): RenderError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const rejectionOf = async (run: () => Promise<unknown>): Promise<RenderError> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

/** A document holding `block` as its only content, in the style and language of `OPTIONS`. */
const documentOf = (block: Block): DocumentNode => ({
  meta: { title: 'Check', author: 'Example Author', lang: OPTIONS.lang, creationDate: '2026-12-01' },
  page: { width: 595.28, height: 841.89, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
  style: STYLE,
  content: [block],
});

/**
 * A signal that is never aborted and counts how often its `aborted` is read: once when the options are read, then
 * once at every checkpoint of the check.
 */
const countingSignal = (): { signal: AbortSignal; reads: () => number } => {
  let reads = 0;
  const signal = {
    addEventListener: () => {},
    removeEventListener: () => {},
    get aborted() {
      reads += 1;
      return false;
    },
  };
  return { signal: signal as unknown as AbortSignal, reads: () => reads };
};

/**
 * `target` behind a proxy that counts the reads of each of its keys and answers `later` for `key` from the second
 * read of it on: a value that changes once it has been read.
 */
const changingProxy = <T extends object>(target: T, key: string, later: unknown): { proxy: T; reads: (name: string) => number } => {
  const reads = new Map<PropertyKey, number>();
  const proxy = new Proxy(target, {
    get(on, name, receiver) {
      const n = (reads.get(name) ?? 0) + 1;
      reads.set(name, n);
      return name === key && n > 1 ? later : Reflect.get(on, name, receiver);
    },
  });
  return { proxy, reads: (name) => reads.get(name) ?? 0 };
};

/** A copy of `fields` whose `key` is a getter: the value of `fields` at its first read, `later` at every read after. */
const changingGetter = <T extends object>(fields: T, key: keyof T & string, later: unknown): { value: T; reads: () => number } => {
  let reads = 0;
  const value = { ...fields };
  Object.defineProperty(value, key, { enumerable: true, configurable: true, get: () => (reads++ === 0 ? fields[key] : later) });
  return { value, reads: () => reads };
};

/** What a check or a render gives: `'ok'`, or the code, details and message of its `RenderError`. */
type Verdict = 'ok' | { code: string; details: Record<string, unknown>; message: string };
const asVerdict = (error: unknown): Verdict => {
  expect(error).toBeInstanceOf(RenderError);
  const { code, details, message } = error as RenderError;
  return { code, details, message };
};
const verdictOf = (run: () => unknown): Verdict => {
  try {
    run();
    return 'ok';
  } catch (error) {
    return asVerdict(error);
  }
};
const renderVerdictOf = async (run: () => Promise<unknown>): Promise<Verdict> => {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return asVerdict(error);
  }
};
/** A check's verdict with its paths as render names them in the document of `documentOf`. */
const inDocument = (verdict: Verdict): Verdict => {
  if (verdict === 'ok') return verdict;
  const move = (path: string): string =>
    path.replace(/^paragraph/, 'content[0]').replace(/^options\.lang/, 'meta.lang').replace(/^options\.style/, 'style');
  const { path } = verdict.details;
  const details = typeof path === 'string' ? { ...verdict.details, path: move(path) } : verdict.details;
  return { ...verdict, message: move(verdict.message), details };
};

let interChecker: TextChecker | undefined;
const checker = async (): Promise<TextChecker> => (interChecker ??= await createTextChecker({ fonts: inter }));

describe('createTextChecker, caps', () => {
  it('takes 4,096 inlines and refuses one more before any inline is read or checked', async () => {
    const check = await checker();
    check.check(paragraph(Array.from({ length: 4_096 }, () => 'a')), OPTIONS);
    // The first inline has no glyph anywhere and the second is malformed: neither is reached.
    const content: unknown[] = [NOWHERE, { bogus: true }, ...Array.from({ length: 4_095 }, () => 'a')];
    const { signal, reads } = countingSignal();
    const error = errorOf(() => check.check(loose(content), { ...OPTIONS, signal }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxCheckInlines', value: 4_096 });
    // The signal read with the options, and the checkpoints of the copy (one per 1,024 values); none per inline.
    expect(reads()).toBeLessThan(10);
  });

  it('takes 16,384 code units of text and refuses one more before the text is checked', async () => {
    const check = await checker();
    check.check(paragraph(['a'.repeat(16_384)]), OPTIONS);
    check.check(paragraph(['a'.repeat(8_192), text('a'.repeat(8_192), { weight: 700 })]), OPTIONS);
    for (const content of [
      ['a'.repeat(16_385)],
      ['a'.repeat(8_192), text('a'.repeat(8_193), { weight: 700 })],
      // A character in no font first, and a malformed inline after the cap: the cap comes first.
      [`${NOWHERE}${'a'.repeat(16_384)}`],
      ['a'.repeat(16_385), { bogus: true }],
    ]) {
      const error = errorOf(() => check.check(loose(content), OPTIONS));
      expect(error.code).toBe('LIMIT_EXCEEDED');
      expect(error.details).toEqual({ limit: 'maxCheckLength', value: 16_384 });
    }
    // Before the style and the language are checked as well.
    const error = errorOf(() => check.check(paragraph(['a'.repeat(16_385)]), { style: { size: 10 } as DocumentNode['style'], lang: 'en_GB' }));
    expect(error.details).toEqual({ limit: 'maxCheckLength', value: 16_384 });
  });

  it('counts a page token as 3 code units', async () => {
    const check = await checker();
    check.check(paragraph(['a'.repeat(16_381), pageNumber()]), OPTIONS);
    const error = errorOf(() => check.check(paragraph(['a'.repeat(16_382), pageNumber()]), OPTIONS));
    expect(error.details).toEqual({ limit: 'maxCheckLength', value: 16_384 });
    // 4,095 tokens and 4,099 characters are 16,384 code units; one character more is over.
    const tokens = Array.from({ length: 4_095 }, () => pageNumber());
    check.check(paragraph(['a'.repeat(4_099), ...tokens]), OPTIONS);
    const over = errorOf(() => check.check(paragraph(['a'.repeat(4_100), ...tokens]), OPTIONS));
    expect(over.details).toEqual({ limit: 'maxCheckLength', value: 16_384 });
  });

  it('refuses a 16,384-unit string shared by reference across inlines before any work', async () => {
    const check = await checker();
    // Its first character is in no font: had the text been looked at, that would be the error.
    const shared = `${NOWHERE}${'a'.repeat(16_383)}`;
    const twice = countingSignal();
    const error = errorOf(() => check.check(paragraph([shared, shared]), { ...OPTIONS, signal: twice.signal }));
    expect(error.details).toEqual({ limit: 'maxCheckLength', value: 16_384 });
    // The signal with the options, then one checkpoint per inline of the cap pass: two.
    expect(twice.reads()).toBe(3);
    // Every use counts against maxInputBytes: the copy stops long before the 4,096th, with no checkpoint after it.
    const everywhere = countingSignal();
    const bytes = errorOf(() => check.check(paragraph(Array.from({ length: 4_096 }, () => shared)), { ...OPTIONS, signal: everywhere.signal }));
    expect(bytes.code).toBe('LIMIT_EXCEEDED');
    expect(bytes.details).toEqual({ limit: 'maxInputBytes', value: 8_000_000 });
    expect(everywhere.reads()).toBe(1);
  });

  it('counts the paragraph and its options against what the fonts leave of maxInputBytes', async () => {
    const fonts = fontBytes(inter);
    const roomy = await createTextChecker({ fonts: inter, limits: { maxInputBytes: fonts + 2_000 } });
    roomy.check(paragraph(['a'.repeat(1_000)]), OPTIONS);
    const tight = await createTextChecker({ fonts: inter, limits: { maxInputBytes: fonts + 500 } });
    const error = errorOf(() => tight.check(paragraph(['a'.repeat(1_000)]), OPTIONS));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxInputBytes', value: fonts + 500 });
    // The style is counted with the paragraph.
    const style = errorOf(() => tight.check(paragraph(['a']), { style: { ...STYLE, features: Array.from({ length: 100 }, () => 'liga') }, lang: 'en' }));
    expect(style.details).toEqual({ limit: 'maxInputBytes', value: fonts + 500 });
    // The fonts alone: refused when the checker is made, as render refuses them.
    const made = await rejectionOf(() => createTextChecker({ fonts: inter, limits: { maxInputBytes: fonts - 1 } }));
    const rendered = await rejectionOf(() => render(documentOf(paragraph(['a'])), { fonts: inter, limits: { maxInputBytes: fonts - 1 } }));
    expect(made.details).toEqual({ limit: 'maxInputBytes', value: fonts - 1 });
    expect([made.code, made.details]).toEqual([rendered.code, rendered.details]);
  });

  it('refuses more than 64 fonts and more than 8 fallback families as render does, before any font is read', async () => {
    const many = Array.from({ length: 65 }, () => ({ family: 'Inter', weight: 400, style: 'normal', data: 'unread' }) as unknown as FontInput);
    const fonts = await rejectionOf(() => createTextChecker({ fonts: many }));
    expect(fonts.code).toBe('LIMIT_EXCEEDED');
    expect(fonts.details).toEqual({ limit: 'maxFonts', value: 64 });
    const families = Array.from({ length: 9 }, (_, i) => `Family ${i}`);
    const fallback = await rejectionOf(() => createTextChecker({ fonts: inter, fallbackFonts: families }));
    const rendered = await rejectionOf(() => render(documentOf(paragraph(['a'])), { fonts: inter, fallbackFonts: families }));
    expect(fallback.code).toBe('DOCUMENT_INVALID');
    expect(fallback.details).toEqual({ path: 'options.fallbackFonts' });
    expect([fallback.code, fallback.details, fallback.message]).toEqual([rendered.code, rendered.details, rendered.message]);
  });

  it('bounds the pieces of a paragraph by maxItems, as render does', async () => {
    const block = paragraph([`a${BOX}`.repeat(300)]);
    const limited = await createTextChecker({ fonts: [...inter, mono], fallbackFonts: [MONO], limits: { maxItems: 500 } });
    const error = errorOf(() => limited.check(block, OPTIONS));
    const rendered = await rejectionOf(() => render(documentOf(block), { fonts: [...inter, mono], fallbackFonts: [MONO], limits: { maxItems: 500 } }));
    expect(error.code).toBe('LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxItems', value: 500 });
    expect([error.code, error.details, error.message]).toEqual([rendered.code, rendered.details, rendered.message]);
    const unlimited = await createTextChecker({ fonts: [...inter, mono], fallbackFonts: [MONO] });
    unlimited.check(block, OPTIONS);
  });
});

describe('createTextChecker, time limit and signal', () => {
  it('stops with ABORTED before any work when the signal is already aborted', async () => {
    const check = await checker();
    const controller = new AbortController();
    controller.abort();
    let read = 0;
    const watched = {
      type: 'paragraph',
      get content() {
        read += 1;
        return [NOWHERE];
      },
    } as unknown as TextBlock;
    const error = errorOf(() => check.check(watched, { ...OPTIONS, signal: controller.signal }));
    expect(error.code).toBe('ABORTED');
    expect(error.message).toBe('the check was aborted');
    expect(read).toBe(0);
    // A malformed paragraph and style are not looked at either.
    const malformed = errorOf(() => check.check(loose([{ bogus: true }]), { style: {} as DocumentNode['style'], lang: '', signal: controller.signal }));
    expect(malformed.code).toBe('ABORTED');
    const made = await rejectionOf(() => createTextChecker({ fonts: inter, signal: controller.signal }));
    expect(made.code).toBe('ABORTED');
    expect(made.message).toBe('the check was aborted');
  });

  it('stops a large paragraph with TIMEOUT on a tiny time limit', async () => {
    const check = await checker();
    const large = paragraph(Array.from({ length: 4_096 }, (_, i) => (i % 2 === 0 ? 'abcd' : text('abcd', { weight: 700 }))));
    const error = errorOf(() => check.check(large, { ...OPTIONS, timeoutMs: 0.000_001 }));
    expect(error.code).toBe('TIMEOUT');
    expect(error.message).toContain('the check took');
    const made = await rejectionOf(() => createTextChecker({ fonts: inter, timeoutMs: 0.000_001 }));
    expect(made.code).toBe('TIMEOUT');
  });

  it('checks a Hebrew word of 4,096 inlines under a style with 100,000 features within 100 ms', async () => {
    const check = await createTextChecker({ fonts: [...inter, ...hebrew] });
    // Every inline takes the style's one `features` array, and neighbouring runs are compared at each of the 4,095
    // boundaries inside the word: a comparison entry by entry would cost 4,095 x 100,000 twice over.
    const style = { font: HEBREW, size: 10, features: Array.from({ length: 100_000 }, () => 'tnum') };
    const word = paragraph(Array.from({ length: 4_096 }, () => 'אבגד'));
    check.check(word, { style, lang: 'he' });
    let best = Infinity;
    for (let i = 0; i < 5; i += 1) {
      const started = performance.now();
      check.check(word, { style, lang: 'he' });
      best = Math.min(best, performance.now() - started);
    }
    console.info(`a Hebrew word of 4,096 inlines, 100,000 features in the style: ${best.toFixed(2)} ms (best of 5)`);
    expect(best).toBeLessThan(100);
  });
});

describe('createTextChecker, options', () => {
  it('refuses unknown keys, assets among them, as render refuses an unknown option', async () => {
    const assets = await rejectionOf(() => createTextChecker({ fonts: inter, assets: {} } as never));
    expect(assets.code).toBe('DOCUMENT_INVALID');
    expect(assets.details).toEqual({ path: 'options.assets' });
    expect(assets.message).toBe('options.assets: unknown option');
    const bogus = await rejectionOf(() => createTextChecker({ fonts: inter, bogus: 1 } as never));
    const rendered = await rejectionOf(() => render(documentOf(paragraph(['a'])), { fonts: inter, bogus: 1 } as never));
    expect([bogus.code, bogus.details, bogus.message]).toEqual([rendered.code, rendered.details, rendered.message]);
    const symbol = await rejectionOf(() => createTextChecker({ fonts: inter, [Symbol('extra')]: 1 } as never));
    expect(symbol.details).toEqual({ path: 'options.Symbol(extra)' });
    const notAnObject = await rejectionOf(() => createTextChecker(null as never));
    expect(notAnObject.details).toEqual({ path: 'options' });
  });

  it('refuses unknown keys in the options of a check, the fonts and assets among them', async () => {
    const check = await checker();
    for (const key of ['assets', 'fonts', 'fallbackFonts', 'limits', 'bogus']) {
      const error = errorOf(() => check.check(paragraph(['a']), { ...OPTIONS, [key]: {} } as never));
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details).toEqual({ path: `options.${key}` });
      expect(error.message).toBe(`options.${key}: unknown option`);
    }
    for (const options of [undefined, null, [], 'en']) {
      const error = errorOf(() => check.check(paragraph(['a']), options as never));
      expect(error.details).toEqual({ path: 'options' });
    }
  });

  it('refuses a block that is not a paragraph or a heading at paragraph.type', async () => {
    const check = await checker();
    check.check(heading(1, ['Title']), OPTIONS);
    const blocks: unknown[] = [
      { type: 'table', columns: [{ fr: 1 }], rows: [] },
      { type: 'section', content: [] },
      { type: 'group', content: [paragraph(['a'])] },
      { type: 'Paragraph', content: ['a'] },
    ];
    for (const block of blocks) {
      const error = errorOf(() => check.check(block as TextBlock, OPTIONS));
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details).toEqual({ path: 'paragraph.type' });
    }
    expect(errorOf(() => check.check({ content: ['a'] } as unknown as TextBlock, OPTIONS)).message).toBe('paragraph.type: is required');
    for (const block of ['text', ['a'], null, undefined]) {
      const error = errorOf(() => check.check(block as unknown as TextBlock, OPTIONS));
      expect(error.details).toEqual({ path: 'paragraph' });
    }
  });

  it('roots its paths at paragraph, options.style and options.lang, with the messages of validateDocument', async () => {
    const check = await checker();
    const cases: [TextBlock, { style?: unknown; lang?: unknown }, string][] = [
      [loose(['a', { text: 'b', weight: 500 }]), OPTIONS, 'paragraph.content[1].weight'],
      [loose(['a', 7]), OPTIONS, 'paragraph.content[1]'],
      [{ type: 'heading', level: 3, content: ['a'] } as unknown as TextBlock, OPTIONS, 'paragraph.level'],
      [{ type: 'paragraph', content: ['a'], margin: 1 } as unknown as TextBlock, OPTIONS, 'paragraph.margin'],
      [{ type: 'paragraph' } as unknown as TextBlock, OPTIONS, 'paragraph.content'],
      [paragraph(['a']), { lang: 'en' }, 'options.style'],
      [paragraph(['a']), { style: { size: 10 }, lang: 'en' }, 'options.style.font'],
      [paragraph(['a']), { style: { ...STYLE, margin: 1 }, lang: 'en' }, 'options.style.margin'],
      [paragraph(['a']), { style: { ...STYLE, leading: 'tight' }, lang: 'en' }, 'options.style.leading'],
      [paragraph(['a']), { style: { ...STYLE, lang: 'en_GB' }, lang: 'en' }, 'options.style.lang'],
      [paragraph(['a']), { style: STYLE }, 'options.lang'],
      [paragraph(['a']), { style: STYLE, lang: 'en_GB' }, 'options.lang'],
      [paragraph(['a']), { style: STYLE, lang: 42 }, 'options.lang'],
    ];
    for (const [block, options, path] of cases) {
      const error = errorOf(() => check.check(block, options as never));
      expect(error.code).toBe('DOCUMENT_INVALID');
      expect(error.details).toEqual({ path });
      expect(error.message.startsWith(`${path}: `)).toBe(true);
    }
    // The same message as render's, with the path of the block in the document.
    const block = loose(['a', { text: 'b', weight: 500 }]);
    const checked = errorOf(() => check.check(block, OPTIONS));
    const rendered = await rejectionOf(() => render(documentOf(block), { fonts: inter }));
    expect(rendered.details).toEqual({ path: 'content[0].content[1].weight' });
    expect(checked.message.replace('paragraph.', '')).toBe(rendered.message.replace('content[0].', ''));
  });

  it('names where a getter in the input throws, rooted the same way', async () => {
    const check = await checker();
    const throwing = { type: 'paragraph', content: [{ get text() { throw new Error('no'); } }] } as unknown as TextBlock;
    const inParagraph = errorOf(() => check.check(throwing, OPTIONS));
    expect([inParagraph.code, inParagraph.details]).toEqual(['DOCUMENT_INVALID', { path: 'paragraph.content[0].text' }]);
    const style = { font: 'Inter', get size() { throw new Error('no'); } };
    const inStyle = errorOf(() => check.check(paragraph(['a']), { style: style as DocumentNode['style'], lang: 'en' }));
    expect([inStyle.code, inStyle.details]).toEqual(['DOCUMENT_INVALID', { path: 'options.style.size' }]);
    const options = { style: STYLE, get lang(): string { throw new Error('no'); } };
    const inOptions = errorOf(() => check.check(paragraph(['a']), options));
    expect([inOptions.code, inOptions.details]).toEqual(['DOCUMENT_INVALID', { path: 'options.lang' }]);
  });

  it('roots the paths of the rules of right-to-left text at paragraph', async () => {
    const check = await createTextChecker({ fonts: [...inter, ...hebrew] });
    const hebrewStyle = { style: { font: HEBREW, size: 10 }, lang: 'he' };
    // A direction override next to Hebrew: refused for the block.
    const override = paragraph(['שלום ‮abc']);
    const checked = errorOf(() => check.check(override, hebrewStyle));
    expect(checked.code).toBe('MISSING_GLYPH');
    expect(checked.details).toMatchObject({ reason: 'direction override', path: 'paragraph' });
    // A style change inside a Hebrew word: refused at the inline.
    const word = paragraph(['של', text('ום', { weight: 700 })]);
    const split = errorOf(() => check.check(word, hebrewStyle));
    expect([split.code, split.details]).toEqual(['DOCUMENT_INVALID', { path: 'paragraph.content[1]' }]);
  });
});

describe('createTextChecker, values that change between reads', () => {
  /**
   * The parts of one check, one value in them changing after its first read, built anew for each use: the paragraph,
   * the style, the language, and `hold`, which makes the object that holds the language (the options of a check, the
   * `meta` of a document); `reads` counts the reads of the values that may change.
   */
  interface Parts {
    block: unknown;
    style: unknown;
    lang: string;
    hold?: (fields: Record<string, unknown>) => object;
    reads: () => number[];
  }
  /** What is read in each place, at the first read or at the reads after; `style` after it holds the one field that changes. */
  interface Values {
    text: unknown;
    content: unknown[];
    style: Record<string, unknown>;
    lang: string;
  }
  const FORM = 'Registration form';
  const asGiven = (fields: Record<string, unknown>): object => fields;

  const checkParts = (check: TextChecker, parts: Parts): Verdict =>
    verdictOf(() => check.check(parts.block as TextBlock, (parts.hold ?? asGiven)({ style: parts.style, lang: parts.lang }) as never));
  const renderParts = (parts: Parts): Promise<Verdict> => {
    const document = documentOf(parts.block as Block);
    const meta = (parts.hold ?? asGiven)({ ...document.meta, lang: parts.lang });
    return renderVerdictOf(() => render({ ...document, style: parts.style, meta } as DocumentNode, { fonts: inter }));
  };

  /**
   * In each place a value can change: the text of an inline (a getter), the content of the paragraph and a field of
   * the style (proxies), the language (a getter on the options of a check, on the `meta` of a document).
   */
  const changeOf = (first: Values, later: Values): [string, () => Parts][] => [
    [
      'the text of an inline',
      () => {
        const inline = changingGetter({ text: first.text, weight: 700 }, 'text', later.text);
        return { block: loose([`${FORM}: `, inline.value]), style: STYLE, lang: 'en', reads: () => [inline.reads()] };
      },
    ],
    [
      'the content of the paragraph',
      () => {
        const block = changingProxy({ type: 'paragraph', content: first.content }, 'content', later.content);
        return { block: block.proxy, style: STYLE, lang: 'en', reads: () => [block.reads('type'), block.reads('content')] };
      },
    ],
    [
      'a field of the style',
      () => {
        const [key, value] = Object.entries(later.style)[0]!;
        const style = changingProxy({ ...first.style }, key, value);
        return { block: paragraph([FORM]), style: style.proxy, lang: 'en', reads: () => [style.reads('font'), style.reads('size')] };
      },
    ],
    [
      'the language',
      () => {
        let held: { reads: () => number } | undefined;
        return {
          block: paragraph([FORM]),
          style: STYLE,
          lang: first.lang,
          hold: (fields) => (held = changingGetter(fields, 'lang', later.lang)).value,
          reads: () => [held?.reads() ?? 0],
        };
      },
    ],
  ];

  it('reads each value once: one that is accepted at its first read and refused after is accepted, as render accepts it', async () => {
    const check = await checker();
    const first: Values = { text: 'Name and address', content: [FORM], style: { font: 'Inter', size: 10 }, lang: 'en' };
    const later: Values = { text: NOWHERE, content: [NOWHERE], style: { font: 'Courier' }, lang: 'en_GB' };
    // Each value read after the first, given alone and unchanging, is refused: a name in no font, a paragraph of a
    // character in no font, a family that is not registered, a malformed language.
    const after = { ...later, style: { ...first.style, ...later.style } };
    for (const [what, make] of changeOf(after, after)) expect(checkParts(check, make()), what).not.toBe('ok');
    for (const [what, make] of changeOf(first, later)) {
      const checked = make();
      expect(checkParts(check, checked), what).toBe('ok');
      expect(checked.reads().every((n) => n === 1), `${what}: read ${checked.reads().join(', ')} times`).toBe(true);
      const rendered = make();
      expect(await renderParts(rendered), what).toBe('ok');
      expect(rendered.reads().every((n) => n === 1), `${what}: read ${rendered.reads().join(', ')} times by render`).toBe(true);
    }
  });

  it('reads each value once: one that is refused at its first read and accepted after is refused for it, as render refuses it', async () => {
    const check = await checker();
    const first: Values = { text: NOWHERE, content: [7], style: { font: 'Inter', size: 'large' }, lang: 'en_GB' };
    const later: Values = { text: 'Name and address', content: [FORM], style: { size: 10 }, lang: 'en' };
    // Each value read after the first, given alone and unchanging, is accepted.
    const after = { ...later, style: { ...first.style, ...later.style } };
    for (const [what, make] of changeOf(after, after)) expect(checkParts(check, make()), what).toBe('ok');
    const expected: Record<string, Partial<RenderError>> = {
      'the text of an inline': { code: 'MISSING_GLYPH', details: { char: 'U+4E2D', font: 'Inter-700-normal' } },
      'the content of the paragraph': { code: 'DOCUMENT_INVALID', details: { path: 'paragraph.content[0]' } },
      'a field of the style': { code: 'DOCUMENT_INVALID', details: { path: 'options.style.size' } },
      'the language': { code: 'DOCUMENT_INVALID', details: { path: 'options.lang' } },
    };
    for (const [what, make] of changeOf(first, later)) {
      const checked = make();
      const verdict = checkParts(check, checked);
      expect(verdict, what).toMatchObject(expected[what]!);
      expect(checked.reads().every((n) => n === 1), `${what}: read ${checked.reads().join(', ')} times`).toBe(true);
      const rendered = make();
      expect(await renderParts(rendered), what).toEqual(inDocument(verdict));
      expect(rendered.reads().every((n) => n === 1), `${what}: read ${rendered.reads().join(', ')} times by render`).toBe(true);
    }
    // Over the cap at its first read and short after: refused for the cap, which render does not have.
    const block = changingProxy({ type: 'paragraph', content: ['a'.repeat(16_385)] }, 'content', [FORM]);
    const over = errorOf(() => check.check(block.proxy as TextBlock, OPTIONS));
    expect([over.code, over.details]).toEqual(['LIMIT_EXCEEDED', { limit: 'maxCheckLength', value: 16_384 }]);
    expect([block.reads('type'), block.reads('content')]).toEqual([1, 1]);
  });
});

describe('the module of the check', () => {
  it('defines no character class, regular expression or code point', () => {
    const source = readFileSync(new URL('../src/check-text.ts', import.meta.url), 'utf8');
    for (const word of ['RegExp', 'codePointAt', 'charCodeAt', 'fromCodePoint', 'fromCharCode', '\\u', '\\x', '\\p{', '0x', 'U+', '.test(', '.exec(', '.match', '.replace', '.search(', '.split(']) {
      expect(source, word).not.toContain(word);
    }
    // Without comments and strings, no slash is left: no regular expression literal (and no division).
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
      .replace(/`(?:[^`\\]|\\.)*`/g, '``');
    expect(code).not.toContain('/');
  });
});
