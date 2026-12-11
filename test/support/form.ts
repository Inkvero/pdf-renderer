// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// An invented application for a library card, built from the library's own blocks: a logo placed on the
// first page, a title with an address, sections of labelled answers in grids, choices, a box, rules between
// sections and a footer with page numbers. `sections` sets its length: 1 gives one A4 page, 30 gives 30.

import {
  A4,
  box,
  choices,
  grid,
  group,
  heading,
  image,
  line,
  mm,
  pageCount,
  pageNumber,
  paragraph,
  placed,
  spacer,
  text,
} from '../../src/index.ts';
import type { Block, DocumentNode } from '../../src/index.ts';
import type { FontInput } from '../../src/fonts.ts';
import { loadFont } from './fixtures.ts';
import { random } from './generated-text.ts';

/** A logo of two rectangles and a circle. */
export const FORM_LOGO = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 40"><rect width="40" height="40" fill="#1a4f8b"/>' +
    '<rect x="50" y="10" width="150" height="20" fill="#7a8794"/><circle cx="20" cy="20" r="10" fill="#ffffff"/></svg>',
);

/** Inter in four faces and DejaVu Sans Mono, the fallback for the squares and ticks Inter lacks. */
export const formFonts = (): FontInput[] => [
  { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
  { family: 'Inter', weight: 600, style: 'normal', data: loadFont('Inter-SemiBold.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: loadFont('Inter-Bold.ttf') },
  { family: 'Inter', weight: 400, style: 'italic', data: loadFont('Inter-Italic.ttf') },
  { family: 'Mono', weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') },
];

/** Words of four languages for the answers: umlauts and other accents, ligatures, hyphens and figures. */
export const FORM_WORDS = [
  ...['Ausleihe', 'Lesesaal', 'Öffnungszeiten', 'für', 'die', 'Rückgabe', 'Bücherei', 'Zweigstelle', 'und', 'Verlängerung', 'Straße', 'täglich', 'offiziell'],
  ...['The', 'reading', 'room', 'is', 'open', 'on', 'weekdays', 'a', 'well-known', 'affiliate', 'office', 'catalogue', 'to'],
  ...['Kütüphane', 'kartı', 've', 'ödünç', 'alma', 'süresi', 'bir', 'hafta', 'İzmir', 'şube'],
  ...['Knjižnica', 'članska', 'karta', 'za', 'posudbu', 'i', 'čitaonica', 'đak', 'što', 'u'],
];

/** `count` words of the four languages, drawn by `next`. */
export const formWords = (count: number, next: () => number): string =>
  Array.from({ length: count }, () => FORM_WORDS[Math.floor(next() * FORM_WORDS.length)]!).join(' ');

const words = formWords;

const LABELS = ['Romane', 'Sachbücher', 'Zeitschriften', 'Hörbücher', 'Filme', 'Sonstiges'];

/** One section: a heading, answers in a grid of label and value, choices, a free text answer and a rule. */
const section = (n: number, next: () => number, long: boolean): Block[] => [
  spacer(12),
  group([heading(2, [`${n}. ${words(3, next)}`], { size: 12, weight: 700 }), spacer(4)], { keepWithNext: true }),
  grid({
    columns: [{ width: mm(55) }, { fr: 1 }],
    gutter: mm(4),
    cells: Array.from({ length: long ? 8 : 4 }, (_, i) => [
      paragraph([`${words(2, next)}:`], { weight: 600, size: 9 }),
      paragraph([words(long ? 22 : 5, next), i === 0 ? text(` (${(n * 12.5).toFixed(2)} EUR)`, { features: ['tnum'] }) : '']),
    ]),
  }),
  spacer(6),
  paragraph([`${words(2, next)}?`], { weight: 600, size: 9 }),
  choices({ items: LABELS.map((label, i) => ({ label: [`${label} ${n}`], checked: i === n % LABELS.length })) }),
  spacer(6),
  paragraph([text(`${words(long ? 96 : 18, next)} ☐ ${words(4, next)} ✔`, {})], { lineHeight: 13 }),
  spacer(6),
  line({ thickness: 0.5, color: '#7a8794' }),
];

/** The form with `sections` sections; the same number always gives the same tree. */
export function formDocument(sections: number): DocumentNode {
  const next = random(1000 + sections);
  const long = sections > 1;
  return {
    meta: { title: 'Bibliotheksausweis beantragen', author: 'Stadtbibliothek Beispielstadt', lang: 'de', creationDate: '2026-12-01' },
    page: {
      ...A4,
      margins: { top: mm(19), right: mm(20), bottom: mm(25), left: mm(25) },
      footer: {
        offset: 41,
        content: [
          grid({
            columns: [{ fr: 1 }, { auto: true }],
            cells: [
              [
                paragraph(['Antrag Bibliotheksausweis · Version 1 · Stand 01.11.2026'], { size: 8, spaceAfter: 0 }),
                paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { size: 8, spaceAfter: 0, align: 'right' }),
              ],
            ],
          }),
        ],
      },
    },
    style: { font: 'Inter', size: 10, lineHeight: 13.8, spaceAfter: 0 },
    content: [
      placed({
        x: mm(150),
        y: mm(10),
        width: mm(40),
        height: mm(8),
        content: [image({ asset: 'logo', maxWidth: mm(40), maxHeight: mm(8), align: 'right', valign: 'bottom', decorative: true })],
      }),
      grid({
        columns: [{ fr: 1 }, { auto: true, align: 'right' }],
        cells: [
          [
            paragraph(['Bibliotheksausweis beantragen'], { size: 16, weight: 700 }),
            paragraph([text('Stadtbibliothek Beispielstadt', { weight: 700 }), '\nAm Lesegarten 4', '\n12345 Beispielstadt', '\nTel. 0123 456 789'], {
              align: 'right',
            }),
          ],
        ],
      }),
      spacer(14),
      paragraph([`Ihr Antrag: ${words(16, next)}`, text(' Bitte bringen Sie einen Ausweis mit.', { italic: true })]),
      ...Array.from({ length: sections }, (_, i) => section(i + 1, next, long)).flat(),
      spacer(18),
      box([paragraph([text('Erklärung: ', { weight: 700 }), words(30, next)])], { stroke: { width: 0.5, color: '#1a4f8b' }, inset: mm(3) }),
    ],
  };
}

/** The options for the form: its fonts, the fallback and the logo. */
export const formOptions = (fonts: FontInput[] = formFonts()) => ({
  fonts,
  fallbackFonts: ['Mono'],
  assets: { logo: { type: 'svg' as const, data: FORM_LOGO } },
});
