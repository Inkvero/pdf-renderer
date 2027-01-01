// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type PDFDocument from 'pdfkit';
import type { DocumentOptions, PDFGradient, PDFImage, PDFStructureElement } from 'pdfkit';
import { RenderError, limitDetails, withStackRead } from './errors.ts';
import type { FontSession } from './font-reader.ts';
import type { Face, FontBook, KeptRun, Shaping } from './fonts.ts';
import type { Font } from 'fontkit';
import type { Guard } from './guard.ts';
import { sha256 } from './hash.ts';
import { drawnFrom, sameClip } from './layout/items.ts';
import type { GroupShape, Item, LaidOut, Paint, PathShape, Shape, TagRef } from './layout/items.ts';
import { parsePath } from './path.ts';
import type { PathCommand } from './path.ts';
import { DeflatingDocument, takeCompressedPixels, useCompressedPixels } from './pdfkit-document.ts';
import type { PictureSession } from './picture-memory.ts';
import type { NeutralScript } from './text/neutral-script.ts';
import { FontFeatures } from './text/features.ts';
import { shapeRun } from './text/shape.ts';
import { Transparency } from './transparency.ts';
import type { Writer, WriterMeta } from './writer.ts';

const ARTIFACT_TYPES = { layout: 'Layout', pagination: 'Pagination' } as const;

/** 00:00:00 UTC of a `YYYY-MM-DD` date. */
const midnightUtc = (date: string): Date => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day));
};

const sameRef = (a: TagRef, b: TagRef): boolean =>
  'tag' in a ? 'tag' in b && a.tag === b.tag : 'artifact' in b && a.artifact === b.artifact;

/**
 * Splits a page's items into runs of consecutive items with the same tag or artifact kind. The runs of one line
 * of a paragraph with right-to-left text are a group of their own (they share `logical`).
 */
const groupByRef = (items: Item[]): Item[][] => {
  const groups: Item[][] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && !readsOtherwise(item) && !readsOtherwise(last[0]!) && sameRef(last[0]!, item) && logicalOf(last[0]!) === logicalOf(item)) last.push(item);
    else groups.push([item]);
  }
  return groups;
};

/** The typed text a line of a paragraph with right-to-left text shares among its runs, or undefined. */
const logicalOf = (item: Item): { text: string } | undefined => (item.kind === 'text' ? item.logical : undefined);

/** A tagged run that ends with a hyphen added at a line break: it is a group of its own, read without it. */
const readsOtherwise = (item: Item): item is Extract<Item, { kind: 'text' }> & { tag: number } =>
  item.kind === 'text' && item.end === 'hyphen' && 'tag' in item && item.logical === undefined;

/** A tagged line of a paragraph with right-to-left text: read as its typed text. */
const readsTyped = (item: Item): item is Extract<Item, { kind: 'text' }> & { tag: number; logical: { text: string } } =>
  item.kind === 'text' && item.logical !== undefined && 'tag' in item;

/** A soft hyphen: what a hyphen added at a line break is read as, so that the word is read whole. */
const SOFT_HYPHEN = '\u00AD';

/**
 * Each distinct PNG once, by content, opened in order of first use: the same bytes are embedded once. With a
 * picture memory, a PNG the render found in it is embedded from the pixels kept, and one it read is kept once
 * embedded (see `PictureSession`).
 */
class Images {
  private readonly opened = new Map<string, PDFImage>();
  /** The SHA-256 of each asset's bytes: every drawing of an asset shares its bytes, which are hashed once. */
  private readonly keys = new WeakMap<Uint8Array, string>();
  private readonly doc: PDFDocument;
  private readonly pictures: PictureSession | undefined;

  constructor(doc: PDFDocument, pictures?: PictureSession) {
    this.doc = doc;
    this.pictures = pictures;
  }

  draw(item: Extract<Item, { kind: 'png' }>): void {
    const kept = this.pictures?.kept(item.data);
    let key = kept?.dataKey ?? this.keys.get(item.data);
    if (key === undefined) {
      key = sha256(item.data);
      this.keys.set(item.data, key);
    }
    try {
      let image = this.opened.get(key);
      const opening = !image;
      if (!image) {
        image = this.doc.openImage(item.data);
        if (kept) useCompressedPixels(image, kept);
        this.opened.set(key, image);
      }
      this.doc.image(image, item.x, item.y, { width: item.width, height: item.height });
      if (opening) {
        // Embedded whole: what it compressed is given away, and kept when the render read the file itself.
        const pixels = takeCompressedPixels(image);
        if (kept) this.pictures!.reused();
        else this.pictures?.embedded(item.data, key, pixels);
      }
    } catch (error) {
      if (error instanceof RenderError) throw error;
      throw new RenderError('ASSET_INVALID', `asset "${item.asset}": the PNG could not be decoded`, {
        asset: item.asset,
        reason: 'the PNG could not be decoded',
      });
    }
  }
}

/** Adds path commands to the current path. */
const trace = (doc: PDFDocument, commands: PathCommand[]): void => {
  for (const { op, points: p } of commands) {
    if (op === 'M') doc.moveTo(p[0]!, p[1]!);
    else if (op === 'L') doc.lineTo(p[0]!, p[1]!);
    else if (op === 'C') doc.bezierCurveTo(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!, p[5]!);
    else doc.closePath();
  }
};

/**
 * Gradients already made on the current page, by definition and item transform. pdfkit embeds a gradient
 * per page and per drawing matrix: a gradient object used again on a later page is not added to that
 * page's resources. So only a gradient used again on the same page with the same transform is shared;
 * `maxGradientStops` and `maxGradients` bound all the others.
 */
type Gradients = Map<string, PDFGradient>;

/** A colour as is, or a gradient, made after the item's transform so the pattern follows it. */
const paintOf = (doc: PDFDocument, shared: Shared, paint: Paint, transform: number[]): string | PDFGradient => {
  if (typeof paint === 'string') return paint;
  const key = JSON.stringify([paint, transform]);
  const known = shared.gradients.get(key);
  if (known) return known;
  // Every gradient made writes its objects and stops into the PDF: the document's totals are limited. A refusal
  // names the asset of the drawing being drawn.
  const { budget } = shared;
  if (budget.gradients + 1 > budget.maxGradients) {
    throw new RenderError(
      'LIMIT_EXCEEDED',
      `the document needs more than ${budget.maxGradients} gradients`,
      limitDetails('maxGradients', budget.maxGradients, shared.asset),
    );
  }
  if (budget.stops + paint.stops.length > budget.maxStops) {
    throw new RenderError(
      'LIMIT_EXCEEDED',
      `the document needs more than ${budget.maxStops} gradient stops`,
      limitDetails('maxGradientStops', budget.maxStops, shared.asset),
    );
  }
  budget.gradients += 1;
  budget.stops += paint.stops.length;
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = paint.coords;
  const gradient = paint.gradient === 'linear' ? doc.linearGradient(a, b, c, d) : doc.radialGradient(a, b, c, d, e, f);
  const [m11 = 1, m12 = 0, m21 = 0, m22 = 1, dx = 0, dy = 0] = paint.transform;
  gradient.setTransform(m11, m12, m21, m22, dx, dy);
  for (const stop of paint.stops) {
    if (stop.opacity === undefined) gradient.stop(stop.offset, stop.color);
    else gradient.stop(stop.offset, stop.color, stop.opacity);
  }
  shared.gradients.set(key, gradient);
  return gradient;
};

type PathItem = PathShape;

/** The clip paths of an item read back into commands. */
const clipsOf = (item: PathItem): { commands: PathCommand[]; rule: 'nonzero' | 'evenodd' }[] =>
  (item.clip ?? []).map(({ d, rule }) => ({ commands: parsePath(d), rule }));

/**
 * Charges `n` segments of path data to the document's budget before they are written; past it,
 * `LIMIT_EXCEEDED`, with nothing of the item written, naming the asset of the drawing being drawn.
 */
const spend = (shared: Shared, n: number): void => {
  const { budget } = shared;
  if (budget.segments + n > budget.maxSegments) {
    throw new RenderError(
      'LIMIT_EXCEEDED',
      `the document needs more than ${budget.maxSegments} path segments`,
      limitDetails('maxPathSegments', budget.maxSegments, shared.asset),
    );
  }
  budget.segments += n;
};

/**
 * Before one of a page's own items is drawn: when it is drawn from an SVG asset, that asset is the one a refusal of a
 * drawing limit names (`Shared.asset`) until the caller clears it, once the item is drawn.
 */
const nameAsset = (shared: Shared, item: Item | Shape): void => {
  const asset = drawnFrom(item as Item);
  if (asset !== undefined) shared.asset = asset;
};

/** Sets the item's transform and its clip paths, which stay in force until the next restore. */
const enter = (doc: PDFDocument, item: PathItem, clips: ReturnType<typeof clipsOf>): void => {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
  doc.transform(a, b, c, d, e, f);
  for (const clip of clips) {
    trace(doc, clip.commands);
    doc.clip(clip.rule);
  }
};

/** The item's own path, stroke settings and paint, in the coordinates and clip already set. */
const paintPath = (doc: PDFDocument, shared: Shared, item: PathItem, commands: PathCommand[]): void => {
  const { fill, stroke } = item;
  // Graphics state before the path: PDF allows no state change between building a path and painting it.
  if (item.fillOpacity !== undefined) doc.fillOpacity(item.fillOpacity);
  if (item.strokeOpacity !== undefined) doc.strokeOpacity(item.strokeOpacity);
  trace(doc, commands);
  const rule = item.fillRule ?? 'nonzero';
  if (stroke) {
    doc.lineWidth(stroke.width);
    if (stroke.cap) doc.lineCap(stroke.cap);
    if (stroke.join) doc.lineJoin(stroke.join);
    if (stroke.miterLimit !== undefined) doc.miterLimit(stroke.miterLimit);
  }
  const paint = (p: Paint): string | PDFGradient => paintOf(doc, shared, p, item.transform);
  if (fill && stroke) doc.fillAndStroke(paint(fill), paint(stroke.color), rule);
  else if (fill) doc.fill(paint(fill), rule);
  else doc.stroke(paint(stroke!.color));
};

const isDrawn = (item: Item | Shape): item is PathItem => item.kind === 'path' && (Boolean(item.fill) || Boolean(item.stroke));

const drawPath = (doc: PDFDocument, shared: Shared, item: PathItem): void => {
  if (!isDrawn(item)) return;
  const clips = clipsOf(item);
  const commands = parsePath(item.d);
  spend(shared, commands.length + clips.reduce((n, clip) => n + clip.commands.length, 0));
  doc.save();
  enter(doc, item, clips);
  paintPath(doc, shared, item, commands);
  doc.restore();
};

/**
 * Draws consecutive drawn paths with the same transform and clip (the shapes of one SVG drawing, clipped
 * to its view box or to a clip path of their group) with that transform and clip set once, each shape in
 * a graphics state of its own inside it. What is painted is the same as when each sets them itself.
 * With `top`, the paths are a page's own items, each drawn in the name of its asset: two drawings placed at the
 * same spot share a run, whose clip is charged with its first path.
 */
const drawClipRun = (doc: PDFDocument, shared: Shared, items: PathItem[], top: boolean): void => {
  const clips = clipsOf(items[0]!);
  let commands = parsePath(items[0]!.d);
  if (top) nameAsset(shared, items[0]!);
  spend(shared, commands.length + clips.reduce((n, clip) => n + clip.commands.length, 0));
  doc.save();
  enter(doc, items[0]!, clips);
  items.forEach((item, k) => {
    if (k > 0) {
      shared.checkpoint();
      if (top) nameAsset(shared, item);
      commands = parsePath(item.d);
      spend(shared, commands.length);
    }
    doc.save();
    paintPath(doc, shared, item, commands);
    doc.restore();
    if (top) shared.asset = undefined;
  });
  doc.restore();
};

/** The part of pdfkit's embedded font that lays out text: fontkit's run, scaled to the font's units. */
interface LayoutFont {
  layoutRun(text: string, features?: string[]): unknown;
  /** The fontkit font, and the factor from its units to pdfkit's (thousandths of the font size). */
  font: Font;
  scale: number;
}

/**
 * Whether pdfkit's font for the text drawn next is the one it made from what the writer registered for `face`
 * (`face._draw ?? face.data`): that parsed font itself, or fontkit's parse of that very array. pdfkit 0.21 draws a
 * face in the font it opened earlier for another face whenever it takes the two for one font (the same `head`
 * checksum adjustment and `name` records, its `isEqualFont`), whatever else differs between the files: a character
 * map, a glyph's advance. Only in the face's own font is a kept run the run pdfkit would make. Fails closed: without
 * fontkit's `stream.buffer`, a face without `_draw` is laid out by pdfkit, as without kept runs.
 */
const isOwnFont = (font: Partial<LayoutFont>, face: Face): boolean => {
  const source = face._draw ?? face.data;
  const parsed = font.font as { stream?: { buffer?: unknown } } | undefined;
  return parsed === source || parsed?.stream?.buffer === source;
};

/** Where the writer finds the runs the layout shaped for the texts it draws (`FontBook.keptRun`). @internal */
export type KeptRuns = Pick<FontBook, 'keptRun'>;

/**
 * A copy of a kept run as fontkit gives one for pdfkit to scale in place: the same glyphs, and positions of its own,
 * one object a glyph made from the four numbers the run's typed array holds for it, with fontkit's four fields in
 * fontkit's order and the values the shaper gave, and the advance width read from them, as fontkit's run reads it.
 */
const copyOf = (kept: KeptRun): { glyphs: KeptRun['glyphs'][number][]; positions: Record<string, number>[]; readonly advanceWidth: number } => ({
  glyphs: kept.glyphs.slice(),
  positions: kept.glyphs.map((_, i) => ({
    xAdvance: kept.positions[i * 4]!,
    yAdvance: kept.positions[i * 4 + 1]!,
    xOffset: kept.positions[i * 4 + 2]!,
    yOffset: kept.positions[i * 4 + 3]!,
  })),
  get advanceWidth(): number {
    let width = 0;
    for (const position of this.positions) width += position.xAdvance!;
    return width;
  },
});

/**
 * Scales a run's positions in place from font units to thousandths of the font size, exactly as pdfkit's
 * `layoutRun` scales fontkit's, and gives its advance.
 */
const scaleRun = (run: { glyphs: readonly { advanceWidth: number }[]; positions: readonly object[] }, scale: number): number => {
  const positions = run.positions as Record<string, number>[];
  let advance = 0;
  positions.forEach((position, i) => {
    for (const k of Object.keys(position)) position[k] = position[k]! * scale;
    position.advanceWidth = run.glyphs[i]!.advanceWidth * scale;
    advance += position.xAdvance!;
  });
  return advance;
};

/**
 * Written against pdfkit 0.21.0. pdfkit lays out every drawn text three times with fontkit (once to encode
 * its glyphs, twice to measure it), and with OpenType features it caches nothing. Each embedded font of the
 * document gets a memory of its last layout, keyed on the text and the features, so the second and third
 * layouts of the same text are the first one again; pdfkit only reads a layout, so the bytes do not change.
 * A single space is the exception: it is laid out each time and leaves the memory as it is.
 * The memory relies on pdfkit's private `_font` and `layoutRun`: where they are missing or behave
 * otherwise, nothing is installed and text is drawn as without it, only slower. Exported for tests.
 *
 * It is also the one way a run of a paragraph with right-to-left text reaches fontkit when it is drawn:
 * `install(doc, shaping)` makes the next text drawn in that font be shaped by `shapeRun` with that shaping,
 * as it was measured. Where that cannot be arranged, `install` throws an internal error, so such a run is
 * never drawn with the shaping pdfkit would choose by itself. In the same way `install(doc, undefined, script)`
 * makes the next text be laid out with that script: a run without a script of its own, drawn with the script of
 * the text around it as it was measured. `remember: false` switches the memory off for other text (for tests);
 * shaped runs and runs with a script go through it either way.
 *
 * Given `runs`, a text the layout shaped and kept (`FontBook.keepForDrawing`) is not shaped again: when pdfkit lays
 * out the whole text drawn next (it does for every text drawn with `features`), the memory gives it a copy of the
 * kept run, scaled as pdfkit scales its own. The layout shaped the same text in another parse of the same font
 * file, without features where it has none where pdfkit passes `[]`; fontkit gives the same glyph ids and positions
 * either way. The copy has the layout's glyph objects, and pdfkit writes the PDF's ToUnicode map (the text copied
 * out of it) from their code points, which two parses give alike only to a glyph made for its characters. So a run
 * is kept only when each of its glyphs has code points and, joined in order, they are exactly the code points of
 * its text (`FontBook.keepForDrawing`); then the copy is the run pdfkit would have made. Any other text, and a run
 * of a paragraph with right-to-left text, is shaped here as before.
 * @internal
 */
export class LayoutMemory {
  /** The fonts given a memory, with what puts each back as it was. */
  private readonly installed = new Map<object, () => void>();
  /** The fonts whose layouts go through this memory, and so can be shaped with a given shaping. */
  private readonly wrapped = new Set<object>();
  private readonly remember: boolean;
  /** How the next text drawn is shaped, set by `install`; absent, as pdfkit lays it out. */
  private next: Shaping | undefined;
  /** The script the next text drawn is laid out with, set by `install`; absent, as pdfkit lays it out. */
  private nextScript: NeutralScript | undefined;
  /** The glyph ids and the advance (in thousandths of the font size) of the last run shaped with a shaping or a script. */
  last: { glyphs: number[]; advance: number } | undefined;
  /** The runs the layout kept for the texts drawn, until `clear`; without them every text is shaped here. */
  private runs: KeptRuns | undefined;
  /** The font, face and size of the text drawn next, set by `install`: where its kept run is looked for. */
  private drawing: { font: object; face: Face; size: number } | undefined;

  constructor(options: { remember?: boolean; runs?: KeptRuns } = {}) {
    this.remember = options.remember ?? true;
    this.runs = options.runs;
  }

  /**
   * Gives the current font of `doc` its memory, once per font. With `shaping`, the next text drawn is shaped
   * with that script and direction; with `script`, it is laid out with that script. When that cannot be arranged,
   * an internal error: such text is never drawn with the shaping pdfkit would choose. `drawn` is the face and
   * size of the text drawn next, in which its kept run is looked for.
   */
  install(doc: PDFDocument, shaping?: Shaping, script?: NeutralScript, drawn?: { face: Face; size: number }): void {
    const font = (doc as unknown as { _font?: unknown })._font as Partial<LayoutFont> | null | undefined;
    if (typeof font === 'object' && font !== null && !this.installed.has(font)) this.wrap(font);
    if ((shaping || script) && (typeof font !== 'object' || font === null || !this.wrapped.has(font))) {
      throw new Error(`internal error: a run ${shaping ? 'with right-to-left text' : 'with a script'} cannot be shaped as it was measured`);
    }
    this.next = shaping;
    this.nextScript = shaping ? undefined : script;
    // A kept run is drawn only in the face's own font: pdfkit draws a face in the font it opened for another one
    // when it takes the two for the same font (see `isOwnFont`), and that font lays the text out from another file.
    this.drawing =
      drawn && typeof font === 'object' && font !== null && isOwnFont(font, drawn.face) ? { font, face: drawn.face, size: drawn.size } : undefined;
  }

  /** Lays out what is drawn next as pdfkit would. */
  plain(): void {
    this.next = undefined;
    this.nextScript = undefined;
    this.drawing = undefined;
  }

  /**
   * The run the layout kept for `text` laid out whole in `font` with `features` (an array: pdfkit lays out a text
   * without features word by word) and `script`, in the face and at the size given to `install`; else `undefined`.
   */
  private kept(font: object, text: string, features: string[] | undefined, script: NeutralScript | undefined): KeptRun | undefined {
    const drawing = this.drawing;
    if (this.runs === undefined || drawing === undefined || drawing.font !== font || !this.wrapped.has(font) || features === undefined) return undefined;
    return this.runs.keptRun(drawing.face, text, drawing.size, features, undefined, script);
  }

  private wrap(font: Partial<LayoutFont>): void {
    const original = font.layoutRun;
    if (typeof original !== 'function' || Object.hasOwn(font, 'layoutRun')) {
      this.installed.set(font, () => {});
      return;
    }
    const shapes = typeof font.font === 'object' && font.font !== null && typeof font.font.layout === 'function' && typeof font.scale === 'number';
    let last: { text: string; features: string | undefined; run: unknown } | undefined;
    let lastShaped: { key: string; run: unknown; glyphs: number[]; advance: number } | undefined;
    let working = true;
    font.layoutRun = (text: string, features?: string[]): unknown => {
      const shaping = this.next;
      const script = this.nextScript;
      if (shaping || script) {
        // The run shaped as it was measured, scaled as pdfkit scales its own layouts.
        const key = JSON.stringify([text, features ?? [], shaping ?? script]);
        if (lastShaped?.key === key) {
          this.last = { glyphs: lastShaped.glyphs, advance: lastShaped.advance };
          return lastShaped.run;
        }
        const kept = shaping ? undefined : this.kept(font, text, features, script);
        const run = shaping ? shapeRun(font.font!, text, features ?? [], shaping) : kept ? copyOf(kept) : font.font!.layout(text, features, script);
        const advance = scaleRun(run, font.scale!);
        const glyphs = run.glyphs.map((glyph) => glyph.id);
        lastShaped = { key, run, glyphs, advance };
        this.last = { glyphs, advance };
        return run;
      }
      if (!this.remember) return original.call(font, text, features);
      // The space drawn at the end of a line broken at a space is laid out and not remembered: the layout
      // of the line before it stays, for a next line with the same text.
      if (text === ' ') return original.call(font, text, features);
      const key = features === undefined ? undefined : JSON.stringify(features);
      if (working && last !== undefined && last.text === text && last.features === key) return last.run;
      const kept = this.kept(font, text, features, undefined);
      const copy = kept && copyOf(kept);
      if (copy) scaleRun(copy, font.scale!);
      const run: unknown = copy ?? original.call(font, text, features);
      const shaped = run as { glyphs?: unknown; positions?: unknown } | null;
      // Anything but the expected layout is passed on as it is and never remembered.
      working = working && typeof shaped === 'object' && shaped !== null && Array.isArray(shaped.glyphs) && Array.isArray(shaped.positions);
      last = working ? { text, features: key, run } : undefined;
      return run;
    };
    if (shapes) this.wrapped.add(font);
    this.installed.set(font, () => {
      delete (font as { layoutRun?: unknown }).layoutRun;
      last = undefined;
      lastShaped = undefined;
    });
  }

  /** Puts every font back, forgets every layout and lets go of the kept runs. */
  clear(): void {
    for (const restore of this.installed.values()) restore();
    this.installed.clear();
    this.wrapped.clear();
    this.next = undefined;
    this.drawing = undefined;
    this.runs = undefined;
  }
}

/** A rect drawn as a plain fill: these are batched, so that touching rectangles leave no seam between them. */
const isPlainFill = (item: Item | Shape): item is Extract<Item, { kind: 'rect' }> & { fill: string } =>
  item.kind === 'rect' && item.fill !== undefined && !item.stroke && !item.radius;

/** Gradients, their stops and path segments written so far in the document, and the limits on them. */
interface DrawingBudget {
  gradients: number;
  stops: number;
  maxGradients: number;
  maxStops: number;
  /** Segments of path data written, of the paths of SVG drawings and of their clip paths. */
  segments: number;
  maxSegments: number;
}

/**
 * What the items of one page share: images and the gradient budget for the whole document, gradients
 * for the page.
 */
interface Shared {
  images: Images;
  gradients: Gradients;
  budget: DrawingBudget;
  /** Called for every item drawn; throws to stop on a time limit or an abort. */
  checkpoint: () => void;
  /** Reuses pdfkit's layout of a drawn text and shapes runs of right-to-left paragraphs (see `LayoutMemory`). */
  layouts: LayoutMemory;
  /** What the font each text is drawn in has of its features (see `drawnFeatures`). */
  features: FontFeatures;
  /** Whether the memory is in use for text without a shaping. */
  remember: boolean;
  /** See `PdfkitWriter`'s `observe`. */
  observe: ((text: string, glyphs: number[], width: number) => void) | undefined;
  /**
   * While one of the page's own items drawn from an SVG asset is drawn, the shapes inside it included: that asset,
   * which a refusal of `maxPathSegments`, `maxGradients` or `maxGradientStops` names. Otherwise undefined.
   */
  asset: string | undefined;
  /** The transparency groups of the document. */
  transparency: Transparency;
  /** Where the calls of the fonts are made (`FontSession.enter`), if the fonts are read by a render's font book. */
  session: FontSession | undefined;
}

/**
 * A group's shapes drawn into a transparency group, painted with its opacity and through its soft mask if it
 * has one, at the base level of the run.
 */
const drawGroup = (doc: PDFDocument, shared: Shared, group: GroupShape): void => {
  const { mask } = group;
  if (!mask) {
    shared.transparency.group(group.opacity, () => drawAll(doc, shared, group.items));
    return;
  }
  shared.transparency.masked(
    group.opacity,
    mask.type,
    () => drawAll(doc, shared, mask.items),
    () => drawAll(doc, shared, group.items),
  );
};

/**
 * The features the item is drawn with: those of its style that the font pdfkit draws it in has. That font is the
 * item's own, whose tags the layout has read, or the one pdfkit opened for another face (see `isOwnFont`).
 */
const drawnFeatures = (doc: PDFDocument, shared: Shared, item: Extract<Item, { kind: 'text' }>): string[] => {
  const font = (doc as unknown as { _font?: Partial<LayoutFont> | null })._font;
  const other = typeof font?.font?.layout === 'function' && !isOwnFont(font, item.face);
  return shared.features.of(other ? font.font! : (item.face._font as Font), item.features);
};

const draw = (doc: PDFDocument, shared: Shared, item: Item | Shape): void => {
  if (item.kind === 'text' && shared.session) shared.session.enter(() => drawItem(doc, shared, item));
  else drawItem(doc, shared, item);
};

const drawItem = (doc: PDFDocument, shared: Shared, item: Item | Shape): void => {
  switch (item.kind) {
    case 'text':
      if (item.text === '') return;
      // With the alphabetic baseline pdfkit puts the baseline exactly at y; no ascent conversion needed.
      doc.font(item.face.key).fontSize(item.size).fillColor(item.color);
      if (item.shaping || item.script) {
        shared.layouts.install(doc, item.shaping, item.script, item);
        shared.layouts.last = undefined;
      } else if (shared.remember) shared.layouts.install(doc, undefined, undefined, item);
      const features = drawnFeatures(doc, shared, item);
      doc.text(item.text, item.x, item.baseline, { lineBreak: false, features, baseline: 'alphabetic' });
      // The shaped run must have come through the wrapper: pdfkit laying the text out by another way would draw
      // other glyphs than were measured.
      if ((item.shaping || item.script) && shared.layouts.last === undefined) {
        throw new Error(`internal error: a run ${item.shaping ? 'with right-to-left text' : 'with a script'} was not shaped as it was measured`);
      }
      if ((item.shaping || item.script) && shared.observe) {
        const { glyphs, advance } = shared.layouts.last!;
        shared.observe(item.text, glyphs, (advance * item.size) / 1000);
      }
      // A line broken at a space, or ended by a newline, ends with a space, so that the text read through the
      // tag tree has it between the lines. It is drawn by itself, to the right of the run: as a part of the run's text it
      // would be shaped with it, and in a right-to-left run be put first and move the line.
      if (item.end === 'space') {
        const width = doc.widthOfString(item.text, { features });
        shared.layouts.plain();
        doc.text(' ', item.x + width, item.baseline, { lineBreak: false, features, baseline: 'alphabetic' });
      }
      shared.layouts.plain();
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
      drawPath(doc, shared, item);
      return;
    case 'group':
      drawGroup(doc, shared, item);
      return;
    case 'png':
      shared.images.draw(item);
      return;
  }
};

/**
 * Draws a run of items. Consecutive plain filled rects of one colour (the modules of a QR code) are filled
 * as one path: separate fills of touching rectangles show hairline gaps when rasterised with anti-aliasing.
 * Consecutive paths with the same transform and clip are drawn with the clip set once. With `top`, the items are
 * a page's own, not the shapes inside a group: each drawn from an SVG asset is drawn in its name (`Shared.asset`),
 * the shapes inside it too.
 */
function drawAll(doc: PDFDocument, shared: Shared, items: readonly (Item | Shape)[], top = false): void {
  for (let i = 0; i < items.length; ) {
    shared.checkpoint();
    const item = items[i]!;
    let j = i + 1;
    if (isPlainFill(item)) {
      while (j < items.length) {
        const next = items[j]!;
        if (!isPlainFill(next) || next.fill !== item.fill) break;
        j += 1;
      }
    } else if (isDrawn(item)) {
      while (j < items.length) {
        const next = items[j]!;
        if (!isDrawn(next) || !sameClip(item, next)) break;
        j += 1;
      }
    }
    if (j - i > 1 && isPlainFill(item)) {
      doc.save();
      for (const rect of items.slice(i, j) as Extract<Item, { kind: 'rect' }>[]) {
        shared.checkpoint();
        doc.rect(rect.x, rect.y, rect.width, rect.height);
      }
      doc.fill((item as { fill: string }).fill);
      doc.restore();
    } else if (j - i > 1) {
      drawClipRun(doc, shared, items.slice(i, j) as PathItem[], top);
    } else {
      if (top) nameAsset(shared, item);
      draw(doc, shared, item);
      if (top) shared.asset = undefined;
    }
    i = j;
  }
}

/**
 * The namespace of the document's own values in the XMP metadata: Adobe's for the custom entries of the document
 * information dictionary, which is what they are.
 */
const CUSTOM_NAMESPACE = 'http://ns.adobe.com/pdfx/1.3/';
const CUSTOM_PREFIX = 'pdfx';

/** Escapes text for XML character data and attribute values. */
const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/**
 * The XMP of the document's own values: each as a simple text property in `CUSTOM_NAMESPACE`, after the extension
 * schema description PDF/A-2 requires for a namespace it does not predefine, which lists exactly the keys written.
 * The keys are checked to be ASCII letters and digits, a letter first, so they are valid XML names; the values hold
 * no character XML refuses.
 */
function customXmp(custom: ReadonlyArray<readonly [string, string]>): string {
  const properties = custom.map(([key]) => `
                                <rdf:li rdf:parseType="Resource">
                                    <pdfaProperty:name>${key}</pdfaProperty:name>
                                    <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                                    <pdfaProperty:category>external</pdfaProperty:category>
                                    <pdfaProperty:description>A value given by the application that wrote the document</pdfaProperty:description>
                                </rdf:li>`).join('');
  const values = custom.map(([key, value]) => `
            <${CUSTOM_PREFIX}:${key}>${escapeXml(value)}</${CUSTOM_PREFIX}:${key}>`).join('');
  return `
        <rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
            <pdfaExtension:schemas>
                <rdf:Bag>
                    <rdf:li rdf:parseType="Resource">
                        <pdfaSchema:schema>Custom document information</pdfaSchema:schema>
                        <pdfaSchema:namespaceURI>${CUSTOM_NAMESPACE}</pdfaSchema:namespaceURI>
                        <pdfaSchema:prefix>${CUSTOM_PREFIX}</pdfaSchema:prefix>
                        <pdfaSchema:property>
                            <rdf:Seq>${properties}
                            </rdf:Seq>
                        </pdfaSchema:property>
                    </rdf:li>
                </rdf:Bag>
            </pdfaExtension:schemas>
        </rdf:Description>
        <rdf:Description rdf:about="" xmlns:${CUSTOM_PREFIX}="${CUSTOM_NAMESPACE}">${values}
        </rdf:Description>
        `;
}

/** Writes tagged PDF/A-2a through pdfkit. */
export class PdfkitWriter implements Writer {
  private readonly maxGradientStops: number;
  private readonly maxGradients: number;
  private readonly maxPathSegments: number;
  private readonly guard: Guard | undefined;
  private readonly reuseLayouts: boolean;
  private readonly observe: ((text: string, glyphs: number[], width: number) => void) | undefined;
  private readonly runs: KeptRuns | undefined;
  private readonly features: FontFeatures;
  private readonly session: FontSession | undefined;
  private readonly pictures: PictureSession | undefined;

  /**
   * `maxGradientStops`, `maxGradients` and `maxPathSegments`: the gradient stops, the gradients and the
   * segments of path data (of SVG paths and their clip paths) the PDF may hold in all; past any,
   * `LIMIT_EXCEEDED`. `guard`: checked for every item and structure element, and given a chance to pause
   * after every page. `reuseLayouts: false` switches the layout memory off (see `LayoutMemory`), for tests.
   * `runs`: the runs the layout kept for the texts it measured, drawn instead of shaping those texts again (see
   * `LayoutMemory`); the font book of the render that laid the document out. `features`: what that book
   * found each font to have of the features of the texts. `pictures`: the picture memory as the render that read
   * the assets uses it, when it has one (`rememberPictures`).
   */
  constructor(
    options: {
      maxGradientStops?: number;
      maxGradients?: number;
      maxPathSegments?: number;
      guard?: Guard;
      reuseLayouts?: boolean;
      /** Called with the text, the glyph ids and the width in points of every run drawn with a shaping, for tests. */
      observe?: (text: string, glyphs: number[], width: number) => void;
      runs?: KeptRuns;
      features?: FontFeatures;
      session?: FontSession;
      pictures?: PictureSession;
    } = {},
  ) {
    this.maxGradientStops = options.maxGradientStops ?? Infinity;
    this.maxGradients = options.maxGradients ?? Infinity;
    this.maxPathSegments = options.maxPathSegments ?? Infinity;
    this.guard = options.guard;
    this.reuseLayouts = options.reuseLayouts ?? true;
    this.observe = options.observe;
    this.runs = options.runs;
    this.features = options.features ?? new FontFeatures(options.guard?.checkpoint);
    this.session = options.session;
    this.pictures = options.pictures;
  }

  async write(laidOut: LaidOut, meta: WriterMeta): Promise<Uint8Array> {
    const date = midnightUtc(meta.creationDate);
    const options: DocumentOptions = {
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
    };
    // Every stream is compressed by the pinned deflate, not by the zlib of the Node.js build, and the pixels
    // of an image in pieces with a checkpoint between them (see pdfkit-document.ts). The document stays
    // reachable for a moment after the render ends (its stream is still ending), so nothing it holds may lead
    // to the writer and through it to the runs of the render: its callbacks hold the guard alone.
    const { guard } = this;
    const doc = new DeflatingDocument(options, () => guard?.checkpoint());
    // The document's own values after the fixed entries, only when it has some: none leaves the bytes as they were.
    // They are added after the constructor, which would call a method that a value's name can hide (see `addInfo`).
    doc.addInfo(meta.custom ?? []);

    // pdfkit writes the creation date to the XMP packet but not the modification date, which /Info
    // has: PDF/A wants the two to agree, so the packet gets the same date.
    doc.appendXML(`
        <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
            <xmp:ModifyDate>${date.toISOString().split('.')[0]}Z</xmp:ModifyDate>
        </rdf:Description>
        `);
    if (meta.custom !== undefined && meta.custom.length > 0) doc.appendXML(customXmp(meta.custom));

    const chunks: Uint8Array[] = [];
    // Whether the output reported an error: the fonts are in use until the drawing is done, whatever it reports.
    let failed = false;
    const done = new Promise<Uint8Array>((resolve, reject) => {
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => {
        const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.length;
        }
        // The output has ended: nothing reads the fonts again.
        doc.letGoOfFonts();
        resolve(out);
      });
      doc.on('error', (error) => {
        failed = true;
        // Read before it is kept, so that the error does not keep the fonts it was raised over (`withStackRead`).
        reject(withStackRead(error));
      });
    });
    // Handled here too, so a stream error while drawing is not reported as unhandled before it is awaited.
    done.catch(() => {});
    try {
      await this.draw(doc, laidOut);
    } catch (error) {
      // Nothing of a document that was stopped half way is kept or left open.
      doc.destroy();
      doc.letGoOfFonts();
      throw error;
    }
    // The output reported an error while the pages were drawn: they are done, and nothing reads the fonts again.
    if (failed) doc.letGoOfFonts();
    return done;
  }

  private async draw(doc: PDFDocument, laidOut: LaidOut): Promise<void> {
    const { guard } = this;
    const checkpoint = (): void => guard?.checkpoint();

    // Each face once, in order of first use.
    const faces = new Map<string, Face>();
    for (const page of laidOut.pages) {
      checkpoint();
      for (const item of page.items) if (item.kind === 'text') faces.set(item.face.key, item.face);
    }
    // A face read once for the writer is drawn with that font, so pdfkit does not read the file again.
    const register = (): void => {
      for (const face of faces.values()) doc.registerFont(face.key, face._draw ?? face.data);
    };
    if (this.session) this.session.enter(register);
    else register();

    // The whole structure tree up front, so marked content on any page can join its element:
    // one element may collect pieces from several pages.
    const elements = new Map<number, { type: string; element: PDFStructureElement }>();
    for (const tag of laidOut.tags) {
      checkpoint();
      // The root's language is the catalog's `/Lang`: repeating it on the Document element adds nothing.
      const options = { ...(tag.lang && tag.parent !== null ? { lang: tag.lang } : {}), ...(tag.alt ? { alt: tag.alt } : {}) };
      const element = doc.struct(tag.type, options);
      elements.set(tag.id, { type: tag.type, element });
      if (tag.parent === null) doc.addStructure(element);
      else elements.get(tag.parent)!.element.add(element);
    }

    const images = new Images(doc, this.pictures);
    const layouts = new LayoutMemory({ remember: this.reuseLayouts, runs: this.runs });
    const transparency = new Transparency(doc);
    const budget: DrawingBudget = {
      gradients: 0,
      stops: 0,
      maxGradients: this.maxGradients,
      maxStops: this.maxGradientStops,
      segments: 0,
      maxSegments: this.maxPathSegments,
    };
    try {
      for (const page of laidOut.pages) {
        doc.addPage({ size: [page.width, page.height], margin: 0 });
        const shared: Shared = { images, gradients: new Map(), budget, checkpoint, layouts, features: this.features, remember: this.reuseLayouts, observe: this.observe, transparency, session: this.session, asset: undefined };
        for (const group of groupByRef(page.items)) {
          const ref = group[0]!;
          if (readsTyped(ref)) {
            // A line of a paragraph with right-to-left text: its runs are drawn in the order they are shown, and
            // a Span of its own under the paragraph gives the text as it was typed.
            checkpoint();
            const span = doc.struct('Span', { actual: ref.logical.text });
            elements.get(ref.tag)!.element.add(span);
            const content = doc.markStructureContent('Span');
            drawAll(doc, shared, group, true);
            doc.endMarkedContent();
            span.add(content);
            span.end();
          } else if (readsOtherwise(ref)) {
            // The text as it is read, without the hyphen of the line break, on a Span of its own under the
            // paragraph. The text is final here: a page number in it has its digits.
            checkpoint();
            const span = doc.struct('Span', { actual: ref.text.slice(0, -1) + SOFT_HYPHEN });
            elements.get(ref.tag)!.element.add(span);
            const content = doc.markStructureContent('Span');
            drawAll(doc, shared, group, true);
            doc.endMarkedContent();
            span.add(content);
            span.end();
          } else if ('tag' in ref) {
            const { type, element } = elements.get(ref.tag)!;
            const content = doc.markStructureContent(type);
            drawAll(doc, shared, group, true);
            doc.endMarkedContent();
            element.add(content);
          } else {
            doc.markContent('Artifact', { type: ARTIFACT_TYPES[ref.artifact] });
            drawAll(doc, shared, group, true);
            doc.endMarkedContent();
          }
        }
        const pause = this.guard?.pause();
        if (pause) await pause;
      }
    } finally {
      // Every font as pdfkit made it, and no layout kept, whether the drawing ended or stopped.
      layouts.clear();
    }

    for (const tag of laidOut.tags) if (tag.parent === null) elements.get(tag.id)!.element.end();
    // Embeds the fonts, reading their glyphs.
    if (this.session) this.session.enter(() => doc.end());
    else doc.end();
  }
}
