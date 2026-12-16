// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated paragraphs, each read back through the tag tree and compared with its source text. What is
// expected comes from the source text alone, not from how the lines were broken.

import { describe, expect, it } from 'vitest';
import { heading, pageNumber, paragraph, render, table, text } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { basicFixture } from './support/fixtures.ts';
import { structureText } from './support/struct.ts';

const { fonts } = basicFixture();

const DOCUMENTS = 40;
const PER_DOCUMENT = 50;

/** A small deterministic generator (mulberry32). */
const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const WORDS: Record<string, string[]> = {
  de: ['Betriebskostenabrechnung', 'für', 'das', 'Wohnungseigentümerinnen', 'und', 'Nachzahlungen', 'sind', 'zu', 'überweisen', 'Hausverwaltungs-Software', 'Übergabeprotokoll', 'Straße', 'a', 'Mängelbeseitigung;', 'Zählerstand:'],
  en: ['The', 'statement', 'of', 'service', 'charges', 'is', 'attached', 'a', 'well-known', 'responsibility', 'maintenance', 'representative,', 'acknowledgement', 'to'],
  tr: ['Kira', 'sözleşmesi', 've', 'işletme', 'giderleri', 'değerlendirilmiştir', 'bir', 'ödeme', 'yükümlülüğü', 'İstanbul', 'ığdır', 'şu'],
  bs: ['Obračun', 'troškova', 'za', 'održavanje', 'zgrade', 'i', 'odgovornosti', 'vlasnika', 'stanova', 'čišćenje', 'đak', 'što', 'u'],
};
const LANGS = Object.keys(WORDS);
const SOFT = '­';
const NBSP = ' ';
const ZWSP = '​';

type Part = string | ReturnType<typeof text> | ReturnType<typeof pageNumber>;
interface Made {
  block: ReturnType<typeof paragraph> | ReturnType<typeof heading>;
  /** The source text, a page number as `#`. */
  source: string;
}

/** One paragraph or heading with every way a line can end somewhere in the set. */
function make(next: () => number): Made {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const lang = pick(LANGS);
  const count = next() < 0.05 ? 0 : 1 + Math.floor(next() * (next() < 0.2 ? 60 : 14));
  const parts: Part[] = [];
  let source = '';
  let current = '';
  const flush = (): void => {
    if (current === '') return;
    const r = next();
    parts.push(r < 0.7 ? current : r < 0.85 ? text(current, { weight: 700 }) : text(current, { weight: 600 }));
    current = '';
  };
  for (let i = 0; i < count; i += 1) {
    let word = pick(WORDS[lang]!);
    // A typed soft hyphen or a zero-width space inside a longer word.
    if (word.length > 8 && next() < 0.25) {
      const at = 3 + Math.floor(next() * (word.length - 6));
      word = word.slice(0, at) + (next() < 0.7 ? SOFT : ZWSP) + word.slice(at);
    }
    if (next() < 0.04) {
      flush();
      parts.push(pageNumber());
      source += '#';
    } else {
      current += word;
      source += word;
    }
    if (i === count - 1) break;
    const r = next();
    // Between words: a space, several spaces, a no-break space, a newline (also after spaces) or a new run.
    const between = r < 0.7 ? ' ' : r < 0.8 ? '   ' : r < 0.86 ? NBSP : r < 0.9 ? '\n' : r < 0.93 ? ' \n' : ' ';
    current += between;
    source += between;
    if (next() < 0.2) flush();
  }
  if (next() < 0.1) {
    current += ' ';
    source += ' ';
  }
  flush();
  const style = {
    lang,
    hyphenate: next() < 0.6,
    align: pick(['left', 'left', 'right', 'center'] as const),
    ...(next() < 0.2 ? { size: 6 + Math.floor(next() * 12) } : {}),
  };
  const block = next() < 0.08 ? heading(next() < 0.5 ? 1 : 2, parts, style) : paragraph(parts, style);
  return { block, source };
}

/** Both sides the same way: nothing invisible, a hard line break read as a space, one space for several. */
const normalise = (value: string): string =>
  value
    .replace(/[­​]/g, '')
    .replace(/ *\n/g, ' ')
    .replace(/ +/g, ' ')
    // Page numbers that follow each other are digits in a row.
    .replace(/#+/g, '#')
    .trim();

describe('text read through the tag tree, generated paragraphs', () => {
  it(`reads ${DOCUMENTS * PER_DOCUMENT} paragraphs as their source text, at widths from a word to a full line`, async ({ skip }) => {
    let compared = 0;
    let spans = 0;
    let spaces = 0;
    for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
      const next = random(seed);
      const made = Array.from({ length: PER_DOCUMENT }, () => make(next));
      // Every third document holds its paragraphs in the cells of a table whose rows may be split.
      const inTable = seed % 3 === 0;
      // A cell must hold its widest character, so a table is not made as narrow as a column of text can be.
      const bodyWidth = inTable ? 120 + Math.floor(next() * 200) : seed % 5 === 0 ? 30 + Math.floor(next() * 40) : 60 + Math.floor(next() * 400);
      const paragraphs = made.map((one) => one.block);
      const content = inTable
        ? [table({
            columns: [{ fr: 1 }, { fr: 2 }],
            rows: Array.from({ length: PER_DOCUMENT / 2 }, (_, row) => [
              paragraph((paragraphs[2 * row] as ReturnType<typeof paragraph>).content, paragraphs[2 * row] as object),
              paragraph((paragraphs[2 * row + 1] as ReturnType<typeof paragraph>).content, paragraphs[2 * row + 1] as object),
            ]),
            splitRows: true,
          })]
        : paragraphs;
      const document: DocumentNode = {
        meta: { title: 'Erzeugte Absätze', author: 'Muster GmbH', lang: 'de', creationDate: '2026-12-01' },
        page: { width: bodyWidth * (inTable ? 2 : 1) + 80, height: 500, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
        style: { font: 'Inter', size: 9, lineHeight: 12, spaceAfter: 3 },
        content,
      };
      const { pdf } = await render(document, { fonts, limits: { maxPages: 2000 } });
      const structure = await structureText(pdf);
      if (!structure) skip('poppler is not installed');
      // A paragraph without visible text has no element.
      const expected = made.map((one) => normalise(one.source)).filter((value) => value !== '');
      const got = structure!.blocks.map((block) => normalise(block.text.replace(/\d+/g, '#')));
      expect(got, `seed ${seed}`).toEqual(expected);
      for (const span of structure!.spans) {
        expect(span.actual.endsWith(SOFT), `seed ${seed}`).toBe(true);
        expect(span.glyphs, `seed ${seed}`).toBe(`${span.actual.slice(0, -1)}-`);
      }
      compared += expected.length;
      spans += structure!.spans.length;
      spaces += structure!.blocks.reduce((sum, block) => sum + (block.text.match(/ /g)?.length ?? 0), 0);
    }
    // The set is not empty of what it is for.
    expect(compared).toBeGreaterThan(DOCUMENTS * PER_DOCUMENT * 0.9);
    expect(spans).toBeGreaterThan(500);
    expect(spaces).toBeGreaterThan(5000);
  }, 300_000);
});
