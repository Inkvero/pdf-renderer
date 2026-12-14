// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `beside({ side, width, gap?, content })`: a flow of blocks beside one fixed block on the right. The content is laid
// out at the width left of the side and paginated like the body; the side stands at the top of the content's first
// page, its column stays reserved (and empty) for as long as the content runs, and what follows starts below the
// taller of the two.

import { describe, expect, it } from "vitest";
import { RenderError } from "../src/errors.ts";
import { FontBook } from "../src/fonts.ts";
import {
  beside,
  box,
  grid,
  group,
  heading,
  image,
  paragraph,
  placed,
  render,
  section,
  spacer,
  table,
} from "../src/index.ts";
import { createLayoutContext } from "../src/layout/blocks.ts";
import type { Item, LaidOut, Page } from "../src/layout/items.ts";
import { paginate } from "../src/layout/paginate.ts";
import { resolveAssets } from "../src/render.ts";
import type { Block, Column, DocumentNode, PageSetup } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import { basicFixture } from "./support/fixtures.ts";
import { encodePng } from "./support/png.ts";
import { structureText } from "./support/struct.ts";

type TextItem = Extract<Item, { kind: "text" }>;
type RectItem = Extract<Item, { kind: "rect" }>;
type PngItem = Extract<Item, { kind: "png" }>;

const { fonts } = basicFixture();
const book = new FontBook(fonts);

/** Size 10 with line height 14 and no space after blocks, so a line is exactly 14 pt tall. */
const STYLE = { font: "Inter", size: 10, lineHeight: 14, spaceAfter: 0 };
/** A small page with a body of 260 by 160 pt, from (20, 20): 11 lines of 14 pt. */
const SMALL: PageSetup = {
  width: 300,
  height: 200,
  margins: { top: 20, right: 20, bottom: 20, left: 20 },
};
/** The side's column: 80 pt wide at the right edge of the body, so from x = 200; the gap before it is 10 pt. */
const SIDE = 80;
const GAP = 10;
const SIDE_X = 20 + 260 - SIDE;
const LINE = 14;

const documentOf = (
  content: Block[],
  page: Partial<PageSetup> = {},
  style: object = STYLE,
): DocumentNode => ({
  meta: {
    title: "Daneben",
    author: "Example Author",
    lang: "de",
    creationDate: "2026-12-12",
  },
  page: { ...SMALL, ...page },
  style: style as DocumentNode["style"],
  content,
});

type Assets = NonNullable<Parameters<typeof resolveAssets>[0]>;

const lay = async (
  content: Block[],
  assets: Assets = {},
  page: Partial<PageSetup> = {},
): Promise<LaidOut> => {
  const doc = validateDocument(documentOf(content, page));
  return paginate(
    doc,
    createLayoutContext(doc, book, { assets: await resolveAssets(assets) }),
  );
};

const p = (text: string): Block => paragraph([text]);
/** `n` one-word lines: `Z1` to `Zn`. */
const names = (n: number, prefix = "Z", from = 1): string[] =>
  Array.from({ length: n }, (_, i) => `${prefix}${from + i}`);
/** One paragraph of `n` lines of 14 pt. */
const cell = (n: number, prefix = "Z"): Block => p(names(n, prefix).join("\n"));
const textsOf = (page: Page): TextItem[] =>
  page.items.filter((i): i is TextItem => i.kind === "text");
const textOf = (page: Page, text: string): TextItem => {
  const found = textsOf(page).find((t) => t.text === text);
  if (!found)
    throw new Error(
      `no ${text} on the page: ${textsOf(page)
        .map((t) => t.text)
        .join(" ")}`,
    );
  return found;
};
const words = (page: Page): string[] => textsOf(page).map((t) => t.text);
const withBeside = (side: Block, content: Block[]): Block =>
  beside({ side, width: SIDE, gap: GAP, content });

const failure = async (run: () => unknown): Promise<RenderError> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error("expected an error");
};

/** The content laid out alone on a page whose right margin takes the side's column and the gap. */
const alone = (content: Block[]): Promise<LaidOut> =>
  lay(
    content,
    {},
    { margins: { ...SMALL.margins, right: SMALL.margins.right + SIDE + GAP } },
  );

describe("beside, one piece (the content is no taller than the side)", () => {
  it("puts the content at the left and the side at the right, tops equal", async () => {
    const laid = await lay([withBeside(cell(5, "S"), [cell(3, "C")])]);
    expect(laid.pages).toHaveLength(1);
    const page = laid.pages[0]!;
    expect(textOf(page, "C1").x).toBe(20);
    expect(textOf(page, "S1").x).toBe(SIDE_X);
    expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
  });

  it("starts what follows below the side, which is the taller of the two", async () => {
    const laid = await lay([
      withBeside(cell(5, "S"), [cell(3, "C")]),
      heading(1, ["After"]),
    ]);
    const page = laid.pages[0]!;
    // The heading is larger than the text, so its baseline is compared with the heading alone five lines down.
    const reference = (
      await lay([spacer(5 * LINE, { keep: true }), heading(1, ["After"])])
    ).pages[0]!;
    expect(textOf(page, "After").baseline).toBe(
      textOf(reference, "After").baseline,
    );
    expect(textOf(page, "After").x).toBe(20);
  });

  it("measures what follows from the same top whatever stands before the block", async () => {
    const laid = await lay([
      cell(2, "B"),
      withBeside(cell(4, "S"), [cell(1, "C")]),
      p("After"),
    ]);
    const page = laid.pages[0]!;
    expect(textOf(page, "C1").baseline - textOf(page, "B2").baseline).toBe(
      LINE,
    );
    expect(textOf(page, "After").baseline - textOf(page, "S4").baseline).toBe(
      LINE,
    );
  });

  it("lays the content out at the width left of the side and the gap, as it would stand alone there", async () => {
    const long = p(
      "administration documentation membership renewal reference opening hours account due date amount ".repeat(
        6,
      ),
    );
    const together = await lay([withBeside(cell(2, "S"), [long])]);
    const single = await alone([long]);
    const mine = textsOf(together.pages[0]!).filter((t) => t.x < SIDE_X);
    const theirs = textsOf(single.pages[0]!);
    expect(mine.map((t) => [t.text, t.x, t.baseline])).toEqual(
      theirs.map((t) => [t.text, t.x, t.baseline]),
    );
  });

  it("puts no gap between the content and the side when none is given", async () => {
    const long = p(
      "administration documentation membership renewal reference opening hours account due date amount ".repeat(
        6,
      ),
    );
    const together = await lay([
      beside({ side: cell(2, "S"), width: SIDE, content: [long] }),
    ]);
    const single = await lay(
      [long],
      {},
      { margins: { ...SMALL.margins, right: SMALL.margins.right + SIDE } },
    );
    const mine = textsOf(together.pages[0]!).filter((t) => t.x < SIDE_X);
    expect(mine.map((t) => [t.text, t.x, t.baseline])).toEqual(
      textsOf(single.pages[0]!).map((t) => [t.text, t.x, t.baseline]),
    );
  });
});

describe("beside, content taller than the side", () => {
  it("stands the side at the top of the first page and starts what follows below the content", async () => {
    const laid = await lay([
      withBeside(cell(4, "S"), [cell(7, "C")]),
      p("After"),
    ]);
    expect(laid.pages).toHaveLength(1);
    const page = laid.pages[0]!;
    expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
    expect(textOf(page, "After").baseline - textOf(page, "C7").baseline).toBe(
      LINE,
    );
  });

  it("lets the content run over the page with the side on the first page only, its column empty after", async () => {
    const laid = await lay([
      withBeside(cell(4, "S"), [cell(25, "C")]),
      p("After"),
    ]);
    expect(laid.pages).toHaveLength(3);
    const [first, second, third] = laid.pages as [Page, Page, Page];
    expect(words(first)).toEqual(
      expect.arrayContaining([...names(11, "C"), ...names(4, "S")]),
    );
    expect(textOf(first, "S1").baseline).toBe(textOf(first, "C1").baseline);
    expect(words(second)).toEqual(names(11, "C", 12));
    expect(words(third)).toEqual([...names(3, "C", 23), "After"]);
    for (const page of [second, third])
      for (const t of textsOf(page)) expect(t.x).toBe(20);
    expect(
      textOf(third, "After").baseline - textOf(third, "C25").baseline,
    ).toBe(LINE);
  });

  it("gives the content on every page what it would get alone at the narrow width", async () => {
    const content = [
      heading(1, ["Title"]),
      p(
        "administration documentation membership renewal reference opening hours account due date amount ".repeat(
          30,
        ),
      ),
    ];
    const together = await lay([withBeside(cell(3, "S"), content)]);
    const single = await alone(content);
    expect(together.pages.length).toBe(single.pages.length);
    expect(together.pages.length).toBeGreaterThan(1);
    together.pages.forEach((page, index) => {
      const mine = textsOf(page).filter((t) => !/^S\d$/.test(t.text));
      expect(mine.map((t) => [t.text, t.x, t.baseline])).toEqual(
        textsOf(single.pages[index]!).map((t) => [t.text, t.x, t.baseline]),
      );
    });
  });

  it("stands the side at the top of the first content page, below what stands before it", async () => {
    const laid = await lay([
      cell(3, "B"),
      withBeside(cell(4, "S"), [cell(20, "C")]),
    ]);
    const page = laid.pages[0]!;
    expect(textOf(page, "C1").baseline - textOf(page, "B3").baseline).toBe(
      LINE,
    );
    expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
  });

  it("cuts a splitRows row that is kept with the side below it", async () => {
    const rows = [[p(names(30, "T").join("\n"))]];
    const laid = await lay([
      cell(8, "B"),
      withBeside(cell(2, "S"), [
        table({ columns: [{ fr: 1 }], rows, splitRows: true }),
      ]),
    ]);
    const first = laid.pages[0]!;
    // 3 lines of the body are left after the 8 of the first block: the side (2 lines) fits, the row starts beside it.
    expect(words(first)).toEqual(
      expect.arrayContaining(["T1", "T2", "T3", "S1", "S2"]),
    );
    expect(words(first)).not.toContain("T4");
    // The table's default inset of 2 pt puts its text below the block top; the side stands at the top.
    expect(textOf(first, "T1").baseline - textOf(first, "S1").baseline).toBe(2);
    expect(words(laid.pages[1]!)[0]).toBe("T4");
    // the content's left edge plus the table's default inset of 2 pt
    for (const t of textsOf(laid.pages[1]!)) expect(t.x).toBe(22);
  });
});

describe("beside, the side does not fit in what is left of the page", () => {
  it("starts the whole block on the next page when the content is short", async () => {
    const laid = await lay([
      cell(8, "B"),
      withBeside(cell(5, "S"), [cell(2, "C")]),
      p("After"),
    ]);
    expect(laid.pages).toHaveLength(2);
    expect(words(laid.pages[0]!)).toEqual(names(8, "B"));
    const second = laid.pages[1]!;
    expect(textOf(second, "S1").baseline).toBe(textOf(second, "C1").baseline);
    expect(textOf(second, "S1").baseline).toBeLessThan(40);
    expect(textOf(second, "After").baseline).toBeGreaterThan(
      textOf(second, "S5").baseline,
    );
  });

  it("starts the whole block on the next page when the content is long", async () => {
    const laid = await lay([
      cell(8, "B"),
      withBeside(cell(5, "S"), [cell(20, "C")]),
    ]);
    expect(words(laid.pages[0]!)).toEqual(names(8, "B"));
    const second = laid.pages[1]!;
    expect(textOf(second, "S1").baseline).toBe(textOf(second, "C1").baseline);
    expect(textOf(second, "C1").baseline).toBeLessThan(40);
    expect(words(second)).toEqual(
      expect.arrayContaining(["C1", "C11", "S1", "S5"]),
    );
    expect(words(laid.pages[2]!)).toEqual(names(9, "C", 12));
  });

  it("leaves nothing of the block behind on the page it could not start on", async () => {
    const laid = await lay([
      cell(10, "B"),
      withBeside(cell(4, "S"), [cell(20, "C")]),
    ]);
    const first = laid.pages[0]!;
    expect(words(first).some((w) => /^[CS]\d/.test(w))).toBe(false);
  });
});

describe("beside, a table with a header as the content", () => {
  const columns: Column[] = [{ width: 40 }, { fr: 1, align: "right" }];
  const rowsOf = (n: number): Block[][] =>
    Array.from({ length: n }, (_, i) => [p(`L${i + 1}`), p(`V${i + 1}`)]);

  it("repeats the header on every page, at the narrow width", async () => {
    const content = [
      table({
        columns,
        header: [[p("Name"), p("Value")]],
        rows: rowsOf(30),
        splitRows: true,
      }),
    ];
    const laid = await lay([withBeside(cell(3, "S"), content)]);
    expect(laid.pages.length).toBeGreaterThan(2);
    for (const page of laid.pages) {
      expect(words(page)).toContain("Name");
      // the content's left edge plus the table's default inset of 2 pt
      expect(textOf(page, "Name").x).toBe(22);
      // the right-aligned column ends at the content's right edge, 90 pt left of the body's: 190
      for (const t of textsOf(page).filter((i) =>
        /^V\d+$|^Value$/.test(i.text),
      ))
        expect(t.x).toBeLessThan(190);
      for (const t of textsOf(page).filter((i) => /^S\d$/.test(i.text)))
        expect(t.x).toBe(SIDE_X);
    }
    expect(words(laid.pages[0]!)).toContain("S1");
    for (const page of laid.pages.slice(1))
      expect(words(page).some((w) => /^S\d$/.test(w))).toBe(false);
  });

  it("puts a table whose y inset is set under the block top, not the side", async () => {
    const flat = await lay([
      withBeside(cell(2, "S"), [
        table({
          columns,
          rows: rowsOf(20),
          inset: { x: 0, y: 0 },
          splitRows: true,
        }),
      ]),
    ]);
    const inset = await lay([
      withBeside(cell(2, "S"), [
        table({
          columns,
          rows: rowsOf(20),
          inset: { x: 0, y: 6 },
          splitRows: true,
        }),
      ]),
    ]);
    expect(textOf(inset.pages[0]!, "S1").baseline).toBe(
      textOf(flat.pages[0]!, "S1").baseline,
    );
    expect(
      textOf(inset.pages[0]!, "L1").baseline -
        textOf(flat.pages[0]!, "L1").baseline,
    ).toBe(6);
    expect(textOf(inset.pages[0]!, "L1").baseline).toBeGreaterThan(
      textOf(inset.pages[0]!, "S1").baseline,
    );
  });
});

describe("beside, a content that ends on the first page while the side is taller", () => {
  it("takes the height of the side and starts what follows below it", async () => {
    const laid = await lay([
      withBeside(cell(9, "S"), [
        table({
          columns: [{ fr: 1 }],
          header: [[p("H")]],
          rows: [[p("a")], [p("b")]],
          splitRows: true,
        }),
      ]),
      p("After"),
    ]);
    expect(laid.pages).toHaveLength(1);
    const page = laid.pages[0]!;
    expect(textOf(page, "After").baseline - textOf(page, "S9").baseline).toBe(
      LINE,
    );
  });
});

describe("beside, the side is a framed box with an image", () => {
  const png = encodePng({
    width: 20,
    height: 10,
    colorType: 2,
    pixel: (x, y) => [x * 12, y * 25, 160],
  });
  const assets: Assets = { logo: { type: "png", data: png } };
  const framed = (): Block =>
    box(
      [
        image({
          asset: "logo",
          maxWidth: 30,
          maxHeight: 15,
          align: "center",
          alt: "Logo",
        }),
        paragraph([{ text: "Code", weight: 700 }], { align: "center" }),
        spacer(4),
        paragraph(["A line"], { align: "center" }),
      ],
      { stroke: { width: 0.6, color: "#333333" }, radius: 4, inset: 6 },
    );

  it("draws the frame over the full width of the side column, as the box is", async () => {
    const laid = await lay([withBeside(framed(), [cell(12, "C")])], assets);
    const page = laid.pages[0]!;
    const frame = page.items.find(
      (i): i is RectItem => i.kind === "rect" && i.stroke !== undefined,
    )!;
    expect(frame.x).toBe(SIDE_X);
    expect(frame.width).toBe(SIDE);
    expect(frame.radius).toBe(4);
    expect(frame.stroke).toEqual({ width: 0.6, color: "#333333" });
    expect(frame.y).toBe(20);
  });

  it("centres an image narrower than the box, then the bold line, the space and the line of text", async () => {
    const laid = await lay([withBeside(framed(), [cell(12, "C")])], assets);
    const page = laid.pages[0]!;
    const picture = page.items.find((i): i is PngItem => i.kind === "png")!;
    expect(picture.width).toBeLessThan(SIDE - 2 * 6);
    expect(picture.x + picture.width / 2).toBeCloseTo(SIDE_X + SIDE / 2, 6);
    expect(picture.y).toBe(20 + 6);
    const bold = textOf(page, "Code");
    const small = textOf(page, "A line");
    expect(bold.baseline).toBeGreaterThan(picture.y + picture.height);
    expect(small.baseline - bold.baseline).toBe(LINE + 4);
  });
});

describe("beside, runs of different size and colour in one paragraph of a value cell", () => {
  const note = { text: "a grey note", size: 9, color: "#666666" };
  const value = (n: number): Block =>
    paragraph([names(n, "V").join("\n"), "\n", note]);

  it("is text only in a splitRows table and validates", () => {
    const rows = [[p("Label"), value(2)]];
    expect(() =>
      validateDocument(
        documentOf([
          withBeside(cell(2, "S"), [
            table({
              columns: [{ width: 40 }, { fr: 1 }],
              rows,
              splitRows: true,
            }),
          ]),
        ]),
      ),
    ).not.toThrow();
  });

  it("can be cut between the value and the note", async () => {
    const rows = [[p("Label"), value(6)]];
    const laid = await lay([
      cell(8, "B"),
      withBeside(cell(2, "S"), [
        table({ columns: [{ width: 40 }, { fr: 1 }], rows, splitRows: true }),
      ]),
    ]);
    expect(laid.pages).toHaveLength(2);
    const noteItems = laid.pages.flatMap((page, index) =>
      textsOf(page)
        .filter((t) => t.text === "a grey note")
        .map((t) => ({ index, t })),
    );
    expect(noteItems).toHaveLength(1);
    expect(noteItems[0]!.index).toBe(1);
    expect(noteItems[0]!.t.size).toBe(9);
    expect(noteItems[0]!.t.color).toBe("#666666");
    expect(words(laid.pages[0]!)).toContain("V1");
  });

  // What the library does today: a line holds the line height of the largest font on that line, so a line with
  // only the smaller run is `k` times 9 for `{ em: k }`, and every line is the number for a number.
  it("sets the distance of a line holding only the smaller run from that line own size for { em }", async () => {
    const two = paragraph(["value", "\n", note, "\n", note], {
      lineHeight: { em: 1.5 },
    });
    const page = (await lay([two])).pages[0]!;
    const small = textsOf(page).filter((t) => t.text === "a grey note");
    expect(small[1]!.baseline - small[0]!.baseline).toBeCloseTo(1.5 * 9, 6);
  });

  it("gives every line the same distance for a number, the way to hold a paragraph to one distance", async () => {
    const two = paragraph(["value", "\n", note, "\n", note], {
      lineHeight: 6.5,
    });
    const page = (await lay([two])).pages[0]!;
    const small = textsOf(page).filter((t) => t.text === "a grey note");
    expect(small[1]!.baseline - small[0]!.baseline).toBeCloseTo(6.5, 6);
  });
});

describe("beside, refusals", () => {
  const side = (): Block => cell(2, "S");
  const one = (): Block =>
    beside({ side: side(), width: SIDE, content: [cell(1, "C")] });
  const pathOf = (content: Block[], page: Partial<PageSetup> = {}): string => {
    try {
      validateDocument(documentOf(content, page));
    } catch (error) {
      expect(error).toBeInstanceOf(RenderError);
      expect((error as RenderError).code).toBe("DOCUMENT_INVALID");
      return (error as RenderError).details.path as string;
    }
    throw new Error("expected DOCUMENT_INVALID");
  };

  it("accepts it in the content, in a group and in a section", () => {
    expect(() =>
      validateDocument(documentOf([one(), group([one()]), section([one()])])),
    ).not.toThrow();
  });

  it("refuses it in a table cell, a grid cell, a box, a placed block and a band, naming the path", () => {
    expect(pathOf([table({ columns: [{ fr: 1 }], rows: [[one()]] })])).toBe(
      "content[0].rows[0][0]",
    );
    expect(pathOf([grid({ columns: [{ fr: 1 }], cells: [[one()]] })])).toBe(
      "content[0].cells[0][0]",
    );
    expect(pathOf([box([one()])])).toBe("content[0].content[0]");
    expect(
      pathOf([
        placed({ x: 0, y: 0, width: 100, height: 50, content: [one()] }),
      ]),
    ).toBe("content[0].content[0]");
    expect(pathOf([p("a")], { header: { content: [one()] } })).toBe(
      "page.header.content[0]",
    );
  });

  it("refuses a width that is not a positive number and a gap that is not a number of 0 or more", () => {
    for (const width of [0, -1, Number.NaN, "80", null]) {
      expect(
        pathOf([
          {
            type: "beside",
            side: side(),
            width,
            content: [cell(1)],
          } as unknown as Block,
        ]),
      ).toBe("content[0].width");
    }
    for (const gap of [-1, Number.NaN, "4"]) {
      expect(
        pathOf([
          {
            type: "beside",
            side: side(),
            width: SIDE,
            gap,
            content: [cell(1)],
          } as unknown as Block,
        ]),
      ).toBe("content[0].gap");
    }
  });

  it("refuses a side that is not a block, naming its path, and keeps the other rules for the blocks inside", () => {
    expect(
      pathOf([
        { type: "beside", width: SIDE, content: [cell(1)] } as unknown as Block,
      ]),
    ).toBe("content[0].side");
    expect(
      pathOf([
        beside({
          side: table({ columns: [{ fr: 1 }], rows: [[p("a")]] }),
          width: SIDE,
          content: [cell(1)],
        }),
      ]),
    ).toBe("content[0].side");
    expect(
      pathOf([
        beside({ side: side(), width: SIDE, content: [{ type: "pageBreak" }] }),
      ]),
    ).toMatch(/^content\[0\]\.content\[0\]/);
  });

  it("refuses a side taller than the page body with LAYOUT_IMPOSSIBLE, naming its path", async () => {
    const error = await failure(() =>
      lay([withBeside(cell(12, "S"), [cell(2, "C")])]),
    );
    expect(error.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(String(error.details.path)).toMatch(/^content\[0\]\.side/);
  });

  it("refuses a width and gap that leave no room for the content with LAYOUT_IMPOSSIBLE", async () => {
    const error = await failure(() =>
      lay([
        beside({ side: side(), width: 250, gap: 10, content: [cell(1, "C")] }),
      ]),
    );
    expect(error.code).toBe("LAYOUT_IMPOSSIBLE");
  });
});

describe("beside, reading order", () => {
  it("reads the content first, then the side", async () => {
    const document = documentOf([
      withBeside(cell(2, "S"), [
        heading(1, ["Title"]),
        p("first"),
        p("second\nthird"),
      ]),
    ]);
    const { pdf } = await render(document, { fonts });
    const structure = await structureText(pdf);
    if (!structure) return;
    const texts = structure.blocks.map((b) => b.text.trim());
    const side = texts.findIndex((t) => t.startsWith("S1"));
    expect(texts.findIndex((t) => t.startsWith("Title"))).toBeLessThan(side);
    expect(texts.findIndex((t) => t.startsWith("second"))).toBeLessThan(side);
  });
});

describe("beside, spacers in the content", () => {
  const filler = (n: number): Block[] => names(n, "B").map((name) => p(name));

  it("moves the side with the first content when an ordinary spacer leads the content", async () => {
    // 8 lines before on a page of 11: the spacer fits, the side and the content's start do not.
    const laid = await lay([
      ...filler(8),
      withBeside(cell(1, "S"), [spacer(30), cell(3, "C")]),
    ]);
    expect(words(laid.pages[0]!)).toEqual(names(8, "B"));
    const page = laid.pages[1]!;
    expect(words(page).sort()).toEqual(["C1", "C2", "C3", "S1"]);
    expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
  });

  it("moves the side with a kept group that follows a leading spacer", async () => {
    const laid = await lay([
      ...filler(8),
      withBeside(cell(1, "S"), [
        spacer(30),
        group([cell(2, "C"), cell(2, "D")], { keepTogether: true }),
      ]),
    ]);
    expect(words(laid.pages[0]!)).toEqual(names(8, "B"));
    const page = laid.pages[1]!;
    expect(words(page).sort()).toEqual(["C1", "C2", "D1", "D2", "S1"]);
    expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
  });

  it("moves the side with the first content when a kept spacer leads the content", async () => {
    // The kept spacer (30 pt) fits after 8 lines; the side (28 pt) does not fit below it.
    const laid = await lay([
      ...filler(8),
      withBeside(cell(2, "S"), [spacer(30, { keep: true }), cell(3, "C")]),
    ]);
    expect(words(laid.pages[0]!)).toEqual(names(8, "B"));
    const page = laid.pages[1]!;
    expect(words(page).sort()).toEqual(["C1", "C2", "C3", "S1", "S2"]);
    expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
  });

  it("keeps a leading spacer before the block where it fits, as it stands alone, the side level with the content", async () => {
    for (const content of [
      [spacer(20), cell(3, "C")],
      [spacer(20), cell(1, "C")],
    ]) {
      const laid = await lay([...filler(2), withBeside(cell(2, "S"), content)]);
      const theirs = await alone([...filler(2), ...content]);
      const page = laid.pages[0]!;
      expect(textOf(page, "C1").baseline).toBe(
        textOf(theirs.pages[0]!, "C1").baseline,
      );
      expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
    }
  });

  it("counts a spacer between contents in the one-piece measure: content taller with it flows", async () => {
    // A 3-line side; the content alone renders (the spacer falls at the page break).
    const content = [cell(1, "C"), spacer(300), cell(1, "D")];
    const laid = await lay([withBeside(cell(3, "S"), content), p("After")]);
    const theirs = await alone([...content, p("After")]);
    expect(laid.pages.map(words)).toEqual([
      ["C1", "S1", "S2", "S3"],
      ["D1", "After"],
    ]);
    expect(theirs.pages.map(words)).toEqual([["C1"], ["D1", "After"]]);
  });

  it("does not make one piece of a content that ends below the side because of an inner spacer", async () => {
    // 6 lines before: 76 pt left of the 160 pt body. The side (42 pt) and the first line fit; the content as laid
    // out (14 + 60 + 14 = 88 pt) does not, so it runs on, as alone, instead of moving whole to the next page.
    const content = [cell(1, "C"), spacer(60), cell(1, "D")];
    const laid = await lay([...filler(6), withBeside(cell(3, "S"), content)]);
    const theirs = await alone([...filler(6), ...content]);
    expect(laid.pages.map(words)).toEqual([
      [...names(6, "B"), "C1", "S1", "S2", "S3"],
      ["D1"],
    ]);
    expect(theirs.pages.map(words)).toEqual([[...names(6, "B"), "C1"], ["D1"]]);
  });

  it("starts what follows below the side when a spacer the flow drops leaves the content shorter than the side", async () => {
    // The spacer is kept with the line before it and taller than the body: the flow drops it where it stands,
    // so the content is two lines, the side three.
    const laid = await lay([
      withBeside(cell(3, "S"), [
        group([p("C1")], { keepWithNext: true }),
        spacer(900),
        p("D1"),
      ]),
      p("After"),
    ]);
    expect(laid.pages).toHaveLength(1);
    const page = laid.pages[0]!;
    expect(textOf(page, "D1").baseline - textOf(page, "C1").baseline).toBe(
      LINE,
    );
    expect(textOf(page, "After").baseline - textOf(page, "S3").baseline).toBe(
      LINE,
    );
  });

  it("starts what follows below the side when the content ends with a spacer the flow drops where it stands", async () => {
    const laid = await lay([
      withBeside(cell(3, "S"), [
        group([p("C1")], { keepWithNext: true }),
        spacer(900),
      ]),
      p("After"),
    ]);
    expect(laid.pages).toHaveLength(1);
    const page = laid.pages[0]!;
    expect(textOf(page, "After").baseline - textOf(page, "S3").baseline).toBe(
      LINE,
    );
  });
});

describe("beside, spacers around the side's first block", () => {
  const filler = (n: number): Block[] => names(n, "B").map((name) => p(name));

  it("drops a leading spacer that falls at the top of a page, the block starting there", async () => {
    // 11 lines fill the first page: the spacer would start the second one and is dropped.
    const laid = await lay([
      ...filler(11),
      withBeside(cell(2, "S"), [spacer(30), cell(3, "C")]),
    ]);
    expect(words(laid.pages[0]!)).toEqual(names(11, "B"));
    const page = laid.pages[1]!;
    expect(textOf(page, "C1").baseline).toBe(
      textOf(laid.pages[0]!, "B1").baseline,
    );
    expect(textOf(page, "S1").baseline).toBe(textOf(page, "C1").baseline);
  });

  it("leaves the side with its first block when a spacer after that block falls at the page break", async () => {
    // 7 lines before: the side (28 pt) and C1 fit, the spacer fits, D (two lines at least) does not.
    const content = [p("C1"), spacer(30), cell(3, "D")];
    const laid = await lay([...filler(7), withBeside(cell(2, "S"), content)]);
    const theirs = await alone([...filler(7), ...content]);
    expect(laid.pages.map(words)).toEqual([
      [...names(7, "B"), "C1", "S1", "S2"],
      names(3, "D"),
    ]);
    expect(theirs.pages.map(words)).toEqual([
      [...names(7, "B"), "C1"],
      names(3, "D"),
    ]);
    expect(textOf(laid.pages[0]!, "S1").baseline).toBe(
      textOf(laid.pages[0]!, "C1").baseline,
    );
    expect(textOf(laid.pages[1]!, "D1").baseline).toBe(
      textOf(theirs.pages[1]!, "D1").baseline,
    );
  });

  it("moves the whole block down by a spacer at the start of the content, the side too", async () => {
    for (const content of [cell(1, "C"), cell(5, "C")]) {
      const without = await lay([
        ...filler(2),
        withBeside(cell(2, "S"), [content]),
      ]);
      const withSpacer = await lay([
        ...filler(2),
        withBeside(cell(2, "S"), [spacer(20), content]),
      ]);
      const [a, b] = [without.pages[0]!, withSpacer.pages[0]!];
      expect(textOf(b, "C1").baseline - textOf(a, "C1").baseline).toBe(20);
      expect(textOf(b, "S1").baseline - textOf(a, "S1").baseline).toBe(20);
    }
  });
});

describe("beside, the rules of the flow under the block", () => {
  it("cuts a row over several pages after its first piece as it does alone", async () => {
    const content = [
      table({
        columns: [{ fr: 1 }],
        rows: [[p(names(30, "T").join("\n"))], [p("Next")]],
        splitRows: true,
      }),
    ];
    const laid = await lay([cell(8, "B"), withBeside(cell(2, "S"), content)]);
    const theirs = await alone([cell(8, "B"), ...content]);
    expect(laid.pages.length).toBeGreaterThan(2);
    expect(laid.pages.length).toBe(theirs.pages.length);
    laid.pages.forEach((page, index) => {
      const mine = textsOf(page).filter((t) => !/^S\d$/.test(t.text));
      expect(mine.map((t) => [t.text, t.x, t.baseline])).toEqual(
        textsOf(theirs.pages[index]!).map((t) => [t.text, t.x, t.baseline]),
      );
    });
  });

  it("gives up a keep-with-next run too tall for a page as it does alone", async () => {
    // Kept only when it fits: the run of 14 lines fits on no page of 11, so the keeps are given up.
    const content = [
      group([cell(7, "A")], { keepTogether: "ifFits", keepWithNext: true }),
      group([cell(7, "D")], { keepTogether: "ifFits" }),
    ];
    const laid = await lay([withBeside(cell(2, "S"), content), p("After")]);
    const theirs = await alone([...content, p("After")]);
    expect(laid.pages.length).toBe(theirs.pages.length);
    laid.pages.forEach((page, index) => {
      const mine = textsOf(page).filter((t) => !/^S\d$/.test(t.text));
      expect(mine.map((t) => [t.text, t.baseline])).toEqual(
        textsOf(theirs.pages[index]!).map((t) => [t.text, t.baseline]),
      );
    });
  });

  it("gives up a keep-with-next run too tall for a page as it does alone, under leading 'between'", async () => {
    const style = { ...STYLE, leading: "between" };
    const layBetween = async (
      content: Block[],
      page: Partial<PageSetup> = {},
    ) => {
      const doc = validateDocument(documentOf(content, page, style));
      return paginate(
        doc,
        createLayoutContext(doc, book, { assets: await resolveAssets({}) }),
      );
    };
    const content = [
      group([cell(7, "A")], { keepTogether: "ifFits", keepWithNext: true }),
      group([cell(7, "D")], { keepTogether: "ifFits" }),
    ];
    const laid = await layBetween([
      withBeside(cell(2, "S"), content),
      p("After"),
    ]);
    const theirs = await layBetween([...content, p("After")], {
      margins: { ...SMALL.margins, right: SMALL.margins.right + SIDE + GAP },
    });
    expect(laid.pages.length).toBe(theirs.pages.length);
    laid.pages.forEach((page, index) => {
      const mine = textsOf(page).filter((t) => !/^S\d$/.test(t.text));
      expect(mine.map((t) => [t.text, t.baseline])).toEqual(
        textsOf(theirs.pages[index]!).map((t) => [t.text, t.baseline]),
      );
    });
  });

  it("refuses a keep-with-next run kept together and too tall for a page as it does alone", async () => {
    const content = [
      group([cell(7, "A")], { keepTogether: true, keepWithNext: true }),
      group([cell(7, "D")], { keepTogether: true }),
    ];
    const mine = await failure(() => lay([withBeside(cell(2, "S"), content)]));
    const theirs = await failure(() => alone(content));
    expect(mine.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(mine.message).toBe(theirs.message);
    expect(String(mine.details.path)).toBe(
      String(theirs.details.path).replace(/^content\[/, "content[0].content["),
    );
  });

  it("refuses content kept together that is taller than the page body, naming the group", async () => {
    const error = await failure(() =>
      lay([
        withBeside(cell(2, "S"), [
          group([cell(12, "K")], { keepTogether: true }),
        ]),
      ]),
    );
    expect(error.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(String(error.details.path)).toMatch(/^content\[0\]\.content\[0\]/);
  });
});
