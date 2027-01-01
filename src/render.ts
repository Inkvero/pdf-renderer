// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError, withStackRead } from './errors.ts';
import { tally } from './font-limits.ts';
import { FontSession } from './font-reader.ts';
import { FontBook, fontMemory, textMemory } from './fonts.ts';
import type { FontInput } from './fonts.ts';
import { createGuard, drive } from './guard.ts';
import type { Guard } from './guard.ts';
import type { DocumentNode } from './tree.ts';
import { sha256 } from './hash.ts';
import { readInput } from './input.ts';
import { DEFAULT_LIMITS, readOptions } from './options.ts';
import type { AssetInput } from './options.ts';
import { createLayoutContext } from './layout/blocks.ts';
import type { Item, LaidOut, ResolvedAssets } from './layout/items.ts';
import { paginateSteps } from './layout/paginate.ts';
import { Damaged } from './png-convert.ts';
import { partsOf, reducePng, reducedSize } from './png-reduce.ts';
import { checkPixels, readPng } from './png.ts';
import { PictureSession, reducedKey } from './picture-memory.ts';
import { readSvg } from './svg.ts';
import { checkTree } from './validate.ts';
import { renderer } from './version.ts';
import { PdfkitWriter } from './writer-pdfkit.ts';

/**
 * Bounds on the work and memory of one render. Each is a whole number of at least 0; past one, `render`
 * rejects with `RenderError('LIMIT_EXCEEDED', ..., { limit, value })`, `limit` naming the field and
 * `value` the limit in force. When the count that passed `maxItems`, `maxPathSegments`, `maxGradients` or
 * `maxGradientStops` was that of an SVG asset's drawing, `details` also hold `asset`, the key of that asset in
 * `options.assets`: the drawing being counted then, not the asset that used the most (see docs/limits.md).
 */
export interface Limits {
  /** Pages the document may have. Default 200. Pagination stops as soon as content reaches the next page. */
  maxPages: number;
  /**
   * Size of the input: the bytes of every font and asset plus the document tree, counted as 8 bytes for
   * every value (object, array, string, number, boolean, null) plus the UTF-8 length of every string and
   * object key; holes in arrays are refused. Default 8,000,000. Checked first, before the document is
   * validated, fonts are read or assets are checked.
   */
  maxInputBytes: number;
  /**
   * Gradient stops the PDF may hold, counted for every gradient the writer makes; a gradient drawn again on
   * the same page with the same transform counts once. Default 20,000. Gradients are written once per
   * page, so a logo with gradients repeated on every page (a header or footer, or a placed block with
   * `pages: 'all'`) counts once per page.
   */
  maxGradientStops: number;
  /**
   * Gradients the PDF may hold, counted like `maxGradientStops`: every SVG shape painted with a gradient
   * is one, unless the same one is drawn again on the same page with the same transform. Default 3,000,
   * which keeps the memory of the largest accepted case under about 300 MB. A logo with gradients
   * repeated on every page counts once per page.
   */
  maxGradients: number;
  /**
   * Pixels (width times height) a PNG asset may have. Default 4,194,304, a 2048 by 2048 image: the writer
   * needs up to about 20 bytes per pixel while it embeds a PNG with transparency, so the largest accepted
   * image adds about 85 MB to the memory of a render. Larger is `ASSET_INVALID` naming the asset, found
   * before its image data is read; a 300 dpi scan of a whole A4 page (8.7 million pixels) needs more.
   */
  maxImagePixels: number;
  /**
   * Pixels of all PNG assets together, each distinct file counted once (the same bytes under two names are
   * one image) and every provided asset counted, used or not, since each is decompressed to be checked.
   * Default 8,388,608, two images of 2048 by 2048: the worst case measured, two distinct 2048 by 2048 RGBA
   * images, peaks at about 300 to 314 MB for the whole process. A logo and ten 800 by 300 signatures need 6.6
   * million. Checked before an asset's image data is read.
   */
  maxDocumentImagePixels: number;
  /**
   * Segments of path data the PDF may hold: every segment (move, line, curve, close) of each SVG shape
   * drawn and of its clip paths, counted for every placement on every page; a clip that consecutive shapes
   * share is written, and counted, once for them. Default 250,000, which keeps the memory of the largest
   * accepted case under about 300 MB. A logo repeated on every page counts once per page.
   */
  maxPathSegments: number;
  /**
   * The backstop for runaway text work: characters of text handed to the shaper (fontkit) while laying out,
   * in all; text measured again in the same style is usually remembered and not counted again. Default
   * 5,000,000. Text made of entirely distinct words shapes about 2.9 characters per character of text, so a
   * 200-page document of such text shapes about 2.6 million and the default leaves roughly a factor of two;
   * ordinary prose repeats its words and shapes far fewer. Shaping costs about 8 to 10 microseconds per
   * character, so the default bounds that work to under a minute. Callers that render untrusted input
   * should also set `timeoutMs`.
   */
  maxShapedCharacters: number;
  /**
   * Positioned items and structure elements the layout may make, in all: every text run, rectangle, line,
   * image and SVG shape on every page (header and footer content, repeated table header rows and blocks
   * placed on every page counted once per page they are drawn on) plus every element of the tag tree.
   * Charged while the document is laid out, before the items are made. Default 30,000.
   */
  maxItems: number;
}

export interface RenderOptions {
  /** At most 64; more is `LIMIT_EXCEEDED` with `{ limit: 'maxFonts', value: 64 }`. The bytes are copied. */
  fonts: FontInput[];
  /**
   * Families of `fonts`, in order, that a character is drawn from when the font of its text has no glyph
   * for it: the first that has it. At most 8, none twice, each with a face of weight 400 and style normal,
   * and a space in every face; anything else is `DOCUMENT_INVALID`. Without it, nothing falls back.
   */
  fallbackFonts?: string[];
  /** At most 256; more is `LIMIT_EXCEEDED` with `{ limit: 'maxAssets', value: 256 }`. The bytes are copied. */
  assets?: Record<string, { type: 'png' | 'svg'; data: Uint8Array }>;
  signal?: AbortSignal;
  timeoutMs?: number;
  limits?: Partial<Limits>;
  /**
   * Whether the render may use and keep fonts parsed by earlier renders. Default `true`: a font file is
   * parsed once per process, found again by its bytes, and later renders with it skip reading it again. The
   * result is the same bytes either way. At most 64 font files and 16,000,000 bytes of them are kept, with the
   * tables parsed from them, the least recently used forgotten first. `false` reads every font from its bytes
   * and keeps nothing.
   */
  rememberFonts?: boolean;
  /**
   * Whether the render may use and keep texts shaped by earlier renders in the same process. Default `false`: every
   * render shapes its texts itself. With `true`, a text the layout shapes (a word, a line) in a font file the font
   * memory keeps is kept with its glyphs and positions, found by the font file, its features and the text itself,
   * and a later render with `rememberText: true` that sets the same text in the same file with the same features
   * takes it instead of shaping it again. The result is the same bytes either way. The texts are kept as they are,
   * so the memory holds the content of earlier documents: at most 4,000,000 bytes, in two generations, the least
   * recently used dropped first, until `clearMemory` empties it. Nothing is kept or used with `rememberFonts: false`,
   * nor with a font library (fontkit) other than the version this package depends on exactly as it is published
   * (another version, or a copy rewritten by a bundler or a minifier).
   * `createTextChecker` refuses it, as it refuses `assets`: a checker shapes no text.
   */
  rememberText?: boolean;
  /**
   * Whether the render may use and keep PNG assets read by earlier renders in the same process. Default `false`:
   * every render reads, checks and compresses its PNG assets itself. With `true`, a PNG file is found again by its
   * bytes, and a later render with `rememberPictures: true` takes what was read and compressed from it before
   * instead of doing that work again. The result is the same bytes either way, and every limit counts as without it.
   * The memory holds the pixels of earlier documents' pictures: at most 8 files and 32,000,000 bytes (a picture that
   * would take more than 16,000,000 bytes is not kept), the one used longest ago dropped first, until `clearMemory`
   * empties it. A file is kept once a render has read and embedded it whole; a render stopped half way keeps nothing
   * of it. With `maxImageResolution`, a file the render reduces is kept as its reduction, found by the file and the
   * size it was reduced to. `createTextChecker` refuses it, as it refuses `assets`: a checker reads no picture.
   */
  rememberPictures?: boolean;
  /**
   * The most pixels per inch a PNG picture is embedded with: a whole number from 72 to 1,200, for example
   * `maxImageResolution: 300`; anything else is `DOCUMENT_INVALID`. Default: none, every PNG is embedded with all its
   * pixels, as without the option. With it, a PNG file drawn narrower than its pixels need at that resolution is
   * embedded with fewer pixels: as wide as its widest drawing needs (`ceil(width in points × resolution / 72)`) and as
   * high in proportion, each pixel the exact area average of the pixels under it. One copy serves every drawing of the
   * file, so a narrower drawing prints at a higher resolution. The drawn size does not change, the limits count the
   * pixels of the file as given, and a reduction that would not make the file smaller is not made. SVG drawings are
   * not affected. `createTextChecker` refuses it, as it refuses `assets`: a checker reads no picture.
   */
  maxImageResolution?: number;
}

export interface RenderResult {
  pdf: Uint8Array;
  /** SHA-256 of `pdf`, lower-case hex. */
  sha256: string;
  pageCount: number;
  /** Names the renderer, version and conformance level; also written as the PDF producer. */
  renderer: string;
  /** `meta.templateVersion` of the document, when it has one. */
  templateVersion?: string;
}

/**
 * Checks and decodes every provided asset, used or not; their shape was checked when the options were read.
 * Throws `RenderError('ASSET_INVALID', ..., { asset, reason })` naming the first asset that fails, and
 * `LIMIT_EXCEEDED` past `maxDocumentImagePixels`; a PNG with more than `maxImagePixels` pixels is
 * `ASSET_INVALID`. A PNG whose bytes were already read is not read again. `guard` is checked while each
 * asset is read and may pause between assets. With `pictures`, a PNG kept by an earlier render is taken from
 * the memory instead of being read: its size is checked against `maxImagePixels` and counted against
 * `maxDocumentImagePixels` at the same point, with the same errors.
 */
export async function resolveAssets(
  assets: Record<string, AssetInput> | undefined,
  guard?: Guard,
  limits: Pick<Limits, 'maxImagePixels' | 'maxDocumentImagePixels'> = DEFAULT_LIMITS,
  pictures?: PictureSession,
): Promise<ResolvedAssets> {
  const resolved: ResolvedAssets = Object.create(null) as ResolvedAssets;
  if (assets === undefined) return resolved;
  const checkpoint = (): void => guard?.checkpoint();
  /** The size and the bytes to embed of each PNG read so far, by the SHA-256 of its bytes. */
  const pngs = new Map<string, { width: number; height: number; data: Uint8Array }>();
  let pixels = 0;
  const reserve = (n: number): void => {
    pixels += n;
    if (pixels > limits.maxDocumentImagePixels) {
      throw new RenderError('LIMIT_EXCEEDED', `the PNG assets have more than ${limits.maxDocumentImagePixels} pixels`, {
        limit: 'maxDocumentImagePixels',
        value: limits.maxDocumentImagePixels,
      });
    }
  };
  for (const [name, asset] of Object.entries(assets)) {
    if (asset.type === 'png') {
      const key = sha256(asset.data);
      let png = pngs.get(key);
      if (!png) {
        const kept = pictures?.find(key);
        if (kept) {
          // Read before, so every check of the file passed but those of the limits, made here as reading it would.
          checkpoint();
          checkPixels(kept.width, kept.height, name, limits.maxImagePixels);
          reserve(kept.width * kept.height);
          png = kept;
        } else {
          png = await readPng(asset.data, name, checkpoint, { maxPixels: limits.maxImagePixels, reserve, pause: () => guard?.pause() });
          pictures?.read(key, png);
        }
        pngs.set(key, png);
      }
      // The file as given, or its plain 8-bit rewrite when the writer would draw the original wrongly.
      resolved[name] = { type: 'png', width: png.width, height: png.height, data: png.data };
    } else {
      resolved[name] = { type: 'svg', drawing: readSvg(asset.data, name, checkpoint) };
    }
    const pause = guard?.pause();
    if (pause) await pause;
  }
  return resolved;
}

/**
 * The file to embed `data` reduced to `size`: taken from the picture memory when an earlier render kept that
 * reduction, otherwise made now, with `guard` checked on every row. `undefined` when the file stays as given: its
 * reduction is not smaller than it, or its image data does not fit its header, which only a palette file embedded as
 * given can do (an index beyond its palette, which the writer draws as before). A reduction made now is kept, with
 * `pictures`, once the writer has embedded it.
 */
async function reducedFile(data: Uint8Array, size: { width: number; height: number }, guard: Guard, pictures?: PictureSession): Promise<Uint8Array | undefined> {
  guard.checkpoint();
  const file = pictures?.keyOf(data);
  const key = file === undefined ? undefined : reducedKey(file, size);
  const kept = key === undefined ? undefined : pictures!.find(key);
  if (kept) return kept.data;
  let reduced: Uint8Array;
  try {
    reduced = await reducePng(partsOf(data, guard.checkpoint), size, guard.checkpoint, () => guard.pause());
  } catch (error) {
    if (error instanceof Damaged) return undefined;
    throw error;
  }
  if (reduced.length >= data.length) return undefined;
  if (key !== undefined) pictures!.read(key, { ...size, data: reduced });
  return reduced;
}

/**
 * Embeds each PNG file with no more pixels than its widest drawing needs at `resolution` pixels per inch. The layout
 * draws a PNG only as an item of its own on a page (the bands, table cells, placed blocks and the rest all end up
 * there, and SVG groups hold only shapes), so the items of the pages are every drawing. A file is known by its bytes:
 * `resolveAssets` gives every name of the same bytes one array, the file to embed, which all their items share. A
 * file drawn narrower than its pixels need is reduced to the size `reducedSize` gives for its widest drawing (see
 * `reducedFile`), and every item of the file then draws that one file, in the box it was laid out in; the others stay
 * as they are. Files are reduced one after the other, with a turn of the event loop between them.
 */
async function reducePictures(laidOut: LaidOut, assets: ResolvedAssets, resolution: number, guard: Guard, pictures?: PictureSession): Promise<LaidOut> {
  /** The size in pixels of each file to embed. */
  const sizes = new Map<Uint8Array, { width: number; height: number }>();
  for (const asset of Object.values(assets)) if (asset.type === 'png') sizes.set(asset.data, asset);
  /** The width of the widest drawing of each file, in points, in the order the files are first drawn. */
  const widest = new Map<Uint8Array, number>();
  for (const page of laidOut.pages) {
    guard.checkpoint();
    for (const item of page.items) if (item.kind === 'png') widest.set(item.data, Math.max(widest.get(item.data) ?? 0, item.width));
  }
  const reduced = new Map<Uint8Array, Uint8Array>();
  for (const [data, drawn] of widest) {
    const source = sizes.get(data)!;
    const size = reducedSize(source.width, source.height, drawn, resolution);
    if (size.width < source.width) {
      const file = await reducedFile(data, size, guard, pictures);
      if (file) reduced.set(data, file);
    }
    const pause = guard.pause();
    if (pause) await pause;
  }
  if (reduced.size === 0) return laidOut;
  const replace = (item: Item): Item => {
    if (item.kind !== 'png') return item;
    const file = reduced.get(item.data);
    return file ? { ...item, data: file } : item;
  };
  return { ...laidOut, pages: laidOut.pages.map((page) => ({ ...page, items: page.items.map(replace) })) };
}

/** The message of every `INTERNAL` error. */
const INTERNAL_MESSAGE = 'internal error in the renderer or a dependency';

/** The message of what was thrown, as a string; reading it can throw too, so nothing is assumed about it. */
function messageOf(thrown: unknown): string {
  try {
    if (thrown instanceof Error) return String(thrown.message);
  } catch {
    return 'an error without a readable message';
  }
  try {
    return String(thrown);
  } catch {
    return 'a value that cannot be described';
  }
}

/** A `RenderError` as it is; anything else as `INTERNAL`, keeping only its message. */
export function typed(thrown: unknown): RenderError {
  try {
    if (thrown instanceof RenderError) return thrown;
  } catch {
    // A thrown proxy whose prototype cannot be read is not one of ours.
  }
  return new RenderError('INTERNAL', INTERNAL_MESSAGE, { cause: messageOf(thrown) });
}

/**
 * Lays out a document description and writes it as tagged PDF/A-2a. The same input gives the same bytes,
 * whether the render runs alone or next to others.
 *
 * `timeoutMs` and `signal` are checked at checkpoints all through the work: past the time limit the
 * render rejects with `TIMEOUT`, after an abort with `ABORTED`. The render gives way to the event loop
 * every 50 checkpoints, between top-level blocks, pages and assets, so several renders interleave and an
 * abort from a timer is seen; one very large block is laid out without giving way, but still stops on
 * the time limit. A failed render leaves nothing running and no listener on the signal.
 *
 * `document` is checked at run time exactly as `validateDocument` checks it, whatever its type says: a tree
 * parsed from JSON can be passed through `validateDocument` first, which returns it as a `DocumentNode`.
 *
 * It rejects only with a `RenderError`. Anything else thrown inside it, by the renderer or a dependency, is
 * a defect and becomes `RenderError('INTERNAL', ..., { cause })`, `cause` being the original message.
 */
export async function render(document: DocumentNode, options: RenderOptions): Promise<RenderResult> {
  // The font book of the render, which holds the lookup tables of its fonts until the render ends, however it ends.
  const held: FontBook[] = [];
  try {
    return await renderDocument(document, options, held);
  } catch (error) {
    // Every rejection is a RenderError: anything else is a defect, reported as INTERNAL. Its stack is read before it leaves,
    // so that the error does not keep what the render worked on (`withStackRead`).
    throw withStackRead(typed(error));
  } finally {
    for (const book of held) book.release();
  }
}

async function renderDocument(document: unknown, options: RenderOptions, held: FontBook[]): Promise<RenderResult> {
  const started = performance.now();
  // The caller's objects are read here, once; everything after works on this copy (except `signal.aborted`).
  const { signal, timeoutMs, limits, fonts, fallbackFonts, assets: assetInput, rememberFonts, rememberText, rememberPictures, maxImageResolution, inputBytes } =
    readOptions(options);
  const guard = createGuard({ signal, timeoutMs, started });

  // The size check bounds everything after it, so it runs before the tree is validated or anything is read.
  const input = readInput(document, inputBytes, limits.maxInputBytes, guard.checkpoint);
  const doc = checkTree(input.document, { checkpoint: guard.checkpoint });
  const pictures = rememberPictures ? new PictureSession() : undefined;
  let assets: Awaited<ReturnType<typeof resolveAssets>> | undefined;
  const attempt = async (remember: boolean): Promise<RenderResult> => {
    // The fonts are opened before the assets are read, so that a refused font is reported first, also when they are opened again.
    const session = new FontSession(limits.maxInputBytes, guard.checkpoint);
    // The outlines of its glyphs are kept until it ends (`font-guard.ts`).
    session.keepsOutlines = true;
    try {
      const book = new FontBook(fonts, {
        checkpoint: guard.checkpoint,
        maxShapedCharacters: limits.maxShapedCharacters,
        fallbackFonts,
        lookupTables: true,
        maxInputBytes: limits.maxInputBytes,
        session,
        // The kept texts are known by their font files in the font memory: without it, nothing is kept.
        ...(remember ? { memory: fontMemory, ...(rememberText ? { textMemory } : {}) } : {}),
      });
      held.push(book);
      assets ??= await resolveAssets(assetInput, guard, limits, pictures);
      return await writeDocument(doc, book, assets, guard, limits, pictures, maxImageResolution);
    } catch (error) {
      // A font that other renders use is counted with what they read of it. Whether this document passes a bound by
      // itself is found on fonts read for it alone, so that the answer is the same whatever was rendered before.
      if (error === session.stop && session.counted && session.shared && remember) {
        // Nothing this attempt kept stays while the next one runs.
        session.letOutlinesGo('end');
        tally('secondRuns');
        return attempt(false);
      }
      throw error;
    } finally {
      // However it ends, it keeps no outline after.
      session.letOutlinesGo('end');
      session.report();
      fontMemory.trim();
    }
  };
  return attempt(rememberFonts);
}

/**
 * The checked `meta.custom` for the writer, sorted by key (UTF-16 code units), so the same values give the same bytes:
 * nothing when it is absent or has no key, so such a document is written exactly as without it.
 */
function customEntries(custom: Record<string, string> | undefined): { custom?: [string, string][] } {
  if (custom === undefined) return {};
  const keys = Object.keys(custom).sort();
  return keys.length === 0 ? {} : { custom: keys.map((key) => [key, custom[key]!]) };
}

/** Lays out the checked document with the fonts of `book` and writes it. */
async function writeDocument(
  doc: ReturnType<typeof checkTree>,
  book: FontBook,
  assets: Awaited<ReturnType<typeof resolveAssets>>,
  guard: ReturnType<typeof createGuard>,
  limits: ReturnType<typeof readOptions>['limits'],
  pictures: PictureSession | undefined,
  maxImageResolution: number | undefined,
): Promise<RenderResult> {
  // Glyphs are checked as text is laid out, on exactly the text that is drawn.
  const ctx = createLayoutContext(doc, book, {
    assets,
    checkpoint: guard.checkpoint,
    limits: { maxItems: limits.maxItems, maxPathSegments: limits.maxPathSegments },
  });
  const paginated = await drive(paginateSteps(doc, ctx, { maxPages: limits.maxPages }), guard);
  // Only with the option: without it, every PNG is embedded as `resolveAssets` gave it.
  const laidOut = maxImageResolution === undefined ? paginated : await reducePictures(paginated, assets, maxImageResolution, guard, pictures);
  const writer = new PdfkitWriter({
    maxGradientStops: limits.maxGradientStops,
    maxGradients: limits.maxGradients,
    maxPathSegments: limits.maxPathSegments,
    guard,
    // The runs the layout shaped for the texts drawn: drawn as they are, not shaped again.
    runs: book,
    features: book.features,
    session: book.session,
    ...(pictures ? { pictures } : {}),
  });
  const pdf = await writer.write(laidOut, {
    title: doc.meta.title,
    author: doc.meta.author,
    lang: doc.meta.lang,
    creationDate: doc.meta.creationDate,
    producer: renderer,
    ...customEntries(doc.meta.custom),
  });
  return {
    pdf,
    sha256: sha256(pdf),
    pageCount: laidOut.pages.length,
    renderer,
    ...(doc.meta.templateVersion !== undefined ? { templateVersion: doc.meta.templateVersion } : {}),
  };
}
