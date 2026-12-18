// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';

/**
 * What renders keep across renders in this thread, by name, each with what empties it. Each memory registers itself
 * when the module that holds it is loaded: `fonts` for the parsed fonts, and one name for each memory beside it.
 */
const memories = new Map<string, () => void>();

/**
 * Makes `clear` one of the memories that `clearMemory` empties, under `name`. `fonts` names the parsed fonts, the
 * one memory that `clearMemory({ fonts: false })` leaves as it is. A name registered again replaces the earlier one.
 * @internal
 */
export function registerMemory(name: string, clear: () => void): void {
  memories.set(name, clear);
}

const invalid = (path: string, message: string): RenderError => new RenderError('DOCUMENT_INVALID', `${path}: ${message}`, { path });

/**
 * Whether the parsed fonts are to be emptied too: `options` is absent, or a plain object whose only key is `fonts`,
 * absent or a boolean. Read once; anything else, and anything that cannot be read, is `DOCUMENT_INVALID` with its path.
 */
function readClearOptions(options: unknown): boolean {
  if (options === undefined) return true;
  let keys: (string | symbol)[];
  try {
    const prototype: unknown = typeof options === 'object' && options !== null && !Array.isArray(options) ? Object.getPrototypeOf(options) : undefined;
    if (prototype !== Object.prototype && prototype !== null) throw invalid('options', 'must be a plain object');
    keys = Reflect.ownKeys(options as object);
  } catch (error) {
    if (error instanceof RenderError) throw error;
    throw invalid('options', 'cannot be read');
  }
  for (const key of keys) if (key !== 'fonts') throw invalid(`options.${String(key)}`, 'unknown option');
  let fonts: unknown;
  try {
    fonts = (options as { fonts?: unknown }).fonts;
  } catch {
    throw invalid('options.fonts', 'cannot be read');
  }
  if (fonts !== undefined && typeof fonts !== 'boolean') throw invalid('options.fonts', 'must be true or false');
  return fonts ?? true;
}

/**
 * Empties what renders keep across renders in this thread: the parsed fonts (`rememberFonts`), the shaped texts
 * (`rememberText`) and the pictures (`rememberPictures`). With `{ fonts: false }`, the parsed fonts stay and the rest
 * is emptied. Renders under way are not changed in their result; they keep for later renders what they read after
 * it, but pictures, which are kept again only by renders started after the call. Each worker thread, and each copy
 * of the package loaded in a process, has memories of its own.
 *
 * `options` must be absent or a plain object with no other key than `fonts`, `true`, `false` or absent; anything
 * else throws `RenderError('DOCUMENT_INVALID', ..., { path })`, with the path `options` or `options.<key>`, and
 * empties nothing.
 */
export function clearMemory(options?: { fonts?: boolean }): void {
  const fonts = readClearOptions(options);
  for (const [name, clear] of memories) if (fonts || name !== 'fonts') clear();
}
