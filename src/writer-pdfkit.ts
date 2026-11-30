// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import PDFDocument from 'pdfkit';
import type { PDFStructureElement } from 'pdfkit';
import type { Face } from './fonts.ts';
import type { Item, LaidOut, TagRef } from './layout/items.ts';
import type { Writer, WriterMeta } from './writer.ts';

const ARTIFACT_TYPES = { layout: 'Layout', pagination: 'Pagination' } as const;

/** 00:00:00 UTC of a `YYYY-MM-DD` date. */
const midnightUtc = (date: string): Date => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day));
};

const sameRef = (a: TagRef, b: TagRef): boolean =>
  'tag' in a ? 'tag' in b && a.tag === b.tag : 'artifact' in b && a.artifact === b.artifact;

/** Splits a page's items into runs of consecutive items with the same tag or artifact kind. */
const groupByRef = (items: Item[]): Item[][] => {
  const groups: Item[][] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && sameRef(last[0]!, item)) last.push(item);
    else groups.push([item]);
  }
  return groups;
};

const draw = (doc: PDFDocument, item: Item): void => {
  switch (item.kind) {
    case 'text':
      if (item.text === '') return;
      // With the alphabetic baseline pdfkit puts the baseline exactly at y; no ascent conversion needed.
      doc.font(item.face.key).fontSize(item.size).fillColor(item.color);
      doc.text(item.text, item.x, item.baseline, { lineBreak: false, features: item.features, baseline: 'alphabetic' });
      return;
    case 'rect': {
      if (!item.fill && !item.stroke) return;
      doc.save();
      if (item.radius) doc.roundedRect(item.x, item.y, item.width, item.height, item.radius);
      else doc.rect(item.x, item.y, item.width, item.height);
      if (item.stroke) doc.lineWidth(item.stroke.width);
      if (item.fill && item.stroke) doc.fillAndStroke(item.fill, item.stroke.color);
      else if (item.fill) doc.fill(item.fill);
      else if (item.stroke) doc.stroke(item.stroke.color);
      doc.restore();
      return;
    }
    case 'line':
      doc.save();
      doc.moveTo(item.x1, item.y1).lineTo(item.x2, item.y2).lineWidth(item.thickness).stroke(item.color);
      doc.restore();
      return;
    case 'path':
    case 'png':
      throw new Error(`internal error: the writer cannot draw ${item.kind} items yet`);
  }
};

/** Writes tagged PDF/A-2a through pdfkit. */
export class PdfkitWriter implements Writer {
  async write(laidOut: LaidOut, meta: WriterMeta): Promise<Uint8Array> {
    const date = midnightUtc(meta.creationDate);
    const doc = new PDFDocument({
      autoFirstPage: false,
      pdfVersion: '1.7',
      subset: 'PDF/A-2a',
      tagged: true,
      lang: meta.lang,
      displayTitle: true,
      // pdfkit derives the file identifier from this dictionary, so fixed values give a fixed identifier.
      info: {
        Title: meta.title,
        Author: meta.author,
        Producer: meta.producer,
        Creator: meta.producer,
        CreationDate: date,
        ModDate: date,
      },
    });

    const chunks: Uint8Array[] = [];
    const done = new Promise<Uint8Array>((resolve, reject) => {
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => {
        const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.length;
        }
        resolve(out);
      });
      doc.on('error', reject);
    });

    // Each face once, in order of first use.
    const faces = new Map<string, Face>();
    for (const page of laidOut.pages) {
      for (const item of page.items) if (item.kind === 'text') faces.set(item.face.key, item.face);
    }
    for (const face of faces.values()) doc.registerFont(face.key, face.data);

    // The whole structure tree up front, so marked content on any page can join its element:
    // one element may collect pieces from several pages.
    const elements = new Map<number, { type: string; element: PDFStructureElement }>();
    for (const tag of laidOut.tags) {
      const options = { ...(tag.lang ? { lang: tag.lang } : {}), ...(tag.alt ? { alt: tag.alt } : {}) };
      const element = doc.struct(tag.type, options);
      elements.set(tag.id, { type: tag.type, element });
      if (tag.parent === null) doc.addStructure(element);
      else elements.get(tag.parent)!.element.add(element);
    }

    for (const page of laidOut.pages) {
      doc.addPage({ size: [page.width, page.height], margin: 0 });
      for (const group of groupByRef(page.items)) {
        const ref = group[0]!;
        if ('tag' in ref) {
          const { type, element } = elements.get(ref.tag)!;
          const content = doc.markStructureContent(type);
          for (const item of group) draw(doc, item);
          doc.endMarkedContent();
          element.add(content);
        } else {
          doc.markContent('Artifact', { type: ARTIFACT_TYPES[ref.artifact] });
          for (const item of group) draw(doc, item);
          doc.endMarkedContent();
        }
      }
    }

    for (const tag of laidOut.tags) if (tag.parent === null) elements.get(tag.id)!.element.end();
    doc.end();
    return done;
  }
}
