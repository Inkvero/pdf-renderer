// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What the docs say about the placement of a line with a character from a fallback font (docs/render.md, "Fallback
// fonts", and docs/document-tree.md, "Line-distance model"):
//
//   "A line takes its ascent, descent and cap height from the face its text's style names, at the run's size, also
//    for a character drawn from a fallback font (a Hebrew or Arabic stretch included), so a fallback glyph never
//    moves its line or the lines after it."
//   "A larger run in the face of the text, or a run whose style names another font, still counts for its line as before."
//
// The fallback face is made here from DejaVu Sans Mono with metrics much larger than Inter's.

import { describe, expect, it } from "vitest";
import { FontBook } from "../src/fonts.ts";
import { paragraph, text } from "../src/index.ts";
import { createLayoutContext } from "../src/layout/blocks.ts";
import type { Item } from "../src/layout/items.ts";
import { paginate } from "../src/layout/paginate.ts";
import type { Block, DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import { basicFixture, loadFont } from "./support/fixtures.ts";
import { scaledFont } from "./support/scaled-fonts.ts";

type Leading = "around" | "between";
const LEADINGS: Leading[] = ["around", "between"];

const book = new FontBook(
  [
    ...basicFixture().fonts,
    {
      family: "Tall",
      weight: 400,
      style: "normal",
      data: scaledFont(loadFont("DejaVuSansMono.ttf"), {
        ascent: 1.4,
        descent: 0.8,
        cap: 1.1,
      }),
    },
  ],
  { fallbackFonts: ["Tall"] },
);

/** The distinct baselines of the text drawn on the first page. */
const baselines = (leading: Leading, content: Block[]): number[] => {
  const doc = validateDocument({
    meta: { title: "Doc", author: "Author", lang: "de", creationDate: "2026-12-14" },
    page: { width: 400, height: 500, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
    style: { font: "Inter", size: 10, lineHeight: 13.775, spaceAfter: 11, leading },
    content,
  } as DocumentNode);
  const laid = paginate(doc, createLayoutContext(doc, book));
  const ys = laid.pages[0]!.items
    .filter((i): i is Extract<Item, { kind: "text" }> => i.kind === "text")
    .map((t) => t.baseline)
    .sort((a, b) => a - b);
  return ys.filter((y, k) => k === 0 || y - ys[k - 1]! > 1e-6);
};

const SYMBOL = "♔";

describe("a line with a character from a fallback font, as the docs say", () => {
  for (const leading of LEADINGS) {
    it(`a fallback character leaves every baseline where it was, '${leading}'`, () => {
      const without = baselines(leading, [
        paragraph(["eins\nzwei x zwei\ndrei"]),
        paragraph(["danach"]),
      ]);
      const withSymbol = baselines(leading, [
        paragraph([`eins\nzwei ${SYMBOL} zwei\ndrei`]),
        paragraph(["danach"]),
      ]);
      expect(withSymbol.length).toBe(without.length);
      withSymbol.forEach((y, k) => expect(Math.abs(y - without[k]!)).toBeLessThan(1e-6));
    });

    it(`a larger run in the face of the text still raises its line, '${leading}'`, () => {
      const plain = baselines(leading, [paragraph(["eins\nzwei x zwei\ndrei"]), paragraph(["danach"])]);
      const larger = baselines(leading, [
        paragraph(["eins\nzwei ", text("x", { size: 24 }), " zwei\ndrei"]),
        paragraph(["danach"]),
      ]);
      expect(larger.length).toBe(plain.length);
      // The line that holds the larger run: its baseline moves down ('around') or the lines after it do ('between').
      expect(larger.reduce((a, y) => a + y, 0)).toBeGreaterThan(plain.reduce((a, y) => a + y, 0) + 1);
    });

    it(`a run whose style names another font still changes its line, '${leading}'`, () => {
      const plain = baselines(leading, [paragraph(["eins\nzwei x zwei\ndrei"]), paragraph(["danach"])]);
      const other = baselines(leading, [
        paragraph(["eins\nzwei ", text("x", { font: "Tall" }), " zwei\ndrei"]),
        paragraph(["danach"]),
      ]);
      // With 'around' the taller face changes where the baseline sits in its line box, so the baselines differ.
      expect(other.some((y, k) => Math.abs(y - plain[k]!) > 0.5)).toBe(true);
    });
  }
});
