// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A character drawn from a fallback font does not move its line. A line's ascent, descent and cap height come
// from the face its text's style names, at the run's size, as if the character were in that face; a larger run
// in the text face still raises the line. Every test lays out the same document twice, once with the fallback
// character and once with a text-face character in its place (no line wraps, so only the vertical metrics can
// differ), and compares the baselines (y only) of every line, the boxes, the page count, and so everything that
// follows, to 1e-6 pt, with `style.leading` both `'around'` and `'between'`.
//
// The fallback faces are made here from DejaVu Sans Mono with other vertical metrics (see support/scaled-fonts.ts);
// the text face is Inter (ascent 0.96875, descent 0.2412, cap height 0.7275 em).

import { describe, expect, it } from "vitest";
import { FontBook } from "../src/fonts.ts";
import type { FontInput } from "../src/fonts.ts";
import {
  box,
  checkbox,
  choices,
  group,
  heading,
  paragraph,
  placed,
  spacer,
  table,
} from "../src/index.ts";
import { createLayoutContext } from "../src/layout/blocks.ts";
import type { Item, LaidOut } from "../src/layout/items.ts";
import { paginate } from "../src/layout/paginate.ts";
import type { Band, Block, DocumentNode } from "../src/tree.ts";
import { validateDocument } from "../src/validate.ts";
import { scaledFont } from "./support/scaled-fonts.ts";
import type { Scaling } from "./support/scaled-fonts.ts";
import { basicFixture, loadFont } from "./support/fixtures.ts";

type Leading = "around" | "between";
const LEADINGS: Leading[] = ["between", "around"];

const D = 13.775;
const TOP = 20;
const LEFT = 20;
const WIDTH = 360;
const FB = "Fallback";
const SYMBOL = "♔";
const CONTROL = "x";

/** The metrics of the fallback faces, in em. Inter: ascent 0.96875, descent 0.2412, cap height 0.7275. */
const FACES: Record<string, Scaling> = {
  // Taller in one measure only; the other two stay below Inter's.
  ascentOnly: { ascent: 1.4, descent: 0.2, cap: 0.7 },
  descentOnly: { ascent: 0.9, descent: 0.7, cap: 0.7 },
  capOnly: { ascent: 0.9, descent: 0.2, cap: 0.95 },
  // A symbols face of the proportions of Noto Sans Symbols 2: ascent 1.069, descent 0.630, cap height 0.945.
  all: { ascent: 1.069, descent: 0.63, cap: 0.945 },
  // Smaller in all three: it never raised a line, so these already pass.
  smaller: { ascent: 0.7, descent: 0.15, cap: 0.5 },
  // No OS/2 cap height: the cap height is the top of `H` (DejaVu Sans Mono's, 0.729 em, a little above Inter's).
  noCap: { ascent: 1.069, descent: 0.63, cap: "none" },
  // No OS/2 cap height and no `H`: the cap height is the ascent.
  noH: { ascent: 1.069, descent: 0.63, cap: "none", drop: ["H"] },
  // Everything much taller, for text faces that lack a cap metric.
  huge: { ascent: 1.6, descent: 0.9, cap: 1.3 },
};

const mono = loadFont("DejaVuSansMono.ttf");
const fallbackInput = (
  scaling: Scaling,
  source: Uint8Array = mono,
): FontInput => ({
  family: FB,
  weight: 400,
  style: "normal",
  data: scaledFont(source, scaling),
});

const books = new Map<string, FontBook>();
/** A font book of the text face (as it is, or with `textScaling`) and one fallback face. */
const bookOf = (
  key: string,
  fallback: FontInput,
  textScaling?: Scaling,
  extra: FontInput[] = [],
): FontBook => {
  const cached = books.get(key);
  if (cached) return cached;
  const text = basicFixture().fonts.map((f) =>
    textScaling ? { ...f, data: scaledFont(f.data, textScaling) } : f,
  );
  const book = new FontBook([...text, ...extra, fallback], {
    fallbackFonts: [FB],
  });
  books.set(key, book);
  return book;
};
const faceBook = (name: string): FontBook =>
  bookOf(name, fallbackInput(FACES[name]!));

interface Setup {
  leading: Leading;
  body?: number;
  /** The top and bottom margins; default 20. */
  margin?: number;
  header?: Band;
  footer?: Band;
  style?: Record<string, unknown>;
}

const lay = (book: FontBook, content: Block[], setup: Setup): LaidOut => {
  const doc = validateDocument({
    meta: {
      title: "Zeilen",
      author: "Example Author",
      lang: "de",
      creationDate: "2026-12-14",
    },
    page: {
      width: WIDTH + 2 * LEFT,
      height:
        (setup.margin ?? TOP) + (setup.body ?? 500) + (setup.margin ?? 20),
      margins: {
        top: setup.margin ?? TOP,
        right: LEFT,
        bottom: setup.margin ?? 20,
        left: LEFT,
      },
      ...(setup.header ? { header: setup.header } : {}),
      ...(setup.footer ? { footer: setup.footer } : {}),
    },
    style: {
      font: "Inter",
      size: 10,
      lineHeight: D,
      spaceAfter: 11,
      leading: setup.leading,
      ...setup.style,
    },
    content,
  } as DocumentNode);
  return paginate(doc, createLayoutContext(doc, book));
};

type TextItem = Extract<Item, { kind: "text" }>;
type RectItem = Extract<Item, { kind: "rect" }>;

interface Signature {
  /** Per page: the distinct baselines (within 1e-6) and the rectangles as [y, height]. */
  pages: { baselines: number[]; rects: [number, number][] }[];
}

const signatureOf = (laid: LaidOut): Signature => ({
  pages: laid.pages.map((page) => {
    const ys = page.items
      .filter((i): i is TextItem => i.kind === "text")
      .map((t) => t.baseline)
      .sort((a, b) => a - b);
    const baselines: number[] = [];
    for (const y of ys)
      if (baselines.length === 0 || y - baselines.at(-1)! > 1e-6)
        baselines.push(y);
    const rects = page.items
      .filter((i): i is RectItem => i.kind === "rect")
      .map((r): [number, number] => [r.y, r.height]);
    return { baselines, rects };
  }),
});

const same = (actual: Signature, expected: Signature, what: string): void => {
  expect(actual.pages.length, `${what}: page count`).toBe(
    expected.pages.length,
  );
  actual.pages.forEach((page, p) => {
    expect(page.baselines.length, `${what}: baselines on page ${p + 1}`).toBe(
      expected.pages[p]!.baselines.length,
    );
    page.baselines.forEach((y, k) =>
      expect(
        Math.abs(y - expected.pages[p]!.baselines[k]!),
        `${what}: page ${p + 1}, line ${k + 1}: ${y} against ${expected.pages[p]!.baselines[k]}`,
      ).toBeLessThan(1e-6),
    );
    expect(page.rects.length, `${what}: rectangles on page ${p + 1}`).toBe(
      expected.pages[p]!.rects.length,
    );
    page.rects.forEach(([y, h], k) => {
      expect(
        Math.abs(y - expected.pages[p]!.rects[k]![0]),
        `${what}: rectangle ${k + 1} top`,
      ).toBeLessThan(1e-6);
      expect(
        Math.abs(h - expected.pages[p]!.rects[k]![1]),
        `${what}: rectangle ${k + 1} height`,
      ).toBeLessThan(1e-6);
    });
  });
};

/** The three short lines of a paragraph, the middle one holding `ch`. */
const three = (ch: string): string => `eins\nzwei ${ch} zwei\ndrei`;
const many = (n: number, ch: string, at: number[]): string =>
  Array.from({ length: n }, (_, i) =>
    at.includes(i) ? `Zeile ${ch} ${i + 1}` : `Zeile ${i + 1}`,
  ).join("\n");
const END = (): Block => paragraph(["Ende\nEnde zwei"]);

interface Scenario {
  /** The blocks with `ch` where the fallback character goes. */
  content: (ch: string) => Block[];
  setup?: Partial<Setup>;
}

const SCENARIOS: Record<string, Scenario> = {
  paragraph: { content: (ch) => [paragraph([three(ch)]), END()] },
  heading: {
    content: (ch) => [
      heading(2, [`Titel ${ch} Titel`]),
      paragraph([three("")]),
      END(),
    ],
  },
  "table cell": {
    content: (ch) => [
      table({
        columns: [{ fr: 1 }, { fr: 1 }],
        rows: [
          [paragraph([three(ch)]), paragraph(["links"])],
          [paragraph(["unten"]), paragraph([three("")])],
        ],
        inset: 3,
        rules: true,
      }),
      END(),
    ],
  },
  // A row cut by splitRows: the body is short, so the row ends on one page and goes on at the top of the next.
  "table row cut by splitRows": {
    content: (ch) => [
      table({
        columns: [{ fr: 1 }],
        rows: [[paragraph([many(14, ch, [1, 8])])], [paragraph(["danach"])]],
        inset: { x: 3, y: 4 },
        splitRows: true,
        rules: true,
      }),
      END(),
    ],
    setup: { body: 110 },
  },
  box: {
    content: (ch) => [
      box([paragraph([three(ch)])], {
        inset: 6,
        stroke: { width: 1, color: "#336699" },
      }),
      END(),
    ],
  },
  "placed block": {
    content: (ch) => [
      placed({
        x: 10,
        y: 30,
        width: 200,
        height: 90,
        content: [paragraph([three(ch)])],
      }),
      END(),
    ],
  },
  "check-box and choice labels": {
    content: (ch) => [
      checkbox({ checked: true, label: [three(ch)] }),
      choices({
        items: [
          { label: [`Eins ${ch} Eins`] },
          { label: ["Zwei"] },
          { label: [`Drei\nDrei ${ch}`] },
        ],
      }),
      END(),
    ],
  },
  "header and footer": {
    content: () => [paragraph([three("")]), END()],
    setup: { margin: 70 },
  },
};

/** Header and footer bands hold the character: laid out through the same text code as the body. */
const bandsFor = (ch: string): Pick<Setup, "header" | "footer"> => ({
  header: { content: [paragraph([`Kopf ${ch} Kopf\nKopf zwei`])], offset: 4 },
  footer: { content: [paragraph([`Fuß ${ch} Fuß\nFuß zwei`])], offset: 4 },
});

const compare = (
  book: FontBook,
  kind: string,
  leading: Leading,
  ch: string,
  control: string,
  what = kind,
): void => {
  const scenario = SCENARIOS[kind]!;
  const setupFor = (c: string): Setup => ({
    leading,
    ...scenario.setup,
    ...(kind === "header and footer" ? bandsFor(c) : {}),
  });
  const without = signatureOf(
    lay(book, scenario.content(control), setupFor(control)),
  );
  const withIt = signatureOf(lay(book, scenario.content(ch), setupFor(ch)));
  same(withIt, without, `${what}, '${leading}'`);
};

describe("a fallback glyph leaves its line in place: every kind of block", () => {
  for (const leading of LEADINGS) {
    for (const kind of Object.keys(SCENARIOS)) {
      it(`${kind}, '${leading}': a face taller in ascent, descent and cap height`, () => {
        compare(faceBook("all"), kind, leading, SYMBOL, CONTROL);
      });
    }
  }
});

describe("a fallback glyph leaves its line in place: the shape of the fallback face", () => {
  for (const leading of LEADINGS) {
    for (const name of Object.keys(FACES)) {
      for (const kind of ["paragraph", "table cell", "box"]) {
        it(`${name}, ${kind}, '${leading}'`, () => {
          compare(
            faceBook(name),
            kind,
            leading,
            SYMBOL,
            CONTROL,
            `${name} ${kind}`,
          );
        });
      }
    }
  }
});

describe("a fallback glyph leaves its line in place: a line of nothing else, and an empty glyph", () => {
  for (const leading of LEADINGS) {
    for (const kind of [
      "paragraph",
      "table cell",
      "box",
      "check-box and choice labels",
    ]) {
      it(`a line of only fallback glyphs, ${kind}, '${leading}'`, () => {
        // The middle line holds only the symbol: "zwei" and the spaces around it are not there.
        const only = (ch: string): Block[] => [
          paragraph([`eins\n${ch.repeat(3)}\ndrei`]),
          ...SCENARIOS[kind]!.content(ch).slice(0, -1),
          END(),
        ];
        const run = (ch: string): Signature =>
          signatureOf(
            lay(faceBook("all"), only(ch), {
              leading,
              ...SCENARIOS[kind]!.setup,
            }),
          );
        same(run(SYMBOL), run(CONTROL), `only glyphs ${kind}, '${leading}'`);
      });
    }

    for (const name of ["all", "capOnly", "ascentOnly"]) {
      it(`a glyph of advance 0 (U+007F), ${name}, '${leading}'`, () => {
        const book = bookOf(
          `zero-${name}`,
          fallbackInput({ ...FACES[name]!, zeroDel: true }),
        );
        const del = "\u007f";
        for (const kind of ["paragraph", "table cell", "box"]) {
          const scenario = SCENARIOS[kind]!;
          const run = (ch: string): Signature =>
            signatureOf(
              lay(book, scenario.content(ch), { leading, ...scenario.setup }),
            );
          same(run(del), run(CONTROL), `U+007F ${kind}, '${leading}'`);
        }
        // The line really holds a fallback piece of width 0: its piece is drawn from the fallback face.
        const laid = lay(book, [paragraph([`zwei ${del} zwei`])], { leading });
        const pieces = laid.pages[0]!.items.filter(
          (i): i is TextItem => i.kind === "text",
        );
        expect(
          pieces.some((t) => t.text.includes(del)),
          "the line holds the U+007F piece",
        ).toBe(true);
      });
    }

    it(`a line of only U+007F, '${leading}'`, () => {
      const book = bookOf(
        "zero-all",
        fallbackInput({ ...FACES.all!, zeroDel: true }),
      );
      const run = (ch: string): Signature =>
        signatureOf(
          lay(book, [paragraph([`eins\n${ch}\ndrei`]), END()], { leading }),
        );
      same(run("\u007f"), run(CONTROL), `a line of U+007F, '${leading}'`);
    });
  }
});

describe("a fallback glyph leaves its line in place: a text face without a cap metric", () => {
  // Inter without its OS/2 cap height and without `H`: its cap height is its ascent. The text holds no `H`.
  const bare: Scaling = { cap: "none", drop: ["H"] };
  for (const leading of LEADINGS) {
    for (const name of ["all", "huge", "noH"]) {
      for (const kind of ["paragraph", "table cell", "box"]) {
        it(`${name}, ${kind}, '${leading}'`, () => {
          const book = bookOf(
            `bare-${name}`,
            fallbackInput(FACES[name]!),
            bare,
          );
          const inter = book.face("Inter", 400, false);
          // The control face really has no cap metric: its cap height is its ascent.
          expect(inter.capHeight(10)).toBeCloseTo(inter.ascent(10), 9);
          compare(
            book,
            kind,
            leading,
            SYMBOL,
            CONTROL,
            `bare text face, ${name} ${kind}`,
          );
        });
      }
    }
  }
});

describe("mixed sizes and explicit fonts count as before", () => {
  // The numbers of the plain document (Inter only, no fallback character), from 0.11.0.
  const mixed = (ch: string, where: "small" | "big" | "none"): Block =>
    paragraph([
      `eins\nzwei ${where === "small" ? `${ch} ` : ""}`,
      { text: where === "big" ? `Groß ${ch}` : "Groß", size: 14 },
      " zwei\ndrei",
    ]);
  // Baselines from the body top of the three lines, in pt, as 0.11.0 lays the document out (it holds no fallback character).
  const PINNED: Record<Leading, number[]> = {
    between: [7.275390625, 23.960546875, 37.735546875],
    around: [10.5251953125, 25.7552734375, 38.0751953125],
  };

  const baselines = (laid: LaidOut): number[] =>
    signatureOf(laid).pages[0]!.baselines.map((y) => y - TOP);

  for (const leading of LEADINGS) {
    it(`a 14 pt run in the text face on a 10 pt line: the numbers of the plain document, '${leading}'`, () => {
      const plain = baselines(
        lay(faceBook("all"), [mixed("", "none")], { leading }),
      );
      expect(plain).toHaveLength(3);
      plain.forEach((y, k) =>
        expect(Math.abs(y - PINNED[leading][k]!), `line ${k + 1}`).toBeLessThan(
          1e-6,
        ),
      );
      // The same document with the symbol in the 10 pt run, and in the 14 pt run: the same baselines.
      for (const where of ["small", "big"] as const) {
        const withSymbol = baselines(
          lay(faceBook("all"), [mixed(SYMBOL, where)], { leading }),
        );
        expect(withSymbol).toHaveLength(3);
        withSymbol.forEach((y, k) =>
          expect(
            Math.abs(y - plain[k]!),
            `${where}, line ${k + 1}`,
          ).toBeLessThan(1e-6),
        );
      }
    });

    it(`a run whose style names another font still counts: its ascent, descent and cap height, '${leading}'`, () => {
      const tall: FontInput = {
        family: "Tall",
        weight: 400,
        style: "normal",
        data: scaledFont(mono, FACES.all!),
      };
      const book = bookOf(
        "explicit",
        fallbackInput(FACES.smaller!),
        undefined,
        [tall],
      );
      const plain = baselines(
        lay(book, [paragraph(["eins zwei\ndrei"])], { leading }),
      );
      const withRun = baselines(
        lay(
          book,
          [paragraph(["eins ", { text: "zwei", font: "Tall" }, "\ndrei"])],
          { leading },
        ),
      );
      const inter = book.face("Inter", 400, false);
      const talls = book.face("Tall", 400, false);
      if (leading === "between") {
        expect(plain[0]).toBeCloseTo(inter.capHeight(10), 9);
        expect(withRun[0]).toBeCloseTo(talls.capHeight(10), 9);
      } else {
        const place = (ascent: number, descent: number): number =>
          (D - ascent - descent) / 2 + ascent;
        expect(plain[0]).toBeCloseTo(
          place(inter.ascent(10), inter.descent(10)),
          9,
        );
        expect(withRun[0]).toBeCloseTo(
          place(
            Math.max(inter.ascent(10), talls.ascent(10)),
            Math.max(inter.descent(10), talls.descent(10)),
          ),
          9,
        );
      }
    });
  }
});

describe("the report: a group kept when it fits stays on its page", () => {
  // Without the symbol the group's last baseline lies 1 pt inside the body. Before, the symbol's face made the
  // first line 2.18 pt lower, so the group no longer fitted and moved to a second page.
  const BODY = 180;
  const cap = (size: number): number =>
    faceBook("all").face("Inter", 400, false).capHeight(size);
  for (const where of ["first", "last"]) {
    it(`the symbol in the ${where} line of the group, 'between'`, () => {
      const book = faceBook("all");
      const lines = (ch: string): string =>
        where === "first" ? `eins ${ch}\nzwei\ndrei` : `eins\nzwei\ndrei ${ch}`;
      const last = BODY - 1;
      const doc = (ch: string): Block[] => [
        spacer(last - (cap(10) + 2 * D), { keep: true }),
        group([paragraph([lines(ch)])], { keepTogether: "ifFits" }),
      ];
      const withIt = lay(book, doc(SYMBOL), { leading: "between", body: BODY });
      const without = lay(book, doc(CONTROL), {
        leading: "between",
        body: BODY,
      });
      expect(without.pages).toHaveLength(1);
      expect(withIt.pages, "the group stays on its page").toHaveLength(1);
      same(signatureOf(withIt), signatureOf(without), "kept group");
    });
  }
});

describe("right-to-left text from a fallback face", () => {
  // The Hebrew comes from the fallback face (Inter has no Hebrew). The control is the same fallback face with
  // Inter's own vertical metrics, so a line's placement in it can differ from the test document's only if the
  // face of a fallback stretch counts in the line: the outlines, advances and line breaks are identical.
  const hebrew = loadFont("NotoSansHebrew-Regular.ttf");
  const interMetrics: Scaling = {
    ascent: 1984 / 2048,
    descent: 494 / 2048,
    cap: 1490 / 2048,
  };
  const stretches: Record<string, (hebrewWord: string) => string> = {
    "Hebrew inside a Latin paragraph": (w) => `eins\nzwei ${w} zwei\ndrei`,
    "a paragraph that starts with Hebrew": (w) => `${w} ${w}\neins ${w}\n${w}`,
  };
  for (const leading of LEADINGS) {
    for (const [name, text] of Object.entries(stretches)) {
      for (const kind of ["paragraph", "table cell", "box"]) {
        it(`${name}, ${kind}, '${leading}'`, () => {
          const word = "שלום";
          const real = bookOf("hebrew-real", fallbackInput({}, hebrew));
          const like = bookOf(
            "hebrew-inter-metrics",
            fallbackInput(interMetrics, hebrew),
          );
          const content = (): Block[] => {
            const block = paragraph([text(word)]);
            const wrap =
              kind === "paragraph"
                ? [block]
                : kind === "table cell"
                  ? [table({ columns: [{ fr: 1 }], rows: [[block]], inset: 3 })]
                  : [
                      box([block], {
                        inset: 6,
                        stroke: { width: 1, color: "#336699" },
                      }),
                    ];
            return [...wrap, END()];
          };
          same(
            signatureOf(lay(real, content(), { leading })),
            signatureOf(lay(like, content(), { leading })),
            `${name} ${kind}, '${leading}'`,
          );
        });
      }
    }
  }
});
