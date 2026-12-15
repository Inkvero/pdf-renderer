// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A three-page invoice from a (made-up) online shop: a table of a year of orders that runs over three
// pages with its header row repeated, the totals and a payment box with a QR code for a SEPA credit
// transfer. Shop, people, the bank account and all amounts are invented.

import { A4, box, grid, group, heading, image, line, mm, pageCount, pageNumber, paragraph, qr, table, text } from '@inkvero/pdf-renderer';
import type { Block, DocumentNode } from '@inkvero/pdf-renderer';
import { euros, readAsset } from './files.ts';
import type { Example } from './files.ts';

const NUMBER = '2026-0193';
/** A made-up account: the check digits 00 make it invalid on purpose. */
const IBAN = 'DE00 0000 0000 0000 0000 00';
const VAT_PERCENT = 19;

/** An amount written the English way, `1,234.56`. */
const money = (cents: number): string => euros(cents).replace(/[.,]/g, (mark) => (mark === '.' ? ',' : '.'));

interface Item {
  month: number;
  day: number;
  product: string;
  quantity: number;
  /** Price per unit in cents. */
  price: number;
}

/** A year of orders, in date order. */
function items(): Item[] {
  const list: Item[] = [];
  for (let month = 1; month <= 12; month += 1) {
    list.push({ month, day: 3, product: 'Recycled notebook, A5', quantity: 1, price: 4_500 });
    if (month <= 3 || month >= 11) list.push({ month, day: 12, product: 'Wool scarf, grey', quantity: month === 2 ? 9 : 6, price: 2_400 });
    if (month >= 4 && month <= 10) list.push({ month, day: 14, product: 'Bamboo plant pot, set of 3', quantity: 2, price: 5_200 });
    if (month % 3 === 2) list.push({ month, day: 18, product: 'Espresso machine, compact', quantity: 1, price: 16_000 });
    if (month === 5 || month === 9) list.push({ month, day: 20, product: 'Desk lamp with wireless charger', quantity: 1, price: 21_000 });
    if (month === 10 || month === 11) list.push({ month, day: 22, product: 'Gift box, autumn edition', quantity: 3, price: 2_800 });
    list.push({ month, day: 13, product: 'Ceramic mug, white', quantity: 2, price: 650 });
    list.push({ month, day: 15, product: 'Organic tea sampler', quantity: 2, price: 3_800 });
    if (month >= 4 && month <= 9) list.push({ month, day: 24, product: 'Canvas tote bag', quantity: 1, price: 3_500 });
    list.push({ month, day: 26, product: 'Ceramic mug, white', quantity: 2, price: 650 });
    list.push({ month, day: 28, product: 'Organic tea sampler', quantity: 2, price: 3_800 });
    if (month % 3 === 0) list.push({ month, day: 30, product: 'Pocket torch, rechargeable', quantity: 1, price: 4_800 });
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
  const payment = ['BCD', '002', '1', 'SCT', '', 'Example Goods Ltd', IBAN.replace(/ /g, ''), `EUR${(total / 100).toFixed(2)}`, '', '', `Invoice ${NUMBER}`].join('\n');

  const detail = (label: string, value: Block): Block[] => [paragraph([label], { color: '#555555' }), value];

  const document: DocumentNode = {
    meta: { title: `Invoice ${NUMBER}`, author: 'Example Goods Ltd', lang: 'en', creationDate: '2026-12-31' },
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
                paragraph([text('Example Goods Online Shop', { weight: 700, size: 12 }), '\n10 Sample Street · Sampletown 99999'], {
                  size: 8,
                  color: '#0b2e4a',
                }),
                image({ asset: 'logo', maxWidth: mm(12), maxHeight: mm(12), decorative: true }),
              ],
            ],
          }),
        ],
      },
      header: { content: [paragraph([`Example Goods Online Shop · Invoice ${NUMBER}`], { size: 8, color: '#555555' })] },
      footer: {
        content: [
          grid({
            columns: [{ fr: 1 }, { auto: true }],
            cells: [
              [
                paragraph([`Sample Bank · IBAN ${IBAN}`], { size: 8 }),
                paragraph(['Page ', pageNumber(), ' of ', pageCount()], { size: 8 }),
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
            paragraph(['Sample Customer Co.\nAttn. Mr Max Sample\n5 Placeholder Lane\nSampletown 99999'], { size: 10 }),
            grid({
              columns: [{ auto: true }, { fr: 1, align: 'right' }],
              gutter: mm(4),
              cells: [
                detail('Invoice number', paragraph([NUMBER])),
                detail('Invoice date', paragraph(['31.12.2026'])),
                detail('Customer number', paragraph(['C-0012'])),
                detail('Period', paragraph(['01.01.–31.12.2026'])),
              ],
            }),
          ],
        ],
      }),
      heading(1, [`Invoice ${NUMBER}`]),
      paragraph([
        'For the orders you placed with our online shop in 2026 we invoice the following items. ',
        'All amounts are in euros.',
      ]),
      // The header row is drawn again on every page the table continues on; rows never split. The last
      // three rows stay together, so the table never ends with a single row on a page of its own, and the
      // group keeps them on the same page as the totals.
      group(
        [
          table({
            columns: [{ auto: true }, { fr: 1 }, { auto: true, align: 'right' }, { auto: true, align: 'right' }, { auto: true, align: 'right' }],
            header: [
              ['Date', 'Product', 'Qty', 'Unit price', 'Amount'].map((label) => paragraph([label], { weight: 600 })),
            ],
            rows: rows.map((item) => [
              paragraph([date(item)], figures),
              paragraph([item.product]),
              paragraph([String(item.quantity)], figures),
              paragraph([money(item.price)], figures),
              paragraph([money(item.quantity * item.price)], figures),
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
              [paragraph(['Net total']), paragraph([money(net)], figures)],
              [paragraph([`VAT ${VAT_PERCENT}%`]), paragraph([money(vat)], figures)],
            ],
          }),
          line({ thickness: 0.75 }),
          grid({
            columns: [{ fr: 1 }, { width: mm(35), align: 'right' }],
            cells: [[paragraph(['Total'], { weight: 700 }), paragraph([`${money(total)} €`], { weight: 700, ...figures })]],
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
                qr({ payload: payment, size: mm(32), alt: 'QR code for the bank transfer of the total' }),
                group([
                  paragraph(['Please transfer the total by 15.01.2027.'], { weight: 600 }),
                  grid({
                    columns: [{ auto: true }, { fr: 1 }],
                    gutter: mm(4),
                    cells: [
                      detail('Payee', paragraph(['Example Goods Ltd'])),
                      detail('IBAN', paragraph([IBAN], { font: 'DejaVu Sans Mono', size: 9 })),
                      detail('Bank', paragraph(['Sample Bank'])),
                      detail('Amount', paragraph([`${money(total)} €`], figures)),
                      detail('Reference', paragraph([`Invoice ${NUMBER}`])),
                    ],
                  }),
                ]),
              ],
            ],
          }),
        ],
        { stroke: { width: 0.75, color: '#1d6a86' }, radius: 6, inset: mm(4) },
      ),
      paragraph(['Your banking app fills in the transfer from the QR code. Thank you for your orders.']),
    ],
  };

  return { document, assets: { logo: { type: 'svg', data: readAsset('logo.svg') } } };
}
