// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The parts of pdfkit 0.21 that this package uses (the published types describe older versions).
declare module 'pdfkit' {
  /** Marked content on one page, added to a structure element. */
  export interface PDFStructureContent {
    readonly refs: unknown[];
  }

  export interface PDFStructureElement {
    add(child: PDFStructureElement | PDFStructureContent): this;
    end(): void;
  }

  /** A shading made by `linearGradient` or `radialGradient`, used as a fill or stroke colour. */
  export interface PDFGradient {
    stop(offset: number, color: string, opacity?: number): this;
    setTransform(m11: number, m12: number, m21: number, m22: number, dx: number, dy: number): this;
  }

  /** An indirect object of the PDF; a stream when written to. */
  export interface PDFReference {
    write(data: string): void;
    end(): void;
  }

  /** The current page, with its resource dictionary and the named resources in it. */
  export interface PDFPage {
    readonly width: number;
    readonly height: number;
    readonly resources: PDFReference;
    readonly xobjects: Record<string, PDFReference>;
    readonly ext_gstates: Record<string, PDFReference>;
  }

  /** An image opened once and drawn any number of times. */
  export interface PDFImage {
    readonly width: number;
    readonly height: number;
  }

  export interface DocumentOptions {
    autoFirstPage?: boolean;
    pdfVersion?: '1.7';
    subset?: 'PDF/A-2a';
    tagged?: boolean;
    lang?: string;
    displayTitle?: boolean;
    compress?: boolean;
    info?: {
      Title?: string;
      Author?: string;
      Producer?: string;
      Creator?: string;
      CreationDate?: Date;
      ModDate?: Date;
    };
  }

  export interface TextOptions {
    lineBreak?: boolean;
    features?: string[];
    baseline?: 'alphabetic' | 'top' | number;
  }

  export default class PDFDocument {
    constructor(options?: DocumentOptions);
    readonly page: PDFPage;
    /** A new indirect object holding `data`. */
    ref(data: Record<string, unknown>): PDFReference;
    /** Writes operators to the current page's content stream; every drawing operation writes through it. */
    addContent(data: string): this;
    fillOpacity(opacity: number): this;
    strokeOpacity(opacity: number): this;
    on(event: 'data', listener: (chunk: Uint8Array) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    addPage(options?: { size?: [number, number]; margin?: number }): this;
    /** `src` is the bytes of a font file or a font fontkit has parsed. */
    registerFont(name: string, src: Uint8Array | object): this;
    /** Adds XML to the XMP packet, as further `rdf:Description` elements. */
    appendXML(xml: string, newline?: boolean): void;
    font(name: string): this;
    fontSize(size: number): this;
    fillColor(color: string): this;
    strokeColor(color: string): this;
    lineWidth(width: number): this;
    text(text: string, x: number, y: number, options?: TextOptions): this;
    widthOfString(text: string, options?: TextOptions): number;
    rect(x: number, y: number, width: number, height: number): this;
    roundedRect(x: number, y: number, width: number, height: number, radius: number): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): this;
    closePath(): this;
    fill(color?: string | PDFGradient, rule?: 'nonzero' | 'evenodd'): this;
    stroke(color?: string | PDFGradient): this;
    fillAndStroke(fill: string | PDFGradient, stroke: string | PDFGradient, rule?: 'nonzero' | 'evenodd'): this;
    clip(rule?: 'nonzero' | 'evenodd'): this;
    transform(m11: number, m12: number, m21: number, m22: number, dx: number, dy: number): this;
    lineCap(cap: 'butt' | 'round' | 'square'): this;
    lineJoin(join: 'miter' | 'round' | 'bevel'): this;
    miterLimit(limit: number): this;
    linearGradient(x1: number, y1: number, x2: number, y2: number): PDFGradient;
    radialGradient(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number): PDFGradient;
    /** Only ever given bytes: a string would be read as a file name. */
    openImage(data: Uint8Array): PDFImage;
    image(image: PDFImage, x: number, y: number, options: { width: number; height: number }): this;
    save(): this;
    restore(): this;
    struct(type: string, options?: { lang?: string; alt?: string; actual?: string }): PDFStructureElement;
    addStructure(element: PDFStructureElement): this;
    markStructureContent(type: string): PDFStructureContent;
    markContent(tag: 'Artifact', options: { type: 'Layout' | 'Pagination' }): this;
    endMarkedContent(): this;
    end(): void;
    /** Stops the stream and releases what it holds; nothing more is written. */
    destroy(): this;
  }
}
