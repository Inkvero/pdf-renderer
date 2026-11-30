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
    on(event: 'data', listener: (chunk: Uint8Array) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    addPage(options?: { size?: [number, number]; margin?: number }): this;
    registerFont(name: string, src: Uint8Array): this;
    font(name: string): this;
    fontSize(size: number): this;
    fillColor(color: string): this;
    strokeColor(color: string): this;
    lineWidth(width: number): this;
    text(text: string, x: number, y: number, options?: TextOptions): this;
    rect(x: number, y: number, width: number, height: number): this;
    roundedRect(x: number, y: number, width: number, height: number, radius: number): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    fill(color?: string): this;
    stroke(color?: string): this;
    fillAndStroke(fill: string, stroke: string): this;
    save(): this;
    restore(): this;
    struct(type: string, options?: { lang?: string; alt?: string }): PDFStructureElement;
    addStructure(element: PDFStructureElement): this;
    markStructureContent(type: string): PDFStructureContent;
    markContent(tag: 'Artifact', options: { type: 'Layout' | 'Pagination' }): this;
    endMarkedContent(): this;
    end(): void;
  }
}
