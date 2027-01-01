// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// pdfkit 0.21 compresses streams with the zlib of the Node.js module object and offers no way to pass a
// deflate of one's own. The document below hands every stream it writes to the renderer's pinned deflate
// (see deflate.ts) instead: each object it makes is told so on its own, so nothing that another document
// or another library in the process uses is changed, neither `node:zlib` nor pdfkit's classes.
//
// pdfkit compresses in two places, both covered here:
// - an indirect object whose stream it compresses (page content, form XObjects, fonts, ToUnicode maps, the
//   colour profile) deflates its bytes when it is finalized, if its `compress` is still set then: the
//   XMP metadata has it cleared after the object is made, and stays uncompressed;
// - a PNG with an alpha channel, with palette transparency or interlaced has its pixels decoded and
//   deflated again whatever `compress` says: those three methods of the image are replaced on the image.
//   Such pixels can be many megabytes, so they are deflated in pieces with the render's checkpoint
//   between them (see `deflatePieces`), and a time limit or an abort stops the embedding within a piece.
//   What they compressed can be read back once the image is embedded (`takeCompressedPixels`), and given to an
//   image of the same file in a later document instead (`useCompressedPixels`), which then neither decodes
//   nor compresses its pixels.
// The bytes are those pdfkit 0.21.0 writes with the zlib of official Node.js builds.

import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
import type { DocumentOptions, PDFImage, PDFReference } from 'pdfkit';
import { deflate, deflatePieces } from './deflate.ts';
import { fingerprint } from './fonts.ts';

/** What finalizing a pdfkit 0.21 indirect object reads: whether to compress, and the chunks written. */
interface Finalizable {
  compress: boolean;
  buffer: Uint8Array[];
  finalize(): void;
}

/** A pdfkit 0.21 PNG image before it is embedded, with the png-js image it decodes. */
interface PngImage {
  width: number;
  height: number;
  imgData: Uint8Array | null;
  alphaChannel?: Uint8Array;
  image: {
    colors: number;
    bits: number;
    interlaceMethod: number;
    transparency: { indexed?: number[] };
    decodePixelsSync(): Uint8Array;
  };
  splitAlphaChannel(): void;
  loadIndexedAlphaChannel(): void;
  decodeData(): void;
}

const concat = (chunks: Uint8Array[]): Uint8Array => {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
};

/** Makes `ref` deflate its stream with the pinned deflate when it is finalized, and pdfkit leave it as it is. */
function deflateOnFinalize(ref: PDFReference): void {
  const object = ref as unknown as Finalizable;
  const finalize = object.finalize;
  object.finalize = function (this: Finalizable): void {
    if (this.compress && this.buffer.length > 0) {
      this.buffer = [deflate(concat(this.buffer))];
      this.compress = false;
    }
    finalize.call(this);
  };
}

/** The pixels each image compressed while it was embedded, colour and alpha, as `deflatePixels` made them. */
const compressed = new WeakMap<object, { colour?: Uint8Array; alpha?: Uint8Array }>();

/**
 * What `image` compressed of its pixels while it was embedded: its colour, when it decoded and compressed it, and
 * its alpha, when it has transparency; nothing of an image embedded as its file is. Given once: the image holds
 * nothing of it after.
 */
export function takeCompressedPixels(image: PDFImage): { colour?: Uint8Array; alpha?: Uint8Array } {
  const pixels = compressed.get(image) ?? {};
  compressed.delete(image);
  return pixels;
}

/**
 * Makes a PNG image, opened and not yet embedded, take `pixels` as what it would compress of its pixels:
 * what `takeCompressedPixels` gave for an image of the same file. The image is then embedded with the same bytes,
 * without decoding or compressing anything.
 */
export function useCompressedPixels(image: PDFImage, pixels: { colour?: Uint8Array; alpha?: Uint8Array }): void {
  const png = image as unknown as PngImage;
  const take = function (this: PngImage): void {
    if (pixels.colour) this.imgData = pixels.colour;
    if (pixels.alpha) this.alphaChannel = pixels.alpha;
  };
  png.splitAlphaChannel = take;
  png.loadIndexedAlphaChannel = take;
  png.decodeData = take;
}

/**
 * Makes a PNG image deflate the pixels it decodes with the pinned deflate. The three methods do what
 * pdfkit 0.21.0's `PNGImage` methods of the same names do (MIT License, Copyright (c) 2014 Devon Govett),
 * with only the deflate changed: in pieces, with `checkpoint` between them, giving the bytes of one call.
 */
function deflatePixels(image: PngImage, checkpoint: () => void): void {
  const deflate = (data: Uint8Array): Uint8Array => deflatePieces(data, checkpoint);
  image.splitAlphaChannel = function (this: PngImage): void {
    const pixels = this.image.decodePixelsSync();
    const colors = this.image.colors;
    const count = this.width * this.height;
    const colour = new Uint8Array(count * colors);
    const alpha = new Uint8Array(count);
    const skip = this.image.bits === 16 ? 1 : 0;
    let i = 0;
    let p = 0;
    let a = 0;
    while (i < pixels.length) {
      for (let c = 0; c < colors; c += 1) {
        colour[p++] = pixels[i++]!;
        i += skip;
      }
      alpha[a++] = pixels[i++]!;
      i += skip;
    }
    this.imgData = deflate(colour);
    this.alphaChannel = deflate(alpha);
    compressed.set(this, { colour: this.imgData, alpha: this.alphaChannel });
  };
  image.loadIndexedAlphaChannel = function (this: PngImage): void {
    const transparency = this.image.transparency.indexed!;
    const pixels = this.image.decodePixelsSync();
    const alpha = new Uint8Array(this.width * this.height);
    let i = 0;
    for (let j = 0; j < pixels.length; j += 1) alpha[i++] = transparency[pixels[j]!]!;
    const interlaced = this.image.interlaceMethod === 1;
    if (interlaced) this.imgData = deflate(pixels);
    this.alphaChannel = deflate(alpha);
    compressed.set(this, { ...(interlaced ? { colour: this.imgData! } : {}), alpha: this.alphaChannel });
  };
  image.decodeData = function (this: PngImage): void {
    this.imgData = deflate(this.image.decodePixelsSync());
    compressed.set(this, { colour: this.imgData });
  };
}

/**
 * The fingerprint (`fingerprint` in `fonts.ts`) of the source text of pdfkit 0.21.0's `initFonts`, which names the
 * fields a document keeps its fonts in. A document lets go of its fonts (`letGoOfFonts`) only where the installed
 * pdfkit's `initFonts` is this one: with another release, or the function replaced, the document keeps them as pdfkit
 * leaves them.
 * @internal
 */
export const PDFKIT_FONT_FIELDS_CODE = '1170e776453f12:471';

/** Whether `initFonts` as the document has it is pdfkit 0.21.0's, once per function and process. */
const fontFieldsCode = new WeakMap<object, boolean>();
const knowsFontFields = (doc: object): boolean => {
  const initFonts = (doc as { initFonts?: unknown }).initFonts;
  if (typeof initFonts !== 'function') return false;
  let known = fontFieldsCode.get(initFonts);
  if (known === undefined) {
    known = fingerprint(Function.prototype.toString.call(initFonts)) === PDFKIT_FONT_FIELDS_CODE;
    fontFieldsCode.set(initFonts, known);
  }
  return known;
};

/**
 * A pdfkit document whose streams are all compressed by the pinned deflate. `checkpoint` is called between
 * the pieces of the pixels of an image (see `deflatePixels`); what it throws stops the drawing of the image.
 */
export class DeflatingDocument extends PDFDocument {
  // Set after pdfkit's constructor, which opens no image.
  private readonly checkpoint: () => void;

  constructor(options: DocumentOptions, checkpoint: () => void = () => {}) {
    super(options);
    this.checkpoint = checkpoint;
  }

  // Also called from pdfkit's own constructor, for the objects every document has.
  override ref(data: Record<string, unknown>): PDFReference {
    const ref = super.ref(data);
    deflateOnFinalize(ref);
    return ref;
  }

  /**
   * Lets go of the fonts the document opened and was given, as `initFonts` left the fields before the first font: for
   * a document whose output has ended, or that was stopped and will write nothing more. Until the event loop turns,
   * the document can stay reachable from the stack of the code that wrote it, and with its fonts the parsed tables
   * they read. Does nothing where pdfkit's fields are not those of 0.21.0 (`PDFKIT_FONT_FIELDS_CODE`).
   */
  letGoOfFonts(): void {
    if (!knowsFontFields(this)) return;
    const fields = this as unknown as Record<string, unknown>;
    fields._fontFamilies = {};
    fields._fontsBySource = new WeakMap();
    fields._fontSource = null;
    fields._font = null;
    fields._registeredFonts = {};
  }

  /**
   * Adds `entries` to the document information dictionary, after the entries given to the constructor, and derives the
   * file identifier again from the whole dictionary exactly as pdfkit 0.21.0 derives it in its constructor
   * (`PDFSecurity.generateFileID`): the MD5 of the creation date in milliseconds and then one `key: value` line for each
   * entry, in order. Entries whose names the caller chooses are added here and never given to the constructor: pdfkit's
   * derivation calls the dictionary's `hasOwnProperty` method, which an entry of that name would hide.
   */
  addInfo(entries: ReadonlyArray<readonly [string, string]>): void {
    if (entries.length === 0) return;
    const fields = this as unknown as { info?: unknown; _id?: unknown };
    const info = fields.info;
    if (typeof info !== 'object' || info === null || !(fields._id instanceof Uint8Array) || !((info as { CreationDate?: unknown }).CreationDate instanceof Date)) {
      throw new Error('internal error: the PDF library is not the one this is written for');
    }
    const dictionary = info as Record<string, unknown>;
    for (const [key, value] of entries) Object.defineProperty(dictionary, key, { value, enumerable: true, writable: true, configurable: true });
    let text = `${(dictionary.CreationDate as Date).getTime()}\n`;
    for (const key of Object.keys(dictionary)) text += `${key}: ${String((dictionary[key] as { valueOf(): unknown }).valueOf())}\n`;
    fields._id = new Uint8Array(createHash('md5').update(new TextEncoder().encode(text)).digest());
  }

  override openImage(data: Uint8Array): PDFImage {
    const image = super.openImage(data);
    if (typeof (image as unknown as Partial<PngImage>).splitAlphaChannel === 'function') deflatePixels(image as unknown as PngImage, this.checkpoint);
    return image;
  }
}
