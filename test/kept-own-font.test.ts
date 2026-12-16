// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// pdfkit 0.21 draws a face in the font it opened earlier for another face when it takes the two for one font: the same
// PostScript name, `head` checksum adjustment and `name` records, whatever else differs between the files. The writer
// draws a kept run only in the face's own font, since the run is the layout of the face's own file. Two faces made
// from one font file with another character map and another advance for a glyph (see support/scaled-fonts.ts) are
// two such faces: the document is drawn as without kept runs, and an ordinary face still has its runs drawn.

import { describe, expect, it } from 'vitest';
import { choices, paragraph, text } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { FontMemory } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import type { Item } from '../src/layout/items.ts';
import { bytesEqual, pipeline } from './support/kept-runs.ts';
import type { Rendered } from './support/kept-runs.ts';
import { withoutFeature } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';
import { scaledFont } from './support/scaled-fonts.ts';

const DEL = '\u007f';
const BOX = '☐';

const plain = loadFont('DejaVuSansMono.ttf');
/** The same file with U+007F mapped to a glyph of advance 0 and U+2610 taken out of its character map. */
const variant = scaledFont(plain, { zeroDel: true, drop: [BOX] });

const textItems = (laidOut: Rendered['laidOut']): Extract<Item, { kind: 'text' }>[] =>
  laidOut.pages.flatMap((page) => page.items).filter((item): item is Extract<Item, { kind: 'text' }> => item.kind === 'text');

const documentOf = (font: string): DocumentNode =>
  ({
    meta: { title: 'Own font', author: 'Test', lang: 'en', creationDate: '2026-12-01' },
    page: { width: 300, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    style: { font, size: 10, lineHeight: 13, spaceAfter: 4 },
    content: [
      paragraph([`Return to the library by Friday ${DEL} and tick ${BOX} when it is done.`]),
      paragraph([`Plain words ${BOX} between ${DEL} marks ${DEL}${BOX}${DEL} and more words to fill the line ${BOX}`]),
      paragraph([text(`Bold words ${DEL} ${BOX}`, { features: ['liga'] }), ` ${BOX} and ${DEL} again`]),
    ],
  }) as DocumentNode;

const fontsOf = (main: Uint8Array, fallback: Uint8Array): FontInput[] => [
  { family: 'Main', weight: 400, style: 'normal', data: main },
  { family: 'Other', weight: 400, style: 'normal', data: fallback },
];

describe('two faces that pdfkit takes for one font', () => {
  const orders: [string, Uint8Array, Uint8Array][] = [
    ['the variant as the fallback of the plain face (only the fallback has U+007F)', plain, variant],
    ['the plain face as the fallback of the variant (only the fallback has U+2610)', variant, plain],
  ];

  for (const [name, main, fallback] of orders) {
    for (const remembered of [false, true]) {
      it(`are drawn as without kept runs, with ${name}, with remembered fonts ${remembered ? 'on' : 'off'}`, { timeout: 60_000 }, async () => {
        const options = (): Parameters<typeof pipeline>[1] => ({ fonts: fontsOf(main, fallback), fallbackFonts: ['Other'], ...(remembered ? { memory: new FontMemory() } : {}) });
        const withRuns = await pipeline(documentOf('Main'), options());
        const none = await pipeline(documentOf('Main'), { ...options(), maxKeptGlyphs: 0 });

        // Both faces are drawn, and the layout kept runs for both of them.
        const faces = [...new Set(textItems(withRuns.laidOut).map((item) => item.face))];
        expect(faces).toHaveLength(2);
        expect(withRuns.book.keptGlyphs).toBeGreaterThan(0);
        expect(none.book.keptGlyphs).toBe(0);
        // The faces are of two different files, which pdfkit takes for one font.
        expect(bytesEqual(main, fallback)).toBe(false);

        expect(bytesEqual(withRuns.pdf, none.pdf)).toBe(true);
        // pdfkit opens the font of the face drawn first, and draws the other in it: no kept run is used for the other.
        const [opened, merged] = faces as [(typeof faces)[number], (typeof faces)[number]];
        expect(withRuns.lookups.filter((lookup) => lookup.face === merged)).toEqual([]);
        // Where the face is pdfkit's own font, its kept runs are still used.
        expect(withRuns.lookups.some((lookup) => lookup.face === opened && lookup.run !== undefined)).toBe(true);
      });
    }
  }
});

describe('two faces that pdfkit takes for one font, only one of them with a feature', () => {
  const inter = loadFont('Inter-Regular.ttf');
  const without = withoutFeature(inter, 'zero');
  const document = {
    ...documentOf('Main'),
    content: [paragraph(['Room 101']), paragraph(['Room 1010 and 20'], { font: 'Other', features: ['qqqz', 'zero', 'tnum', 'zero'] })],
  } as DocumentNode;

  for (const remembered of [false, true]) {
    for (const maxKeptGlyphs of [undefined, 0]) {
      const draw = async (main: Uint8Array, other: Uint8Array): Promise<Uint8Array> =>
        (
          await pipeline(document, {
            fonts: fontsOf(main, other),
            fallbackFonts: [],
            ...(remembered ? { memory: new FontMemory() } : {}),
            ...(maxKeptGlyphs === undefined ? {} : { maxKeptGlyphs }),
          })
        ).pdf;

      it(`draw a text with the features of the font it is drawn in, remembered fonts ${remembered ? 'on' : 'off'}, kept runs ${maxKeptGlyphs === 0 ? 'off' : 'on'}`, async () => {
        // The second text is drawn in the font opened for the first, whichever of the two files it was laid out with.
        const slashed = await draw(inter, inter);
        const plainZero = await draw(without, without);
        expect(bytesEqual(slashed, plainZero)).toBe(false);
        expect(bytesEqual(await draw(inter, without), slashed)).toBe(true);
        expect(bytesEqual(await draw(without, inter), plainZero)).toBe(true);
      });
    }
  }
});

describe('a face that is its own font', () => {
  it('has its kept runs drawn, in the main face and in a fallback face that pdfkit does not take for another', { timeout: 60_000 }, async () => {
    const document = {
      meta: { title: 'Own font', author: 'Test', lang: 'de', creationDate: '2026-12-01' },
      page: { width: 300, height: 300, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
      style: { font: 'Inter', size: 10, lineHeight: 13, spaceAfter: 4 },
      content: [
        paragraph(['Rückgabe der Bücher bis Freitag ', text('fällig', { features: ['tnum'] }), ` ${BOX} erledigt ✔ und weitere Wörter für die Zeile`]),
        choices({ items: ['Romane', 'Sachbücher'].map((label, i) => ({ label: [label], checked: i === 0 })) }),
      ],
    } as DocumentNode;
    const withRuns = await pipeline(document);
    const none = await pipeline(document, { maxKeptGlyphs: 0 });
    expect(bytesEqual(withRuns.pdf, none.pdf)).toBe(true);
    const families = new Set(textItems(withRuns.laidOut).map((item) => item.face.key.split('-')[0]));
    expect(families).toEqual(new Set(['Inter', 'Mono']));
    const used = new Set(withRuns.lookups.filter((lookup) => lookup.run !== undefined).map((lookup) => lookup.face.key.split('-')[0]));
    expect(used).toEqual(new Set(['Inter', 'Mono']));
  });
});
