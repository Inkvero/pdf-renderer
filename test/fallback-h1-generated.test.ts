// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents without a character from a fallback face keep the bytes they had before a fallback glyph
// stopped moving its line: 3,000 documents (a third with `fallbackFonts` set and never used, both line-distance
// models, wrapping lines, every kind of block, bands with page numbers, mixed run sizes, runs in another family and
// in Hebrew and Arabic faces named by their style), pinned by one digest per part of 1,000; and 500 documents that
// do hold a fallback character, in a face no taller than the text face in ascent, descent and cap height. The
// generator asserts from the laid-out text which case a document is.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RenderError } from "../src/errors.ts";
import { FontBook } from "../src/fonts.ts";
import type { Face, FontInput } from "../src/fonts.ts";
import { render } from "../src/index.ts";
import { createLayoutContext } from "../src/layout/blocks.ts";
import { paginate } from "../src/layout/paginate.ts";
import type { DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import {
  DEL,
  FB,
  SHORT_FACES,
  SYMBOLS,
  TALL_FACES,
  familyOf,
  fallbackDocument,
  fontsFor,
  textItems,
  withModel,
} from "./support/fallback-documents.ts";
import { pinnedHash } from "./support/pinned.ts";

/**
 * The sha256 of the pinned hashes (or refusals) of the documents of one part, in order; these and `PINNED_SHORT` pinned
 * again for a row of a table with `splitRows` kept with what stands before it, which is cut where it stands when it does not fit the rest of the page.
 */
const PINNED = [
  "ef4909da739922e6cfcbd64b382074250b1e7f5e4183257a824cdeb083503f2e",
  "560e723f2a35d21cdbfb6aee1a945844d6f1378f02ae76bfe805aee86a16c022",
  "20038dac82691d2fc108de198ff69467cd978d98f0fbd12f13e1a8c80cc52af2",
];
const PINNED_SHORT =
  "d58baf0e3c06186a623594fc12ef52254166acc93d0515aa4d8eed3bd2b6aed6";

const books = new Map<string, FontBook>();
const bookFor = (
  fonts: FontInput[],
  fallbackFonts: string[] | undefined,
  key: string,
): FontBook => {
  let book = books.get(key);
  if (!book) {
    book = new FontBook(fonts, fallbackFonts ? { fallbackFonts } : {});
    books.set(key, book);
  }
  return book;
};

interface Outcome {
  hash: string;
  /** The families of the laid-out text that the document does not name. */
  strangers: string[];
  refused: boolean;
}

const run = async (
  document: DocumentNode,
  fonts: FontInput[],
  fallbackFonts: string[] | undefined,
  key: string,
  named: Set<string>,
): Promise<Outcome> => {
  const options = {
    fonts,
    ...(fallbackFonts ? { fallbackFonts } : {}),
    limits: { maxPages: 200 },
  };
  try {
    const hash = pinnedHash((await render(document, options)).pdf);
    const doc = validateDocument(document);
    const laid = paginate(
      doc,
      createLayoutContext(doc, bookFor(fonts, fallbackFonts, key)),
      { maxPages: 200 },
    );
    const strangers = [
      ...new Set(textItems(laid).map((t) => familyOf(t.face))),
    ].filter((f) => !named.has(f));
    return { hash, strangers, refused: false };
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return {
      hash: `${error.code} ${JSON.stringify(error.details)}`,
      strangers: [],
      refused: true,
    };
  }
};

const part = async (from: number, to: number): Promise<string> => {
  const digest = createHash("sha256");
  let refused = 0;
  for (let seed = from; seed <= to; seed += 1) {
    // Every character is a text-face character: no document holds a fallback character.
    const { document, named } = fallbackDocument(seed, {
      wrap: true,
      rtlRuns: true,
      slot: () => "x",
    });
    const unused = seed % 3 === 0;
    const fonts = fontsFor("plain", TALL_FACES.all!);
    const model = withModel(document, seed % 2 === 0 ? "between" : "around");
    const outcome = await run(
      model,
      fonts,
      unused ? [FB] : undefined,
      `h1|${unused}`,
      named,
    );
    expect(
      outcome.strangers,
      `seed ${seed}: laid-out text in a face the document does not name`,
    ).toEqual([]);
    if (outcome.refused) refused += 1;
    digest.update(`${seed}: ${outcome.hash}\n`);
  }
  console.log(`H1 seeds ${from}-${to}: ${refused} refused`);
  expect(refused).toBeLessThan((to - from + 1) * 0.1);
  return digest.digest("hex");
};

describe("documents without a fallback character keep their bytes", () => {
  for (const [index, from] of [1, 1001, 2001].entries()) {
    it(
      `3,000 documents, part ${index + 1}: seeds ${from} to ${from + 999}`,
      { timeout: 600_000 },
      async () => {
        const hash = await part(from, from + 999);
        console.log(`H1 part ${index + 1} digest ${hash}`);
        expect(hash).toBe(PINNED[index]);
      },
    );
  }
});

/**
 * Whether the metrics of some line change when its fallback pieces count with the text face of their run (Inter) and not
 * with their own face, in ascent, descent or cap height, as the largest over the items of the line. Such a line is
 * placed by the face its text names (a line of fallback glyphs only, or a glyph in a run larger than the others),
 * so a face smaller than the text face still moves it. A line's items share a tag and a baseline.
 */
const countsDifferently = (
  laid: ReturnType<typeof paginate>,
  inter: Face,
): boolean => {
  const lines = new Map<string, number[]>();
  laid.pages.forEach((page, number) => {
    for (const item of page.items) {
      if (item.kind !== "text") continue;
      const key = `${number}|${JSON.stringify("tag" in item ? item.tag : item.artifact)}|${item.baseline}`;
      const own = [
        item.face.ascent(item.size),
        item.face.descent(item.size),
        item.face.capHeight(item.size),
      ];
      const style = familyOf(item.face) === FB ? inter : item.face;
      const named = [
        style.ascent(item.size),
        style.descent(item.size),
        style.capHeight(item.size),
      ];
      const current = lines.get(key) ?? [0, 0, 0, 0, 0, 0];
      lines.set(
        key,
        current.map((v, i) => Math.max(v, i < 3 ? own[i]! : named[i - 3]!)),
      );
    }
  });
  return [...lines.values()].some((m) =>
    [0, 1, 2].some((i) => Math.abs(m[i]! - m[i + 3]!) > 1e-9),
  );
};

describe("documents whose fallback face is no taller than the text face keep their bytes", () => {
  // A line takes its metrics from the faces its texts name, as a line of text-face characters does: with a smaller
  // fallback face a line of fallback glyphs only, or one whose largest run is a fallback glyph, still changes. The
  // pin is over the documents without such a line (the rest are checked by the line-placement test).
  it(
    "500 documents with a fallback character in a face with ascent, descent and cap height at most those of Inter",
    { timeout: 600_000 },
    async () => {
      const digest = createHash("sha256");
      const names = Object.keys(SHORT_FACES);
      let refused = 0;
      let withCharacter = 0;
      let pinned = 0;
      let differently = 0;
      for (let seed = 1; seed <= 500; seed += 1) {
        const name = names[seed % names.length]!;
        const scaling = SHORT_FACES[name]!;
        const characters = name.startsWith("zeroDel")
          ? [...SYMBOLS, DEL]
          : SYMBOLS;
        // The fallback character only stands in runs of the text family: a run naming another family counts with that one.
        const { document } = fallbackDocument(seed, {
          wrap: seed % 2 === 0,
          alone: false,
          slot: (k, family) =>
            family === "Inter"
              ? characters[(k + seed) % characters.length]!
              : "x",
        });
        const fonts = fontsFor("plain", scaling);
        const book = bookFor(fonts, [FB], `short|${name}`);
        // No taller: the same numbers through the font book, with the cap height of `H` when there is no OS/2 value.
        const inter = book.face("Inter", 400, false);
        const small = book.face(FB, 400, false);
        expect(small.ascent(1)).toBeLessThanOrEqual(inter.ascent(1) + 1e-9);
        expect(small.descent(1)).toBeLessThanOrEqual(inter.descent(1) + 1e-9);
        expect(small.capHeight(1)).toBeLessThanOrEqual(
          inter.capHeight(1) + 1e-9,
        );
        const model = withModel(
          document,
          seed % 3 === 0 ? "between" : "around",
        );
        const options = {
          fonts,
          fallbackFonts: [FB],
          limits: { maxPages: 200 },
        };
        try {
          const hash = pinnedHash((await render(model, options)).pdf);
          const doc = validateDocument(model);
          const laid = paginate(doc, createLayoutContext(doc, book), {
            maxPages: 200,
          });
          if (textItems(laid).some((t) => familyOf(t.face) === FB))
            withCharacter += 1;
          if (countsDifferently(laid, inter)) differently += 1;
          else {
            pinned += 1;
            digest.update(`${seed}: ${hash}\n`);
          }
        } catch (error) {
          if (!(error instanceof RenderError)) throw error;
          refused += 1;
          digest.update(
            `${seed}: ${error.code} ${JSON.stringify(error.details)}\n`,
          );
        }
      }
      console.log(
        `H1 short faces: ${withCharacter} documents hold a fallback character, ${differently} have a line that the style face places differently (not pinned), ${pinned} pinned, ${refused} refused`,
      );
      expect(withCharacter).toBeGreaterThan(400);
      expect(refused).toBeLessThan(50);
      expect(pinned).toBeGreaterThan(300);
      const hash = digest.digest("hex");
      console.log(`H1 short digest ${hash}`);
      expect(hash).toBe(PINNED_SHORT);
    },
  );
});
