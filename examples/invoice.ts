// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A three-page invoice from a (made-up) property manager: a table of a year of caretaking work that runs
// over three pages with its header row repeated, the totals and a payment box with a QR code for a
// SEPA credit transfer. Sender, people, the bank account and all amounts are invented.

import { A4, box, grid, group, heading, image, line, mm, pageCount, pageNumber, paragraph, qr, table, text } from '@inkvero/pdf-renderer';
import type { Block, DocumentNode } from '@inkvero/pdf-renderer';
import { euros, readAsset } from './files.ts';
import type { Example } from './files.ts';

const NUMBER = '2026-0193';
/** A made-up account: the check digits 00 make it invalid on purpose. */
const IBAN = 'AT00 0000 0000 0000 0000';
const VAT_PERCENT = 20;

interface Item {
  month: number;
  day: number;
  service: string;
  quantity: number;
  /** Price per unit in cents. */
  price: number;
}

/** A year of caretaking work, in date order. */
function items(): Item[] {
  const list: Item[] = [];
  for (let month = 1; month <= 12; month += 1) {
    list.push({ month, day: 3, service: 'Kontrolle der Haustechnik', quantity: 1, price: 4_500 });
    if (month <= 3 || month >= 11) list.push({ month, day: 12, service: 'Winterdienst, Gehsteig und Zufahrt', quantity: month === 2 ? 9 : 6, price: 2_400 });
    if (month >= 4 && month <= 10) list.push({ month, day: 14, service: 'Pflege der Grünflächen', quantity: 2, price: 5_200 });
    if (month % 3 === 2) list.push({ month, day: 18, service: 'Wartung der Aufzugsanlage', quantity: 1, price: 16_000 });
    if (month === 5 || month === 9) list.push({ month, day: 20, service: 'Reinigung der Stiegenhausfenster', quantity: 1, price: 21_000 });
    if (month === 10 || month === 11) list.push({ month, day: 22, service: 'Entfernen von Laub, Innenhof', quantity: 3, price: 2_800 });
    list.push({ month, day: 13, service: 'Bereitstellen der Mülltonnen', quantity: 2, price: 650 });
    list.push({ month, day: 15, service: 'Reinigung des Stiegenhauses', quantity: 2, price: 3_800 });
    if (month >= 4 && month <= 9) list.push({ month, day: 24, service: 'Kontrolle der Spielgeräte im Hof', quantity: 1, price: 3_500 });
    list.push({ month, day: 26, service: 'Bereitstellen der Mülltonnen', quantity: 2, price: 650 });
    list.push({ month, day: 28, service: 'Reinigung des Stiegenhauses', quantity: 2, price: 3_800 });
    if (month % 3 === 0) list.push({ month, day: 30, service: 'Kontrolle der Notbeleuchtung', quantity: 1, price: 4_800 });
  }
  return list.sort((a, b) => a.month - b.month || a.day - b.day);
}

const date = (item: Item): string => `${String(item.day).padStart(2, '0')}.${String(item.month).padStart(2, '0')}.2026`;
/** Figures in the money columns: tabular, so that the digits of all rows line up. */
const figures = { features: ['tnum'] };

export function invoice(): Example {
  const rows = items();
  const net = rows.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const vat = Math.round((net * VAT_PERCENT) / 100);
  const total = net + vat;

  // The EPC QR code ("GiroCode") for a SEPA credit transfer: one field per line, the BIC left empty.
  const payment = ['BCD', '002', '1', 'SCT', '', 'Beispiel Hausverwaltung', IBAN.replace(/ /g, ''), `EUR${(total / 100).toFixed(2)}`, '', '', `Rechnung ${NUMBER}`].join('\n');

  const detail = (label: string, value: Block): Block[] => [paragraph([label], { color: '#555555' }), value];

  const document: DocumentNode = {
    meta: { title: `Rechnung ${NUMBER}`, author: 'Beispiel Hausverwaltung', lang: 'de-AT', creationDate: '2026-12-31' },
    page: {
      ...A4,
      margins: { top: mm(30), right: mm(20), bottom: mm(25), left: mm(25) },
      // The first page has the full letterhead; the pages after it a short line.
      firstHeader: {
        content: [
          grid({
            columns: [{ fr: 1 }, { auto: true }],
            cells: [
              [
                paragraph([text('Beispiel Hausverwaltung', { weight: 700, size: 12 }), '\nMusterplatz 3 · 9999 Musterort'], {
                  size: 8,
                  color: '#0b2e4a',
                }),
                image({ asset: 'logo', maxWidth: mm(12), maxHeight: mm(12), decorative: true }),
              ],
            ],
          }),
        ],
      },
      header: { content: [paragraph([`Beispiel Hausverwaltung · Rechnung ${NUMBER}`], { size: 8, color: '#555555' })] },
      footer: {
        content: [
          grid({
            columns: [{ fr: 1 }, { auto: true }],
            cells: [
              [
                paragraph([`Musterbank · IBAN ${IBAN}`], { size: 8 }),
                paragraph(['Seite ', pageNumber(), ' von ', pageCount()], { size: 8 }),
              ],
            ],
          }),
        ],
      },
    },
    style: { font: 'Inter', size: 9.5, lineHeight: 13, spaceAfter: 6 },
    content: [
      grid({
        columns: [{ fr: 1 }, { width: mm(60) }],
        cells: [
          [
            paragraph(['Eigentümergemeinschaft Beispielgasse 12\nz. H. Herrn Max Mustermann\nBeispielgasse 12/1\n9999 Musterort'], { size: 10 }),
            grid({
              columns: [{ auto: true }, { fr: 1, align: 'right' }],
              gutter: mm(4),
              cells: [
                detail('Rechnungsnummer', paragraph([NUMBER])),
                detail('Rechnungsdatum', paragraph(['31.12.2026'])),
                detail('Kundennummer', paragraph(['EG-0012'])),
                detail('Leistungszeitraum', paragraph(['1.1.–31.12.2026'])),
              ],
            }),
          ],
        ],
      }),
      heading(1, [`Rechnung ${NUMBER}`]),
      paragraph([
        'Für die Betreuung des Hauses Beispielgasse 12 im Jahr 2026 stellen wir Ihnen die folgenden Leistungen in ',
        'Rechnung. Die Beträge sind in Euro angegeben.',
      ]),
      // The header row is drawn again on every page the table continues on; rows never split. The last
      // three rows stay together, so the table never ends with a single row on a page of its own, and the
      // group keeps them on the same page as the totals.
      group(
        [
          table({
            columns: [{ auto: true }, { fr: 1 }, { auto: true, align: 'right' }, { auto: true, align: 'right' }, { auto: true, align: 'right' }],
            header: [
              ['Datum', 'Leistung', 'Menge', 'Einzelpreis', 'Betrag'].map((label) => paragraph([label], { weight: 600 })),
            ],
            rows: rows.map((item) => [
              paragraph([date(item)], figures),
              paragraph([item.service]),
              paragraph([String(item.quantity)], figures),
              paragraph([euros(item.price)], figures),
              paragraph([euros(item.quantity * item.price)], figures),
            ]),
            rules: true,
            // Space between the columns, so that neighbouring figures and labels stay apart.
            gutter: mm(5),
            keepLastRows: 3,
          }),
        ],
        { keepWithNext: true },
      ),
      // The totals as one unit: they move to the next page together.
      group(
        [
          grid({
            columns: [{ fr: 1 }, { width: mm(35), align: 'right' }],
            cells: [
              [paragraph(['Summe netto']), paragraph([euros(net)], figures)],
              [paragraph([`Umsatzsteuer ${VAT_PERCENT} %`]), paragraph([euros(vat)], figures)],
            ],
          }),
          line({ thickness: 0.75 }),
          grid({
            columns: [{ fr: 1 }, { width: mm(35), align: 'right' }],
            cells: [[paragraph(['Gesamtbetrag'], { weight: 700 }), paragraph([`${euros(total)} €`], { weight: 700, ...figures })]],
          }),
        ],
        { keepTogether: true },
      ),
      box(
        [
          grid({
            columns: [{ width: mm(32) }, { fr: 1 }],
            gutter: mm(6),
            cells: [
              [
                qr({ payload: payment, size: mm(32), alt: 'QR-Code für die Überweisung des Gesamtbetrags' }),
                group([
                  paragraph(['Bitte überweisen Sie den Gesamtbetrag bis 15. Jänner 2027.'], { weight: 600 }),
                  grid({
                    columns: [{ auto: true }, { fr: 1 }],
                    gutter: mm(4),
                    cells: [
                      detail('Empfänger', paragraph(['Beispiel Hausverwaltung'])),
                      detail('IBAN', paragraph([IBAN], { font: 'DejaVu Sans Mono', size: 9 })),
                      detail('Bank', paragraph(['Musterbank'])),
                      detail('Betrag', paragraph([`${euros(total)} €`], figures)),
                      detail('Verwendungszweck', paragraph([`Rechnung ${NUMBER}`])),
                    ],
                  }),
                ]),
              ],
            ],
          }),
        ],
        { stroke: { width: 0.75, color: '#1d6a86' }, radius: 6, inset: mm(4) },
      ),
      paragraph(['Mit dem QR-Code füllt Ihre Banking-App die Überweisung aus. Vielen Dank für Ihren Auftrag.']),
    ],
  };

  return { document, assets: { logo: { type: 'svg', data: readAsset('logo.svg') } } };
}
