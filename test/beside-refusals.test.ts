// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `beside`: what is refused in its content, a group that keeps with what follows and ends in a cut table, and the
// reading order when the content runs over pages.

import { describe, expect, it } from "vitest";
import { RenderError } from "../src/errors.ts";
import {
  beside,
  group,
  paragraph,
  placed,
  render,
  table,
} from "../src/index.ts";
import type { Block, DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import { basicFixture } from "./support/fixtures.ts";
import { structureText } from "./support/struct.ts";

const { fonts } = basicFixture();
const STYLE = { font: "Inter", size: 10, lineHeight: 14, spaceAfter: 0 };
const documentOf = (content: Block[]): DocumentNode => ({
  meta: {
    title: "Daneben",
    author: "Example Author",
    lang: "de",
    creationDate: "2026-12-12",
  },
  page: {
    width: 300,
    height: 200,
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
  },
  style: STYLE as DocumentNode["style"],
  content,
});
const p = (text: string): Block => paragraph([text]);
const names = (n: number, prefix: string): string =>
  Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join("\n");

const refusal = (content: Block[]): { path: string; message: string } => {
  try {
    validateDocument(documentOf(content));
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const e = error as RenderError;
    expect(e.code).toBe("DOCUMENT_INVALID");
    return { path: e.details.path as string, message: e.message };
  }
  throw new Error("expected DOCUMENT_INVALID");
};

const inner = (): Block =>
  placed({ x: 0, y: 0, width: 50, height: 20, content: [p("x")] });
const cutTable = (): Block =>
  table({ columns: [{ fr: 1 }], rows: [[p("a")]], splitRows: true });

describe("beside, a placed block in the content", () => {
  it("is refused with its path, directly", () => {
    const r = refusal([
      beside({ side: p("s"), width: 80, content: [p("a"), inner()] }),
    ]);
    expect(r.path).toBe("content[0].content[1]");
    expect(r.message).toContain("placed block");
    expect(r.message).toContain("beside");
  });

  it("is refused with its path, inside a group", () => {
    const r = refusal([
      beside({
        side: p("s"),
        width: 80,
        content: [group([p("a"), inner()])],
      }),
    ]);
    expect(r.path).toBe("content[0].content[0].content[1]");
    expect(r.message).toContain("beside");
  });
});

describe("beside, a group kept with the next block", () => {
  it("is refused when it ends in a beside whose content ends in a splitRows table", () => {
    const r = refusal([
      group(
        [
          p("a"),
          beside({ side: p("s"), width: 80, content: [p("c"), cutTable()] }),
        ],
        { keepWithNext: true },
      ),
      p("after"),
    ]);
    expect(r.path).toBe("content[0]");
    expect(r.message).toContain(
      "a group with keepWithNext may not end with a table with splitRows",
    );
  });

  it("is accepted when the beside block ends in something else, or the group does not keep with the next", () => {
    expect(() =>
      validateDocument(
        documentOf([
          group(
            [
              beside({
                side: p("s"),
                width: 80,
                content: [cutTable(), p("c")],
              }),
            ],
            { keepWithNext: true },
          ),
          group([
            beside({ side: p("s"), width: 80, content: [p("c"), cutTable()] }),
          ]),
        ]),
      ),
    ).not.toThrow();
  });
});

describe("beside, reading order on a cut case", () => {
  it("reads the content over the pages, then the side, then what follows", async () => {
    const side = p(names(2, "S"));
    const row = [p(names(30, "T"))];
    const document = documentOf([
      p(names(8, "B")),
      beside({
        side,
        width: 80,
        gap: 10,
        content: [
          table({ columns: [{ fr: 1 }], rows: [row], splitRows: true }),
        ],
      }),
      p("AFTER1"),
    ]);
    const { pdf } = await render(document, { fonts });
    const structure = await structureText(pdf);
    // structureText returns null without pdfinfo: that is a failure here, not a pass.
    expect(structure, "pdfinfo must be installed").not.toBeNull();
    const texts = structure!.blocks.map((b) => b.text.trim());
    const at = (prefix: string): number =>
      texts.findIndex((t) => t.startsWith(prefix));
    const joined = texts.join("\n");
    // the content really runs over more than one page
    expect(joined).toContain("T30");
    const pages = await pageCount(pdf);
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(at("B1")).toBeGreaterThanOrEqual(0);
    expect(at("B1")).toBeLessThan(at("T1"));
    expect(texts.findIndex((t) => t.includes("T30"))).toBeLessThan(at("S1"));
    expect(at("S1")).toBeLessThan(at("AFTER1"));
  });
});

async function pageCount(pdf: Uint8Array): Promise<number> {
  const { PDFDocument } = await import("pdf-lib");
  return (await PDFDocument.load(pdf)).getPageCount();
}
