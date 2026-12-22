// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';
import { copiesOfLength, sameBytes } from './font-key.ts';
import { MAX_FALLBACK_FONTS } from './fonts.ts';
import type { FontInput } from './fonts.ts';

/** The limits of a render; documented on the public `Limits` type. */
export interface LimitValues {
  maxPages: number;
  maxInputBytes: number;
  maxGradientStops: number;
  maxGradients: number;
  maxImagePixels: number;
  maxDocumentImagePixels: number;
  maxPathSegments: number;
  maxShapedCharacters: number;
  maxItems: number;
}

export const DEFAULT_LIMITS: LimitValues = {
  maxPages: 200,
  maxInputBytes: 8_000_000,
  maxGradientStops: 20_000,
  maxGradients: 3_000,
  maxImagePixels: 2048 * 2048,
  maxDocumentImagePixels: 2 * 2048 * 2048,
  maxPathSegments: 250_000,
  maxShapedCharacters: 5_000_000,
  maxItems: 30_000,
};

/** The most fonts a render takes. */
const MAX_FONTS = 64;
/** The most assets a render takes. */
const MAX_ASSETS = 256;

/** An asset as the render uses it: plain, with a private copy of its bytes. */
export interface AssetInput {
  type: 'png' | 'svg';
  data: Uint8Array;
}

/**
 * Everything a render takes from the caller's options, each field read exactly once, with private copies
 * of all font and asset bytes (for a font, possibly the equal copy an earlier render made; see `fontBytes`).
 * Nothing in it is an object of the caller's, except the signal.
 */
export interface OptionsSnapshot {
  signal: AbortSignal | undefined;
  timeoutMs: number | undefined;
  limits: LimitValues;
  fonts: FontInput[];
  /** The families of the fallback fonts, in order; none twice. */
  fallbackFonts: string[];
  assets: Record<string, AssetInput>;
  /** Whether the render may use and add to the parsed fonts kept across renders. */
  rememberFonts: boolean;
  /** Whether the render may use and add to the shaped texts kept across renders; `false` unless set. */
  rememberText: boolean;
  /** Whether the render may use and add to the pictures kept across renders; `false` unless set. */
  rememberPictures: boolean;
  /** The most pixels per inch a PNG picture is embedded with, a whole number from 72 to 1,200; `undefined` unless set. */
  maxImageResolution: number | undefined;
  /** The bytes of all fonts and assets, counted against `limits.maxInputBytes`. */
  inputBytes: number;
}

const invalid = (path: string, message: string): RenderError =>
  new RenderError('DOCUMENT_INVALID', `${path}: ${message}`, { path });

/** Runs `get`; whatever it throws that is not a `RenderError` (a getter, a proxy trap) is `DOCUMENT_INVALID` at `path`. */
function read<T>(path: string, get: () => T): T {
  try {
    return get();
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw invalid(path, 'cannot be read');
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A plain object: not an array, with `Object.prototype` or no prototype. A proxy is judged by its target. */
const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** The fields of the options; any other key is refused, so that a misspelt one cannot drop a bound. */
const OPTION_KEYS = ['fonts', 'fallbackFonts', 'assets', 'signal', 'timeoutMs', 'limits', 'rememberFonts', 'rememberText', 'rememberPictures', 'maxImageResolution'];

const tooMany = (limit: 'maxFonts' | 'maxAssets', value: number): RenderError =>
  new RenderError('LIMIT_EXCEEDED', `more than ${value} ${limit === 'maxFonts' ? 'fonts' : 'assets'}`, { limit, value });

// The built-in accessors and methods of typed arrays, taken once, so that an object cannot override them
// with its own properties: they read the internal slots, and refuse anything that is not a typed array.
const TypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const builtIn = (name: string | symbol): PropertyDescriptor => Object.getOwnPropertyDescriptor(TypedArrayPrototype, name)!;
const kindOf = builtIn(Symbol.toStringTag).get! as (this: unknown) => string | undefined;
const lengthOf = builtIn('byteLength').get! as (this: unknown) => number;
const copyInto = builtIn('set').value as (this: Uint8Array, source: unknown) => void;
const bufferOf = builtIn('buffer').get! as (this: unknown) => ArrayBufferLike;
const offsetOf = builtIn('byteOffset').get! as (this: unknown) => number;

/** Running total of font and asset bytes against `maxInputBytes`. */
interface ByteBudget {
  used: number;
  max: number;
}

/** Counts `length` bytes against the budget, before anything is copied. */
function count(budget: ByteBudget, length: number): void {
  budget.used += length;
  if (budget.used > budget.max) {
    throw new RenderError('LIMIT_EXCEEDED', `the input is larger than ${budget.max} bytes`, { limit: 'maxInputBytes', value: budget.max });
  }
}

/**
 * A private copy of a `Uint8Array` (a subclass, a `Buffer` or a view of shared or resizable memory too),
 * counted against the budget before it is copied; `undefined` for anything else. The length is read with
 * the built-in accessor, so an own `byteLength` cannot hide bytes, and the copy has exactly that length.
 */
function copyBytes(value: unknown, budget: ByteBudget, path: string): Uint8Array | undefined {
  if (kindOf.call(value) !== 'Uint8Array') return undefined;
  const length = lengthOf.call(value);
  count(budget, length);
  const copy = new Uint8Array(length);
  try {
    copyInto.call(copy, value);
  } catch {
    throw invalid(path, 'changed while it was read');
  }
  if (lengthOf.call(value) !== length) throw invalid(path, 'changed while it was read');
  return copy;
}

/** The bytes of the font files are compared in pieces of this many bytes. */
const COMPARED_PIECE = 65_536;

/**
 * The bytes of a font file as `copyBytes` gives them, with the same checks in the same order, but taken from a
 * private copy that an earlier render hashed (`copiesOfLength`) when the bytes are equal, so that the file is
 * neither copied nor hashed again. The caller's array is read once, piece by piece, each piece copied before it
 * is compared: the result holds exactly the bytes read, as a copy would. When no kept copy is equal, the bytes
 * read so far and the rest of the array make a new copy. A kept copy is never written. Each copy goes to one
 * font of a render at most (`taken`): two fonts of one file each get an array of their own, as with `copyBytes`,
 * since the writer tells the fonts it draws apart by their arrays.
 */
function fontBytes(value: unknown, budget: ByteBudget, path: string, taken: Set<Uint8Array>): Uint8Array | undefined {
  if (kindOf.call(value) !== 'Uint8Array') return undefined;
  const length = lengthOf.call(value);
  let candidates = length > 0 ? copiesOfLength(length).filter((copy) => !taken.has(copy)) : [];
  if (candidates.length === 0) return copyBytes(value, budget, path);
  count(budget, length);
  const changed = (): RenderError => invalid(path, 'changed while it was read');
  // Views of the caller's memory made with the built-in accessors, so that no code of the caller runs.
  const view = (from: number, size: number): Uint8Array => {
    try {
      return new Uint8Array(bufferOf.call(value), offsetOf.call(value) + from, size);
    } catch {
      throw changed();
    }
  };
  const piece = new Uint8Array(Math.min(length, COMPARED_PIECE));
  for (let at = 0; at < length; at += piece.length) {
    const size = Math.min(piece.length, length - at);
    const read = size === piece.length ? piece : piece.subarray(0, size);
    try {
      copyInto.call(read, view(at, size));
    } catch {
      throw changed();
    }
    const equal = candidates.filter((candidate) => sameBytes(read, candidate.subarray(at, at + size)));
    if (equal.length === 0) {
      // The bytes before this piece were read equal to every candidate left; the rest is read once, as a copy.
      const copy = new Uint8Array(length);
      copy.set(candidates[0]!.subarray(0, at));
      copy.set(read, at);
      if (at + size < length) {
        try {
          copyInto.call(copy.subarray(at + size), view(at + size, length - at - size));
        } catch {
          throw changed();
        }
      }
      if (lengthOf.call(value) !== length) throw changed();
      return copy;
    }
    candidates = equal;
  }
  if (lengthOf.call(value) !== length) throw changed();
  taken.add(candidates[0]!);
  return candidates[0];
}

/**
 * Whether a signal is aborted. A signal whose `aborted` cannot be read stops the render as well: it must
 * never let an untyped error through or let the render go on unchecked.
 */
export function isAborted(signal: { aborted?: unknown }): boolean {
  try {
    return signal.aborted === true;
  } catch {
    return true;
  }
}

/** An `AbortSignal`, recognised by its shape so that one from another realm or library is accepted too. */
function readSignal(value: unknown): AbortSignal | undefined {
  if (value === undefined) return undefined;
  const shaped = read('options.signal', () => {
    const signal = value as { addEventListener?: unknown } | null;
    return typeof signal === 'object' && signal !== null && typeof signal.addEventListener === 'function';
  });
  if (!shaped) throw invalid('options.signal', 'must be an AbortSignal');
  let aborted: unknown;
  try {
    aborted = (value as { aborted?: unknown }).aborted;
  } catch {
    aborted = true;
  }
  if (aborted === true) throw new RenderError('ABORTED', 'the render was aborted');
  if (aborted !== false) throw invalid('options.signal', 'must be an AbortSignal');
  return value as AbortSignal;
}

function readTimeout(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid('options.timeoutMs', 'must be a finite number greater than 0');
  }
  return value;
}

/** The limits with the defaults filled in: own fields of a plain object, each a whole number of at least 0. */
function readLimits(value: unknown): LimitValues {
  const limits = { ...DEFAULT_LIMITS };
  if (value === undefined) return limits;
  const keys = read('options.limits', () => (isPlain(value) ? Object.keys(value) : undefined));
  if (keys === undefined) throw invalid('options.limits', 'must be a plain object');
  for (const key of keys) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) throw invalid(`options.limits.${key}`, 'unknown limit');
    const limit = read(`options.limits.${key}`, () => (value as Record<string, unknown>)[key]);
    if (limit === undefined) continue;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
      throw invalid(`options.limits.${key}`, 'must be a whole number of at least 0');
    }
    limits[key as keyof LimitValues] = limit;
  }
  return limits;
}

/** Each font entry copied, with a private copy of its bytes. At most `MAX_FONTS`, checked before any is read. */
function readFonts(value: unknown, budget: ByteBudget): FontInput[] {
  const length = read('options.fonts', () => (Array.isArray(value) ? ((value as unknown[]).length as unknown) : undefined));
  if (typeof length !== 'number' || Number.isNaN(length) || length < 0) throw invalid('options.fonts', 'must be a list of fonts');
  if (length > MAX_FONTS) throw tooMany('maxFonts', MAX_FONTS);
  if (!Number.isInteger(length)) throw invalid('options.fonts', 'must be a list of fonts');
  const fonts: FontInput[] = [];
  const taken = new Set<Uint8Array>();
  for (let i = 0; i < length; i += 1) {
    const path = `options.fonts[${i}]`;
    const entry = read(path, () => {
      const list = value as unknown[];
      const font: unknown = i in list ? list[i] : undefined;
      return isPlain(font) ? font : undefined;
    });
    if (entry === undefined) throw invalid(path, 'must be { family, weight, style, data }');
    const family = read(`${path}.family`, () => entry.family);
    if (typeof family !== 'string') throw invalid(`${path}.family`, 'must be a string');
    const weight = read(`${path}.weight`, () => entry.weight);
    if (weight !== 400 && weight !== 600 && weight !== 700) throw invalid(`${path}.weight`, 'must be 400, 600 or 700');
    const style = read(`${path}.style`, () => entry.style);
    if (style !== 'normal' && style !== 'italic') throw invalid(`${path}.style`, 'must be "normal" or "italic"');
    const data = read(`${path}.data`, () => fontBytes(entry.data, budget, `${path}.data`, taken));
    if (data === undefined) throw invalid(`${path}.data`, 'must be a Uint8Array');
    fonts.push({ family, weight, style, data });
  }
  return fonts;
}

/**
 * The families of the fallback fonts: absent, or a list of at most `MAX_FALLBACK_FONTS` strings, none twice;
 * the count is checked before any entry is read. Whether each is a registered family is for the font book.
 */
function readFallbackFonts(value: unknown): string[] {
  if (value === undefined) return [];
  const length = read('options.fallbackFonts', () => (Array.isArray(value) ? ((value as unknown[]).length as unknown) : undefined));
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0) throw invalid('options.fallbackFonts', 'must be a list of font families');
  if (length > MAX_FALLBACK_FONTS) throw invalid('options.fallbackFonts', `must name at most ${MAX_FALLBACK_FONTS} font families`);
  const families: string[] = [];
  for (let i = 0; i < length; i += 1) {
    const path = `options.fallbackFonts[${i}]`;
    const family = read(path, () => (value as unknown[])[i]);
    if (typeof family !== 'string') throw invalid(path, 'must be a string, the family of a registered font');
    if (families.includes(family)) throw invalid(path, 'is named twice');
    families.push(family);
  }
  return families;
}

const ASSET_SHAPE = 'must be { type: "png" | "svg", data: Uint8Array }';

const malformedAsset = (name: string): RenderError =>
  new RenderError('ASSET_INVALID', `asset "${name}": ${ASSET_SHAPE}`, { asset: name, reason: ASSET_SHAPE });

/**
 * Each asset copied as `{ type, data }` with a private copy of its bytes. `assets` and each entry must be
 * plain objects (`DOCUMENT_INVALID`); an entry of the wrong shape is `ASSET_INVALID` naming it. At most
 * `MAX_ASSETS`, checked before any is read.
 */
function readAssets(value: unknown, budget: ByteBudget): Record<string, AssetInput> {
  const assets = Object.create(null) as Record<string, AssetInput>;
  if (value === undefined) return assets;
  const names = read('options.assets', () => (isPlain(value) ? Object.keys(value) : undefined));
  if (names === undefined) throw invalid('options.assets', 'must be a plain object of named assets');
  if (names.length > MAX_ASSETS) throw tooMany('maxAssets', MAX_ASSETS);
  for (const name of names) {
    const path = `options.assets.${name}`;
    const entry = read(path, () => {
      const asset: unknown = (value as Record<string, unknown>)[name];
      return { asset, plain: isPlain(asset) };
    });
    if (!entry.plain) {
      // Arrays, class instances and the like are refused unread; anything else simply has the wrong shape.
      if (typeof entry.asset === 'object' && entry.asset !== null) throw invalid(path, 'must be a plain object');
      throw malformedAsset(name);
    }
    const asset = entry.asset as Record<string, unknown>;
    const type = read(`${path}.type`, () => asset.type);
    if (type !== 'png' && type !== 'svg') throw malformedAsset(name);
    const data = read(`${path}.data`, () => copyBytes(asset.data, budget, `${path}.data`));
    if (data === undefined) throw malformedAsset(name);
    assets[name] = { type, data };
  }
  return assets;
}

/** One of the options `remember...`: absent, `true` or `false`; absent is `fallback`. */
function readSwitch(o: Record<string, unknown>, key: 'rememberFonts' | 'rememberText' | 'rememberPictures', fallback: boolean): boolean {
  const value = read(`options.${key}`, () => o[key]);
  if (value !== undefined && typeof value !== 'boolean') throw invalid(`options.${key}`, 'must be true or false');
  return value ?? fallback;
}

/** The fewest and the most pixels per inch `maxImageResolution` may ask for. */
const MIN_RESOLUTION = 72;
const MAX_RESOLUTION = 1200;

/** `maxImageResolution`: absent, or a whole number from `MIN_RESOLUTION` to `MAX_RESOLUTION`. */
function readResolution(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_RESOLUTION || value > MAX_RESOLUTION) {
    throw invalid('options.maxImageResolution', `must be a whole number from ${MIN_RESOLUTION} to ${MAX_RESOLUTION}`);
  }
  return value;
}

/**
 * Refuses keys other than the ten options, then reads the options once, in this order: the signal (an aborted one stops here with `ABORTED`), the time
 * limit, the limits, then the fonts, the fallback font families, the assets, `rememberFonts`, `rememberText`, `rememberPictures` and
 * `maxImageResolution`, the counts of the fonts and assets bounded before any entry is read and their bytes counted against `maxInputBytes` before they
 * are copied. Nothing after this reads the caller's objects again, except `signal.aborted`. Whatever cannot be read is `DOCUMENT_INVALID` with the
 * path of the field.
 */
export function readOptions(options: unknown): OptionsSnapshot {
  const ok = read('options', () => isPlain(options));
  if (!ok) throw invalid('options', 'must be a plain object');
  const o = options as Record<string, unknown>;
  // All own keys, symbols and non-enumerable ones included: none of them may stand for a misspelt option.
  for (const key of read('options', () => Reflect.ownKeys(o))) {
    if (typeof key === 'symbol' || !OPTION_KEYS.includes(key)) throw invalid(`options.${String(key)}`, 'unknown option');
  }
  const signal = readSignal(read('options.signal', () => o.signal));
  const timeoutMs = readTimeout(read('options.timeoutMs', () => o.timeoutMs));
  const limits = readLimits(read('options.limits', () => o.limits));
  const budget: ByteBudget = { used: 0, max: limits.maxInputBytes };
  const fonts = readFonts(read('options.fonts', () => o.fonts), budget);
  const fallbackFonts = readFallbackFonts(read('options.fallbackFonts', () => o.fallbackFonts));
  const assets = readAssets(read('options.assets', () => o.assets), budget);
  const rememberFonts = readSwitch(o, 'rememberFonts', true);
  const rememberText = readSwitch(o, 'rememberText', false);
  const rememberPictures = readSwitch(o, 'rememberPictures', false);
  const maxImageResolution = readResolution(read('options.maxImageResolution', () => o.maxImageResolution));
  return { signal, timeoutMs, limits, fonts, fallbackFonts, assets, rememberFonts, rememberText, rememberPictures, maxImageResolution, inputBytes: budget.used };
}

/** What `checkAsset` takes from its caller: the bytes, copied, and its three options. */
export interface CheckSnapshot {
  data: Uint8Array;
  signal: AbortSignal | undefined;
  timeoutMs: number | undefined;
  maxImagePixels: number;
}

/** The fields of the options of `checkAsset`. */
const CHECK_OPTION_KEYS = ['maxImagePixels', 'timeoutMs', 'signal'];

/**
 * Reads the input of `checkAsset` once, as `readOptions` reads that of a render: the options must be absent or
 * a plain object with no other keys, read in the order signal (an aborted one stops here with `ABORTED`),
 * time limit, `maxImagePixels` (a whole number of at least 0, as a limit); then the bytes, which must be a
 * `Uint8Array`, are counted against the default `maxInputBytes`, as a render counts every asset, and copied.
 * Whatever is malformed is `DOCUMENT_INVALID` with its path: `options`, `options.<key>` or `data`.
 */
export function readCheckOptions(data: unknown, options: unknown): CheckSnapshot {
  let o: Record<string, unknown> = {};
  if (options !== undefined) {
    const ok = read('options', () => isPlain(options));
    if (!ok) throw invalid('options', 'must be a plain object');
    o = options as Record<string, unknown>;
    for (const key of read('options', () => Reflect.ownKeys(o))) {
      if (typeof key === 'symbol' || !CHECK_OPTION_KEYS.includes(key)) throw invalid(`options.${String(key)}`, 'unknown option');
    }
  }
  const signal = readSignal(read('options.signal', () => o.signal));
  const timeoutMs = readTimeout(read('options.timeoutMs', () => o.timeoutMs));
  const pixels = read('options.maxImagePixels', () => o.maxImagePixels);
  let maxImagePixels = DEFAULT_LIMITS.maxImagePixels;
  if (pixels !== undefined) {
    if (typeof pixels !== 'number' || !Number.isInteger(pixels) || pixels < 0) {
      throw invalid('options.maxImagePixels', 'must be a whole number of at least 0');
    }
    maxImagePixels = pixels;
  }
  const copy = copyBytes(data, { used: 0, max: DEFAULT_LIMITS.maxInputBytes }, 'data');
  if (copy === undefined) throw invalid('data', 'must be a Uint8Array');
  return { data: copy, signal, timeoutMs, maxImagePixels };
}

/** What `createTextChecker` takes from its caller: the options of a render, without assets and the options about texts and pictures it has no use for. */
export type CheckerSnapshot = Omit<OptionsSnapshot, 'assets' | 'rememberText' | 'rememberPictures' | 'maxImageResolution'>;

/** The options of a render that `createTextChecker` refuses: a checker shapes no text and reads no picture. */
const NOT_FOR_CHECKER = ['assets', 'rememberText', 'rememberPictures', 'maxImageResolution'];

/**
 * The fields of the options of `createTextChecker`: those of a render but `assets`, `rememberText`, `rememberPictures`
 * and `maxImageResolution`, since a checker shapes no text and reads no picture.
 */
const CHECKER_OPTION_KEYS = OPTION_KEYS.filter((key) => !NOT_FOR_CHECKER.includes(key));

/**
 * Reads the options of `createTextChecker` once, with the readers of `readOptions` and in its order: keys other than
 * its six options are refused (`assets`, `rememberText`, `rememberPictures` and `maxImageResolution` too), then the
 * signal (an aborted one stops here with `ABORTED`), the time limit, the limits, the fonts, the fallback font
 * families and `rememberFonts`, the font bytes counted against `maxInputBytes` before they are copied. Whatever
 * cannot be read is `DOCUMENT_INVALID` with the path of the field.
 */
export function readCheckerOptions(options: unknown): CheckerSnapshot {
  const ok = read('options', () => isPlain(options));
  if (!ok) throw invalid('options', 'must be a plain object');
  const o = options as Record<string, unknown>;
  for (const key of read('options', () => Reflect.ownKeys(o))) {
    if (typeof key === 'symbol' || !CHECKER_OPTION_KEYS.includes(key)) throw invalid(`options.${String(key)}`, 'unknown option');
  }
  const signal = readSignal(read('options.signal', () => o.signal));
  const timeoutMs = readTimeout(read('options.timeoutMs', () => o.timeoutMs));
  const limits = readLimits(read('options.limits', () => o.limits));
  const budget: ByteBudget = { used: 0, max: limits.maxInputBytes };
  const fonts = readFonts(read('options.fonts', () => o.fonts), budget);
  const fallbackFonts = readFallbackFonts(read('options.fallbackFonts', () => o.fallbackFonts));
  const rememberFonts = readSwitch(o, 'rememberFonts', true);
  return { signal, timeoutMs, limits, fonts, fallbackFonts, rememberFonts, inputBytes: budget.used };
}

/** What one text check takes from its options: the signal and the time limit, and the style and language as given. */
export interface TextCheckSnapshot {
  signal: AbortSignal | undefined;
  timeoutMs: number | undefined;
  style: unknown;
  lang: unknown;
}

/** The fields of the options of a text check. */
const TEXT_CHECK_OPTION_KEYS = ['style', 'lang', 'signal', 'timeoutMs'];

/**
 * Reads the options of a text check once, as `readOptions` reads those of a render: a plain object with no other
 * keys, read in the order signal (an aborted one stops here with `ABORTED`), time limit, `style`, `lang`. The style
 * and the language are taken as they are, to be copied with the paragraph (`readInput`) and checked with it
 * (`checkTextInput`). Whatever is malformed is `DOCUMENT_INVALID` with its path: `options` or `options.<key>`.
 */
export function readTextCheckOptions(options: unknown): TextCheckSnapshot {
  const ok = read('options', () => isPlain(options));
  if (!ok) throw invalid('options', 'must be a plain object');
  const o = options as Record<string, unknown>;
  for (const key of read('options', () => Reflect.ownKeys(o))) {
    if (typeof key === 'symbol' || !TEXT_CHECK_OPTION_KEYS.includes(key)) throw invalid(`options.${String(key)}`, 'unknown option');
  }
  const signal = readSignal(read('options.signal', () => o.signal));
  const timeoutMs = readTimeout(read('options.timeoutMs', () => o.timeoutMs));
  const style = read('options.style', () => o.style);
  const lang = read('options.lang', () => o.lang);
  return { signal, timeoutMs, style, lang };
}
