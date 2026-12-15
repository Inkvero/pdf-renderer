// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Documents without the `beside` block must come out byte for byte as before the block existed: 2,000 generated
// documents with page breaks, keeps, `splitRows` tables with headers, grids and boxes on pages of three sizes,
// their outcomes (the bytes, or the refusal) pinned as one digest per run of 500, and the fixture and the examples
// pinned one by one. The digests were computed on the release before the block, with no change to the source.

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
  "b749df2c6ba589215fe363c7677d0c26d3f776001a22a25c71cd0dd982f7e680",
  "a81ee15e87d237ab2e8d94bdc68812381a1a17995dd37cc55602be2b93611974",
  "7790d19344a39161851856a6d1551c66fd63813082cfcf75942e8692f98fdabd",
];

/** One digest per run of 500 generated documents. */
const PINNED: string[] = [
  "207cc2231061405733b27ef0e29b98431332cec7be5db22c6c82cf488e131b57",
  "10cec5db3139ee143b9494c0afdf8428d20112786b246e77a80cb7b91611b2d7",
  "0a1e45e6802d2377a949159346af46ac80dbb734baaec109c12e42db959720c3",
  "c012f6811097493d1a14c5f027ee13dec4bcea0cd76699152a10732322e0180f",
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
