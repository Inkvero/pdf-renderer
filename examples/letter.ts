// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A two-page letter from a (made-up) property manager: an address window for a window envelope, a facts
// table, a QR code and, on its own page, a short summary in English. Sender, people, addresses and amounts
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

const REFERENCE = 'NH-2026-0417';

/** Money in a table column: tabular figures, so that the digits of all rows line up. */
const amount = (cents: number): ReturnType<typeof paragraph> => paragraph([`${euros(cents)} €`], { features: ['tnum'] });

/** An amount written the English way, `2,160.00`. */
const inEnglish = (cents: number): string => euros(cents).replace(/[.,]/g, (mark) => (mark === '.' ? ',' : '.'));

export function letter(): Example {
  const prepaid = 216_000;
  const costs = 207_360;

  const document: DocumentNode = {
    meta: {
      title: `Betriebskostenabrechnung 2026, ${REFERENCE}`,
      author: 'Nordlicht Hausverwaltung',
      lang: 'de-AT',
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
                paragraph([text('Nordlicht Hausverwaltung', { weight: 700, size: 12 }), '\nMusterplatz 3 · 9999 Musterort'], {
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
                paragraph([`Zeichen ${REFERENCE}`], { size: 8 }),
                paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { size: 8, align: 'right' }),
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
          paragraph(['Nordlicht Hausverwaltung · Musterplatz 3 · 9999 Musterort'], { size: 7, spaceAfter: 6 }),
          paragraph(['Frau\nJohanna Beispiel\nBeispielgasse 12/7\n9999 Musterort'], { size: 10, lineHeight: 13 }),
        ],
      }),
      placed({
        x: mm(125),
        y: mm(47),
        width: mm(65),
        height: mm(40),
        content: [
          paragraph(
            ['Ihre Ansprechpartnerin\n', text('Erika Musterfrau', { weight: 600 }), '\nerika.musterfrau@example.org\nSprechzeiten Mo–Do 9–12 Uhr'],
            { size: 8, lineHeight: 11 },
          ),
        ],
      }),
      // ... so a kept spacer holds the text of the first page below them. An ordinary spacer would be dropped
      // here, at the top of the page.
      spacer(mm(45), { keep: true }),
      paragraph(['Musterort, 1. Dezember 2026'], { align: 'right' }),
      heading(1, ['Betriebskostenabrechnung 2026']),
      paragraph(['Sehr geehrte Frau Beispiel,']),
      paragraph([
        'wir haben die Betriebskosten des Hauses Beispielgasse 12 für das Jahr 2026 abgerechnet. Die Kosten werden ',
        'nach der Nutzfläche auf die Wohnungen verteilt; Ihr Anteil beträgt 68,5 von 1.142,0 Quadratmetern. Die ',
        'Belege liegen bis Ende Februar in unserem Büro zur Einsicht auf.',
      ]),
      paragraph([
        'Ihre Vorauszahlungen waren höher als Ihr Anteil an den Kosten. Das Guthaben überweisen wir bis 15. Jänner ',
        'auf Ihr Konto; die monatliche Vorauszahlung bleibt unverändert.',
      ]),
      // Key and value. The last two rows stay on one page, so the result never stands alone.
      table({
        columns: [{ fr: 1 }, { width: mm(40), align: 'right' }],
        rows: [
          [paragraph(['Abrechnungszeitraum']), paragraph(['1. 1. – 31. 12. 2026'])],
          [paragraph(['Wohnung']), paragraph(['Top 7'])],
          [paragraph(['Nutzfläche']), paragraph(['68,5 m²'])],
          [paragraph(['Ihre Vorauszahlungen']), amount(prepaid)],
          [paragraph(['Ihr Anteil an den Kosten']), amount(costs)],
          [paragraph([text('Guthaben', { weight: 700 })]), paragraph([text(`${euros(prepaid - costs)} €`, { weight: 700 })], { features: ['tnum'] })],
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
              'Die Aufstellung aller Kosten nach Kostenart finden Sie online. Scannen Sie dazu den Code oder geben ',
              'Sie auf example.org Ihr Zeichen ',
              text(REFERENCE, { font: 'DejaVu Sans Mono', size: 9 }),
              ' ein.',
            ]),
            group([
              qr({ payload: `https://example.org/nordlicht/abrechnung/${REFERENCE}`, size: mm(28), alt: 'QR-Code: Abrechnung online ansehen' }),
              paragraph(['Abrechnung online'], { size: 7, align: 'center' }),
            ]),
          ],
        ],
      }),
      // The closing never splits over two pages.
      group(
        [
          paragraph(['Mit freundlichen Grüßen'], { spaceAfter: mm(8) }),
          paragraph(['Erika Musterfrau\nNordlicht Hausverwaltung']),
        ],
        { keepTogether: true },
      ),
      // A section starts a new page; its language is written into the tag tree.
      section(
        [
          heading(2, ['Summary in English']),
          paragraph([
            'This letter is the statement of the service charges for 2026 for flat 7 at Beispielgasse 12. Your ',
            `advance payments of EUR ${inEnglish(prepaid)} were higher than your share of the costs of `,
            `EUR ${inEnglish(costs)}, so you are due a credit of EUR ${inEnglish(prepaid - costs)}.`,
          ]),
          paragraph([
            'We will transfer the credit to your account by 15 January. Your monthly advance payment stays the ',
            'same. The receipts can be inspected at our office until the end of February.',
          ]),
        ],
        { lang: 'en' },
      ),
    ],
  };

  return { document, assets: { logo: { type: 'svg', data: readAsset('nordlicht.svg') } } };
}
