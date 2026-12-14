// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `beside`: a glyph wider than its column is refused, in the content and in the side, as in a table cell.

import { describe, expect, it } from "vitest";
import { RenderError } from "../src/errors.ts";
import { beside, paragraph, render } from "../src/index.ts";
import type { Block, DocumentNode } from "../src/tree.ts";
import { basicFixture } from "./support/fixtures.ts";

const { fonts } = basicFixture();
// Body x 40 to 360: 320 pt wide.
const documentOf = (content: Block[]): DocumentNode => ({
  meta: { title: "Breite", author: "Example Author", lang: "de", creationDate: "2026-12-14" },
  page: { width: 400, height: 400, margins: { top: 40, right: 40, bottom: 40, left: 40 } },
  style: { font: "Inter", size: 10, lineHeight: 14, spaceAfter: 0 } as DocumentNode["style"],
  content,
});

const refusal = async (content: Block[]): Promise<RenderError> => {
  try {
    await render(documentOf(content), { fonts });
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
