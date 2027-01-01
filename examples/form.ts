// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A one-page registration form to print and fill in by hand: labelled lines to write on, checkboxes, a
// boxed area for the office and two signature lines side by side. The organiser is made up.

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
    meta: {
      title: 'Workshop Day Registration',
      author: 'Example Community Centre',
      lang: 'en',
      creationDate: '2026-12-01',
      // A value of your own, written into the file's metadata, where PDF readers show it.
      custom: { FormRevision: '3' },
    },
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
                image({ asset: 'picture', maxWidth: mm(10), maxHeight: mm(10), decorative: true }),
                paragraph([text('Example Community Centre', { weight: 700, size: 12 }), '\n3 Sample Square · Sampletown 99999'], {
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
      heading(1, ['Workshop Day Registration']),
      paragraph([
        'Please fill in the form and hand it in at the front desk of the centre, or send it to the address above. ',
        'Registration is open until 15 March 2027; places are given in the order in which forms arrive. ',
        'The workshop day is Saturday, 17 April 2027.',
      ]),
      field('Name'),
      field('Address'),
      field('Phone'),
      field('Email'),
      heading(2, ['Workshops']),
      choices(['Pottery', 'Photography', 'Coding for beginners', 'Gardening', 'Choir', 'Other'], 3),
      heading(2, ['Notes']),
      paragraph(['Anything we should know, such as access needs or food allergies?'], { size: 9, color: '#555555', spaceAfter: 0 }),
      writingLines(5),
      heading(2, ['Consent']),
      checkbox({ label: ['I would like to receive a reminder by email one week before the workshop day.'] }),
      checkbox({ label: ['The centre may take photographs at the event and use them in its newsletter.'] }),
      // A framed area; a box never splits over two pages.
      box(
        [
          paragraph([text('For office use only', { weight: 600 })], { size: 9 }),
          field('Received on', mm(38)),
          field('Processed by', mm(38)),
          field('Group assigned', mm(38)),
        ],
        { stroke: { width: 0.75, color: '#555555' }, radius: 4, inset: mm(4) },
      ),
      // Two signature lines side by side, each with its caption.
      grid({
        columns: [{ fr: 1 }, { fr: 1 }],
        gutter: mm(15),
        cells: [[signature('Place, date'), signature('Signature of the participant')]],
      }),
    ],
  };

  return { document, assets: { picture: { type: 'png', data: readAsset('picture.png') } } };
}
