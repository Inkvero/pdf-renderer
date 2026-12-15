// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A character drawn from a fallback face does not move its line. 2,000 generated documents hold characters from
// fallback faces whose ascent, descent and cap height are taller than the text face's in one, two or all three
// measures, smaller, without an OS/2 cap height, without `H`, or with a glyph of advance 0 (a line of nothing but
// such glyphs included); half of them with a text face that has no cap height and no `H` itself. Each is laid out
// twice, with the fallback characters and with a text-face character in their place (lines never wrap, so only the
// vertical metrics can differ), in both line-distance models. Every line baseline, every rectangle, rule, picture and
// drawn path, the page each line stands on and the page count must be equal to 1e-6 pt.

import { describe, expect, it } from "vitest";
import { RenderError } from "../src/errors.ts";
import { FontBook } from "../src/fonts.ts";
import type { Item, LaidOut } from "../src/layout/items.ts";
import { createLayoutContext } from "../src/layout/blocks.ts";
import { paginate } from "../src/layout/paginate.ts";
import type { DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import {
  DEL,
  FB,
  SYMBOLS,
  TALL_FACES,
  TEXT_FACES,
  familyOf,
  fallbackDocument,
  fontsFor,
  textItems,
  withModel,
} from "./support/fallback-documents.ts";

const books = new Map<string, FontBook>();
const bookFor = (key: string, textFace: string, face: string): FontBook => {
  const id = `${textFace}|${face}`;
  let book = books.get(id);
  if (!book) {
    book = new FontBook(fontsFor(textFace, TALL_FACES[face]!), {
      fallbackFonts: [FB],
    });
    books.set(id, book);
  }
  void key;
  return book;
};

const lay = (document: DocumentNode, book: FontBook): LaidOut => {
  const doc = validateDocument(document);
  return paginate(doc, createLayoutContext(doc, book), { maxPages: 200 });
};

/** The y positions of a page: the baselines of each structure element (a line shares its baseline), the rest in order. */
const verticals = (laid: LaidOut): { lines: string[]; shapes: number[] }[] =>
  laid.pages.map((page) => {
    const lines = new Map<string, number[]>();
    const shapes: number[] = [];
    const visit = (item: Item): void => {
      if (item.kind === "text") {
        const key = JSON.stringify("tag" in item ? item.tag : item.artifact);
        const list = lines.get(key) ?? [];
        if (!list.some((y) => Math.abs(y - item.baseline) < 1e-6))
          list.push(item.baseline);
        lines.set(key, list);
      } else if (item.kind === "rect" || item.kind === "png")
        shapes.push(item.y, item.y + item.height);
      else if (item.kind === "line") shapes.push(item.y1, item.y2);
      else if (item.kind === "path") shapes.push(item.transform[5]!);
    };
    page.items.forEach(visit);
    return {
      lines: [...lines].map(
        ([key, ys]) => `${key}:${ys.sort((a, b) => a - b).join(",")}`,
      ),
      shapes,
    };
  });

/** The first difference of two documents' vertical positions, or undefined. */
const firstDifference = (a: LaidOut, b: LaidOut): string | undefined => {
  if (a.pages.length !== b.pages.length)
    return `page count ${a.pages.length} against ${b.pages.length}`;
  const va = verticals(a);
  const vb = verticals(b);
  for (let p = 0; p < va.length; p += 1) {
    const pa = va[p]!;
    const pb = vb[p]!;
    if (pa.shapes.length !== pb.shapes.length)
      return `page ${p + 1}: ${pa.shapes.length} against ${pb.shapes.length} shapes`;
    for (let i = 0; i < pa.shapes.length; i += 1)
      if (Math.abs(pa.shapes[i]! - pb.shapes[i]!) > 1e-6)
        return `page ${p + 1}: shape ${i} at ${pa.shapes[i]} against ${pb.shapes[i]}`;
    if (pa.lines.length !== pb.lines.length)
      return `page ${p + 1}: ${pa.lines.length} against ${pb.lines.length} structure elements with lines`;
    for (const entry of pa.lines) {
      const [key, ys] = entry.split(/:(?=[-\d.,e]*$)/) as [string, string];
      const other = pb.lines.find((line) => line.startsWith(`${key}:`));
      if (!other) return `page ${p + 1}: ${key} has no lines`;
      const left = ys.split(",").map(Number);
      const right = other
        .slice(key.length + 1)
        .split(",")
        .map(Number);
      if (left.length !== right.length)
        return `page ${p + 1}: ${key} has ${left.length} against ${right.length} lines`;
      for (let i = 0; i < left.length; i += 1)
        if (Math.abs(left[i]! - right[i]!) > 1e-6)
          return `page ${p + 1}: ${key} line ${i} at ${left[i]} against ${right[i]}`;
    }
  }
  return undefined;
};

const FACE_NAMES = Object.keys(TALL_FACES);
const TEXT_NAMES = Object.keys(TEXT_FACES);

const part = (
  from: number,
  to: number,
): { checked: number; refused: number; differing: string[] } => {
  let checked = 0;
  let refused = 0;
  const differing: string[] = [];
  for (let seed = from; seed <= to; seed += 1) {
    const face = FACE_NAMES[seed % FACE_NAMES.length]!;
    const textFace =
      TEXT_NAMES[Math.floor(seed / FACE_NAMES.length) % TEXT_NAMES.length]!;
    const characters = face.startsWith("zeroDel") ? [...SYMBOLS, DEL] : SYMBOLS;
    const book = bookFor("h2", textFace, face);
    const make = (fallback: boolean): DocumentNode =>
      withModel(
        fallbackDocument(seed, {
          wrap: false,
          short: true,
          slot: (k, family) =>
            fallback && family === "Inter"
              ? characters[(k + seed) % characters.length]!
              : "x",
        }).document,
        seed % 2 === 0 ? "between" : "around",
      );
    let withCharacter: LaidOut | undefined;
    let control: LaidOut | undefined;
    let refusals = 0;
    for (const fallback of [true, false]) {
      try {
        const laid = lay(make(fallback), book);
        if (fallback) withCharacter = laid;
        else control = laid;
      } catch (error) {
        if (!(error instanceof RenderError)) throw error;
        refusals += 1;
      }
    }
    if (refusals > 0) {
      refused += 1;
      if (refusals === 1)
        differing.push(
          `seed ${seed} (${face}, text ${textFace}): only one of the two documents is refused`,
        );
      continue;
    }
    // The document holds a fallback character, the control none.
    const inFallback = (laid: LaidOut): number =>
      textItems(laid).filter((t) => familyOf(t.face) === FB).length;
    if (inFallback(control!) !== 0)
      throw new Error(`seed ${seed}: the control holds a fallback character`);
    if (inFallback(withCharacter!) === 0) continue;
    checked += 1;
    const difference = firstDifference(withCharacter!, control!);
    if (difference)
      differing.push(
        `seed ${seed} (${face}, text ${textFace}, ${seed % 2 === 0 ? "between" : "around"}): ${difference}`,
      );
  }
  return { checked, refused, differing };
};

describe("a fallback glyph does not move its line (generated)", () => {
  for (const [index, from] of [1, 501, 1001, 1501].entries()) {
    it(
      `2,000 documents, part ${index + 1}: seeds ${from} to ${from + 499}`,
      { timeout: 600_000 },
      () => {
        const { checked, refused, differing } = part(from, from + 499);
        console.log(
          `H2 seeds ${from}-${from + 499}: ${checked} documents with a fallback character compared, ${refused} refused, ${differing.length} differ`,
        );
        for (const line of differing.slice(0, 5)) console.log(`H2 ${line}`);
        expect(differing).toEqual([]);
        expect(checked).toBeGreaterThan(400);
      },
    );
  }
});
