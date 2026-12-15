// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A value cell of a `splitRows` table that holds two paragraphs in a group: a 10 pt value and a 9 pt note. The
// distance from the value to the note is set by the value paragraph's `spaceAfter`; the lines of one paragraph sit
// at the paragraph's line height; a row is cut between the paragraphs or inside the note where its widow and
// orphan rule allows. Figures in points, checked to 0.01, for the fixture font Inter; the same cell stands beside a
// block at the same positions.

import { describe, expect, it } from "vitest";
import { FontBook } from "../src/fonts.ts";
import { beside, group, paragraph, table } from "../src/index.ts";
import { createLayoutContext } from "../src/layout/blocks.ts";
import type { Item, LaidOut } from "../src/layout/items.ts";
import { paginate } from "../src/layout/paginate.ts";
import type { Block, DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import { basicFixture } from "./support/fixtures.ts";

type TextItem = Extract<Item, { kind: "text" }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** `count` lines `word1`, `word2`, ..., separated by hard breaks. */
const lines = (count: number, word: string): string =>
  Array.from({ length: count }, (_, i) => `${word}${i + 1}`).join("\n");

interface Setup {
  valueLineHeight: number | { em: number };
  noteLineHeight: number | { em: number };
  gap: number;
  valueLines: number;
  noteLines: number;
  pageHeight: number;
}

const tableOf = (c: Setup): Block =>
  table({
    columns: [{ width: 60 }, { fr: 1 }],
    splitRows: true,
    rows: [
      [
        paragraph(["Label"]),
        group([
          paragraph([lines(c.valueLines, "value")], {
            lineHeight: c.valueLineHeight,
            spaceAfter: c.gap,
          }),
          paragraph(
            [
              {
                text: lines(c.noteLines, "note"),
                size: 9,
                color: "#666666",
              },
            ],
            { lineHeight: c.noteLineHeight, size: 9, color: "#666666" },
          ),
        ]),
      ],
      [paragraph(["Next"]), paragraph(["nextvalue"])],
    ],
  });

const documentOf = (c: Setup, wrap: boolean): DocumentNode => ({
  meta: {
    title: "Probe",
    author: "Example Author",
    lang: "en",
    creationDate: "2026-12-12",
  },
  page: {
    width: 300,
    height: c.pageHeight,
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
  },
  style: { font: "Inter", size: 10, spaceAfter: 0 } as DocumentNode["style"],
  content: wrap
    ? [
        beside({
          side: paragraph(["S"]),
          width: 20,
          gap: 0,
          content: [tableOf(c)],
        }),
      ]
    : [tableOf(c)],
});

const baselines = (c: Setup, wrap = false): [number, string, number][] => {
  const doc = validateDocument(documentOf(c, wrap));
  const laid: LaidOut = paginate(doc, createLayoutContext(doc, book));
  return laid.pages.flatMap((page, index) =>
    page.items
      .filter((i): i is TextItem => i.kind === "text" && i.text !== "S")
      .map((t): [number, string, number] => [index + 1, t.text, t.baseline]),
  );
};

/** [page, text, baseline] to two decimals, for comparison to 0.01. */
const rounded = (
  rows: [number, string, number][],
): [number, string, number][] =>
  rows.map(([page, text, y]) => [page, text, Math.round(y * 100) / 100]);

const BASE = {
  valueLines: 2,
  noteLines: 3,
  pageHeight: 400,
};

describe("a value and a note in one cell", () => {
  // A: line height 6.5 for both; B: the value's space after 0.3638 makes the value-to-note distance exactly 6.50
  // (for Inter, whose 9 pt line sits 0.364 pt higher in its line box than the 10 pt one); C: 3; D: the default.
  const cases: [string, Setup, [number, string, number][]][] = [
    [
      "A: no space after",
      { ...BASE, valueLineHeight: 6.5, noteLineHeight: 6.5, gap: 0 },
      [
        [1, "Label", 29.52],
        [1, "value1", 28.89],
        [1, "value2", 35.39],
        [1, "note1", 41.52],
        [1, "note2", 48.02],
        [1, "note3", 54.52],
        [1, "Next", 69.14],
      ],
    ],
    [
      "B: the space after that gives 6.50",
      { ...BASE, valueLineHeight: 6.5, noteLineHeight: 6.5, gap: 0.3638 },
      [
        [1, "value1", 28.89],
        [1, "value2", 35.39],
        [1, "note1", 41.89],
        [1, "note2", 48.39],
        [1, "note3", 54.89],
        [1, "Next", 69.5],
      ],
    ],
    [
      "C: a space after of 3",
      { ...BASE, valueLineHeight: 6.5, noteLineHeight: 6.5, gap: 3 },
      [
        [1, "value1", 28.89],
        [1, "value2", 35.39],
        [1, "note1", 44.52],
        [1, "note2", 51.02],
        [1, "note3", 57.52],
        [1, "Next", 72.14],
      ],
    ],
    [
      "D: the default line height and a space after of 2",
      {
        ...BASE,
        valueLineHeight: { em: 1.4 },
        noteLineHeight: { em: 1.4 },
        gap: 2,
      },
      [
        [1, "value1", 32.64],
        [1, "value2", 46.64],
        [1, "note1", 61.57],
        [1, "note2", 74.17],
        [1, "note3", 86.77],
        [1, "Next", 104.44],
      ],
    ],
  ];
  for (const [name, setup, expected] of cases)
    it(`${name}: baselines to 0.01 pt, in a table and beside a block`, () => {
      for (const wrap of [false, true]) {
        const got = rounded(baselines(setup, wrap)).filter(
          ([, text]) => text !== "Label" && text !== "nextvalue",
        );
        const want = expected.filter(
          ([, text]) => text !== "Label" && text !== "nextvalue",
        );
        expect(
          got.map((r) => r[1]),
          "lines",
        ).toEqual(want.map((r) => r[1]));
        got.forEach(([page, text, y], i) => {
          expect([page, text]).toEqual([want[i]![0], want[i]![1]]);
          expect(Math.abs(y - want[i]![2]), `${text} at ${y}`).toBeLessThan(
            0.0101,
          );
        });
      }
    });
});

describe("cutting a row with a value and a note", () => {
  const cut = { valueLineHeight: 14, noteLineHeight: 12.6, gap: 2 };

  it("cuts between the value and the note when the note's first line would stand alone", () => {
    // A body of 50 pt holds the value; the note's first line fits too, but its second line (the orphan rule) does not.
    const got = rounded(
      baselines({ ...cut, valueLines: 2, noteLines: 3, pageHeight: 90 }),
    ).filter(([, text]) => text !== "Label" && text !== "nextvalue");
    expect(got).toEqual([
      [1, "value1", 32.64],
      [1, "value2", 46.64],
      [2, "note1", 31.57],
      [2, "note2", 44.17],
      [2, "note3", 56.77],
      [3, "Next", 32.64],
    ]);
  });

  it("cuts inside the note after its second line", () => {
    const got = rounded(
      baselines({ ...cut, valueLines: 2, noteLines: 5, pageHeight: 102 }),
    ).filter(([, text]) => text !== "Label" && text !== "nextvalue");
    expect(got).toEqual([
      [1, "value1", 32.64],
      [1, "value2", 46.64],
      [1, "note1", 61.57],
      [1, "note2", 74.17],
      [2, "note3", 31.57],
      [2, "note4", 44.17],
      [2, "note5", 56.77],
      [2, "Next", 74.44],
    ]);
  });
});
