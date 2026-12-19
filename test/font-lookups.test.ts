// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// fontLookups: whether render lays text out with the faster lookup tables (src/vendor/fontkit-lookups), and if not,
// why. Each case runs in the package's modules loaded afresh, as in a new process, and gives the same answer asked
// before any render as asked after renders, in either order; `fast: false` comes with its reason in each case the
// tables stand aside: fontkit's code changed ('version'), or a method of fontkit's classes found on its objects
// instead ('shape'); and the renders do what the answer says.

import { describe, expect, it, vi } from 'vitest';
import * as fontkit from 'fontkit';
import { OTProcessor } from 'fontkit/shapers/DefaultShaper';
import { loadFonts } from '../examples/files.ts';
import { letter } from '../examples/letter.ts';
import { loadFont } from './support/fixtures.ts';

type Entry = typeof import('../src/index.ts');
type Fonts = typeof import('../src/fonts.ts');
type Answer = ReturnType<Entry['fontLookups']>;
type Methods = Record<string, unknown>;

/** The package's entry and its font module, loaded afresh: nothing read, checked or kept by an earlier load. */
const fresh = async (): Promise<{ entry: Entry; fonts: Fonts }> => {
  vi.resetModules();
  const entry = await import('../src/index.ts');
  const fonts = await import('../src/fonts.ts');
  return { entry, fonts };
};

/** fontkit's OpenType processor class, and its character map processor class, as every font object uses them. */
const processorClass = OTProcessor.prototype as Methods;
const cmapClass = Object.getPrototypeOf((fontkit.create(loadFont('Inter-Regular.ttf')) as unknown as { _cmapProcessor: object })._cmapProcessor) as Methods;

/** fontkit's code changed in the process: the method `name` of a class replaced by a wrapper that calls it. */
const changed = (owner: Methods, name: string): (() => void) => {
  const original = owner[name] as (...args: unknown[]) => unknown;
  owner[name] = function (this: unknown, ...args: unknown[]) {
    return original.apply(this, args);
  };
  return () => {
    owner[name] = original;
  };
};

/**
 * fontkit's code as published, laid out otherwise: each OpenType processor fontkit makes gets fontkit's own
 * `applyLookups` as a property of its own, instead of finding it on its class.
 */
const onTheObject = (): (() => void) => {
  const applyLookups = processorClass.applyLookups;
  Object.defineProperty(processorClass, 'font', {
    configurable: true,
    set(this: object, value: unknown) {
      Object.defineProperty(this, 'font', { value, writable: true, enumerable: true, configurable: true });
      Object.defineProperty(this, 'applyLookups', { value: applyLookups, writable: true, enumerable: false, configurable: true });
    },
  });
  return () => {
    delete processorClass.font;
  };
};

const CASES: { name: string; fake: () => () => void; answer: Answer }[] = [
  { name: 'fontkit as it is published', fake: () => () => {}, answer: { fast: true } },
  { name: "fontkit's code changed", fake: () => changed(processorClass, 'applyLookups'), answer: { fast: false, reason: 'version' } },
  { name: "a method of fontkit's classes on its objects instead", fake: onTheObject, answer: { fast: false, reason: 'shape' } },
  {
    name: 'both, in different parts',
    fake: () => {
      const own = onTheObject();
      const code = changed(cmapClass, 'lookup');
      return () => {
        code();
        own();
      };
    },
    answer: { fast: false, reason: 'version' },
  },
];

const { document, assets } = letter();
/** Two renders of a letter, with the font memory and without it. */
const renders = async (entry: Entry): Promise<void> => {
  await entry.render(document, { fonts: loadFonts(), assets });
  await entry.render(document, { fonts: loadFonts(), assets, rememberFonts: false });
};
/** The renders did what the answer says: put the tables on every part they met, or stood aside at least once. */
const expectRendersAgree = (fonts: Fonts, answer: Answer): void => {
  if (answer.fast) {
    expect(fonts.fasterLookups.installed).toBeGreaterThan(0);
    expect(fonts.fasterLookups.declined).toBe(0);
  } else {
    expect(fonts.fasterLookups.declined).toBeGreaterThan(0);
  }
};

describe('fontLookups', () => {
  for (const { name, fake, answer } of CASES) {
    it(`${name}: ${JSON.stringify(answer)} asked before any render, and the same after renders`, { timeout: 60_000 }, async () => {
      const undo = fake();
      try {
        const { entry, fonts } = await fresh();
        const first = entry.fontLookups();
        expect(first).toStrictEqual(answer);
        // Asking puts nothing on a font object and declines nothing: the renders below start as without it.
        expect([fonts.fasterLookups.installed, fonts.fasterLookups.declined]).toEqual([0, 0]);
        await renders(entry);
        expectRendersAgree(fonts, answer);
        expect(entry.fontLookups()).toStrictEqual(first);
      } finally {
        undo();
      }
    });

    it(`${name}: ${JSON.stringify(answer)} asked only after renders`, { timeout: 60_000 }, async () => {
      const undo = fake();
      try {
        const { entry, fonts } = await fresh();
        await renders(entry);
        expectRendersAgree(fonts, answer);
        expect(entry.fontLookups()).toStrictEqual(answer);
        expect(entry.fontLookups()).toStrictEqual(answer);
      } finally {
        undo();
      }
    });
  }

  it("answers 'shape' when a font object has fontkit's getter of its layout engine as its own, or the engine has one OpenType processor", async () => {
    const { entry } = await fresh();
    const font = fontkit.create(loadFont('Inter-Regular.ttf')) as unknown as { _layoutEngine: { engine: object } };
    const fontClass = Object.getPrototypeOf(font) as Methods;
    const engineClass = Object.getPrototypeOf(font._layoutEngine.engine) as Methods;
    // fontkit's own getter, put on each font object as it is made (when its constructor sets `stream`).
    const getter = Object.getOwnPropertyDescriptor(fontClass, '_layoutEngine')!;
    Object.defineProperty(fontClass, 'stream', {
      configurable: true,
      set(this: object, value: unknown) {
        Object.defineProperty(this, 'stream', { value, writable: true, enumerable: true, configurable: true });
        Object.defineProperty(this, '_layoutEngine', { ...getter, configurable: true });
      },
    });
    try {
      expect(entry.fontLookups()).toStrictEqual({ fast: false, reason: 'shape' });
    } finally {
      delete fontClass.stream;
    }
    // A layout engine that keeps no GPOS processor, though the font has the table.
    Object.defineProperty(engineClass, 'GPOSProcessor', { configurable: true, get: () => null, set: () => {} });
    try {
      expect(entry.fontLookups()).toStrictEqual({ fast: false, reason: 'shape' });
    } finally {
      delete engineClass.GPOSProcessor;
    }
    expect(entry.fontLookups()).toStrictEqual({ fast: true });
  });

  it('answers anew each time: a change to fontkit after a first answer shows in the next', async () => {
    const { entry } = await fresh();
    expect(entry.fontLookups()).toStrictEqual({ fast: true });
    const undo = changed(processorClass, 'applyLookups');
    try {
      expect(entry.fontLookups()).toStrictEqual({ fast: false, reason: 'version' });
    } finally {
      undo();
    }
    expect(entry.fontLookups()).toStrictEqual({ fast: true });
  });
});
