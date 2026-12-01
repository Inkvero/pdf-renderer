// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A one-page form to print and fill in by hand: labelled lines to write on, checkboxes, a boxed area for
// the office and two signature lines side by side. The sender is made up.

import { A4, box, checkbox, grid, group, heading, image, line, mm, paragraph, spacer, text } from '@inkvero/pdf-renderer';
import type { Block, DocumentNode } from '@inkvero/pdf-renderer';
import { readAsset } from './files.ts';
import type { Example } from './files.ts';

/** A label with a line to write on beside it. The spacer moves the line down to the baseline of the label. */
const field = (label: string, labelWidth = mm(42)): Block =>
  grid({
    columns: [{ width: labelWidth }, { fr: 1 }],
    cells: [[paragraph([label]), group([spacer(13), line()])]],
  });

/** Empty lines to write on, `count` of them. */
const writingLines = (count: number): Block =>
  group(Array.from({ length: count }, () => [spacer(mm(7)), line({ color: '#777777' })]).flat());

/** A line to sign on with its caption below. */
const signature = (caption: string): Block => group([spacer(mm(14)), line(), paragraph([caption], { size: 8 })]);

/** Checkboxes in `columns` columns, filled row by row: one grid per row, so the rows get the space between blocks. */
const choices = (labels: string[], columns: number): Block =>
  group(
    Array.from({ length: Math.ceil(labels.length / columns) }, (_, row) =>
      grid({
        columns: Array.from({ length: columns }, () => ({ fr: 1 })),
        gutter: mm(4),
        cells: [labels.slice(row * columns, row * columns + columns).map((label) => checkbox({ label: [label] }))],
      }),
    ),
  );

export function form(): Example {
  const document: DocumentNode = {
    meta: { title: 'Meldung eines Schadens', author: 'Nordlicht Hausverwaltung', lang: 'de-AT', creationDate: '2026-12-01' },
    page: {
      ...A4,
      margins: { top: mm(32), right: mm(20), bottom: mm(20), left: mm(25) },
      header: {
        content: [
          grid({
            columns: [{ auto: true }, { fr: 1 }],
            gutter: mm(3),
            cells: [
              [
                image({ asset: 'house', maxWidth: mm(10), maxHeight: mm(10), decorative: true }),
                paragraph([text('Nordlicht Hausverwaltung', { weight: 700, size: 12 }), '\nMusterplatz 3 · 9999 Musterort'], {
                  size: 8,
                  color: '#0b2e4a',
                }),
              ],
            ],
          }),
        ],
      },
    },
    style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 8 },
    content: [
      heading(1, ['Meldung eines Schadens']),
      paragraph([
        'Bitte füllen Sie das Formular aus und werfen Sie es in den Briefkasten der Hausverwaltung im Erdgeschoß. ',
        'Bei Wasserrohrbruch, Gasgeruch oder Stromausfall rufen Sie bitte sofort den Notdienst an.',
      ]),
      field('Name'),
      field('Wohnung (Stiege, Top)'),
      field('Telefon'),
      field('E-Mail'),
      heading(2, ['Art des Schadens']),
      choices(['Wasser', 'Heizung', 'Elektrik', 'Fenster oder Türen', 'Aufzug', 'Sonstiges'], 3),
      heading(2, ['Beschreibung']),
      paragraph(['Wo ist der Schaden, seit wann besteht er, und was ist passiert?'], { size: 9, color: '#555555', spaceAfter: 0 }),
      writingLines(5),
      heading(2, ['Zugang zur Wohnung']),
      checkbox({ label: ['Ich möchte bei der Besichtigung anwesend sein. Bitte vereinbaren Sie einen Termin mit mir.'] }),
      checkbox({ label: ['Die Hausverwaltung darf die Wohnung in meiner Abwesenheit mit dem Generalschlüssel betreten.'] }),
      // A framed area; a box never splits over two pages.
      box(
        [
          paragraph([text('Nur für die Hausverwaltung', { weight: 600 })], { size: 9 }),
          field('Eingang am', mm(38)),
          field('Bearbeitet von', mm(38)),
          field('Auftrag an', mm(38)),
        ],
        { stroke: { width: 0.75, color: '#555555' }, radius: 4, inset: mm(4) },
      ),
      // Two signature lines side by side, each with its caption.
      grid({
        columns: [{ fr: 1 }, { fr: 1 }],
        gutter: mm(15),
        cells: [[signature('Ort, Datum'), signature('Unterschrift der Mieterin oder des Mieters')]],
      }),
    ],
  };

  return { document, assets: { house: { type: 'png', data: readAsset('house.png') } } };
}
