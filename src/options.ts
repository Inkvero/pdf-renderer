// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';
import type { FontInput } from './fonts.ts';

/** The limits of a render; documented on the public `Limits` type. */
export interface LimitValues {
  maxPages: number;
  maxInputBytes: number;
  maxGradientStops: number;
  maxGradients: number;
}

export const DEFAULT_LIMITS: LimitValues = {
  maxPages: 200,
  maxInputBytes: 8_000_000,
  maxGradientStops: 20_000,
  maxGradients: 3_000,
};

/** The assets as read: entries that look like `{ type, data }` copied, anything else kept for `resolveAssets` to refuse. */
export type AssetsSnapshot = Record<string, unknown> | unknown;

/** Everything a render takes from the caller's options, each field read exactly once. */
export interface OptionsSnapshot {
  signal: AbortSignal | undefined;
  timeoutMs: number | undefined;
  limits: LimitValues;
  fonts: FontInput[];
  assets: AssetsSnapshot;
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
  const shaped = read('signal', () => {
    const signal = value as { addEventListener?: unknown } | null;
    return typeof signal === 'object' && signal !== null && typeof signal.addEventListener === 'function';
  });
  if (!shaped) throw invalid('signal', 'must be an AbortSignal');
  let aborted: unknown;
  try {
    aborted = (value as { aborted?: unknown }).aborted;
  } catch {
    aborted = true;
  }
  if (aborted === true) throw new RenderError('ABORTED', 'the render was aborted');
  if (aborted !== false) throw invalid('signal', 'must be an AbortSignal');
  return value as AbortSignal;
}

function readTimeout(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid('timeoutMs', 'must be a finite number greater than 0');
  }
  return value;
}

/** The limits with the defaults filled in: own fields of a plain object, each a whole number of at least 0. */
function readLimits(value: unknown): LimitValues {
  const limits = { ...DEFAULT_LIMITS };
  if (value === undefined) return limits;
  const keys = read('limits', () => {
    const prototype: unknown = isRecord(value) ? Object.getPrototypeOf(value) : undefined;
    return prototype === Object.prototype || prototype === null ? Object.keys(value as object) : undefined;
  });
  if (keys === undefined) throw invalid('limits', 'must be a plain object');
  for (const key of keys) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) throw invalid(`limits.${key}`, 'unknown limit');
    const limit = read(`limits.${key}`, () => (value as Record<string, unknown>)[key]);
    if (limit === undefined) continue;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
      throw invalid(`limits.${key}`, 'must be a whole number of at least 0');
    }
    limits[key as keyof LimitValues] = limit;
  }
  return limits;
}

/** Each font entry copied, its bytes kept by reference. */
function readFonts(value: unknown): FontInput[] {
  const length = read('fonts', () => (Array.isArray(value) ? (value as unknown[]).length : undefined));
  if (length === undefined) throw invalid('fonts', 'must be a list of fonts');
  const fonts: FontInput[] = [];
  for (let i = 0; i < length; i += 1) {
    const path = `fonts[${i}]`;
    const entry = read(path, () => {
      const font: unknown = (value as unknown[])[i];
      return isRecord(font) ? font : undefined;
    });
    if (entry === undefined) throw invalid(path, 'must be { family, weight, style, data }');
    const family = read(`${path}.family`, () => entry.family);
    if (typeof family !== 'string') throw invalid(`${path}.family`, 'must be a string');
    const weight = read(`${path}.weight`, () => entry.weight);
    if (weight !== 400 && weight !== 600 && weight !== 700) throw invalid(`${path}.weight`, 'must be 400, 600 or 700');
    const style = read(`${path}.style`, () => entry.style);
    if (style !== 'normal' && style !== 'italic') throw invalid(`${path}.style`, 'must be "normal" or "italic"');
    const data = read(`${path}.data`, () => entry.data);
    if (!(data instanceof Uint8Array)) throw invalid(`${path}.data`, 'must be a Uint8Array');
    fonts.push({ family, weight, style, data });
  }
  return fonts;
}

/** Each asset entry that is an object copied as `{ type, data }`; its bytes kept by reference. */
function readAssets(value: unknown): AssetsSnapshot {
  const names = read('assets', () => (isRecord(value) ? Object.keys(value) : undefined));
  if (names === undefined) return value;
  const assets = Object.create(null) as Record<string, unknown>;
  for (const name of names) {
    const path = `assets.${name}`;
    const entry = read(path, () => {
      const asset: unknown = (value as Record<string, unknown>)[name];
      return { asset, record: isRecord(asset) };
    });
    if (!entry.record) {
      assets[name] = entry.asset;
      continue;
    }
    const asset = entry.asset as Record<string, unknown>;
    const type = read(`${path}.type`, () => asset.type);
    const data = read(`${path}.data`, () => asset.data);
    assets[name] = { type, data };
  }
  return assets;
}

/**
 * Reads the options once, in this order: the signal (an aborted one stops here with `ABORTED`), the time
 * limit, the limits, the fonts and the assets. Nothing after this reads the caller's objects again, except
 * `signal.aborted`. Whatever cannot be read is `DOCUMENT_INVALID` with the path of the field.
 */
export function readOptions(options: unknown): OptionsSnapshot {
  const ok = read('options', () => isRecord(options));
  if (!ok) throw invalid('options', 'must be an object');
  const o = options as Record<string, unknown>;
  const signal = readSignal(read('signal', () => o.signal));
  const timeoutMs = readTimeout(read('timeoutMs', () => o.timeoutMs));
  const limits = readLimits(read('limits', () => o.limits));
  const fonts = readFonts(read('fonts', () => o.fonts));
  const assets = readAssets(read('assets', () => o.assets));
  return { signal, timeoutMs, limits, fonts, assets };
}
