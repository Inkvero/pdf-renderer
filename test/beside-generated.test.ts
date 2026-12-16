// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents with a `beside` block (content of paragraphs, headings, ordinary and kept spacers, also as the
// first item and between items, groups and `splitRows` tables without rules, with and without headers; a framed box
// with an image and text as the side; widths and gaps; pages of three sizes; something before and after the block),
// laid out and checked per document. Among them the likes of two real pages: twelve values of 2,000 characters, and
// six short values with a heading after the block.
//
// - the content's pages and positions equal the same content laid out alone at the narrow width, apart from where
//   it starts (on the page the block stands on, or on the next one when the side does not fit);
// - every line of the content and of the side stands once, in order, and the side as it is laid out alone;
// - the side stands inside the body, on the first page of the content, with nothing else in its column on any page;
// - the content is never wider on a continuation page (its x and line breaks equal the narrow layout's);
// - what follows starts at or below the taller of the side and the content, where the narrow layout puts it
//   otherwise; nothing overlaps and nothing lies outside the body;
// - the one-piece form is used exactly when the content, as laid out alone (measured from its positions), is no
//   taller than the side;
// - lazy layout equals full layout.

import { describe, expect, it } from "vitest";
import { RenderError } from "../src/errors.ts";
import { FontBook } from "../src/fonts.ts";
import type { FontInput } from "../src/fonts.ts";
import {
  beside,
  box,
  group,
  heading,
  image,
  pageBreak,
  paragraph,
  spacer,
  table,
} from "../src/index.ts";
import {
  createLayoutContext,
  layoutBlock,
  layoutBlocks,
} from "../src/layout/blocks.ts";
import type { Fragment } from "../src/layout/blocks.ts";
import { CELL_SLACK } from "../src/layout/table.ts";
import { EPSILON } from "../src/units.ts";
import type { Item, LaidOut, Page } from "../src/layout/items.ts";
import { paginate } from "../src/layout/paginate.ts";
import type { PaginateOptions } from "../src/layout/paginate.ts";
import { resolveAssets } from "../src/render.ts";
import type { Block, Column, DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import { basicFixture, loadFont } from "./support/fixtures.ts";
import { encodePng } from "./support/png.ts";
import { besideModel } from "./support/beside-model.ts";
import type {
  BesideModel,
  Fragment as ModelFragment,
} from "./support/beside-model.ts";

type TextItem = Extract<Item, { kind: "text" }>;
type RectItem = Extract<Item, { kind: "rect" }>;

const { fonts } = basicFixture();
const hebrewFont = (weight: 400 | 700, file: string): FontInput => ({
  family: "Noto Sans Hebrew",
  weight,
  style: "normal",
  data: loadFont(file),
});
const book = new FontBook(
  [
    ...fonts,
    hebrewFont(400, "NotoSansHebrew-Regular.ttf"),
    hebrewFont(700, "NotoSansHebrew-Bold.ttf"),
  ],
  { fallbackFonts: ["Noto Sans Hebrew"] },
);

const DOCUMENTS = 2000;
const TOLERANCE = 1e-9;
const MARGIN = 20;
const STYLE = { font: "Inter", size: 10, lineHeight: 14, spaceAfter: 0 };
const PICTURE = {
  type: "png" as const,
  data: encodePng({
    width: 20,
    height: 10,
    colorType: 2,
    pixel: (x, y) => [x * 12, y * 25, 160],
  }),
};
const assets = await resolveAssets({ pic: PICTURE });

/** A small deterministic generator (mulberry32). */
const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const WORDS = [
  "a",
  "of",
  "the",
  "name",
  "value",
  "account",
  "reference",
  "due date",
  "amount",
  "Main Street 12",
  "2026-12-12",
  "1,250.00",
  "Westbridge",
  "documentation",
  "administration",
  "renewal",
  "membership",
  "opening hours",
];

interface Made {
  document: DocumentNode;
  /**
   * The document without the block: what comes before, the content, what follows; with `breakAt`, a page break
   * before that block of the content (or after the last).
   */
  alone: (breakAt?: number) => DocumentNode;
  /** The index of the content's first block that is not a spacer, where the side stands. */
  firstBlock: number;
  /** The side laid out alone. */
  sideAlone: DocumentNode;
  sideX: number;
  sideWidth: number;
  sample: Sample;
  /** The content and a marker after it, at the narrow width, on one very tall page. */
  measure: DocumentNode;
  /** The offset of the baseline of what follows from its top. */
  afterOffset: number;
  /** The height of what follows. */
  afterHeight: number;
  /** Where the block stands in the content of the document. */
  besideIndex: number;
}

type Sample = "short" | "long" | "ordinary" | "mixed";

function generate(seed: number): Made {
  const next = random(seed);
  const int = (from: number, to: number): number =>
    from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T =>
    values[int(0, values.length - 1)]!;
  const chance = (p: number): boolean => next() < p;
  // The alignment and the direction of the paragraphs come from the seed alone, not from the generator's stream, so
  // the documents keep their structure: left, centre and right in turn, and every second block of three in Hebrew
  // letters (each Latin letter of a word replaced by one Hebrew letter), which lays out right to left.
  const align = (["left", "center", "right"] as const)[seed % 3]!;
  const rtl = Math.floor(seed / 3) % 2 === 1;
  // Not in the long sample: Hebrew letters are wider than the Latin ones, and its twelve values of 2,000 characters
  // would no longer lay out on the one tall page the checks measure on.
  const script = (text: string): string =>
    rtl && sample !== "long"
      ? text.replace(/[A-Za-z]/g, (c) =>
          String.fromCharCode(0x05d0 + ((c.toLowerCase().charCodeAt(0) - 97) % 27)),
        )
      : text;
  const phrase = (max: number): string =>
    script(Array.from({ length: int(1, max) }, () => pick(WORDS)).join(" "));
  /** About `chars` characters of words. */
  const long = (chars: number): string => {
    let out = "";
    while (out.length < chars) out += `${pick(WORDS)} `;
    return script(out.trim());
  };

  const size = pick([
    { width: 595.28, height: 841.89 },
    { width: 360, height: 600 },
    { width: 420, height: 320 },
  ]);
  const bodyWidth = size.width - 2 * MARGIN;
  const sideWidth = pick([60, 72, 85, 100]);
  const gap = pick([0, 4, 8, 12]);
  const sideX = MARGIN + bodyWidth - sideWidth;

  const sample = pick(["short", "ordinary", "mixed", "mixed", "long"] as const);
  const labelWidth = pick([40, 50, 60]);
  const columns: Column[] = [
    { width: labelWidth },
    { fr: 1, ...(chance(0.2) ? { align: "right" as const } : {}) },
  ];
  const valueCell = (chars: number): Block => {
    const value = paragraph([long(chars)], { align });
    if (!chance(0.5)) return value;
    // A value cell: the value, then a smaller grey note, the value's space after setting the distance.
    return group([
      paragraph([long(chars)], { spaceAfter: pick([0, 2, 4]), align }),
      paragraph([{ text: phrase(4), color: "#666666" }], { size: 9, align }),
    ]);
  };
  const tableOf = (count: number, chars: number): Block =>
    table({
      columns,
      ...(chance(0.4)
        ? {
            header: [
              [
                paragraph([{ text: "Name", weight: 700 }]),
                paragraph([{ text: "Value", weight: 700 }]),
              ],
            ],
          }
        : {}),
      rows: Array.from({ length: count }, (_, row) => [
        paragraph([`L${row + 1}`]),
        valueCell(chars),
      ]),
      splitRows: true,
      ...(chance(0.5) ? { inset: { x: 0, y: pick([0, 2, 4]) } } : {}),
      ...(chance(0.6) ? { gutter: pick([0, 4, 8]) } : {}),
    });

  const content: Block[] = [];
  /** An ordinary spacer, which the flow drops at the top of a page. */
  const ordinarySpacer = (): Block => spacer(int(2, 30));
  if (chance(0.25)) content.push(ordinarySpacer());
  if (sample === "short") {
    // A short page: six short values, a heading after the block.
    content.push(tableOf(6, int(3, 14)));
  } else if (sample === "long") {
    // A long page: twelve values of 2,000 characters.
    content.push(tableOf(12, 2000));
  } else if (sample === "ordinary") {
    if (chance(0.3)) content.push(heading(2, [phrase(2)], { align }));
    if (chance(0.2)) content.push(ordinarySpacer());
    content.push(tableOf(int(5, 8), int(3, 14)));
  } else {
    for (let b = int(1, 4); b > 0; b -= 1) {
      if (b < 4 && chance(0.2)) content.push(ordinarySpacer());
      const kind = next();
      if (kind < 0.3) content.push(paragraph([long(int(10, 400))], { align }));
      else if (kind < 0.42)
        content.push(heading(pick([1, 2] as const), [phrase(3)], { align }));
      else if (kind < 0.5) content.push(spacer(int(2, 30), { keep: true }));
      else if (kind < 0.58) {
        if (chance(0.5)) content.push(ordinarySpacer());
        else {
          // A spacer taller than the body that a keep ties to the line before it: the flow drops it where it
          // stands, so the content may end above the side.
          content.push(
            group([paragraph([phrase(3)], { align })], { keepWithNext: true }),
            spacer(int(Math.ceil(size.height), 2 * Math.ceil(size.height))),
          );
          if (chance(0.5)) content.push(paragraph([phrase(3)], { align }));
        }
      } else if (kind < 0.66) content.push(tableOf(int(2, 6), int(300, 2000)));
      else if (kind < 0.78)
        content.push(
          group(
            [paragraph([long(int(10, 120))], { align }), paragraph([long(int(10, 120))], { align })],
            chance(0.3) ? { keepTogether: "ifFits" } : {},
          ),
        );
      else content.push(tableOf(int(1, 8), int(3, 200)));
    }
  }

  const sideLines = int(1, 8);
  const sideBox = (): Block =>
    box(
      [
        ...(chance(0.7)
          ? [
              image({
                asset: "pic",
                maxWidth: pick([20, 30, 40]),
                maxHeight: 20,
                align: "center",
                alt: "Picture",
              }),
            ]
          : []),
        paragraph([{ text: "SIDE0", weight: 700 }], { align }),
        spacer(pick([0, 4])),
        paragraph(
          [
            Array.from({ length: sideLines }, (_, i) => `SIDE${i + 1}`).join(
              "\n",
            ),
          ],
          { align },
        ),
      ],
      {
        stroke: { width: pick([0.3, 0.6, 1]), color: "#333333" },
        ...(chance(0.6) ? { radius: pick([2, 4, 8]) } : {}),
        inset: pick([0, 4, 6, 8]),
      },
    );
  const side = sideBox();

  const before: Block[] = Array.from(
    { length: pick([0, 0, 1, 3, 6, 10, 14, 18, 22, 26, 30]) },
    (_, i) => paragraph([`BEFORE${i + 1}`]),
  );
  const after =
    sample === "short" ? heading(2, ["AFTER"]) : paragraph(["AFTER"]);

  const base = (
    blocks: Block[],
    right = MARGIN,
    left = MARGIN,
    pageHeight = size.height,
  ): DocumentNode => ({
    meta: {
      title: "Daneben",
      author: "Example Author",
      lang: "en",
      creationDate: "2026-12-12",
    },
    page: {
      width: size.width,
      height: pageHeight,
      margins: { top: MARGIN, right, bottom: MARGIN, left },
    },
    style: STYLE as DocumentNode["style"],
    content: blocks,
  });
  return {
    document: base([
      ...before,
      beside({ side, width: sideWidth, gap, content }),
      after,
    ]),
    alone: (breakAt) =>
      base(
        [
          ...before,
          ...(breakAt === undefined
            ? content
            : [
                ...content.slice(0, breakAt),
                pageBreak(),
                ...content.slice(breakAt),
              ]),
          after,
        ],
        MARGIN + sideWidth + gap,
      ),
    firstBlock: Math.max(
      0,
      content.findIndex((b) => b.type !== "spacer"),
    ),
    sideAlone: base([side], MARGIN, sideX),
    besideIndex: before.length,
    // From the content's first block that is not a spacer: spacers before it stand in front of the block.
    measure: base(
      [
        ...content.slice(
          Math.max(
            0,
            content.findIndex((b) => b.type !== "spacer"),
          ),
        ),
        after,
      ],
      MARGIN + sideWidth + gap,
      MARGIN,
      14000,
    ),
    afterOffset: sample === "short" ? HEADING_OFFSET : OFFSET,
    afterHeight: sample === "short" ? HEADING_HEIGHT : LINE,
    sideX,
    sideWidth,
    sample,
  };
}

/** The fragments the block lays out by itself into, at the body's width. */
const fragmentsOf = (made: Made): Fragment[] => {
  const doc = validateDocument(made.document);
  const ctx = {
    ...createLayoutContext(doc, book, { assets }),
    pageBody: doc.page.height - 2 * MARGIN,
  };
  const block = doc.content[made.besideIndex]!;
  if (block.type !== "beside") throw new Error("not a beside block");
  return layoutBlock(block, doc.page.width - 2 * MARGIN, { ...ctx, path: "b" });
};

/**
 * What the model of the block's rules says for the document: its input is the content laid out alone at the narrow
 * width (the fragments the flow places whole), the side's height, the body's height and where the block starts. A
 * fragment kept with the next one is one that has `keepWithNext` or whose next fragment avoids a break before it
 * (a group's keep, widow and orphan control).
 */
const modelOf = (
  made: Made,
  startY: number,
  sideHeight: number,
): { model: BesideModel; fragments: Fragment[] } => {
  const doc = validateDocument(made.document);
  const ctx = {
    ...createLayoutContext(doc, book, { assets }),
    pageBody: doc.page.height - 2 * MARGIN,
  };
  const block = doc.content[made.besideIndex]!;
  if (block.type !== "beside") throw new Error("not a beside block");
  const narrow = doc.page.width - 2 * MARGIN - block.width - (block.gap ?? 0);
  const fragments = layoutBlocks(
    block.content,
    narrow,
    { ...ctx, path: "c" },
    "c",
  );
  // A table's header rows stand right before its first body row; each body row carries them (`repeat`).
  const headerRows = new Set<number>();
  fragments.forEach((f, k) => {
    if (f.repeat && fragments[k - 1]?.repeat !== f.repeat)
      for (let h = 1; h <= f.repeat.length; h += 1) headerRows.add(k - h);
  });
  /**
   * The smallest first piece a row's rules allow: the head of the cut in the least room that allows one. Cuts near
   * the row's bottom may be refused too (a last piece too short), so the least room is found from the top: the
   * first of every 7 points that allows a cut, then narrowed between it and the one before.
   */
  const minFirstPiece = (f: Fragment): number | undefined => {
    const split = f.split;
    if (!split) return undefined;
    const STEP = 7;
    let high: number | undefined;
    for (let room = STEP; room < f.height; room += STEP) {
      if (split(room, false)) {
        high = room;
        break;
      }
    }
    if (high === undefined) return undefined;
    let top: number = high;
    let low = top - STEP;
    for (let step = 0; step < 40; step += 1) {
      const mid: number = (low + top) / 2;
      if (split(mid, false)) top = mid;
      else low = mid;
    }
    return split(top, false)!.head.height;
  };
  const content: ModelFragment[] = fragments.map((f, k) => ({
    height: f.height,
    spaceAfter: k === fragments.length - 1 ? 0 : f.spaceAfter,
    discardable: f.discardable === true,
    keptSpacer: f.keptSpacer === true,
    keepWithNext:
      f.keepWithNext === true || fragments[k + 1]?.breakBefore === "avoid",
    splittable: f.split !== undefined,
    ...((m) => (m === undefined ? {} : { minFirstPiece: m }))(minFirstPiece(f)),
    headerRow: headerRows.has(k),
    bodyRow: f.repeat !== undefined,
  }));
  return {
    model: besideModel({
      content,
      sideHeight,
      bodyHeight: doc.page.height - 2 * MARGIN,
      startY,
    }),
    fragments,
  };
};

/** The blocks of the block's content. */
const contentOf = (made: Made): Block[] => {
  const block = made.document.content[made.besideIndex]!;
  if (block.type !== "beside") throw new Error("not a beside block");
  return block.content;
};
const isOrdinarySpacer = (block: Block): boolean =>
  block.type === "spacer" && !block.keep;
/** Whether the content starts with an ordinary spacer. */
const leadingSpacer = (made: Made): boolean =>
  contentOf(made).length > 0 && isOrdinarySpacer(contentOf(made)[0]!);
/** Whether an ordinary spacer stands after the content's first block that is not one. */
const innerSpacer = (made: Made): boolean => {
  const blocks = contentOf(made);
  const start = blocks.findIndex((b) => !isOrdinarySpacer(b));
  return start >= 0 && blocks.slice(start + 1).some(isOrdinarySpacer);
};
/** The side's frame, laid out alone. */
const frameAloneOf = (made: Made): RectItem =>
  rectsOf(lay(made.sideAlone).pages[0]!).find((r) => r.stroke !== undefined)!;

const lay = (document: DocumentNode, options?: PaginateOptions): LaidOut => {
  const doc = validateDocument(document);
  return paginate(doc, createLayoutContext(doc, book, { assets }), {
    maxPages: 80,
    ...options,
  });
};

const textsOf = (page: Page): TextItem[] =>
  page.items.filter((i): i is TextItem => i.kind === "text");
const rectsOf = (page: Page): RectItem[] =>
  page.items.filter((i): i is RectItem => i.kind === "rect");
type Kind = "before" | "after" | "side" | "content";
const kindOf = (t: TextItem): Kind =>
  t.text.startsWith("BEFORE")
    ? "before"
    : t.text === "AFTER"
      ? "after"
      : t.text.startsWith("SIDE")
        ? "side"
        : "content";
const of = (page: Page, kind: Kind): TextItem[] =>
  textsOf(page).filter((t) => kindOf(t) === kind);
const near = (a: number, b: number): boolean => Math.abs(a - b) <= TOLERANCE;
const key = (t: TextItem): string => `${t.text}|${t.x}`;

/** A page's items without the objects that differ by identity, as text. */
const signature = (laid: LaidOut): string =>
  JSON.stringify(laid.pages, (name, value: unknown) =>
    name === "face" ||
    name === "data" ||
    name === "line" ||
    name === "shaping" ||
    name === "logical"
      ? undefined
      : value,
  );

/** The offset of a line's baseline from the top of its block, measured once. */
const offsetOf = (block: Block): number => {
  const laid = lay({
    meta: { title: "x", author: "x", lang: "en", creationDate: "2026-12-12" },
    page: {
      width: 300,
      height: 200,
      margins: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
    },
    style: STYLE as DocumentNode["style"],
    content: [block],
  });
  return textsOf(laid.pages[0]!)[0]!.baseline - MARGIN;
};
const OFFSET = offsetOf(paragraph(["AFTER"]));
const HEADING_OFFSET = offsetOf(heading(2, ["AFTER"]));
/** A line of a paragraph. */
const LINE = 14;
/** The height of a one-line heading, from the top of the line after it. */
const HEADING_HEIGHT = ((): number => {
  const laid = lay({
    meta: { title: "x", author: "x", lang: "en", creationDate: "2026-12-12" },
    page: {
      width: 300,
      height: 200,
      margins: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
    },
    style: STYLE as DocumentNode["style"],
    content: [heading(2, ["AFTER"]), paragraph(["X"])],
  });
  const x = textsOf(laid.pages[0]!).find((t) => t.text === "X")!;
  return x.baseline - OFFSET - MARGIN;
})();

describe("beside, generated documents", () => {
  const count = {
    checked: 0,
    refused: 0,
    moved: 0,
    continued: 0,
    longContent: 0,
    shortContent: 0,
    empty: 0,
    onePiece: 0,
    flowing: 0,
    leadingSpacer: 0,
    innerSpacer: 0,
    droppedSpacer: 0,
    modelled: 0,
    modelledLines: 0,
  };
  const disagreements: string[] = [];
  let partsRun = 0;

  /** Checks the documents of seeds `first` to `last`, adding to the shared counts. */
  const checkSeeds = (first: number, last: number): void => {
    for (let seed = first; seed <= last; seed += 1) {
      const made = generate(seed);
      const say = (what: string): string => `seed ${seed}: ${what}`;
      let laid: LaidOut;
      try {
        laid = lay(made.document);
      } catch (error) {
        if (
          !(error instanceof RenderError) ||
          error.code !== "LAYOUT_IMPOSSIBLE"
        )
          throw error;
        count.refused += 1;
        continue;
      }
      count.checked += 1;
      const { pages } = laid;
      const height = made.document.page.height;
      const bottom = height - MARGIN;

      // Lazy layout equals full layout.
      expect(
        signature(lay(made.document, { layoutAllFirst: true })),
        say("lazy and full layout differ"),
      ).toBe(signature(laid));

      // Where the content starts: the page of its first line.
      const pageOf = (laidOut: LaidOut, kind: Kind): number =>
        laidOut.pages.findIndex((page) => of(page, kind).length > 0);
      const first = pageOf(laid, "content");
      if (first < 0) {
        // Content that draws no text (a spacer alone): nothing to compare.
        count.empty += 1;
        continue;
      }
      // When the side moves the block to the next page, the content stands as it would alone after a page break
      // before its first block that is not a spacer (spacers before it stay where they fit), or, when those spacers
      // do not fit either, before the whole content.
      let alone = lay(made.alone());
      let variant = false;
      if (pageOf(alone, "content") !== first) {
        variant = true;
        alone = lay(made.alone(made.firstBlock));
        if (pageOf(alone, "content") !== first) alone = lay(made.alone(0));
        count.moved += 1;
      }

      // The content equals the narrow layout, page by page, line by line.
      expect(
        pages.length === alone.pages.length ||
          pages.length === alone.pages.length + 1,
        say("page count"),
      ).toBe(true);
      alone.pages.forEach((page, index) => {
        const mine = of(pages[index]!, "content");
        const theirs = of(page, "content");
        expect(mine.map(key), say(`content on page ${index + 1}`)).toEqual(
          theirs.map(key),
        );
        mine.forEach((t, i) =>
          expect(
            near(t.baseline, theirs[i]!.baseline),
            say(
              `baseline of ${t.text} on page ${index + 1}: ${t.baseline} against ${theirs[i]!.baseline}`,
            ),
          ).toBe(true),
        );
        // never wider: the content starts left of the side's column on every page
        for (const t of mine)
          expect(t.x, say("content reaches the side column")).toBeLessThan(
            made.sideX,
          );
        // what comes before stays where it is
        expect(
          of(pages[index]!, "before").map((t) => [t.text, t.baseline]),
          say("before"),
        ).toEqual(of(page, "before").map((t) => [t.text, t.baseline]));
      });
      if (pages.length > first + 1) count.continued += 1;

      // The one-piece form is used if and only if the content is no taller than the side, both measured from what is
      // laid out: the content from its first block that is not a spacer, alone at the narrow width on a page too tall
      // to break (from the top of the body to the top of what follows), and the side's frame laid out alone. One
      // piece: the leading spacers and one fragment holding both. Otherwise the content's own fragments, the first one
      // that is not a spacer carrying the side's reserve.
      const measured = lay(made.measure);
      expect(measured.pages, say("measure on one page")).toHaveLength(1);
      const contentHeight =
        of(measured.pages[0]!, "after")[0]!.baseline -
        made.afterOffset -
        MARGIN;
      const sideHeight = frameAloneOf(made).height;
      const fragments = fragmentsOf(made);
      const visible = fragments.filter((f) => !f.discardable && !f.keptSpacer);
      const onePiece = contentHeight <= sideHeight + EPSILON;
      const start = fragments.findIndex((f) => !f.discardable && !f.keptSpacer);
      expect(
        fragments.slice(0, start).every((f) => f.discardable || f.keptSpacer),
        say("leading spacers stand before the side's fragment"),
      ).toBe(true);
      if (onePiece) {
        count.onePiece += 1;
        expect(
          fragments.slice(start),
          say("one piece: one fragment after the leading spacers"),
        ).toHaveLength(1);
        expect(
          visible[0]!.reserve,
          say("one piece: no reserve"),
        ).toBeUndefined();
        expect(
          pages.slice(first + 1).flatMap((page) => of(page, "content")),
          say("one piece: content whole on the side's page"),
        ).toHaveLength(0);
      } else {
        count.flowing += 1;
        expect(
          visible[0]!.reserve ?? 0,
          say("flowing: the first fragment reserves the side"),
        ).toBeGreaterThan(0);
        expect(
          near(visible[0]!.reserve!, sideHeight),
          say("flowing: the reserve is the side's height"),
        ).toBe(true);
      }
      if (made.sample === "long") count.longContent += 1;
      if (made.sample === "short") count.shortContent += 1;
      if (leadingSpacer(made)) count.leadingSpacer += 1;
      if (innerSpacer(made)) count.innerSpacer += 1;
      if (
        contentOf(made).some((b) => b.type === "spacer" && b.height >= height)
      )
        count.droppedSpacer += 1;

      // The side: whole, once, on the first content page, nothing else in its column.
      const sideAlone = lay(made.sideAlone);
      expect(sideAlone.pages).toHaveLength(1);
      const frameAlone = rectsOf(sideAlone.pages[0]!).find(
        (r) => r.stroke !== undefined,
      )!;
      const frames = pages.flatMap((page, index) =>
        rectsOf(page)
          .filter(
            (r) => r.stroke !== undefined && r.x >= made.sideX - TOLERANCE,
          )
          .map((r) => ({ page: index, r })),
      );
      expect(frames, say("one frame of the side")).toHaveLength(1);
      const frame = frames[0]!;
      expect(frame.page, say("side on the first page of the content")).toBe(
        first,
      );
      expect(
        near(frame.r.x, made.sideX) && near(frame.r.width, made.sideWidth),
        say("side column"),
      ).toBe(true);
      expect(frame.r.y, say("side inside the body")).toBeGreaterThanOrEqual(
        MARGIN - TOLERANCE,
      );
      expect(
        frame.r.y + frame.r.height,
        say("side inside the body"),
      ).toBeLessThanOrEqual(bottom + 1e-6);
      expect(near(frame.r.height, frameAlone.height), say("side height")).toBe(
        true,
      );
      const shift = frame.r.y - frameAlone.y;
      const sideTexts = pages.flatMap((page) => of(page, "side"));
      const aloneTexts = of(sideAlone.pages[0]!, "side");
      expect(sideTexts.map(key), say("side lines")).toEqual(
        aloneTexts.map(key),
      );
      sideTexts.forEach((t, i) =>
        expect(
          near(t.baseline - shift, aloneTexts[i]!.baseline),
          say("side line positions"),
        ).toBe(true),
      );
      expect(of(pages[first]!, "side").length, say("side on its page")).toBe(
        aloneTexts.length,
      );
      // nothing else in the column: no other text or rect starts in it, on any page
      pages.forEach((page, index) => {
        for (const t of textsOf(page))
          if (t.x >= made.sideX - TOLERANCE)
            expect(
              kindOf(t),
              say(`text in the side column on page ${index + 1}`),
            ).toBe("side");
        for (const r of rectsOf(page))
          if (r.x >= made.sideX - TOLERANCE)
            expect(
              index === first && r.y >= frame.r.y - TOLERANCE,
              say(`rect in the side column on page ${index + 1}`),
            ).toBe(true);
      });
      // the side's top is the block's top: nothing of the content stands above it on its page, and under what is before
      const contentFirst = of(pages[first]!, "content")[0]!;
      expect(
        frame.r.y,
        say("side top at the first content line"),
      ).toBeLessThanOrEqual(contentFirst.baseline + TOLERANCE);
      expect(
        contentFirst.baseline - frame.r.y,
        say("side top at the first content line"),
      ).toBeLessThan(90);
      for (const t of of(pages[first]!, "before"))
        expect(t.baseline, say("side below what is before")).toBeLessThan(
          frame.r.y + TOLERANCE,
        );

      // What follows: where the narrow layout puts it, or below the side when the side is taller.
      const afterPage = pageOf(laid, "after");
      const afterAlone = pageOf(alone, "after");
      const afterTop =
        of(pages[afterPage]!, "after")[0]!.baseline - made.afterOffset;
      const aloneTop =
        of(alone.pages[afterAlone]!, "after")[0]!.baseline - made.afterOffset;
      if (afterPage === afterAlone) {
        const expected =
          afterPage === first
            ? Math.max(aloneTop, frame.r.y + frame.r.height)
            : aloneTop;
        expect(
          near(afterTop, expected),
          say(`what follows at ${afterTop}, expected ${expected}`),
        ).toBe(true);
      } else {
        // The side's page had no room left below it: what follows starts the next page.
        expect(afterPage, say("what follows moves down by one page")).toBe(
          afterAlone + 1,
        );
        expect(afterPage, say("what follows below the side")).toBe(first + 1);
        expect(
          near(afterTop, MARGIN),
          say("what follows at the top of the page"),
        ).toBe(true);
      }

      // Nothing outside the body, nothing under the side.
      pages.forEach((page, index) => {
        for (const t of textsOf(page)) {
          expect(
            t.baseline,
            say(`text inside the body on page ${index + 1}`),
          ).toBeGreaterThan(MARGIN);
          expect(
            t.baseline,
            say(`text inside the body on page ${index + 1}`),
          ).toBeLessThanOrEqual(bottom + TOLERANCE);
        }
      });
      // Every glyph's advance box lies inside its own column and the body: the content's left of the side's column
      // (less the gap), the side's inside its column. So no glyph of the content overlaps the side.
      {
        const block = made.document.content[made.besideIndex]!;
        const gap = block.type === "beside" ? (block.gap ?? 0) : 0;
        const bodyRight = made.document.page.width - MARGIN;
        const contentRight = made.sideX - gap;
        pages.forEach((page, index) => {
          for (const t of textsOf(page)) {
            const kind = kindOf(t);
            if (kind !== "content" && kind !== "side") continue;
            const [from, to] =
              kind === "side"
                ? [made.sideX, bodyRight]
                : [MARGIN, contentRight];
            // An item that ends two sizes or more short of its column's edge, and starts inside it, has every glyph
            // inside. Only the others are measured, and only at their two ends: the first glyph's advance box and the
            // last one's, each as the difference of two prefixes (a glyph wider than its column overflows there).
            const whole = book.measure(t.face, t.text, t.size, t.features, t.shaping, t.script);
            if (t.x >= from && t.x + whole <= to - 2 * t.size && t.x + whole <= bodyRight - 2 * t.size) continue;
            const glyphs = [...t.text];
            const last = glyphs.length - 1;
            const firstWidth = book.measure(t.face, glyphs[0]!, t.size, t.features, t.shaping, t.script);
            const lastStart = book.measure(t.face, glyphs.slice(0, last).join(""), t.size, t.features, t.shaping, t.script);
            for (const [g, left, right] of [
              [0, t.x, t.x + firstWidth],
              [last, t.x + lastStart, t.x + whole],
            ] as const) {
              if (right > to + CELL_SLACK || left < from - CELL_SLACK || right > bodyRight + CELL_SLACK)
                expect.fail(
                  say(`glyph ${g} of "${t.text}" on page ${index + 1} spans ${left} to ${right}, column ${from} to ${to}`),
                );
            }
          }
        });
      }
      // The content (not the side) does not stand over the side's frame on its page, whatever its x.
      for (const t of of(pages[first]!, "content"))
        expect(t.x < made.sideX, say("content left of the side")).toBe(true);
      // The model of the rules: the form, the side's page and top, each content fragment's page and y (by its first
      // line), and where what follows starts. Values the model leaves open are not compared.
      {
        const before = pages.flatMap((page, index) =>
          of(page, "before").map((t) => ({ index, t })),
        );
        const lastBefore = before.at(-1);
        const blockPage = lastBefore?.index ?? 0;
        const startY =
          lastBefore === undefined
            ? 0
            : lastBefore.t.baseline - OFFSET + LINE - MARGIN;
        const sideTop = frame.r.y - (frameAlone.y - MARGIN) - MARGIN;
        const sideHeight = frameAlone.height;
        const { model, fragments } = modelOf(made, startY, sideHeight);
        const differences: string[] = [];
        const disagree = (what: string): void => {
          differences.push(say(what));
        };
        if (model.form === "impossible") {
          disagree(`model: impossible (${model.reason}), library laid it out`);
        } else {
          count.modelled += 1;
          if ((model.form === "onePiece") !== onePiece)
            disagree(
              `form: model ${model.form}, library ${onePiece ? "onePiece" : "flow"}`,
            );
          const atPage = (p: number | "unspecified"): number | undefined =>
            p === "unspecified" ? undefined : blockPage + p;
          if (atPage(model.side.page) !== undefined) {
            if (atPage(model.side.page) !== frame.page)
              disagree(
                `side page: model ${atPage(model.side.page)}, library ${frame.page}`,
              );
            else if (
              model.side.y !== "unspecified" &&
              !near(model.side.y, sideTop)
            )
              disagree(`side y: model ${model.side.y}, library ${sideTop}`);
          }
          model.content.forEach((at, k) => {
            if (at === "unspecified" || at === "dropped") return;
            const page = atPage(at.page);
            const y = at.y;
            if (page === undefined || y === "unspecified") return;
            const line = fragments[k]!.items.find(
              (i): i is TextItem => i.kind === "text",
            );
            if (!line) return;
            count.modelledLines += 1;
            const found = (pages[page] ? textsOf(pages[page]) : []).some(
              (t) =>
                t.text === line.text &&
                near(t.x, MARGIN + line.x) &&
                near(t.baseline, MARGIN + y + line.baseline),
            );
            if (!found)
              disagree(
                `fragment ${k} (${line.text}): model page ${page} y ${y}, not found there`,
              );
          });
          const afterModel = atPage(model.after.page);
          if (afterModel !== undefined && model.after.y !== "unspecified") {
            const fits =
              model.after.y + made.afterHeight <= height - 2 * MARGIN + EPSILON;
            const expected = fits
              ? { page: afterModel, y: MARGIN + model.after.y }
              : { page: afterModel + 1, y: MARGIN };
            if (afterPage !== expected.page || !near(afterTop, expected.y))
              disagree(
                `after: model page ${expected.page} y ${expected.y}, library page ${afterPage} y ${afterTop}`,
              );
          }
        }
        disagreements.push(...differences);
      }
      void variant;
    }
  };

  // The documents are checked in slices of equal size, each its own test with its own time limit. Ten slices keep
  // each to a small share of its limit, so a slow or busy machine does not fail a part that is only slow.
  const PARTS = 10;
  const PER_PART = DOCUMENTS / PARTS;
  for (let part = 1; part <= PARTS; part += 1) {
    it(
      `checks documents ${(part - 1) * PER_PART + 1} to ${part * PER_PART} (part ${part} of ${PARTS})`,
      { timeout: 300_000 },
      () => {
        const before = disagreements.length;
        checkSeeds((part - 1) * PER_PART + 1, part * PER_PART);
        partsRun += 1;
        const mine = disagreements.slice(before);
        console.info(
          `beside, model disagreements in part ${part}: ${mine.length}\n${mine.join("\n")}`,
        );
        // The library places every part where the model of the rules does, wherever the model gives a value.
        expect(mine, "disagreements with the model").toEqual([]);
      },
    );
  }

  it(`has seen the cases of all ${DOCUMENTS} documents`, ({ skip }) => {
    if (partsRun !== PARTS) skip();
    console.info(`beside, generated: ${JSON.stringify(count)}`);
    expect(count.checked + count.refused).toBe(DOCUMENTS);
    expect(count.checked).toBeGreaterThan(DOCUMENTS * 0.8);
    expect(count.continued).toBeGreaterThan(100);
    expect(count.moved).toBeGreaterThan(20);
    expect(count.onePiece).toBeGreaterThan(100);
    expect(count.flowing).toBeGreaterThan(100);
    expect(count.longContent).toBeGreaterThan(100);
    expect(count.shortContent).toBeGreaterThan(100);
    expect(count.leadingSpacer).toBeGreaterThan(100);
    expect(count.innerSpacer).toBeGreaterThan(100);
    expect(count.droppedSpacer).toBeGreaterThan(50);
  });
});

describe("beside after other content, with a row that can be cut", () => {
  /** A page whose body holds `lines` lines of 14 pt and nothing else: from (20, 20), 260 pt wide. */
  const page = (lines: number) => ({
    width: 300,
    height: 40 + lines * 14,
    margins: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
  });
  const document = (
    lines: number,
    before: number,
    sideLines: number,
    valueLines: number,
  ): DocumentNode => ({
    meta: {
      title: "Daneben",
      author: "Example Author",
      lang: "en",
      creationDate: "2026-12-12",
    },
    page: page(lines),
    style: STYLE as DocumentNode["style"],
    content: [
      ...Array.from({ length: before }, (_, i) =>
        paragraph([`BEFORE${i + 1}`]),
      ),
      beside({
        side: paragraph([
          Array.from({ length: sideLines }, (_, i) => `SIDE${i + 1}`).join(
            "\n",
          ),
        ]),
        width: 60,
        gap: 10,
        content: [
          table({
            columns: [{ width: 30 }, { fr: 1 }],
            splitRows: true,
            inset: { x: 0, y: 0 },
            rows: [
              [
                paragraph(["Label"]),
                paragraph([
                  Array.from(
                    { length: valueLines },
                    (_, i) => `VALUE${i + 1}`,
                  ).join("\n"),
                ]),
              ],
              [paragraph(["Next"]), paragraph(["more"])],
            ],
          }),
        ],
      }),
    ],
  });
  const pagesOf = (laid: LaidOut, kind: Kind): number[] =>
    laid.pages.flatMap((p, i) => (of(p, kind).length > 0 ? [i] : []));
  const values = (laid: LaidOut, page: number): string[] =>
    textsOf(laid.pages[page]!)
      .filter((t) => t.text.startsWith("VALUE"))
      .map((t) => t.text);

  it("starts the block on the page when the side fits in what is left, with a piece of the first row", () => {
    // Page of 10 lines, 4 before, the side 5 lines: 6 left, so the side fits; 10 value lines run over the page.
    const laid = lay(document(10, 4, 5, 10));
    expect(pagesOf(laid, "side")).toEqual([0]);
    expect(of(laid.pages[0]!, "side")).toHaveLength(5);
    expect(of(laid.pages[0]!, "before")).toHaveLength(4);
    expect(values(laid, 0).length).toBeGreaterThan(0);
    expect(values(laid, 1).length).toBeGreaterThan(0);
    expect(values(laid, 0).length + values(laid, 1).length).toBe(10);
    // The side stands at the top of the block, level with the first value line.
    const sideTop = of(laid.pages[0]!, "side")[0]!.baseline;
    expect(sideTop).toBeCloseTo(
      values(laid, 0).length > 0
        ? textsOf(laid.pages[0]!).find((t) => t.text === "VALUE1")!.baseline
        : 0,
      9,
    );
  });

  it("moves the whole block to the next page when the side does not fit, never a piece without the side", () => {
    // 7 lines before on a page of 10: 3 left, the side is 5 lines.
    const laid = lay(document(10, 7, 5, 10));
    expect(pagesOf(laid, "side")).toEqual([1]);
    expect(of(laid.pages[0]!, "before")).toHaveLength(7);
    expect(values(laid, 0)).toEqual([]);
    expect(textsOf(laid.pages[0]!).some((t) => t.text === "Label")).toBe(false);
    expect(values(laid, 1).length).toBeGreaterThan(0);
    // The side's top is the top of the block on the new page.
    expect(of(laid.pages[1]!, "side")[0]!.baseline).toBeCloseTo(
      textsOf(laid.pages[1]!).find((t) => t.text === "VALUE1")!.baseline,
      9,
    );
  });

  it("cuts the first row exactly at the side's bottom edge", () => {
    // 4 before, the side 6 lines, 6 left on the page: the piece of the row is as tall as the side.
    const laid = lay(document(10, 4, 6, 20));
    expect(pagesOf(laid, "side")).toEqual([0]);
    expect(values(laid, 0)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `VALUE${n}`));
    const lastValue = textsOf(laid.pages[0]!)
      .filter((t) => t.text.startsWith("VALUE"))
      .at(-1)!;
    const lastSide = of(laid.pages[0]!, "side").at(-1)!;
    expect(lastValue.baseline).toBeCloseTo(lastSide.baseline, 9);
    expect(values(laid, 1)[0]).toBe("VALUE7");
  });

  it("starts the block on the page when the side fits to the last point", () => {
    // 5 before, the side 5 lines: exactly what is left.
    const laid = lay(document(10, 5, 5, 8));
    expect(pagesOf(laid, "side")).toEqual([0]);
    expect(values(laid, 0).length).toBe(5);
  });
});
