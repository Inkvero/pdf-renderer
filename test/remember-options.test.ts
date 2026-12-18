// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The options that allow each memory kept across renders, and clearMemory, which empties them: their defaults, what
// is refused, and the order in which they are read.

import { beforeEach, describe, expect, it } from 'vitest';
import { fontMemory } from '../src/fonts.ts';
import { registerMemory } from '../src/memory.ts';
import { readOptions } from '../src/options.ts';
import { RenderError, clearMemory, createTextChecker, paragraph, render } from '../src/index.ts';
import type { DocumentNode, FontInput, RenderOptions } from '../src/index.ts';
import { loadFont } from './support/fixtures.ts';

const fonts = (): FontInput[] => [
  { family: 'Inter', weight: 400, style: 'normal', data: loadFont('Inter-Regular.ttf') },
  { family: 'Inter', weight: 700, style: 'normal', data: loadFont('Inter-Bold.ttf') },
];

/** A short business letter. */
const letter: DocumentNode = {
  meta: { title: 'Order confirmation', author: 'Example Paper Goods', lang: 'en', creationDate: '2026-12-01' },
  page: { width: 595, height: 842, margins: { top: 56, right: 56, bottom: 56, left: 56 } },
  style: { font: 'Inter', size: 10 },
  content: [
    paragraph(['Dear Ms Example,']),
    paragraph(['Thank you for your order of 12 notebooks and 3 boxes of envelopes. They leave our office today.']),
    paragraph(['Kind regards']),
  ],
};

const refusal = (thrown: () => unknown): RenderError => {
  try {
    thrown();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

const rejection = async (rejected: () => Promise<unknown>): Promise<RenderError> => {
  try {
    await rejected();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected a RenderError');
};

beforeEach(() => {
  fontMemory.clear();
});

describe('the options rememberText and rememberPictures', () => {
  it('are off unless set, beside rememberFonts, which is on', () => {
    const options = readOptions({ fonts: fonts() });
    expect([options.rememberFonts, options.rememberText, options.rememberPictures]).toEqual([true, false, false]);
    const absent = readOptions({ fonts: fonts(), rememberText: undefined, rememberPictures: undefined });
    expect([absent.rememberText, absent.rememberPictures]).toEqual([false, false]);
    const on = readOptions({ fonts: fonts(), rememberText: true, rememberPictures: true });
    expect([on.rememberFonts, on.rememberText, on.rememberPictures]).toEqual([true, true, true]);
    const off = readOptions({ fonts: fonts(), rememberFonts: false, rememberText: false, rememberPictures: false });
    expect([off.rememberFonts, off.rememberText, off.rememberPictures]).toEqual([false, false, false]);
  });

  it('each takes only true or false, as rememberFonts does', async () => {
    for (const key of ['rememberText', 'rememberPictures']) {
      for (const value of ['yes', 1, 0, null, {}, 'true']) {
        const error = await rejection(() => render(letter, { fonts: fonts(), [key]: value } as RenderOptions));
        expect([error.code, error.message, error.details]).toEqual(['DOCUMENT_INVALID', `options.${key}: must be true or false`, { path: `options.${key}` }]);
      }
      const misspelt = await rejection(() => render(letter, { fonts: fonts(), [key.slice(0, -1)]: true } as RenderOptions));
      expect(misspelt.details).toEqual({ path: `options.${key.slice(0, -1)}` });
    }
  });

  it('are read once, after rememberFonts and in this order', () => {
    let reads = 0;
    const counted = {
      fonts: fonts(),
      get rememberText(): boolean {
        reads += 1;
        return true;
      },
    };
    expect(readOptions(counted).rememberText).toBe(true);
    expect(reads).toBe(1);
    const throwing = Object.defineProperty({ fonts: fonts() }, 'rememberPictures', {
      enumerable: true,
      get(): boolean {
        throw new Error('no');
      },
    });
    const unreadable = refusal(() => readOptions(throwing));
    expect([unreadable.message, unreadable.details]).toEqual(['options.rememberPictures: cannot be read', { path: 'options.rememberPictures' }]);
    expect(refusal(() => readOptions({ fonts: fonts(), rememberFonts: 'x', rememberText: 'y', rememberPictures: 'z' })).details).toEqual({ path: 'options.rememberFonts' });
    expect(refusal(() => readOptions({ fonts: fonts(), rememberText: 'y', rememberPictures: 'z' })).details).toEqual({ path: 'options.rememberText' });
    expect(refusal(() => readOptions({ fonts: fonts(), assets: 1, rememberText: 'y' })).details).toEqual({ path: 'options.assets' });
  });

  it('give the bytes of a render without them', async () => {
    const plain = (await render(letter, { fonts: fonts() })).sha256;
    for (const options of [{ rememberText: true }, { rememberPictures: true }, { rememberText: true, rememberPictures: true, rememberFonts: false }]) {
      expect((await render(letter, { fonts: fonts(), ...options })).sha256).toBe(plain);
    }
  });

  it('are refused by createTextChecker, which shapes no text and reads no picture', async () => {
    for (const key of ['rememberText', 'rememberPictures']) {
      const error = await rejection(() => createTextChecker({ fonts: fonts(), [key]: true } as never));
      expect([error.code, error.message, error.details]).toEqual(['DOCUMENT_INVALID', `options.${key}: unknown option`, { path: `options.${key}` }]);
    }
    await expect(createTextChecker({ fonts: fonts(), rememberFonts: false })).resolves.toBeDefined();
  });
});

describe('clearMemory', () => {
  it('empties the parsed fonts, unless told to keep them', async () => {
    const first = await render(letter, { fonts: fonts() });
    expect(fontMemory.size).toBe(2);
    clearMemory({ fonts: false });
    expect(fontMemory.size).toBe(2);
    clearMemory();
    expect(fontMemory.size).toBe(0);
    for (const options of [{}, { fonts: true }, { fonts: undefined }]) {
      await render(letter, { fonts: fonts() });
      expect(fontMemory.size).toBe(2);
      clearMemory(options);
      expect(fontMemory.size).toBe(0);
    }
    // A render after it reads the fonts again and gives its bytes.
    expect((await render(letter, { fonts: fonts() })).sha256).toBe(first.sha256);
    expect(fontMemory.misses).toBe(2);
  });

  it('empties every memory registered with it, with or without the fonts', () => {
    let cleared = 0;
    registerMemory('a probe of this test', () => {
      cleared += 1;
    });
    try {
      clearMemory();
      clearMemory({ fonts: false });
      expect(cleared).toBe(2);
    } finally {
      registerMemory('a probe of this test', () => {});
    }
  });

  it('refuses any other argument, and then empties nothing', async () => {
    await render(letter, { fonts: fonts() });
    const cases: [unknown, string, string][] = [
      [null, 'options', 'must be a plain object'],
      [[], 'options', 'must be a plain object'],
      ['fonts', 'options', 'must be a plain object'],
      [false, 'options', 'must be a plain object'],
      [new Map(), 'options', 'must be a plain object'],
      [{ font: false }, 'options.font', 'unknown option'],
      [{ fonts: false, text: false }, 'options.text', 'unknown option'],
      [{ [Symbol('fonts')]: false }, 'options.Symbol(fonts)', 'unknown option'],
      [{ fonts: 'no' }, 'options.fonts', 'must be true or false'],
      [{ fonts: null }, 'options.fonts', 'must be true or false'],
      [Object.defineProperty({}, 'fonts', { enumerable: true, get: () => { throw new Error('no'); } }), 'options.fonts', 'cannot be read'],
      [new Proxy({}, { ownKeys: () => { throw new Error('no'); } }), 'options', 'cannot be read'],
    ];
    for (const [options, path, message] of cases) {
      const error = refusal(() => clearMemory(options as never));
      expect([error.code, error.message, error.details]).toEqual(['DOCUMENT_INVALID', `${path}: ${message}`, { path }]);
      expect(fontMemory.size).toBe(2);
    }
  });
});
