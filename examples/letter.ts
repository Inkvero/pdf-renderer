// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A two-page business letter from a (made-up) company: an address window for a window envelope, a facts
// table, a QR code and, on its own page, a short summary in German. Sender, people, addresses and amounts
// are invented.

import {
  A4,
  grid,
  group,
  heading,
  image,
  mm,
  pageCount,
  pageNumber,
  paragraph,
  placed,
  qr,
  section,
  spacer,
  table,
  text,
} from '@inkvero/pdf-renderer';
import type { DocumentNode } from '@inkvero/pdf-renderer';
import { euros, readAsset } from './files.ts';
import type { Example } from './files.ts';

const REFERENCE = 'Q-2026-0417';

/** An amount written the English way, `2,160.00`. */
const english = (cents: number): string => euros(cents).replace(/[.,]/g, (mark) => (mark === '.' ? ',' : '.'));

/** Money in a table column: tabular figures, so that the digits of all rows line up. */
const amount = (cents: number): ReturnType<typeof paragraph> => paragraph([`${english(cents)} €`], { features: ['tnum'] });

export function letter(): Example {
  const goods = 184_000;
  const delivery = 12_500;
  const discount = 9_200;
  const total = goods + delivery - discount;

  const document: DocumentNode = {
    meta: {
      title: `Quotation ${REFERENCE}`,
      author: 'Sample Trading Ltd',
      lang: 'en',
      creationDate: '2026-12-01',
    },
    page: {
      ...A4,
      margins: { top: mm(45), right: mm(20), bottom: mm(25), left: mm(25) },
      // On every page: the name of the sender and the logo, which is decoration and gets no alt text.
      header: {
        content: [
          grid({
            columns: [{ fr: 1 }, { auto: true }],
            cells: [
              [
                paragraph([text('Sample Trading Ltd', { weight: 700, size: 12 }), '\n1 Sample Street · Sampletown 99999'], {
                  size: 8,
                  color: '#0b2e4a',
                }),
                image({ asset: 'logo', maxWidth: mm(14), maxHeight: mm(14), decorative: true }),
              ],
            ],
          }),
        ],
      },
      footer: {
        content: [
          grid({
            columns: [{ fr: 1 }, { fr: 1 }],
            cells: [
              [
                paragraph([`Our reference ${REFERENCE}`], { size: 8 }),
                paragraph(['Page ', pageNumber(), ' of ', pageCount()], { size: 8, align: 'right' }),
              ],
            ],
          }),
        ],
      },
    },
    style: { font: 'Inter', size: 10, lineHeight: 14, spaceAfter: 7, hyphenate: true },
    content: [
      // The address window of a DL window envelope, measured from the top left corner of the page, and the
      // information block to its right. Placed blocks take no space in the flow ...
      placed({
        x: mm(25),
        y: mm(47),
        width: mm(80),
        height: mm(40),
        content: [
          paragraph(['Sample Trading Ltd · 1 Sample Street · Sampletown 99999'], { size: 7, spaceAfter: 6 }),
          paragraph(['Ms\nJane Sample\nExample Workshop Ltd\n2 Sample Road\nSampletown 99999'], { size: 10, lineHeight: 13 }),
        ],
      }),
      placed({
        x: mm(125),
        y: mm(47),
        width: mm(65),
        height: mm(40),
        content: [
          paragraph(
            ['Your contact\n', text('Alex Sample', { weight: 600 }), '\nalex.sample@example.org\nAvailable Mon–Thu 9–12'],
            { size: 8, lineHeight: 11 },
          ),
        ],
      }),
      // ... so a kept spacer holds the text of the first page below them. An ordinary spacer would be dropped
      // here, at the top of the page.
      spacer(mm(45), { keep: true }),
      paragraph(['Sampletown, 01.12.2026'], { align: 'right' }),
      heading(1, [`Quotation ${REFERENCE}`]),
      paragraph(['Dear Ms Sample,']),
      paragraph([
        'Thank you for your enquiry of 24.11.2026. We are pleased to offer you the workshop furnishings you asked ',
        'about: twelve height-adjustable workbenches with the matching storage cabinets. The prices ',
        'are valid until the end of January and include the installation by our own team.',
      ]),
      paragraph([
        'For an order placed before the end of the year we grant a discount of five per cent on the price of the ',
        'goods. Delivery is expected within six weeks of the order; we will agree the exact date with you.',
      ]),
      // Key and value. The last two rows stay on one page, so the result never stands alone.
      table({
        columns: [{ fr: 1 }, { width: mm(40), align: 'right' }],
        rows: [
          [paragraph(['Offer valid until']), paragraph(['31.01.2027'])],
          [paragraph(['Items']), paragraph(['24 units'])],
          [paragraph(['Price of the goods']), amount(goods)],
          [paragraph(['Delivery and installation']), amount(delivery)],
          [paragraph(['Discount, 5%']), amount(-discount)],
          [paragraph([text('Total', { weight: 700 })]), paragraph([text(`${english(total)} €`, { weight: 700 })], { features: ['tnum'] })],
        ],
        rules: true,
        keepLastRows: 2,
      }),
      grid({
        columns: [{ fr: 1 }, { width: mm(28) }],
        gutter: mm(8),
        cells: [
          [
            paragraph([
              'The full list of items and the terms of delivery are online. Scan the code, or enter our reference ',
              text(REFERENCE, { font: 'DejaVu Sans Mono', size: 9 }),
              ' at example.org.',
            ]),
            group([
              qr({ payload: `https://example.org/sample/quotation/${REFERENCE}`, size: mm(28), alt: 'QR code: view the quotation online' }),
              paragraph(['Quotation online'], { size: 7, align: 'center' }),
            ]),
          ],
        ],
      }),
      // The closing never splits over two pages.
      group(
        [
          paragraph(['Kind regards'], { spaceAfter: mm(8) }),
          paragraph(['Alex Sample\nSample Trading Ltd']),
        ],
        { keepTogether: true },
      ),
      // A section starts a new page; its language is written into the tag tree.
      section(
        [
          heading(2, ['Zusammenfassung auf Deutsch']),
          paragraph([
            'Dieses Angebot umfasst zwölf höhenverstellbare Werkbänke mit passenden Lagerschränken. ',
            `Der Warenwert beträgt EUR\u00a0${euros(goods)}, hinzu kommen EUR\u00a0${euros(delivery)} für Lieferung und Montage. `,
            `Bei einer Bestellung bis zum Jahresende gewähren wir einen Preisnachlass von EUR\u00a0${euros(discount)}, `,
            `der Gesamtbetrag beträgt somit EUR\u00a0${euros(total)}.`,
          ]),
          paragraph([
            'Die Lieferzeitvereinbarung treffen wir nach Ihrer Bestellung gemeinsam mit Ihnen. Die Zahlungsbedingungen, ',
            'die Gewährleistungsfristen und die Montagevoraussetzungen finden Sie in unseren Geschäftsbedingungen auf example.org; ',
            'Rückfragen beantwortet Ihnen unser Kundenbetreuungsteam gern.',
          ]),
        ],
        { lang: 'de' },
      ),
    ],
  };

  return { document, assets: { logo: { type: 'svg', data: readAsset('logo.svg') } } };
}
