// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents for the two line-distance models (`style.leading`).
//
// `mixedDocument` holds every kind of block, header and footer bands, tables with `splitRows`, keeps, fallback
// fonts and right-to-left text, with lines that wrap: for the documents that do not set the model, whose bytes
// must stay what they were before the option existed.
//
// `checkedDocument` holds paragraphs and headings of short lines given by hard breaks (none wraps), mixed run
// sizes, tables with an inset per axis, boxes, grids with `rowGap`, spacers and kept groups, under a body height
// chosen so that a baseline or a box bottom lies within 0.02 pt of the body bottom: for checks of where the lines
// go with `leading: 'between'`. Every line holds one word of the form `l` and a number, in reading order.

import type { FontInput } from '../../src/fonts.ts';
import type { Band, Block, DocumentNode, Inline, Inset } from '../../src/tree.ts';
import { basicFixture, loadFont } from './fixtures.ts';
import { random } from './keep-documents.ts';

export const MONO = 'DejaVu Sans Mono';
export const HEBREW = 'Noto Sans Hebrew';
export const ARABIC = 'Noto Sans Arabic';

/** Inter, DejaVu Sans Mono (an OS/2 table of version 1, without a cap height) and Noto Sans Hebrew and Arabic. */
export const leadingFonts = (): FontInput[] => [
  ...basicFixture().fonts,
  { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') },
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
  { family: ARABIC, weight: 400, style: 'normal', data: loadFont('NotoSansArabic-Regular.ttf') },
];
export const FALLBACK_FONTS = [MONO, HEBREW, ARABIC];

/** A document with the model given: `undefined` leaves the key out. */
export const withLeading = (document: DocumentNode, leading: 'around' | 'between' | undefined): DocumentNode =>
  leading === undefined ? document : ({ ...document, style: { ...document.style, leading } } as DocumentNode);

const LOGO = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="40" height="20" fill="#336699"/></svg>',
);
export const LEADING_ASSETS = { logo: { type: 'svg' as const, data: LOGO } };

/** Every kind of block, bands, `splitRows`, keeps, fallback fonts and right-to-left text; lines wrap. */
export function mixedDocument(seed: number): DocumentNode {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const words = ['Wort', 'Zeile', 'Abstand', 'Kasten', 'Tabelle', 'line', 'distance', 'page', 'ab', 'Größe', 'Ägypten', 'jäh'];
  const rtl = ['שלום', 'ספר', 'קריאה', 'مرحبا', 'كتاب', 'مكتبة', '2026'];
  const marks = ['☐', '☑', '✔', '♪'];
  const phrase = (count: number): string =>
    Array.from({ length: count }, () => {
      const r = next();
      return r < 0.08 ? pick(marks) : r < 0.16 ? pick(rtl) : pick(words);
    }).join(' ');
  const inlines = (): Inline[] => {
    const out: Inline[] = [];
    for (let k = int(1, 3); k > 0; k -= 1) {
      const r = next();
      const value = phrase(int(1, 8)) + (next() < 0.2 ? '\n' : ' ');
      if (r < 0.55) out.push(value);
      else if (r < 0.7) out.push({ text: value, size: pick([6, 8, 12, 14, 18]) });
      else if (r < 0.8) out.push({ text: value, weight: pick([600, 700] as const) });
      else if (r < 0.88) out.push({ text: value, font: MONO, weight: 400, italic: false });
      else if (r < 0.94) out.push({ pageNumber: true });
      else out.push({ text: value, italic: true, weight: 400 });
    }
    return out;
  };
  const paraStyle = (): Record<string, unknown> => {
    const style: Record<string, unknown> = {};
    if (next() < 0.3) style.lineHeight = next() < 0.5 ? pick([9, 12, 13.775, 16]) : { em: pick([1, 1.2, 1.4, 1.8]) };
    if (next() < 0.3) style.spaceAfter = next() < 0.5 ? pick([0, 3, 11]) : { em: pick([0.5, 1]) };
    if (next() < 0.2) style.size = pick([7, 9, 9.5, 12]);
    if (next() < 0.15) style.align = pick(['right', 'center']);
    if (next() < 0.1) style.hyphenate = true;
    return style;
  };
  const text = (): Block =>
    next() < 0.15
      ? ({ type: 'heading', level: pick([1, 2] as const), content: inlines(), ...paraStyle() } as Block)
      : ({ type: 'paragraph', content: inlines(), ...paraStyle() } as Block);
  const inset = (): Inset | undefined => pick<Inset | undefined>([undefined, 0, 3, { x: 4, y: 1.5 }, { x: 0, y: 6 }]);
  const leaf = (inBand: boolean, kept = false): Block => {
    const r = next();
    if (r < 0.45) return text();
    if (r < 0.5) return { type: 'spacer', height: int(0, 30), ...(next() < 0.3 ? { keep: true } : {}) };
    if (r < 0.55) return { type: 'line', thickness: pick([0.5, 1]) };
    if (r < 0.6) return { type: 'checkbox', checked: next() < 0.5, label: inlines(), ...(next() < 0.4 ? { size: pick([8, 12]) } : {}) };
    if (r < 0.65) return { type: 'choices', items: Array.from({ length: int(1, 5) }, () => ({ label: [phrase(int(1, 3))], checked: next() < 0.3 })), rowGap: pick([0, 2]) };
    if (r < 0.7) return { type: 'image', asset: 'logo', maxWidth: 40, maxHeight: 20, alt: 'Logo' };
    if (r < 0.73) return { type: 'qr', payload: phrase(2), size: 40, alt: 'Code' };
    if (r < 0.8) {
      const i = inset();
      return { type: 'box', content: Array.from({ length: int(1, 2) }, text), ...(i !== undefined ? { inset: i } : {}), ...(next() < 0.6 ? { stroke: { width: 0.5, color: '#336699' } } : {}) };
    }
    if (r < 0.87) {
      const columns = int(1, 3);
      return {
        type: 'grid',
        columns: Array.from({ length: columns }, (_, c) => (c === 0 ? pick([{ fr: 1 }, { width: 50 }, { fr: 2 }]) : { fr: 1 })),
        cells: Array.from({ length: int(1, 3) }, () => Array.from({ length: columns }, text)),
        rowGap: pick([0, 0, 4]),
      } as Block;
    }
    if (inBand) return text();
    const columns = int(1, 3);
    const splitRows = !kept && next() < 0.5;
    const i = inset();
    return {
      type: 'table',
      columns: Array.from({ length: columns }, (_, c) => (c === 0 ? pick([{ fr: 1 }, { width: 50 }, { fr: 2 }]) : { fr: 1 })),
      ...(next() < 0.4 ? { header: [Array.from({ length: columns }, () => ({ type: 'paragraph', content: [phrase(int(1, 3))] }) as Block)] } : {}),
      rows: Array.from({ length: int(1, 8) }, () => Array.from({ length: columns }, text)),
      ...(i !== undefined ? { inset: i } : {}),
      ...(next() < 0.5 ? { rules: true } : {}),
      ...(splitRows ? { splitRows: true } : {}),
      ...(next() < 0.3 ? { keepLastRows: int(1, 3) } : {}),
    } as Block;
  };
  const block = (depth: number, kept = false): Block => {
    const r = next();
    if (depth > 0 && r < 0.12) {
      const keep = next() < 0.6 ? pick([true, 'ifFits'] as const) : undefined;
      return {
        type: 'group',
        content: Array.from({ length: int(1, 4) }, () => block(depth - 1, kept || keep !== undefined)),
        ...(keep !== undefined ? { keepTogether: keep } : {}),
        ...(next() < 0.3 ? { keepWithNext: true } : {}),
      } as Block;
    }
    if (depth > 0 && r < 0.15) return { type: 'section', lang: pick(['en', 'he', 'de-AT']), content: Array.from({ length: int(1, 3) }, () => block(depth - 1, kept)) };
    if (r < 0.17) return { type: 'pageBreak' };
    return leaf(false, kept);
  };
  const band = (): Band => ({
    content: [
      next() < 0.8
        ? ({ type: 'paragraph', content: [`${pick(words)} `, { pageNumber: true }], ...(next() < 0.3 ? { size: 8 } : {}) } as Block)
        : pick<Block>([{ type: 'line', thickness: 0.5 }, { type: 'checkbox', checked: true, label: [pick(words)] }, { type: 'spacer', height: 4 }]),
    ],
  });
  const width = int(240, 480);
  const height = int(340, 800);
  const content = Array.from({ length: int(1, 14) }, () => block(2));
  if (next() < 0.3) content.push({ type: 'placed', x: int(0, 100), y: int(0, 100), width: 160, height: 80, pages: pick(['first', 'all'] as const), content: [{ type: 'paragraph', content: [phrase(int(1, 4))] }] });
  return {
    meta: { title: `Dokument ${seed}`, author: 'Example Author', lang: 'de', creationDate: '2026-12-13' },
    page: {
      width,
      height,
      margins: { top: 72, right: 30, bottom: 72, left: 30 },
      ...(next() < 0.5 ? { header: band() } : {}),
      ...(next() < 0.5 ? { footer: band() } : {}),
      ...(next() < 0.2 ? { firstFooter: band() } : {}),
    },
    style: {
      font: 'Inter',
      size: pick([9, 9.5, 10, 11]),
      ...(next() < 0.7 ? { lineHeight: next() < 0.5 ? pick([12, 13.775, 14]) : { em: pick([1.2, 1.4]) } } : {}),
      ...(next() < 0.7 ? { spaceAfter: next() < 0.5 ? pick([0, 4, 11]) : { em: 1 } } : {}),
    },
    content,
  };
}

/** What `checkedDocument` returns. */
export interface CheckedDocument {
  /** Without the body height fixed: `page.height` is the tall page that `bodyFor` replaces. */
  document: DocumentNode;
  /** The words of the lines, one per line, in reading order. */
  words: string[];
  /** For each word, the number of the paragraph or heading it is in, counted from 0 in reading order. */
  paragraphs: number[];
}

/**
 * Short lines given by hard breaks (each word a few letters, at most three words, in columns at least 60 pt wide
 * at 18 pt or less), mixed run sizes, headings, tables with an inset per axis, boxes, grids with `rowGap`, spacers
 * and kept groups. No band, no placed block, no repeated header row: every word on a page is a line of the flow.
 */
export function checkedDocument(seed: number): CheckedDocument {
  const next = random(seed);
  const int = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)]!;
  const words: string[] = [];
  const paragraphs: number[] = [];
  let paragraph = -1;
  const word = (): string => {
    const value = `l${words.length.toString(36)}`;
    words.push(value);
    paragraphs.push(paragraph);
    return value;
  };
  const textBlock = (): Block => {
    paragraph += 1;
    const lines = int(1, next() < 0.15 ? 9 : 4);
    const content: Inline[] = [];
    for (let k = 0; k < lines; k += 1) {
      const end = k < lines - 1 ? '\n' : '';
      const r = next();
      if (r < 0.65) content.push(`${word()}${end}`);
      else if (r < 0.8) content.push({ text: word(), size: pick([6, 8, 12, 14, 18]) }, end);
      else content.push(`${word()} `, { text: 'Hx', size: pick([6, 14, 18]) }, end);
    }
    const style: Record<string, unknown> = {};
    if (next() < 0.3) style.lineHeight = next() < 0.5 ? pick([9, 12, 13.775, 16]) : { em: pick([1, 1.2, 1.4, 1.8]) };
    if (next() < 0.4) style.spaceAfter = next() < 0.5 ? pick([0, 3, 11]) : { em: pick([0.5, 1]) };
    if (next() < 0.2) style.size = pick([7, 9, 9.5, 12]);
    return next() < 0.12
      ? ({ type: 'heading', level: pick([1, 2] as const), content, ...style } as Block)
      : ({ type: 'paragraph', content, ...style } as Block);
  };
  const inset = (): Inset | undefined => pick<Inset | undefined>([undefined, 0, 3, 8.5, { x: 4, y: 1.5 }, { x: 0, y: 6 }]);
  const leaf = (depth: number, top = false): Block => {
    const r = next();
    if (r < 0.55) return textBlock();
    if (r < 0.62) return { type: 'spacer', height: int(0, 25) + pick([0, 0.37]), ...(next() < 0.3 ? { keep: true } : {}) };
    if (r < 0.72) {
      const i = inset();
      return {
        type: 'box',
        content: Array.from({ length: int(1, 2) }, () => (depth > 0 && next() < 0.2 ? leaf(depth - 1) : textBlock())),
        ...(i !== undefined ? { inset: i } : {}),
        stroke: { width: 0.5, color: '#336699' },
      };
    }
    if (r < 0.82) {
      const columns = int(1, 3);
      return { type: 'grid', columns: Array.from({ length: columns }, () => ({ fr: 1 })), cells: Array.from({ length: int(1, 3) }, () => Array.from({ length: columns }, textBlock)), rowGap: pick([0, 0, 4, 7.5]) };
    }
    if (r < 0.92 || depth === 0) {
      const columns = int(1, 3);
      const i = inset();
      return {
        type: 'table',
        columns: Array.from({ length: columns }, () => ({ fr: 1 })),
        rows: Array.from({ length: int(1, 6) }, () => Array.from({ length: columns }, textBlock)),
        ...(i !== undefined ? { inset: i } : {}),
        rules: true,
        // Only in the flow: a table with `splitRows` stands in no box and no kept group.
        ...(top && next() < 0.4 ? { splitRows: true } : {}),
      };
    }
    return {
      type: 'group',
      content: Array.from({ length: int(1, 3) }, () => leaf(depth - 1)),
      ...(next() < 0.7 ? { keepTogether: pick([true, 'ifFits'] as const) } : {}),
      ...(next() < 0.3 ? { keepWithNext: true } : {}),
    } as Block;
  };
  const content = Array.from({ length: int(1, 10) }, () => leaf(2, true));
  return {
    document: {
      meta: { title: `Zeilen ${seed}`, author: 'Example Author', lang: 'de', creationDate: '2026-12-13' },
      page: { width: int(260, 420), height: 14_000, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: {
        font: 'Inter',
        size: pick([9, 9.5, 10, 11]),
        lineHeight: next() < 0.5 ? pick([12, 13.775, 14]) : { em: pick([1.2, 1.4]) },
        spaceAfter: next() < 0.5 ? pick([0, 4, 11]) : { em: 1 },
      },
      content,
    },
    words,
    paragraphs,
  };
}

/** The document with its page body `body` points high (margins of 20 pt). */
export const bodyFor = (document: DocumentNode, body: number): DocumentNode => ({
  ...document,
  page: { ...document.page, height: body + document.page.margins.top + document.page.margins.bottom },
});
