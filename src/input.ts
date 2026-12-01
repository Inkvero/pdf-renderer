// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';

/** Bytes counted for every value of the tree, holes in arrays included. */
const VALUE_BYTES = 8;
/**
 * Objects and arrays the copy descends into, one inside the other. Far more than a valid document needs
 * (64 levels of blocks), and far less than would exhaust the stack of the validation that follows.
 */
const MAX_DEPTH = 1_000;
/** Values copied between two checkpoints. */
const CHECK_EVERY = 1_024;

/** UTF-8 length of a string; a lone surrogate counts as the 3 bytes of the replacement character. */
function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

const byteLength = (data: unknown): number => (data instanceof Uint8Array ? data.byteLength : 0);

type Container = Record<string, unknown> | unknown[];

/** An object or array being copied: its keys (`undefined` for an array) and the next one to copy. */
interface Frame {
  source: object;
  copy: Container;
  keys: string[] | undefined;
  length: number;
  next: number;
  /** Where the frame sits in its parent, for error paths. */
  key: string | number | undefined;
}

const pathOf = (stack: Frame[], last: string | number | undefined): string => {
  let path = '';
  for (const key of [...stack.map((frame) => frame.key), last]) {
    if (key === undefined) continue;
    path = typeof key === 'number' ? `${path}[${key}]` : path === '' ? key : `${path}.${key}`;
  }
  return path === '' ? '(document)' : path;
};

const set = (copy: Container, key: string | number, value: unknown): void => {
  // `__proto__` stays an own key, so validation still sees and refuses it.
  if (key === '__proto__') Object.defineProperty(copy, key, { value, enumerable: true, writable: true, configurable: true });
  else (copy as Record<string | number, unknown>)[key] = value;
};

/**
 * Measures the input of a render against `maxBytes` and copies the document tree, so that everything
 * after this works on plain data that was read exactly once: no getter or proxy runs again.
 *
 * The size is the byte length of every font and asset plus the size of the tree, counted as 8 bytes for
 * every value (object, array, string, number, boolean, null, and each hole in an array) plus the UTF-8
 * length of every string and object key. Counting stops as soon as the limit is passed, so a tree that
 * shares its parts many times over is never walked in full. Throws `LIMIT_EXCEEDED` past the limit and
 * `DOCUMENT_INVALID` for a tree that contains itself, nests deeper than 1,000 objects or cannot be read.
 */
export function readInput(
  document: unknown,
  fonts: readonly { data?: unknown }[],
  assets: unknown,
  maxBytes: number,
  checkpoint: () => void = () => {},
): { document: unknown; bytes: number } {
  let bytes = 0;
  const charge = (n: number): void => {
    bytes += n;
    if (bytes > maxBytes) {
      throw new RenderError('LIMIT_EXCEEDED', `the input is larger than ${maxBytes} bytes`, {
        limit: 'maxInputBytes',
        value: maxBytes,
      });
    }
  };
  for (const font of fonts) charge(byteLength(font?.data));
  if (typeof assets === 'object' && assets !== null) {
    for (const asset of Object.values(assets)) charge(byteLength((asset as { data?: unknown } | null)?.data));
  }

  const stack: Frame[] = [];
  const open = new Set<object>();
  let copied = 0;

  /** The copy of a value; objects and arrays are copied empty and filled once their frame is on the stack. */
  const enter = (value: unknown, key: string | number | undefined): unknown => {
    charge(VALUE_BYTES);
    if (typeof value === 'string') {
      // The UTF-8 length is at least the string length: a long string is refused before it is scanned.
      charge(Math.min(value.length, maxBytes + 1));
      charge(utf8Length(value) - value.length);
      return value;
    }
    if (typeof value !== 'object' || value === null) return value;
    const fail = (message: string): never => {
      throw new RenderError('DOCUMENT_INVALID', `${pathOf(stack, key)}: ${message}`, { path: pathOf(stack, key) });
    };
    if (open.has(value)) fail('contains itself');
    if (stack.length >= MAX_DEPTH) fail(`nested deeper than ${MAX_DEPTH} levels`);
    let frame: Frame;
    if (Array.isArray(value)) {
      const length = value.length;
      // Every slot counts, so a sparse array of huge length is refused before it is walked.
      if (length * VALUE_BYTES > maxBytes - bytes) charge(length * VALUE_BYTES);
      frame = { source: value, copy: new Array<unknown>(length), keys: undefined, length, next: 0, key };
    } else {
      const keys = Object.keys(value);
      if (keys.length * VALUE_BYTES > maxBytes - bytes) charge(keys.length * VALUE_BYTES);
      frame = { source: value, copy: {}, keys, length: keys.length, next: 0, key };
    }
    open.add(value);
    stack.push(frame);
    return frame.copy;
  };

  let root: unknown;
  let current: string | number | undefined;
  try {
    root = enter(document, undefined);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      if (frame.next === frame.length) {
        open.delete(frame.source);
        stack.pop();
        continue;
      }
      const index = frame.next;
      frame.next += 1;
      copied += 1;
      if (copied % CHECK_EVERY === 0) checkpoint();
      if (frame.keys) {
        const key = frame.keys[index]!;
        current = key;
        charge(utf8Length(key));
        set(frame.copy, key, enter((frame.source as Record<string, unknown>)[key], key));
      } else {
        current = index;
        if (index in frame.source) set(frame.copy, index, enter((frame.source as unknown[])[index], index));
        else charge(VALUE_BYTES);
      }
      current = undefined;
    }
  } catch (error) {
    if (error instanceof RenderError) throw error;
    // A getter or a proxy that throws, or an object that cannot be read at all.
    const path = pathOf(stack, current);
    throw new RenderError('DOCUMENT_INVALID', `${path}: cannot be read`, { path });
  }
  return { document: root, bytes };
}
