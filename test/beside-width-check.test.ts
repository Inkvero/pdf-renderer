// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `beside`: a glyph wider than its column is refused, in the content and in the side, as in a table cell.

import { describe, expect, it } from "vitest";
import { RenderError } from "../src/errors.ts";
import { beside, box, paragraph, render, table } from "../src/index.ts";
import type { Block, DocumentNode } from "../src/tree.ts";
import { basicFixture, loadFont } from "./support/fixtures.ts";

const basic = basicFixture().fonts;
const hebrew = (weight: 400 | 700, file: string) => ({
  family: "Noto Sans Hebrew",
  weight,
  style: "normal" as const,
  data: loadFont(file),
});
const fonts = [
  ...basic,
  hebrew(400, "NotoSansHebrew-Regular.ttf"),
  hebrew(700, "NotoSansHebrew-Bold.ttf"),
];
// Body x 40 to 360: 320 pt wide.
const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: "Breite", author: "Example Author", lang: "de", creationDate: "2026-12-14" },
  page: { width: 400, height: 400, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: "Inter", size: 10, lineHeight: 14, spaceAfter: 0 } as DocumentNode["style"],
  content,
});

const refusal = async (content: Block[]): Promise<RenderError> => {
  try {
    await render(documentOf(content), { fonts, fallbackFonts: ["Noto Sans Hebrew"] });
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error("expected LAYOUT_IMPOSSIBLE");
};

describe("beside, a glyph wider than its column", () => {
  it("refuses a content glyph wider than the content's column", async () => {
    // 320 - 270 - 10 leaves 40 pt; an 'M' at 60 pt is wider.
    const e = await refusal([
      beside({
        side: paragraph(["S0 side text here"]),
        width: 270,
        gap: 10,
        content: [paragraph([{ text: "M", size: 60 }, " C0"])],
      }),
    ]);
    expect(e.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(e.message).toContain("the content beside a block is wider than its column");
    expect(e.details.path).toBe("content[0].content[0]");
  });

  it("refuses a side glyph wider than the side's column", async () => {
    const e = await refusal([
      beside({ side: paragraph([{ text: "M", size: 40 }]), width: 20, content: [paragraph(["C0 C1 C2"])] }),
    ]);
    expect(e.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(e.message).toContain("the side of a beside block is wider than its column");
    expect(e.details.path).toBe("content[0].side");
  });

  it("refuses ordinary text in a content column left with only a sliver", async () => {
    // Side and gap take nearly the whole 320 pt body: 0.004 to 5 pt remain, far less than any glyph.
    for (const sliver of [0.004, 0.01, 0.5, 2, 5]) {
      const e = await refusal([
        beside({
          side: paragraph(["S0"]),
          width: 300 - sliver,
          gap: 20,
          content: [paragraph(["C0 C1 C2 and ordinary text"])],
        }),
      ]);
      expect(e.code, `sliver ${sliver}`).toBe("LAYOUT_IMPOSSIBLE");
    }
  });

  it("refuses ordinary text in the side's column when the side is a sliver", async () => {
    for (const sliver of [0.5, 2, 5]) {
      const e = await refusal([
        beside({ side: paragraph(["S0 side"]), width: sliver, gap: 10, content: [paragraph(["C0 C1 C2"])] }),
      ]);
      expect(e.code, `sliver ${sliver}`).toBe("LAYOUT_IMPOSSIBLE");
    }
  });

  it("renders the same glyphs where they fit", async () => {
    const { pdf } = await render(
      documentOf([
        beside({
          side: paragraph([{ text: "M", size: 40 }]),
          width: 60,
          gap: 10,
          content: [paragraph([{ text: "M", size: 60 }, " C0"])],
        }),
      ]),
      { fonts },
    );
    expect(pdf.length).toBeGreaterThan(0);
  });
});

describe("beside, a part wider than its column whatever its alignment", () => {
  const contentWide = (inline: Block): Block =>
    beside({ side: paragraph(["S0 side text here"]), width: 270, gap: 10, content: [inline] });
  const sideWide = (inline: Block): Block =>
    beside({ side: inline, width: 20, gap: 10, content: [paragraph(["C0 C1 C2"])] });
  const big = (align: "left" | "center" | "right") =>
    paragraph([{ text: "M", size: 60 }], { align });
  // One large Hebrew letter: the paragraph runs right to left and stands at the right edge of its column.
  const bigHebrew = (align?: "left" | "center" | "right") =>
    paragraph([{ text: "\u05d0", size: 120, font: "Noto Sans Hebrew" }], align ? { align } : {});

  const content = "the content beside a block is wider than its column";
  const side = "the side of a beside block is wider than its column";

  it("refuses a right-aligned content part that would spill past the left edge of the body", async () => {
    const e = await refusal([contentWide(big("right"))]);
    expect(e.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(e.message).toContain(content);
    expect(e.details.path).toBe("content[0].content[0]");
  });

  it("refuses a right-aligned side part that would spill over the gap and the content", async () => {
    const e = await refusal([
      beside({ side: paragraph([{ text: "M", size: 40 }], { align: "right" }), width: 20, content: [paragraph(["C0 C1 C2"])] }),
    ]);
    expect(e.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(e.message).toContain(side);
    expect(e.details.path).toBe("content[0].side");
  });

  it("refuses a centred part in the content and in the side", async () => {
    const inContent = await refusal([contentWide(big("center"))]);
    expect(inContent.message).toContain(content);
    const inSide = await refusal([sideWide(big("center"))]);
    expect(inSide.message).toContain(side);
  });

  it("refuses a right-to-left part in the content and in the side", async () => {
    const inContent = await refusal([contentWide(bigHebrew())]);
    expect(inContent.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(inContent.message).toContain(content);
    const inSide = await refusal([sideWide(bigHebrew())]);
    expect(inSide.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(inSide.message).toContain(side);
  });

  it("refuses a right-aligned cell of a table in the content, also with splitRows", async () => {
    for (const splitRows of [false, true]) {
      const e = await refusal([
        contentWide(
          table({
            columns: [{ fr: 1, align: "right" }],
            rows: [[big("right")]],
            inset: { x: 0, y: 0 },
            ...(splitRows ? { splitRows: true as const } : {}),
          }),
        ),
      ]);
      expect(e.code, `splitRows ${splitRows}`).toBe("LAYOUT_IMPOSSIBLE");
      expect(e.message, `splitRows ${splitRows}`).toContain(content);
    }
  });

  it("refuses a right-aligned paragraph in a box in the content", async () => {
    const e = await refusal([contentWide(box([big("right")], { inset: 0 }))]);
    expect(e.code).toBe("LAYOUT_IMPOSSIBLE");
    expect(e.message).toContain(content);
  });
});
