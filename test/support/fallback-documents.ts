// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents for the fallback-font line metrics (a character drawn from a fallback face must not move
// its line). One generator, `fallbackDocument`, builds every kind of block, bands, tables with `splitRows`,
// keeps, placed blocks, check-box and choice labels, mixed run sizes and runs that name another family. The
// random stream never depends on the character a slot gets: the same seed with another `slot` function is the
// same document with other characters in the same places (the control of the line-placement test), and a slot
// answered with a text-face character gives a document without any fallback character.

import type { FontInput } from "../../src/fonts.ts";
import type { Face } from "../../src/fonts.ts";
import type { Item, LaidOut } from "../../src/layout/items.ts";
import type {
  Band,
  Block,
  DocumentNode,
  Inline,
  Inset,
} from "../../src/tree.ts";
import { basicFixture, loadFont } from "./fixtures.ts";
import { random } from "./keep-documents.ts";
import { scaledFont } from "./scaled-fonts.ts";
import type { Scaling } from "./scaled-fonts.ts";

export const MONO = "DejaVu Sans Mono";
export const HEBREW = "Noto Sans Hebrew";
export const ARABIC = "Noto Sans Arabic";
export const FB = "Fallback";

/** Characters the fallback face supplies: DejaVu Sans Mono has them, Inter does not. */
export const SYMBOLS = ["♔", "♪", "☐", "☑", "✔"];
export const DEL = "\u007f";
const HEBREW_WORDS = ["שלום", "ספר", "קריאה"];

/** Inter's vertical metrics, in em (ascent 1984, descent 494, cap height 1490 of 2048). */
export const INTER: Scaling = {
  ascent: 1984 / 2048,
  descent: 494 / 2048,
  cap: 1490 / 2048,
};

/** Fallback faces taller than Inter in at least one measure, for the line-placement test. */
export const TALL_FACES: Record<string, Scaling> = {
  ascentOnly: { ascent: 1.4, descent: 0.2, cap: 0.7 },
  descentOnly: { ascent: 0.9, descent: 0.7, cap: 0.7 },
  capOnly: { ascent: 0.9, descent: 0.2, cap: 0.95 },
  all: { ascent: 1.069, descent: 0.63, cap: 0.945 },
  noCap: { ascent: 1.069, descent: 0.63, cap: "none" },
  noH: { ascent: 1.069, descent: 0.63, cap: "none", drop: ["H"] },
  huge: { ascent: 1.6, descent: 0.9, cap: 1.3 },
  smaller: { ascent: 0.7, descent: 0.15, cap: 0.5 },
  zeroDelAll: { ascent: 1.069, descent: 0.63, cap: 0.945, zeroDel: true },
  zeroDelNoH: {
    ascent: 1.069,
    descent: 0.63,
    cap: "none",
    drop: ["H"],
    zeroDel: true,
  },
};
/** Fallback faces no taller than Inter in ascent, descent and cap height (cap counted through `H` without one). */
export const SHORT_FACES: Record<string, Scaling> = {
  smaller: { ascent: 0.7, descent: 0.15, cap: 0.5 },
  equal: INTER,
  lowerAscent: { ascent: 0.9, descent: INTER.descent, cap: INTER.cap },
  noCapNoH: { ascent: 0.7, descent: 0.2, cap: "none", drop: ["H"] },
  flat: { ascent: 0.5, descent: 0.1, cap: 0.4 },
  zeroDelSmaller: { ascent: 0.7, descent: 0.15, cap: 0.5, zeroDel: true },
};
/** Text faces: Inter as it is, and Inter without a cap height and without `H` (cap height from its ascent). */
export const TEXT_FACES: Record<string, Scaling | undefined> = {
  plain: undefined,
  noCapNoH: { cap: "none", drop: ["H"] },
};

const mono = loadFont("DejaVuSansMono.ttf");
const hebrewFile = loadFont("NotoSansHebrew-Regular.ttf");
const arabicFile = loadFont("NotoSansArabic-Regular.ttf");

const interFonts = (textFace: string): FontInput[] =>
  basicFixture().fonts.map((f) => {
    const scaling = TEXT_FACES[textFace];
    return scaling ? { ...f, data: scaledFont(f.data, scaling) } : f;
  });

const cached = new Map<string, FontInput[]>();
/** All faces of a document: Inter, the named families, and the fallback face FB (outlines of `source`). */
export const fontsFor = (
  textFace: string,
  fallback: Scaling,
  source: "mono" | "hebrew" = "mono",
): FontInput[] => {
  const key = `${textFace}|${JSON.stringify(fallback)}|${source}`;
  let fonts = cached.get(key);
  if (!fonts) {
    fonts = [
      ...interFonts(textFace),
      { family: MONO, weight: 400, style: "normal", data: mono },
      { family: HEBREW, weight: 400, style: "normal", data: hebrewFile },
      { family: ARABIC, weight: 400, style: "normal", data: arabicFile },
      {
        family: FB,
        weight: 400,
        style: "normal",
        data: scaledFont(source === "mono" ? mono : hebrewFile, fallback),
      },
    ];
    cached.set(key, fonts);
  }
  return fonts;
};

/** The family of a face (`Inter-600-normal` -> `Inter`). */
export const familyOf = (face: Face): string =>
  face.key.replace(/-\d+-(?:normal|italic)$/, "");

type TextItem = Extract<Item, { kind: "text" }>;
export const textItems = (laid: LaidOut): TextItem[] =>
  laid.pages.flatMap((page) =>
    page.items.filter((item): item is TextItem => item.kind === "text"),
  );

export interface GenOptions {
  /** Lines wrap (several words, any size) or are short hard-broken lines that never wrap. */
  wrap: boolean;
  /** What a slot holds: `family` is the family of the run it is in. May call anything, but not the document's own stream. */
  slot: (index: number, family: string) => string;
  /** Allow runs in the Hebrew and Arabic faces, named by the style (only in lines that may wrap). */
  rtlRuns?: boolean;
  /** Only the keys of a keep group, band and placed block types that apply to short lines (H2 documents). */
  short?: boolean;
  /** A slot may stand alone in its run, so a line may hold nothing but fallback glyphs (default true). */
  alone?: boolean;
}

export interface Generated {
  document: DocumentNode;
  /** The families the document names (Inter, and the others it uses in a run). */
  named: Set<string>;
  slots: number;
}

export function fallbackDocument(seed: number, o: GenOptions): Generated {
  const next = random(seed);
  const int = (from: number, to: number): number =>
    from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T =>
    values[int(0, values.length - 1)]!;
  const named = new Set<string>(["Inter"]);
  let slots = 0;
  let lineNo = 0;
  const words = [
    "Wort",
    "Zeile",
    "Abstand",
    "Kasten",
    "Tabelle",
    "line",
    "distance",
    "page",
    "ab",
    "Größe",
    "Ägypten",
    "jäh",
  ];

  const slot = (family: string): string => {
    slots += 1;
    return o.slot(slots - 1, family);
  };
  const style = (
    family: string,
    size: number | undefined,
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (family === MONO)
      Object.assign(out, { font: MONO, weight: 400, italic: false });
    else if (family === HEBREW || family === ARABIC)
      Object.assign(out, { font: family, weight: 400, italic: false });
    else {
      const r = next();
      if (r < 0.15) out.weight = 700;
      else if (r < 0.25) out.weight = 600;
      else if (r < 0.32) Object.assign(out, { weight: 400, italic: true });
    }
    if (size !== undefined) out.size = size;
    return out;
  };
  /** One run of a line: a word, maybe with a slot before, after, between or alone. */
  const lineRuns = (end: string): Inline[] => {
    const r = next();
    const family =
      r < 0.1
        ? MONO
        : o.rtlRuns && r < 0.14
          ? HEBREW
          : o.rtlRuns && r < 0.17
            ? ARABIC
            : "Inter";
    const big = next();
    const size =
      big < 0.2
        ? pick(o.short ? [6, 8, 12, 14] : [6, 8, 12, 14, 18])
        : undefined;
    const holds = next() < 0.4;
    const rawWhere = int(0, 3);
    const where = rawWhere === 3 && o.alone === false ? 2 : rawWhere;
    const count = o.wrap ? int(1, 7) : 1;
    named.add(family);
    const out: string[] = [];
    if (family === HEBREW)
      for (let k = 0; k < count; k += 1) out.push(pick(HEBREW_WORDS));
    else if (family === ARABIC)
      for (let k = 0; k < count; k += 1)
        out.push(pick(["مرحبا", "كتاب", "مكتبة"]));
    else
      for (let k = 0; k < count; k += 1)
        out.push(o.wrap ? pick(words) : `l${(lineNo += 1).toString(36)}`);
    if (holds && family !== HEBREW && family !== ARABIC) {
      const s = slot(family);
      if (where === 0) out.push(s);
      else if (where === 1) out.unshift(s);
      else if (where === 2) out.splice(int(0, out.length), 0, s);
      else out.splice(0, out.length, s); // a run of nothing else
    }
    const text = out.join(" ");
    const sty = style(family, size);
    const run: Inline =
      Object.keys(sty).length === 0 ? text + end : { text: text + end, ...sty };
    return [run];
  };
  const inlines = (): Inline[] => {
    const lines = o.wrap ? int(1, 3) : int(1, next() < 0.15 ? 6 : 3);
    const out: Inline[] = [];
    for (let k = 0; k < lines; k += 1) {
      const end = k < lines - 1 ? "\n" : "";
      const runs = o.wrap ? int(1, 2) : int(1, 2);
      for (let q = 0; q < runs; q += 1) {
        const joiner = q < runs - 1 ? " " : end;
        out.push(...lineRuns(joiner));
      }
      if (!o.short && next() < 0.04) out.push({ pageNumber: true });
    }
    return out;
  };
  const paraStyle = (): Record<string, unknown> => {
    const s: Record<string, unknown> = {};
    if (next() < 0.3)
      s.lineHeight =
        next() < 0.5
          ? pick([9, 12, 13.775, 16])
          : { em: pick([1, 1.2, 1.4, 1.8]) };
    if (next() < 0.3)
      s.spaceAfter = next() < 0.5 ? pick([0, 3, 11]) : { em: pick([0.5, 1]) };
    if (next() < 0.2) s.size = pick([7, 9, 9.5, 12]);
    if (!o.short && next() < 0.12) s.align = pick(["right", "center"]);
    return s;
  };
  const text = (): Block =>
    next() < 0.15
      ? ({
          type: "heading",
          level: pick([1, 2] as const),
          content: inlines(),
          ...paraStyle(),
        } as Block)
      : ({ type: "paragraph", content: inlines(), ...paraStyle() } as Block);
  const inset = (): Inset | undefined =>
    pick<Inset | undefined>([
      undefined,
      0,
      3,
      { x: 4, y: 1.5 },
      { x: 0, y: 6 },
    ]);
  const columnsOf = (n: number): { fr: number }[] =>
    Array.from({ length: n }, () => ({ fr: 1 }));
  const leaf = (kept: boolean, inBox: boolean): Block => {
    const r = next();
    if (r < 0.45) return text();
    if (r < 0.5)
      return {
        type: "spacer",
        height: int(0, 25),
        ...(next() < 0.3 ? { keep: true } : {}),
      };
    if (r < 0.58)
      return {
        type: "checkbox",
        checked: next() < 0.5,
        label: inlines(),
        ...(next() < 0.4 ? { size: pick([8, 12]) } : {}),
      } as Block;
    if (r < 0.66) {
      const items = Array.from({ length: int(1, 4) }, () => ({
        label: inlines(),
        checked: next() < 0.3,
      }));
      return { type: "choices", items, rowGap: pick([0, 2]) } as Block;
    }
    if (r < 0.76) {
      const i = inset();
      return {
        type: "box",
        content: Array.from({ length: int(1, 2) }, text),
        ...(i !== undefined ? { inset: i } : {}),
        ...(next() < 0.6 ? { stroke: { width: 0.5, color: "#336699" } } : {}),
      } as Block;
    }
    if (r < 0.83) {
      const columns = int(1, o.short ? 2 : 3);
      return {
        type: "grid",
        columns: columnsOf(columns),
        cells: Array.from({ length: int(1, 3) }, () =>
          Array.from({ length: columns }, text),
        ),
        rowGap: pick([0, 0, 4]),
      } as Block;
    }
    if (inBox) return text();
    const columns = int(1, o.short ? 2 : 3);
    const i = inset();
    const splitRows = !kept && next() < 0.55;
    return {
      type: "table",
      columns: columnsOf(columns),
      ...(next() < 0.3
        ? { header: [Array.from({ length: columns }, () => text())] }
        : {}),
      rows: Array.from({ length: int(1, 8) }, () =>
        Array.from({ length: columns }, text),
      ),
      ...(i !== undefined ? { inset: i } : {}),
      ...(next() < 0.5 ? { rules: true } : {}),
      ...(splitRows ? { splitRows: true } : {}),
      ...(next() < 0.25 ? { keepLastRows: int(1, 2) } : {}),
    } as Block;
  };
  const block = (depth: number, kept = false): Block => {
    const r = next();
    if (depth > 0 && r < 0.14) {
      const keep = next() < 0.45 ? pick([true, "ifFits"] as const) : undefined;
      return {
        type: "group",
        content: Array.from({ length: int(1, 3) }, () =>
          block(depth - 1, kept || keep !== undefined),
        ),
        ...(keep !== undefined ? { keepTogether: keep } : {}),
        ...(next() < 0.25 ? { keepWithNext: true } : {}),
      } as Block;
    }
    if (r < 0.17) return { type: "pageBreak" };
    return leaf(kept, false);
  };
  const band = (): Band => ({
    content: [
      next() < 0.85
        ? ({
            type: "paragraph",
            content: [...lineRuns(" "), { pageNumber: true }],
            ...(next() < 0.3 ? { size: 8 } : {}),
          } as Block)
        : { type: "line", thickness: 0.5 },
    ],
    ...(next() < 0.4 ? { offset: pick([2, 4, 8]) } : {}),
  });

  const width = o.short ? int(340, 480) : int(240, 480);
  const height = int(o.short ? 300 : 520, o.short ? 600 : 900);
  const content = Array.from({ length: int(1, 12) }, () => block(2));
  if (next() < 0.35)
    content.push({
      type: "placed",
      x: int(0, 100),
      y: int(0, 100),
      width: 220,
      height: 150,
      pages: pick(["first", "all"] as const),
      content: [text()],
    } as Block);
  const headerOn = next() < 0.5;
  const footerOn = next() < 0.5;
  const size = pick([9, 9.5, 10, 11]);
  const lineHeight =
    next() < 0.7
      ? next() < 0.5
        ? pick([12, 13.775, 14])
        : { em: pick([1.2, 1.4]) }
      : undefined;
  const spaceAfter =
    next() < 0.7 ? (next() < 0.5 ? pick([0, 4, 11]) : { em: 1 }) : undefined;
  const margin = pick([64, 72]);
  const document = {
    meta: {
      title: `Dokument ${seed}`,
      author: "Example Author",
      lang: "de",
      creationDate: "2026-12-14",
    },
    page: {
      width,
      height,
      margins: { top: margin, right: 30, bottom: margin, left: 30 },
      ...(headerOn ? { header: band() } : {}),
      ...(footerOn ? { footer: band() } : {}),
    },
    style: {
      font: "Inter",
      size,
      ...(lineHeight !== undefined ? { lineHeight } : {}),
      ...(spaceAfter !== undefined ? { spaceAfter } : {}),
    },
    content,
  } as DocumentNode;
  return { document, named, slots };
}

/** The document with `style.leading` written. */
export const withModel = (
  document: DocumentNode,
  leading: "around" | "between",
): DocumentNode =>
  ({ ...document, style: { ...document.style, leading } }) as DocumentNode;
