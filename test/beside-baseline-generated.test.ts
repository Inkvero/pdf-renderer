// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Documents without the `beside` block must come out byte for byte as before the block existed: 2,000 generated
// documents with page breaks, keeps, `splitRows` tables with headers, grids and boxes on pages of three sizes,
// their outcomes (the bytes, or the refusal) pinned as one digest per run of 500, and the fixture and the examples
// pinned one by one. The digests were computed on the release before the block, with no change to the source, and
// pinned again for a row of a table with `splitRows` kept with what stands before it, which is cut where it stands when it does not fit the rest of the page.

import { describe, expect, it } from "vitest";
import { loadFonts } from "../examples/files.ts";
import type { Example } from "../examples/files.ts";
import { form } from "../examples/form.ts";
import { invoice } from "../examples/invoice.ts";
import { letter } from "../examples/letter.ts";
import { render } from "../src/index.ts";
import { DOCUMENTS, digestsOf } from "./support/beside-baseline.ts";
import { basicFixture } from "./support/fixtures.ts";
import { pinnedHash } from "./support/pinned.ts";

/** The fixture, then the letter, the invoice and the form. */
const PINNED_EXAMPLES: string[] = [
  "ee25d77a92df54855078b66187e9ea394cf51d59c111381108e7739b714aa2f7",
  "9c94495a6c72cc332bdaa6dea6db4e1580c993d4c88a1262f163dfd37badade7",
  "da94d69fe689338031742a5d31521edc19dd5c7397837e1928d148bd0a8770db",
  "d1811dde393e8199bfb4880c5d07de3244808d04e811748183e014e85d3fb1e5",
];

/** One digest per run of 500 generated documents. */
const PINNED: string[] = [
  "d7e1b1bece09e6bc3416f4e4a43fbdb9f062d83dcd26ba77fd55b01fec1d18c7",
  "4e01aebedde6cab48e0323fcbc605155330934163f030ab3dc338678fc4df966",
  "892d6c95ec27fa78e4efa27035efa69603b85b7fbadd2c9c73c7ec44a02394d3",
  "c52b6e1aafce1bf817a8948a21361fa9ae40ae769c77661ed5c581971a29e9eb",
];

describe("documents without beside, generated", () => {
  it(
    "render the fixture and the examples to the pinned bytes",
    { timeout: 120_000 },
    async () => {
      const basic = basicFixture();
      const got = [
        pinnedHash((await render(basic.document, { fonts: basic.fonts })).pdf),
      ];
      const exampleFonts = loadFonts();
      for (const build of [letter, invoice, form] as (() => Example)[]) {
        const { document, assets } = build();
        got.push(
          pinnedHash(
            (await render(document, { fonts: exampleFonts, assets })).pdf,
          ),
        );
      }
      expect(got).toEqual(PINNED_EXAMPLES);
    },
  );

  it(
    `render ${DOCUMENTS} documents to the pinned bytes`,
    { timeout: 900_000 },
    async () => {
      const started = performance.now();
      const { digests, rendered, failed, internal } = await digestsOf();
      console.info(
        `documents without beside: ${JSON.stringify({ rendered, failed })} in ${Math.round((performance.now() - started) / 1000)} s`,
      );
      expect(internal, "seeds that ended in an internal error").toEqual([]);
      expect(digests).toEqual(PINNED);
      expect(rendered).toBeGreaterThan(DOCUMENTS / 2);
    },
  );
});
