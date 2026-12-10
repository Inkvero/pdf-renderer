// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The variation selectors U+FE0E and U+FE0F are removed from text where it enters layout. The invariant: a
// document with them renders the same bytes as the same document with them removed from every text, or
// fails with the same error. Checked on generated documents (paragraphs, headings, table cells in auto and
// fractional columns, check box labels, headers and footers; hyphenation on and off; Inter alone and with a
// fallback font), with selectors at random places, and on two texts where they once changed line breaks.

import { describe, expect, it } from 'vitest';
import { FontBook } from '../src/fonts.ts';
import { checkbox, paragraph, qr, render, RenderError, table, text } from '../src/index.ts';
import type { Block, DocumentNode, FontInput, Inline } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import { paginate } from '../src/layout/paginate.ts';
import { validateDocument } from '../src/validate.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { FALLBACK, make, MARK, random } from './support/generated-text.ts';
import type { Made } from './support/generated-text.ts';

const inter = basicFixture().fonts;
const MONO = 'DejaVu Sans Mono';
const mono: FontInput = { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') };
const fonts = [...inter, mono];

const SELECTORS = ['\ufe0e', '\ufe0f'];
const SELECTOR = /[\ufe0e\ufe0f]/u;
/** The same document with U+FE0E and U+FE0F removed from every string in it (here: only texts hold them). */
const withoutSelectors = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/[\ufe0e\ufe0f]/gu, '')) as T;

/** The sha256 of a render, or its error as code and details. */
const outcome = async (document: DocumentNode, fallback: boolean): Promise<string> => {
  try {
    const result = await render(document, { fonts, ...(fallback ? { fallbackFonts: [MONO] } : {}), limits: { maxPages: 500 } });
    return result.sha256;
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${JSON.stringify(error.details)}`;
  }
};

/** What is next to an inserted selector, for the counts that show the set holds each case. */
interface Counts {
  documents: number;
  failed: number;
  selectors: number;
  start: number;
  end: number;
  afterSymbolBeforeLetter: number;
  nextToSoftHyphen: number;
  nextToZeroWidth: number;
  afterSpace: number;
  afterNewline: number;
  afterMark: number;
  doubled: number;
  selectorOnly: number;
}

/**
 * Selectors put into a text, from a stream of their own: at a random place, right after a symbol, next to a
 * soft hyphen or a zero-width character, at the start or the end; one or two; sometimes with a zero-width
 * joiner put in beside them, which both documents then hold.
 */
function addSelectors(value: string, next: () => number, counts: Counts): string {
  const points = [...value];
  const inserts = 1 + Math.floor(next() * 4);
  for (let i = 0; i < inserts; i += 1) {
    const r = next();
    let at: number;
    const where = (test: (ch: string) => boolean): number[] => points.flatMap((ch, index) => (test(ch) ? [index] : []));
    const choose = (list: number[], fallback: number): number => (list.length > 0 ? list[Math.floor(next() * list.length)]! : fallback);
    const anywhere = Math.floor(next() * (points.length + 1));
    if (r < 0.3) at = choose(where(SYMBOL).map((index) => index + 1), anywhere);
    else if (r < 0.45) at = choose(where((ch) => ch === '\u00ad' || ch === '\u200b').flatMap((index) => [index, index + 1]), anywhere);
    else if (r < 0.55) at = 0;
    else if (r < 0.65) at = points.length;
    else at = anywhere;
    const doubled = next() < 0.2;
    const joiner = next() < 0.1;
    const inserted = [SELECTORS[Math.floor(next() * 2)]!, ...(doubled ? [SELECTORS[Math.floor(next() * 2)]!] : []), ...(joiner ? ['\u200d'] : [])];
    points.splice(at, 0, ...inserted);
  }
  // What each selector stands next to, in the final text.
  points.forEach((ch, index) => {
    if (!SELECTOR.test(ch)) return;
    counts.selectors += 1;
    const before = points[index - 1];
    const after = points[index + 1];
    if (before === undefined) counts.start += 1;
    if (after === undefined) counts.end += 1;
    if (before !== undefined && SYMBOL(before) && after !== undefined && /\p{L}/u.test(after)) counts.afterSymbolBeforeLetter += 1;
    if (before === '\u00ad' || after === '\u00ad') counts.nextToSoftHyphen += 1;
    if (before === '\u200b' || after === '\u200b' || before === '\u200d' || after === '\u200d') counts.nextToZeroWidth += 1;
    if (before === ' ' || before === '\u00a0') counts.afterSpace += 1;
    if (before === '\n') counts.afterNewline += 1;
    if (before !== undefined && MARK.test(before) && !SELECTOR.test(before)) counts.afterMark += 1;
    if (after !== undefined && SELECTOR.test(after)) counts.doubled += 1;
  });
  return points.join('');
}

/** Symbols Inter has, in place of those only the fallback font has when a document has no fallback font. */
const INTER_SYMBOLS = ['\u26a0', '\u2713', '\u2192'];
const SYMBOL = (ch: string): boolean => FALLBACK.includes(ch) || INTER_SYMBOLS.includes(ch);

/**
 * The inlines of a made block with selectors put into its texts; now and then a text of selectors only. At
 * most `limit` code points of each text, for labels that must fit beside a box or in a band.
 */
function selected(made: Made, next: () => number, counts: Counts, fallback: boolean, limit = Infinity): Inline[] {
  const content: Inline[] = made.parts.map(({ part }) => {
    if (typeof part !== 'string' && !('text' in part)) return part;
    let value = typeof part === 'string' ? part : part.text;
    if (!fallback) value = value.replace(new RegExp(`[${FALLBACK.join('')}]`, 'gu'), (ch) => INTER_SYMBOLS[FALLBACK.indexOf(ch) % INTER_SYMBOLS.length]!);
    if (limit !== Infinity) value = [...value].slice(0, limit).join('');
    const changed = next() < 0.25 ? value : addSelectors(value, next, counts);
    return typeof part === 'string' ? changed : { ...part, text: changed };
  });
  if (next() < 0.1) {
    counts.selectorOnly += 1;
    counts.selectors += 1;
    content.splice(Math.floor(next() * (content.length + 1)), 0, next() < 0.5 ? '\ufe0f' : text('\ufe0e', { weight: 700 }));
  }
  return content;
}

/** One generated document of a seed: blocks, a table with an auto column, check boxes, a header and a footer. */
function documentFor(seed: number, counts: Counts): { document: DocumentNode; fallback: boolean } {
  const fallback = seed % 2 === 0;
  const next = random(seed);
  const another = random(seed + 500_000);
  const block = (): Block => {
    const made = make(next);
    const content = selected(made, another, counts, fallback);
    const hyphenate = another() < 0.5;
    return { ...made.block, content, hyphenate } as Block;
  };
  const label = (): Inline[] => selected(make(next), another, counts, fallback, 12).slice(0, 2);
  const bodyWidth = 120 + Math.floor(next() * 260);
  const content: Block[] = [
    block(),
    block(),
    // Rows that may be split hold text only; the check boxes are in a table of their own.
    table({ columns: [{ auto: true }, { fr: 1 }], rows: [[paragraph(label()), block()], [paragraph(label()), block()]], splitRows: true }),
    table({ columns: [{ auto: true }, { fr: 1 }], rows: [[checkbox({ checked: another() < 0.5, label: label() }), paragraph(label())]] }),
    checkbox({ label: label() }),
    block(),
  ];
  const document: DocumentNode = {
    meta: { title: 'Erzeugte Absätze', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
    page: {
      width: bodyWidth + 80,
      height: 900,
      margins: { top: 60, right: 40, bottom: 60, left: 40 },
      header: { content: [paragraph(label(), { size: 7 })] },
      footer: { content: [paragraph(label(), { size: 7, hyphenate: true })] },
    },
    style: { font: 'Inter', size: 9, lineHeight: 12, spaceAfter: 3 },
    content,
  };
  return { document, fallback };
}

describe('variation selectors, the invariant', () => {
  it('renders 150 generated documents with selectors as the same documents without them', { timeout: 300_000 }, async () => {
    const counts: Counts = {
      documents: 0, failed: 0, selectors: 0, start: 0, end: 0, afterSymbolBeforeLetter: 0, nextToSoftHyphen: 0, nextToZeroWidth: 0,
      afterSpace: 0, afterNewline: 0, afterMark: 0, doubled: 0, selectorOnly: 0,
    };
    const started = performance.now();
    const errors = new Map<string, number>();
    for (let seed = 1; seed <= 150; seed += 1) {
      const { document, fallback } = documentFor(seed, counts);
      const got = await outcome(document, fallback);
      const want = await outcome(withoutSelectors(document), fallback);
      expect(got, `seed ${seed}`).toBe(want);
      counts.documents += 1;
      if (!/^[0-9a-f]{64}$/.test(got)) {
        counts.failed += 1;
        const key = `${seed % 2 === 0 ? 'fallback' : 'inter'} ${got.slice(0, 60)}`;
        errors.set(key, (errors.get(key) ?? 0) + 1);
      }
    }
    console.info(`variation selectors, the invariant: ${JSON.stringify(counts)} in ${Math.round((performance.now() - started) / 1000)} s, errors ${JSON.stringify([...errors])}`);
    // The set holds what it is for: selectors in every place listed, each at about half of what the set held
    // when this was written (start 1,471, end 1,416, after a symbol before a letter 235, next to a soft hyphen
    // 576, next to a zero-width character 1,584, after a space 1,153, after a newline 83, after a mark 116,
    // doubled 3,996, texts of selectors only 194, 13,709 in all), so that a change to the generator that
    // nearly drops a case is noticed; and most documents render.
    expect(counts.selectors).toBeGreaterThan(6_800);
    const floors = {
      start: 700, end: 700, afterSymbolBeforeLetter: 115, nextToSoftHyphen: 280, nextToZeroWidth: 790,
      afterSpace: 570, afterNewline: 40, afterMark: 55, doubled: 2_000, selectorOnly: 95,
    };
    for (const [key, floor] of Object.entries(floors)) expect(counts[key as keyof typeof floors], key).toBeGreaterThan(floor);
    // 16 of 150 fail, on both sides alike, with LAYOUT_IMPOSSIBLE for a row or a label too large for its page.
    expect(counts.failed).toBeLessThan(counts.documents / 5);
  });
});

describe('variation selectors next to a line break', () => {
  /** One font book for each fallback setting, used for every width: what it remembers changes no result. */
  const books = { with: new FontBook(fonts, { fallbackFonts: [MONO] }), without: new FontBook(fonts) };
  /** The text items of a one-paragraph document laid out at `width`: face, text, position, line end. */
  const items = (value: string, width: number, fallback: boolean, hyphenate: boolean): unknown => {
    const document: DocumentNode = {
      meta: { title: 'Zeilen', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
      page: { width: width + 20, height: 400, margins: { top: 10, right: 10, bottom: 10, left: 10 } },
      style: { font: 'Inter', size: 10 },
      content: [paragraph([value], { hyphenate })],
    };
    const doc = validateDocument(document);
    const book = fallback ? books.with : books.without;
    return paginate(doc, createLayoutContext(doc, book)).pages.flatMap((page) =>
      page.items.flatMap((item) => (item.kind === 'text' ? [[item.face.key, item.text, item.x, item.baseline, item.end]] : [])),
    );
  };
  const cases: [string, boolean, boolean][] = [
    // A selector between a symbol and the word after it: the hyphenation patterns must not see it.
    ['erledigt \u2611\ufe0fZählerstand', true, true],
    ['erledigt \u2611\ufe0fZählerstand und \u2714\ufe0eWohnungseigentümerinnen', true, true],
    // A selector after a soft hyphen: the line still ends with the hyphen.
    ['Die Betriebs\u00ad\ufe0fkosten sind gestiegen', false, false],
    ['Die Betriebs\u00ad\ufe0fkosten sind gestiegen', true, true],
    ['Die Betriebs\ufe0f\u00ad\ufe0e\ufe0fkosten \ufe0f\ufe0fsind gestiegen', false, true],
  ];
  for (const [value, fallback, hyphenate] of cases) {
    it(`breaks ${JSON.stringify(value)} as without the selectors at every width from 20 to 150 pt`, { timeout: 60_000 }, () => {
      const plain = value.replace(/[\ufe0e\ufe0f]/gu, '');
      for (let width = 20; width <= 150; width += 1) {
        expect(items(value, width, fallback, hyphenate), `width ${width}`).toEqual(items(plain, width, fallback, hyphenate));
      }
    });
  }
});

describe('strings that are not text', () => {
  it('leaves a selector in the title, the author and an alt text as it was (pinned from 0.4.0)', async () => {
    const document: DocumentNode = {
      meta: { title: 'Prüfliste \u2611\ufe0f', author: 'Hausverwaltung \u26a0\ufe0e', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 300, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: { font: 'Inter', size: 10 },
      content: [qr({ payload: 'https://example.com', size: 60, alt: 'Code \u2714\ufe0e' })],
    };
    // The bytes 0.4.0 wrote, without the version that wrote them.
    expect(pinnedHash((await render(document, { fonts })).pdf)).toBe('848102ea119064a113e99d8e9260570d2a1167fe1b3c82d798159d926d3c89b9');
  });
});
