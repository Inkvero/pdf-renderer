// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `beside`, one-piece form (the content is no taller than the side, so both stand in one fragment): the content's
// items come before the side's in the layout, as the documentation says.

import { describe, expect, it } from "vitest";
import { FontBook } from "../src/fonts.ts";
import { beside, heading, paragraph } from "../src/index.ts";
import { createLayoutContext } from "../src/layout/blocks.ts";
import type { Item } from "../src/layout/items.ts";
import { paginate } from "../src/layout/paginate.ts";
import type { DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import { basicFixture } from "./support/fixtures.ts";

const { fonts } = basicFixture();
const book = new FontBook(fonts);

// A side of six lines against a content of three: the content is the shorter, so the block is one piece.
const document: DocumentNode = {
  meta: { title: "Reihenfolge", author: "Example Author", lang: "de", creationDate: "2026-12-14" },
  page: { width: 300, height: 400, margins: { top: 20, right: 20, bottom: 20, left: 20 } },
  style: { font: "Inter", size: 10, lineHeight: 14, spaceAfter: 0 } as DocumentNode["style"],
  content: [
    beside({
      side: paragraph(["S1\nS2\nS3\nS4\nS5\nS6"]),
      width: 80,
      gap: 10,
      content: [heading(1, ["Title"]), paragraph(["C1\nC2"])],
    }),
    paragraph(["AFTER"]),
  ],
};

describe("beside, reading order in the one-piece form", () => {
  it("lays out the content's items before the side's", () => {
    const doc = validateDocument(document);
    const laid = paginate(doc, createLayoutContext(doc, book, {}));
    const words = laid.pages[0]!.items
      .filter((i): i is Extract<Item, { kind: "text" }> => i.kind === "text")
      .map((t) => t.text);
    expect(words).toEqual(["Title", "C1", "C2", "S1", "S2", "S3", "S4", "S5", "S6", "AFTER"]);
  });
});
