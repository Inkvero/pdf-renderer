// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated documents without the `beside` block, with page breaks, keeps, `splitRows` tables with headers, grids
// and boxes on pages of three sizes, and their outcomes: the digest of the bytes, or the refusal. The test that pins
// them and the script that prints the digests share this file, so both build the same documents.

import { createHash } from "node:crypto";
import {
  box,
  grid,
  group,
  heading,
  pageBreak,
  paragraph,
  render,
  RenderError,
  spacer,
  table,
} from "../../src/index.ts";
import type {
  Block,
  Column,
  DocumentNode,
  TableRules,
} from "../../src/index.ts";
import { basicFixture } from "./fixtures.ts";
import { pinnedHash } from "./pinned.ts";

const { fonts } = basicFixture();

export const DOCUMENTS = 2000;
export const RUN = 500;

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

export function generate(seed: number): DocumentNode {
  const next = random(seed);
  const int = (from: number, to: number): number =>
    from + Math.floor(next() * (to - from + 1));
  const pick = <T>(values: readonly T[]): T =>
    values[int(0, values.length - 1)]!;
  const chance = (p: number): boolean => next() < p;
  const words = (max: number): string =>
    Array.from({ length: int(1, max) }, () => pick(WORDS)).join(
      chance(0.1) ? "\n" : " ",
    );

  const columnsOf = (count: number): Column[] =>
    Array.from({ length: count }, (): Column => {
      const kind = next();
      const align = chance(0.3)
        ? { align: pick(["left", "right", "center"] as const) }
        : {};
      if (kind < 0.4)
        return {
          auto: true,
          ...(chance(0.35) ? { maxWidth: int(60, 200) } : {}),
          ...align,
        };
      if (kind < 0.75) return { fr: pick([1, 1, 2, 3]), ...align };
      return { width: int(30, 70), ...align };
    });

  const text = (): Block => {
    const kind = next();
    if (kind < 0.5) return paragraph([words(7)]);
    if (kind < 0.65)
      return paragraph(
        [{ text: words(4), weight: 700 }],
        chance(0.5) ? { align: "right" } : {},
      );
    if (kind < 0.8) return paragraph([words(14)], { size: pick([8, 10, 12]) });
    if (kind < 0.95) return heading(pick([1, 2] as const), [words(3)]);
    return paragraph([""]);
  };

  const keeps = (): Block => {
    const kind = next();
    const content = Array.from({ length: int(1, 5) }, () => text());
    if (kind < 0.35) return group(content, { keepTogether: true });
    if (kind < 0.6) return group(content, { keepTogether: "ifFits" });
    if (kind < 0.8) return group(content, { keepWithNext: true });
    return group(content);
  };

  const boxOf = (): Block =>
    box(
      Array.from({ length: int(0, 3) }, () => text()),
      {
        ...(chance(0.6)
          ? { stroke: { width: pick([0.3, 0.6, 2]), color: "#555555" } }
          : {}),
        ...(chance(0.4) ? { radius: pick([2, 4, 8]) } : {}),
        ...(chance(0.6) ? { inset: pick([0, 3, 6, 12]) } : {}),
      },
    );

  const gridOf = (): Block => {
    const columns = columnsOf(int(1, 3));
    const cells = Array.from({ length: int(1, 5) }, () =>
      columns
        .slice(0, int(1, columns.length))
        .map(() => (chance(0.2) ? boxOf() : text())),
    );
    return grid({
      columns,
      cells,
      ...(chance(0.5) ? { gutter: pick([2, 4, 10]) } : {}),
    });
  };

  const rulesOf = (): boolean | TableRules =>
    pick<boolean | TableRules>([
      false,
      true,
      { width: 0.4, color: "#aaaaaa" },
      { width: pick([0.4, 2]), color: "#777777", vertical: true, frame: true },
    ]);

  const tableOf = (): Block => {
    const columns = columnsOf(int(1, 3));
    const splitRows = chance(0.55);
    const header = Array.from({ length: pick([0, 1, 1, 2]) }, () =>
      columns.map(() => paragraph([{ text: words(2), weight: 700 }])),
    );
    const rows = Array.from({ length: int(2, 30) }, () =>
      columns.map(() =>
        splitRows || chance(0.8)
          ? paragraph([words(chance(0.1) ? 25 : 6)])
          : boxOf(),
      ),
    );
    const rules = rulesOf();
    return table({
      columns,
      ...(header.length > 0 ? { header } : {}),
      rows,
      ...(rules !== false || chance(0.5) ? { rules } : {}),
      ...(chance(0.6)
        ? {
            inset: chance(0.5)
              ? pick([0, 2, 4, 8])
              : { x: pick([0, 3, 6]), y: pick([0, 2, 5]) },
          }
        : {}),
      ...(chance(0.5) ? { gutter: pick([0, 3, 8]) } : {}),
      ...(chance(0.2) ? { keepLastRows: int(1, 3) } : {}),
      ...(splitRows ? { splitRows } : {}),
    });
  };

  const content: Block[] = [];
  for (let b = int(2, 7); b > 0; b -= 1) {
    const kind = next();
    if (kind < 0.3) content.push(tableOf());
    else if (kind < 0.45) content.push(keeps());
    else if (kind < 0.55) content.push(boxOf());
    else if (kind < 0.65) content.push(gridOf());
    else if (kind < 0.73) content.push(pageBreak());
    else if (kind < 0.8)
      content.push(spacer(int(10, 150), chance(0.3) ? { keep: true } : {}));
    else content.push(text());
  }
  const margin = pick([20, 40]);
  const size = pick([
    { width: 595.28, height: 841.89 },
    { width: 360, height: 600 },
    { width: 420, height: 320 },
  ]);
  return {
    meta: {
      title: "Baseline",
      author: "Example Author",
      lang: "en",
      creationDate: "2026-12-12",
    },
    page: {
      ...size,
      margins: { top: margin, right: margin, bottom: margin, left: margin },
    },
    style: { font: "Inter", size: pick([8, 10, 12]), hyphenate: chance(0.3) },
    content,
  };
}

/** The pinned hash of a render, or its error as code, message and details. */
export const outcome = async (document: DocumentNode): Promise<string> => {
  try {
    return pinnedHash(
      (await render(document, { fonts, limits: { maxPages: 80 } })).pdf,
    );
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return `${error.code} ${error.message} ${JSON.stringify(error.details)}`;
  }
};

/** One digest per run of `RUN` documents over `seed outcome` lines, and how many rendered and failed. */
export const digestsOf = async (): Promise<{
  digests: string[];
  rendered: number;
  failed: number;
  internal: number[];
}> => {
  const digests: string[] = [];
  const internal: number[] = [];
  let rendered = 0;
  let failed = 0;
  let digest = createHash("sha256");
  for (let seed = 1; seed <= DOCUMENTS; seed += 1) {
    const got = await outcome(generate(seed));
    if (/^[0-9a-f]{64}$/.test(got)) rendered += 1;
    else failed += 1;
    if (got.startsWith("INTERNAL")) internal.push(seed);
    digest.update(`${seed} ${got}\n`);
    if (seed % RUN === 0) {
      digests.push(digest.digest("hex"));
      digest = createHash("sha256");
    }
  }
  return { digests, rendered, failed, internal };
};
