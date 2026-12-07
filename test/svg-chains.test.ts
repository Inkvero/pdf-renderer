// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Long chains of references of every kind: refused quickly with a reason, before any walk over them could
// run out of stack, also in a worker with a small stack; the deepest accepted drawing is drawn there too.

import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { checkAsset } from '../src/index.ts';
import { readSvg } from '../src/svg.ts';
import { CHAIN_KINDS, chain, deepest } from './support/chains.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The reason a file is refused, checking that it is ASSET_INVALID. */
const refusal = (text: string): string => {
  try {
    readSvg(bytes(text), 'logo');
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('ASSET_INVALID');
    return String((error as RenderError).details.reason);
  }
  throw new Error('expected the SVG to be refused');
};

/** What every chain of 100 and more links is refused for; longer files reach the file or element bounds first. */
const EXPECTED: Record<string, RegExp> = {
  'use-g': /^(use elements nested deeper than 8 levels|more than 20000 elements|larger than 512 KB)$/,
  'use-symbol': /^(use elements nested deeper than 8 levels|more than 20000 elements|larger than 512 KB)$/,
  'mask-content': /^(use elements nested deeper than 8 levels|more than 20000 elements|larger than 512 KB)$/,
  'clip-content': /^(use elements nested deeper than 8 levels|more than 20000 elements|larger than 512 KB)$/,
  'gradient-href': /^(gradient references nested deeper than 8 levels|more than 20000 elements|larger than 512 KB)$/,
};

describe('long chains of references', () => {
  for (const kind of CHAIN_KINDS) {
    for (const links of [100, 5_000, 19_990]) {
      for (const used of [true, false]) {
        it(`refuses a ${kind} chain of ${links} links, ${used ? 'used' : 'unused'}, with a reason`, { timeout: 20_000 }, async () => {
          const text = chain(kind, links, used);
          const started = performance.now();
          expect(refusal(text)).toMatch(EXPECTED[kind]!);
          await expect(checkAsset(bytes(text))).rejects.toMatchObject({ code: 'ASSET_INVALID' });
          // The code and reason are what matter (the walk used to run out of stack); the time bound is loose.
          expect(performance.now() - started).toBeLessThan(10_000);
        });
      }
    }
  }

  it('checks the depth of use before it looks for masks inside mask content', () => {
    // The chain ends in a masked element: the depth of use is what is refused, before any walk over the chain.
    const text = chain('mask-content', 50, true).replace('<rect id="a50" width="1" height="1"/>', '<rect id="a50" width="1" height="1" mask="url(#m)"/>');
    expect(refusal(text)).toBe('use elements nested deeper than 8 levels');
  });

  it('takes 128 elements nested once use and masks are expanded, not 129', () => {
    expect(readSvg(bytes(deepest()), 'logo').items).toHaveLength(1);
    expect(refusal(deepest(1))).toBe('nested deeper than 128 levels once use elements are expanded');
  });

  it('gives only RenderErrors and draws the deepest drawing in a worker with a small stack', { timeout: 60_000 }, async () => {
    const results = await new Promise<{ name: string; outcome: string }[]>((resolve, reject) => {
      const worker = new Worker(new URL('./support/chains-worker.ts', import.meta.url), { resourceLimits: { stackSizeMb: 0.5 } });
      worker.once('message', resolve);
      worker.once('error', reject);
    });
    expect(results).toHaveLength(CHAIN_KINDS.length * 6 + 2);
    for (const { name, outcome } of results) {
      if (name === 'deepest') expect(outcome, name).toBe('drawn');
      else expect(outcome, name).toMatch(/^ASSET_INVALID: /);
    }
  });
});
