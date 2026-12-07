// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Transparency groups for the PDF writer, with PDF's own means: what a group draws goes into a form XObject
// marked as a transparency group, which is then painted under an ExtGState that sets its opacity.
//
// Written against pdfkit 0.21.0 (pinned exactly), using only `ref`, `addContent`, `page.resources`,
// `page.xobjects` and `page.ext_gstates`. pdfkit writes every operator of a page through `addContent`, so
// while a group is drawn that method is pointed at the form instead of the page; a test checks that the page
// stream does not grow meanwhile. PDF/A-2 (ISO 19005-2, 6.2.10 and 6.4): the group's colour space is
// DeviceRGB, no blend mode other than the normal one and no transfer function are ever written, and the
// document's output intent makes the transparency allowed. Marked content wraps the painting of the form
// from outside; the form itself holds none.

import type PDFDocument from 'pdfkit';
import type { PDFReference } from 'pdfkit';

/** The group attributes of a form drawn as an isolated transparency group in DeviceRGB. */
const GROUP = { Type: 'Group', S: 'Transparency', CS: 'DeviceRGB', I: true } as const;
/** The group attributes of the form of a soft mask: composited over the mask's backdrop, black, in DeviceRGB. */
const MASK_GROUP = { Type: 'Group', S: 'Transparency', CS: 'DeviceRGB' } as const;

/**
 * Forms and graphics states of one document. Names come from counters of the document, in drawing order,
 * with prefixes pdfkit does not use (it names its own resources `F`, `I`, `Gs`, `Sh` and `P` and a number),
 * so the same input gives the same names and bytes.
 */
export class Transparency {
  private forms = 0;
  private masks = 0;
  private readonly states = new Map<string, { name: string; ref: PDFReference }>();
  private readonly doc: PDFDocument;

  constructor(doc: PDFDocument) {
    this.doc = doc;
  }

  /**
   * Draws `body` with the document's usual calls into a new form XObject of the current page and returns its
   * name. The form shares the page's resources and maps its coordinates to the page's as pdfkit sets them
   * up, so what `body` draws lands where it would on the page, gradients included. Must be called where only
   * pdfkit's page transform is in force. Forms can be nested.
   */
  form(group: Record<string, unknown>, body: () => void): string {
    const { doc } = this;
    const flip = [1, 0, 0, -1, 0, doc.page.height];
    const form = doc.ref({
      Type: 'XObject',
      Subtype: 'Form',
      FormType: 1,
      BBox: [0, 0, doc.page.width, doc.page.height],
      Matrix: flip,
      Group: group,
      Resources: doc.page.resources,
    });
    const own = doc as unknown as { addContent?: (data: string) => PDFDocument };
    const outer = Object.hasOwn(own, 'addContent') ? own.addContent : undefined;
    own.addContent = (data: string): PDFDocument => {
      form.write(data);
      return doc;
    };
    try {
      doc.save();
      doc.addContent(`${flip.join(' ')} cm`);
      body();
      doc.restore();
    } finally {
      if (outer) own.addContent = outer;
      else delete own.addContent;
    }
    form.end();
    this.forms += 1;
    const name = `Xg${this.forms}`;
    doc.page.xobjects[name] = form;
    return name;
  }

  /** The name of an ExtGState with `dict`, made once per document and added to the current page. */
  private state(key: string, dict: Record<string, unknown>): string {
    let state = this.states.get(key);
    if (!state) {
      const ref = this.doc.ref({ Type: 'ExtGState', ...dict });
      ref.end();
      state = { name: `Eg${this.states.size + 1}`, ref };
      this.states.set(key, state);
    }
    this.doc.page.ext_gstates[state.name] = state.ref;
    return state.name;
  }

  /**
   * Draws `body` as a transparency group painted with `opacity` through a soft mask drawn by `mask`: by the
   * luminance of what `mask` draws over black (`/S /Luminosity`), or by its alpha (`/S /Alpha`). The mask is
   * drawn first, into a transparency group form of its own; one ExtGState holds the mask and the opacity, so
   * each masked group makes two forms and one state. The mask is fixed in the coordinates in force where the
   * state is set: the base level of the run, as for the form.
   */
  masked(opacity: number, type: 'luminance' | 'alpha', mask: () => void, body: () => void): void {
    const maskForm = this.form(MASK_GROUP, mask);
    const softMask = { Type: 'Mask', S: type === 'alpha' ? 'Alpha' : 'Luminosity', G: this.doc.page.xobjects[maskForm] };
    const name = this.form(GROUP, body);
    this.masks += 1;
    const state = this.state(`mask ${this.masks}`, opacity < 1 ? { SMask: softMask, ca: opacity, CA: opacity } : { SMask: softMask });
    this.doc.save();
    this.doc.addContent(`/${state} gs /${name} Do`);
    this.doc.restore();
  }

  /** Draws `body` as a transparency group painted with `opacity`, from 0 to 1. */
  group(opacity: number, body: () => void): void {
    const name = this.form(GROUP, body);
    const state = this.state(`opacity ${opacity}`, { ca: opacity, CA: opacity });
    this.doc.save();
    this.doc.addContent(`/${state} gs /${name} Do`);
    this.doc.restore();
  }
}
