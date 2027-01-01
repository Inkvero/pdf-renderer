// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';
import type { Block, DocumentNode } from './tree.ts';
import { mm } from './units.ts';

type Obj = Record<string, unknown>;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TEXT_KEYS = ['font', 'size', 'weight', 'italic', 'color', 'features', 'lang'];
const PARAGRAPH_KEYS = [...TEXT_KEYS, 'lineHeight', 'align', 'spaceAfter', 'hyphenate'];
const ALIGNS = ['left', 'right', 'center'];
const AUTO_SHRINKS = ['proportional', 'fair'];
const VALIGNS = ['top', 'middle', 'bottom'];
/** Levels of blocks inside each other: a block in a group in a box is three levels deep. */
const MAX_NESTING = 64;
/** The largest length, in points: the largest page side PDF/A allows (200 inches). */
const MAX_LENGTH = 14_400;
/** The widest line a table's `rules` may ask for, in points. */
const MAX_RULE_WIDTH = 10;
/** The side of a checkbox square when `size` is not given; a drop may be at most the side. */
const SQUARE_SIZE = mm(4);
/** The smallest page side PDF/A allows, in points. */
const MIN_PAGE = 3;
const MIN_FONT_SIZE = 0.1;
const MAX_FONT_SIZE = 2_000;
/** The smallest line height, in points or `em`. */
const MIN_LINE_HEIGHT = 0.1;
/** The largest multiple of the font size a `Size` may be. */
const MAX_EM = 100;
const MAX_FR = 1_000;
const MAX_KEEP_LAST_ROWS = 1_000;
const MAX_QUIET_ZONE = 100;
/** The most items a `choices` block may have. */
const MAX_CHOICES = 100;
/** The longest string PDF/A allows, in bytes as the PDF holds it. */
const MAX_STRING_BYTES = 32_767;
/** The longest language tag, in characters. */
const MAX_LANG = 64;
/**
 * A language tag: a primary subtag of 2 or 3 letters, then subtags of 1 to 8 letters or digits, joined by
 * hyphens. A strict subset of BCP 47 (RFC 5646): tags that start with `x-` or `i-` are not accepted.
 */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

interface Enclosing {
  /** The blocks enclosing the one being checked: their number is the nesting depth. */
  blocks: Set<object>;
  /** Called for every block checked; may throw to stop. */
  checkpoint: () => void;
}

/** The path last about to be read, named when reading it throws (a getter or a proxy in the tree). */
let reading = '';

/**
 * The checkpoint of the validation under way, set by `checkTree` and `checkTextInput` for as long as they run, which is
 * synchronous. Each puts back the one it found, so a validation started from inside another (a signal's `aborted`
 * getter that renders or checks) leaves the outer one its own checkpoint.
 */
let tick: () => void = () => {};

function fail(path: string, message: string): never {
  throw new RenderError('DOCUMENT_INVALID', `${path}: ${message}`, { path });
}

function join(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Requires a plain object whose own keys are all in `allowed`. */
function object(value: unknown, path: string, allowed: readonly string[]): Obj {
  reading = path;
  if (!isObject(value)) fail(path === '' ? '(document)' : path, 'must be an object');
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) fail(join(path, key), 'key is not allowed');
    if (!allowed.includes(key)) fail(join(path, key), 'unknown key');
  }
  return value;
}

function has(o: Obj, key: string): boolean {
  return Object.hasOwn(o, key) && o[key] !== undefined;
}

function required(o: Obj, key: string, path: string): unknown {
  reading = join(path, key);
  if (!has(o, key)) fail(join(path, key), 'is required');
  return o[key];
}

function str(value: unknown, path: string, nonEmpty = false): string {
  if (typeof value !== 'string') fail(path, 'must be a string');
  if (nonEmpty && value === '') fail(path, 'must not be empty');
  return value;
}

function num(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'must be a finite number');
  return value;
}

/** A number from `min` to `max`. */
function between(value: unknown, path: string, min: number, max: number): number {
  const n = num(value, path);
  if (n < min || n > max) fail(path, `must be from ${min} to ${max}`);
  return n;
}

/** A number greater than 0 and at most `max`. */
function positive(value: unknown, path: string, max: number): number {
  const n = num(value, path);
  if (n <= 0 || n > max) fail(path, `must be greater than 0 and at most ${max}`);
  return n;
}

/** A whole number from 0 to `max`. */
function wholeNumber(value: unknown, path: string, max: number): number {
  const n = num(value, path);
  if (!Number.isInteger(n) || n < 0 || n > max) fail(path, `must be a whole number from 0 to ${max}`);
  return n;
}

/** A length in points, from 0 to `MAX_LENGTH`. */
const length = (value: unknown, path: string): number => between(value, path, 0, MAX_LENGTH);

/**
 * The bytes of a string as pdfkit writes it into the PDF: one byte per character when every code unit is
 * ASCII, otherwise UTF-16 with a byte order mark.
 */
const pdfStringBytes = (value: string): number => (/[\u0080-\uffff]/.test(value) ? 2 + 2 * value.length : value.length);

/** A string that PDF/A allows as a PDF string: at most `MAX_STRING_BYTES` bytes as written. */
function pdfString(value: unknown, path: string, nonEmpty = false): string {
  const s = str(value, path, nonEmpty);
  if (pdfStringBytes(s) > MAX_STRING_BYTES) {
    fail(path, `must be at most ${MAX_STRING_BYTES} bytes as written into the PDF (${MAX_STRING_BYTES} ASCII characters, or 16382 UTF-16 code units when it has any other character)`);
  }
  return s;
}

/** The most keys `meta.custom` may have. */
const MAX_CUSTOM_KEYS = 32;
/** The longest value of `meta.custom`, in UTF-16 code units. */
const MAX_CUSTOM_VALUE = 4_096;
/** The most bytes the keys and values of `meta.custom` may take together, in UTF-8. */
const MAX_CUSTOM_BYTES = 16_384;
/** A key of `meta.custom`: 1 to 64 ASCII letters and digits, a letter first. */
const CUSTOM_KEY = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/**
 * The standard entries of the document information dictionary, in lower case: refused as keys of `meta.custom` in any
 * case. A closed set, the entries the PDF standard lists.
 */
const RESERVED_CUSTOM_KEYS = new Set(['title', 'author', 'subject', 'keywords', 'creator', 'producer', 'creationdate', 'moddate', 'trapped']);

/** A key as an error path shows it: as it is when it has the key form, else quoted and escaped, at most 64 characters. */
const shownKey = (key: string): string =>
  CUSTOM_KEY.test(key) ? key : `${JSON.stringify(key.slice(0, 64))}${key.length > 64 ? '...' : ''}`;

/**
 * Whether a value of `meta.custom` holds a character it may not: a C0 or C1 control (U+0000 to U+001F, U+007F to
 * U+009F), a lone surrogate, or a noncharacter (U+FDD0 to U+FDEF, and the last two code points of every plane).
 */
function hasRefusedCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || (c >= 0xfdd0 && c <= 0xfdef)) return true;
    if (c >= 0xdc00 && c <= 0xdfff) return true;
    if (c >= 0xd800 && c <= 0xdbff) {
      const low = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (low < 0xdc00 || low > 0xdfff) return true;
      // The code point of the pair: a noncharacter when its last 16 bits are FFFE or FFFF.
      if ((low & 0x3fe) === 0x3fe && (c & 0x3f) === 0x3f) return true;
      i += 1;
      continue;
    }
    if (c >= 0xfffe) return true;
  }
  return false;
}

/** The UTF-8 length of a string with no lone surrogate. */
function utf8Bytes(value: string): number {
  let n = 0;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    // Each half of a pair counts two of its four bytes.
    else if (c >= 0xd800 && c <= 0xdfff) n += 2;
    else n += 3;
  }
  return n;
}

/**
 * `meta.custom`: a plain object of at most `MAX_CUSTOM_KEYS` own keys, each of the form `CUSTOM_KEY` and not a
 * standard entry, each value a string of 1 to `MAX_CUSTOM_VALUE` code units with no refused character, and keys and
 * values together at most `MAX_CUSTOM_BYTES` bytes in UTF-8. The count and each length are checked before any
 * character is looked at, so no loop runs over more than 32 times 4,096 code units.
 */
function customMeta(value: unknown, path: string): void {
  reading = path;
  if (!isObject(value)) fail(path, 'must be an object');
  const keys = Object.keys(value);
  if (keys.length > MAX_CUSTOM_KEYS) fail(path, `must have at most ${MAX_CUSTOM_KEYS} keys`);
  let bytes = 0;
  for (const key of keys) {
    // The time check of the validation under way, once per key: each key's work is bounded by the caps.
    tick();
    const at = `${path}.${shownKey(key)}`;
    if (FORBIDDEN_KEYS.has(key)) fail(at, 'key is not allowed');
    if (!CUSTOM_KEY.test(key)) fail(at, 'must be a key of 1 to 64 ASCII letters and digits, a letter first');
    if (RESERVED_CUSTOM_KEYS.has(key.toLowerCase())) fail(at, 'is a standard entry of the document information dictionary');
    reading = at;
    const text = value[key];
    if (typeof text !== 'string') fail(at, 'must be a string');
    if (text.length === 0 || text.length > MAX_CUSTOM_VALUE) fail(at, `must be 1 to ${MAX_CUSTOM_VALUE} UTF-16 code units long`);
    if (hasRefusedCharacter(text)) fail(at, 'must not hold a control character, a lone surrogate or a noncharacter');
    bytes += key.length + utf8Bytes(text);
  }
  if (bytes > MAX_CUSTOM_BYTES) fail(path, `must take at most ${MAX_CUSTOM_BYTES} bytes in UTF-8, keys and values together`);
}

/** A well-formed language tag such as `de-AT` or `en` (see `LANGUAGE_TAG`). */
function lang(value: unknown, path: string): void {
  const tag = str(value, path);
  if (tag.includes('_')) fail(path, 'must be a language tag with a hyphen between its parts, not an underscore (for example "de-AT")');
  if (tag.length > MAX_LANG || !LANGUAGE_TAG.test(tag)) {
    fail(path, `must be a language tag such as "de-AT" or "en": 2 or 3 letters, then parts of 1 to 8 letters or digits joined by hyphens, at most ${MAX_LANG} characters`);
  }
}

function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'must be true or false');
  return value;
}

function oneOf(value: unknown, path: string, allowed: readonly (string | number | boolean)[]): void {
  if (!allowed.includes(value as string | number | boolean)) {
    fail(path, `must be one of ${allowed.map((a) => JSON.stringify(a)).join(', ')}`);
  }
}

function array(value: unknown, path: string): unknown[] {
  reading = path;
  if (!Array.isArray(value)) fail(path, 'must be an array');
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) fail(`${path}[${i}]`, 'must not be missing');
  }
  return value;
}

function color(value: unknown, path: string): void {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) fail(path, 'must be a colour like #1a2b3c');
}

/** A length in points from `min` to `MAX_LENGTH`, or `{ em }` from `min` to `MAX_EM`. */
function size(min: number): (value: unknown, path: string) => void {
  return (value, path) => {
    if (isObject(value)) {
      const o = object(value, path, ['em']);
      between(required(o, 'em', path), join(path, 'em'), min, MAX_EM);
    } else {
      between(value, path, min, MAX_LENGTH);
    }
  };
}

/** A length for all four sides, or `{ x, y }` with one for the left and right and one for the top and bottom. */
function inset(value: unknown, path: string): void {
  if (typeof value === 'number') {
    length(value, path);
  } else if (isObject(value)) {
    const o = object(value, path, ['x', 'y']);
    length(required(o, 'x', path), join(path, 'x'));
    length(required(o, 'y', path), join(path, 'y'));
  } else {
    fail(path, 'must be a finite number or { x, y }');
  }
}

/** Validates each optional field present on `o` with the given checker. */
function optional(o: Obj, key: string, path: string, check: (value: unknown, path: string) => void): void {
  reading = join(path, key);
  if (has(o, key)) check(o[key], join(path, key));
}

/**
 * The square of a checkbox or of choices, after its `size` is checked: a drop from 0 to the side, and strokes
 * greater than 0 and at most `MAX_RULE_WIDTH`.
 */
function square(o: Obj, path: string): void {
  const size = has(o, 'size') ? (o.size as number) : SQUARE_SIZE;
  optional(o, 'drop', path, (v, p) => between(v, p, 0, size));
  optional(o, 'thickness', path, (v, p) => positive(v, p, MAX_RULE_WIDTH));
  optional(o, 'markThickness', path, (v, p) => positive(v, p, MAX_RULE_WIDTH));
}

function textStyle(o: Obj, path: string): void {
  optional(o, 'font', path, (v, p) => str(v, p, true));
  optional(o, 'size', path, (v, p) => between(v, p, MIN_FONT_SIZE, MAX_FONT_SIZE));
  optional(o, 'weight', path, (v, p) => oneOf(v, p, [400, 600, 700]));
  optional(o, 'italic', path, bool);
  optional(o, 'color', path, color);
  optional(o, 'features', path, (v, p) => {
    array(v, p).forEach((f, i) => {
      tick();
      str(f, `${p}[${i}]`);
    });
  });
  optional(o, 'lang', path, lang);
}

function paragraphStyle(o: Obj, path: string): void {
  textStyle(o, path);
  optional(o, 'lineHeight', path, size(MIN_LINE_HEIGHT));
  optional(o, 'align', path, (v, p) => oneOf(v, p, ALIGNS));
  optional(o, 'spaceAfter', path, size(0));
  optional(o, 'hyphenate', path, bool);
}

function inlines(value: unknown, path: string): void {
  array(value, path).forEach((item, i) => {
    const p = `${path}[${i}]`;
    if (typeof item === 'string') return;
    if (!isObject(item)) fail(p, 'must be a string or an inline object');
    if (Object.hasOwn(item, 'pageNumber')) {
      const o = object(item, p, ['pageNumber']);
      if (o.pageNumber !== true) fail(join(p, 'pageNumber'), 'must be true');
    } else if (Object.hasOwn(item, 'pageCount')) {
      const o = object(item, p, ['pageCount']);
      if (o.pageCount !== true) fail(join(p, 'pageCount'), 'must be true');
    } else {
      const o = object(item, p, ['text', ...TEXT_KEYS]);
      str(required(o, 'text', p), join(p, 'text'));
      textStyle(o, p);
    }
  });
}

function columns(value: unknown, path: string): void {
  const list = array(value, path);
  if (list.length === 0) fail(path, 'must have at least one column');
  list.forEach((col, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(col)) fail(p, 'must be an object');
    const o = object(col, p, ['width', 'fr', 'auto', 'maxWidth', 'align']);
    const kinds = ['width', 'fr', 'auto'].filter((k) => has(o, k));
    if (kinds.length !== 1) fail(p, 'must have exactly one of width, fr or auto');
    if (has(o, 'width')) length(o.width, join(p, 'width'));
    if (has(o, 'fr')) positive(o.fr, join(p, 'fr'), MAX_FR);
    if (has(o, 'auto') && o.auto !== true) fail(join(p, 'auto'), 'must be true');
    if (has(o, 'maxWidth')) {
      if (!has(o, 'auto')) fail(join(p, 'maxWidth'), 'is allowed only on an auto column');
      length(o.maxWidth, join(p, 'maxWidth'));
    }
    optional(o, 'align', p, (v, q) => oneOf(v, q, ALIGNS));
  });
}

/**
 * Where a block stands: `noPlaced` names the container that refuses a `placed` block, and `noBreak` the one
 * (a box or a placed block, which never split, or a beside block) that refuses a page break, a section or a
 * beside block, when there is one.
 */
interface Within {
  noPlaced?: string;
  noBreak?: string;
  /** Inside a group with `keepTogether`. */
  kept?: true;
}

function blocks(value: unknown, path: string, enclosing: Enclosing, inCell: boolean, within: Within = {}): void {
  array(value, path).forEach((block, i) => {
    block_(block, `${path}[${i}]`, enclosing, inCell, within);
  });
}

/**
 * A body cell of a table with `splitRows` holds text only: a paragraph, a heading, or a group without keeps
 * that holds these. The cell has passed the checks of every cell before.
 */
function textOnly(value: unknown, path: string, enclosing: Enclosing): void {
  enclosing.checkpoint();
  const block = value as { type: unknown; content: unknown[]; keepTogether?: unknown; keepWithNext?: unknown };
  if (block.type === 'paragraph' || block.type === 'heading') return;
  if (block.type !== 'group') {
    fail(path, 'a cell of a table with splitRows may hold only paragraphs, headings and groups of them');
  }
  if (block.keepTogether === true || block.keepTogether === 'ifFits' || block.keepWithNext === true) {
    fail(path, 'a group in a cell of a table with splitRows may not set keepTogether or keepWithNext');
  }
  block.content.forEach((child, i) => textOnly(child, `${join(path, 'content')}[${i}]`, enclosing));
}

/**
 * Whether the last block of a group, through the groups, sections and the content of `beside` blocks it ends with,
 * is a table with `splitRows`.
 */
function endsWithSplitTable(group: Obj): boolean {
  let block: unknown = group;
  while (
    isObject(block) &&
    (block.type === 'group' || block.type === 'section' || block.type === 'beside') &&
    Array.isArray(block.content)
  ) {
    block = block.content[block.content.length - 1];
  }
  return isObject(block) && block.type === 'table' && block.splitRows === true;
}

/** A row is a list of blocks, one block per cell. */
function rowOfCells(value: unknown, path: string, enclosing: Enclosing, columnCount: number, allowShort: boolean): void {
  const row = array(value, path);
  if (row.length > columnCount || (row.length < (allowShort ? 1 : columnCount))) {
    fail(path, `must have ${allowShort ? '1 to ' : ''}${columnCount} cells, one per column`);
  }
  row.forEach((cell, i) => {
    block_(cell, `${path}[${i}]`, enclosing, true, { noPlaced: 'a table or grid cell' });
  });
}

/** A block, at most `MAX_NESTING` levels deep, that is not one of the blocks enclosing it. */
function block_(value: unknown, path: string, enclosing: Enclosing, inCell: boolean, within: Within): void {
  if (!isObject(value)) fail(path, 'must be an object');
  enclosing.checkpoint();
  if (enclosing.blocks.has(value)) fail(path, 'a block must not contain itself');
  if (enclosing.blocks.size >= MAX_NESTING) fail(path, `blocks must not be nested deeper than ${MAX_NESTING} levels`);
  enclosing.blocks.add(value);
  try {
    blockFields(value, path, enclosing, inCell, within);
  } finally {
    enclosing.blocks.delete(value);
  }
}

/** The fields of a paragraph or a heading. */
function textBlockFields(value: Obj, path: string, type: 'paragraph' | 'heading'): void {
  const o = object(value, path, ['type', ...(type === 'heading' ? ['level'] : []), 'content', ...PARAGRAPH_KEYS]);
  if (type === 'heading') oneOf(required(o, 'level', path), join(path, 'level'), [1, 2]);
  inlines(required(o, 'content', path), join(path, 'content'));
  paragraphStyle(o, path);
}

function blockFields(value: Obj, path: string, enclosing: Enclosing, inCell: boolean, within: Within): void {
  const { noPlaced, noBreak } = within;
  if (!Object.hasOwn(value, 'type')) fail(join(path, 'type'), 'is required');
  const type = value.type;
  const typePath = join(path, 'type');
  switch (type) {
    case 'heading':
    case 'paragraph':
      textBlockFields(value, path, type);
      return;
    case 'table': {
      const o = object(value, path, [
        'type', 'columns', 'header', 'rows', 'rules', 'inset', 'gutter', 'keepLastRows', 'splitRows', 'autoShrink',
      ]);
      if (inCell) fail(path, 'a table may not appear inside a table or grid cell');
      const cols = required(o, 'columns', path);
      columns(cols, join(path, 'columns'));
      const count = (cols as unknown[]).length;
      if (has(o, 'header')) {
        array(o.header, join(path, 'header')).forEach((row, i) => {
          rowOfCells(row, `${join(path, 'header')}[${i}]`, enclosing, count, false);
        });
      }
      array(required(o, 'rows', path), join(path, 'rows')).forEach((row, i) => {
        rowOfCells(row, `${join(path, 'rows')}[${i}]`, enclosing, count, false);
      });
      optional(o, 'rules', path, (v, p) => {
        if (typeof v === 'boolean') return;
        if (!isObject(v)) fail(p, 'must be true, false or { width, color, vertical?, frame? }');
        const r = object(v, p, ['width', 'color', 'vertical', 'frame']);
        positive(required(r, 'width', p), join(p, 'width'), MAX_RULE_WIDTH);
        color(required(r, 'color', p), join(p, 'color'));
        optional(r, 'vertical', p, bool);
        optional(r, 'frame', p, bool);
      });
      optional(o, 'inset', path, inset);
      optional(o, 'gutter', path, length);
      optional(o, 'keepLastRows', path, (v, p) => wholeNumber(v, p, MAX_KEEP_LAST_ROWS));
      optional(o, 'splitRows', path, bool);
      optional(o, 'autoShrink', path, (v, p) => oneOf(v, p, AUTO_SHRINKS));
      if (o.splitRows === true) {
        // Its rows are cut where they do not fit, so nothing after it can be kept with it.
        if (within.kept) fail(path, 'a table with splitRows may not stand in a group with keepTogether');
        (o.rows as unknown[][]).forEach((row, r) => {
          row.forEach((cell, c) => textOnly(cell, `${join(path, 'rows')}[${r}][${c}]`, enclosing));
        });
      }
      return;
    }
    case 'grid': {
      const o = object(value, path, ['type', 'columns', 'cells', 'gutter', 'rowGap', 'autoShrink']);
      const cols = required(o, 'columns', path);
      columns(cols, join(path, 'columns'));
      const cellsPath = join(path, 'cells');
      array(required(o, 'cells', path), cellsPath).forEach((row, i) => {
        rowOfCells(row, `${cellsPath}[${i}]`, enclosing, (cols as unknown[]).length, true);
      });
      optional(o, 'gutter', path, length);
      optional(o, 'rowGap', path, length);
      optional(o, 'autoShrink', path, (v, p) => oneOf(v, p, AUTO_SHRINKS));
      return;
    }
    case 'box': {
      const o = object(value, path, ['type', 'content', 'stroke', 'radius', 'inset']);
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, { noPlaced: noPlaced ?? 'a box', noBreak: noBreak ?? 'a box' });
      optional(o, 'stroke', path, (v, p) => {
        const s = object(v, p, ['width', 'color']);
        length(required(s, 'width', p), join(p, 'width'));
        color(required(s, 'color', p), join(p, 'color'));
      });
      optional(o, 'radius', path, length);
      optional(o, 'inset', path, inset);
      return;
    }
    case 'line': {
      const o = object(value, path, ['type', 'width', 'thickness', 'color']);
      optional(o, 'width', path, length);
      optional(o, 'thickness', path, length);
      optional(o, 'color', path, color);
      return;
    }
    case 'checkbox': {
      const o = object(value, path, ['type', 'size', 'checked', 'label', 'gap', 'drop', 'thickness', 'markThickness']);
      optional(o, 'size', path, length);
      optional(o, 'checked', path, bool);
      optional(o, 'label', path, inlines);
      optional(o, 'gap', path, length);
      square(o, path);
      return;
    }
    case 'choices': {
      const o = object(value, path, ['type', 'items', 'size', 'gap', 'spacing', 'rowGap', 'drop', 'thickness', 'markThickness']);
      const itemsPath = join(path, 'items');
      const list = array(required(o, 'items', path), itemsPath);
      if (list.length < 1 || list.length > MAX_CHOICES) fail(itemsPath, `must have 1 to ${MAX_CHOICES} items`);
      list.forEach((item, i) => {
        const p = `${itemsPath}[${i}]`;
        const choice = object(item, p, ['label', 'checked']);
        inlines(required(choice, 'label', p), join(p, 'label'));
        optional(choice, 'checked', p, bool);
      });
      for (const key of ['size', 'gap', 'spacing', 'rowGap']) optional(o, key, path, length);
      square(o, path);
      return;
    }
    case 'image': {
      const o = object(value, path, ['type', 'asset', 'maxWidth', 'maxHeight', 'align', 'valign', 'alt', 'decorative']);
      str(required(o, 'asset', path), join(path, 'asset'), true);
      length(required(o, 'maxWidth', path), join(path, 'maxWidth'));
      length(required(o, 'maxHeight', path), join(path, 'maxHeight'));
      optional(o, 'align', path, (v, p) => oneOf(v, p, ALIGNS));
      optional(o, 'valign', path, (v, p) => oneOf(v, p, VALIGNS));
      optional(o, 'alt', path, (v, p) => pdfString(v, p));
      optional(o, 'decorative', path, bool);
      if (o.decorative !== true && (!has(o, 'alt') || o.alt === '')) {
        fail(join(path, 'alt'), 'is required and must not be empty unless the image is decorative');
      }
      return;
    }
    case 'qr': {
      const o = object(value, path, ['type', 'payload', 'size', 'ecc', 'quietZone', 'alt']);
      str(required(o, 'payload', path), join(path, 'payload'), true);
      length(required(o, 'size', path), join(path, 'size'));
      optional(o, 'ecc', path, (v, p) => oneOf(v, p, ['L', 'M', 'Q', 'H']));
      optional(o, 'quietZone', path, (v, p) => wholeNumber(v, p, MAX_QUIET_ZONE));
      pdfString(required(o, 'alt', path), join(path, 'alt'), true);
      return;
    }
    case 'placed': {
      const o = object(value, path, ['type', 'x', 'y', 'width', 'height', 'pages', 'content']);
      between(required(o, 'x', path), join(path, 'x'), -MAX_LENGTH, MAX_LENGTH);
      between(required(o, 'y', path), join(path, 'y'), -MAX_LENGTH, MAX_LENGTH);
      length(required(o, 'width', path), join(path, 'width'));
      length(required(o, 'height', path), join(path, 'height'));
      optional(o, 'pages', path, (v, p) => oneOf(v, p, ['first', 'all']));
      if (noPlaced !== undefined) fail(path, `a placed block may not appear inside ${noPlaced}`);
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, { noPlaced: 'a placed block', noBreak: 'a placed block' });
      return;
    }
    case 'group': {
      const o = object(value, path, ['type', 'content', 'keepTogether', 'keepWithNext']);
      const inside: Within = o.keepTogether === true || o.keepTogether === 'ifFits' ? { ...within, kept: true } : within;
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, inside);
      optional(o, 'keepTogether', path, (v, p) => oneOf(v, p, [true, false, 'ifFits']));
      optional(o, 'keepWithNext', path, bool);
      if (o.keepWithNext === true && endsWithSplitTable(o)) {
        fail(path, 'a group with keepWithNext may not end with a table with splitRows');
      }
      return;
    }
    case 'section': {
      const o = object(value, path, ['type', 'lang', 'content']);
      if (inCell) fail(path, 'a section may not appear inside a table or grid cell');
      if (noBreak !== undefined) fail(path, `a section may not appear inside ${noBreak}`);
      optional(o, 'lang', path, lang);
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, within);
      return;
    }
    case 'beside': {
      const o = object(value, path, ['type', 'side', 'width', 'gap', 'content']);
      if (inCell) fail(path, 'a beside block may not appear inside a table or grid cell');
      if (noBreak !== undefined) fail(path, `a beside block may not appear inside ${noBreak}`);
      positive(required(o, 'width', path), join(path, 'width'), MAX_LENGTH);
      optional(o, 'gap', path, length);
      const sidePath = join(path, 'side');
      const side = required(o, 'side', path);
      if (isObject(side) && ['table', 'section', 'pageBreak', 'placed', 'beside'].includes(side.type as string)) {
        fail(sidePath, 'must be a block a table or grid cell may hold, not a table, section, page break, placed block or beside block');
      }
      block_(side, sidePath, enclosing, true, { noPlaced: 'the side of a beside block', noBreak: 'the side of a beside block' });
      // The content is paginated in the narrower width: anything that would start a page or leave the flow is refused.
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, false, {
        ...within,
        noPlaced: 'a beside block',
        noBreak: 'a beside block',
      });
      return;
    }
    case 'pageBreak':
      object(value, path, ['type']);
      if (inCell) fail(path, 'a page break may not appear inside a table or grid cell');
      if (noBreak !== undefined) fail(path, `a page break may not appear inside ${noBreak}`);
      return;
    case 'spacer': {
      const o = object(value, path, ['type', 'height', 'keep']);
      length(required(o, 'height', path), join(path, 'height'));
      optional(o, 'keep', path, bool);
      return;
    }
    default:
      fail(typePath, 'unknown block type');
  }
}

/** Block types that only make sense in the page flow, never in a header or footer: a table or a beside block may span pages. */
const FLOW_ONLY = ['section', 'pageBreak', 'placed', 'table', 'beside'];

/** Refuses flow-only blocks anywhere inside already validated band content. */
function bandBlocks(list: unknown[], path: string): void {
  list.forEach((value, i) => {
    const p = `${path}[${i}]`;
    const o = value as Obj;
    if (FLOW_ONLY.includes(o.type as string)) fail(p, `a ${String(o.type)} may not appear in a header or footer`);
    if (Array.isArray(o.content)) bandBlocks(o.content, join(p, 'content'));
    for (const key of ['header', 'rows', 'cells']) {
      if (Array.isArray(o[key])) {
        (o[key] as unknown[][]).forEach((row, r) => bandBlocks(row, `${join(p, key)}[${r}]`));
      }
    }
  });
}

function band(value: unknown, path: string, enclosing: Enclosing): void {
  const o = object(value, path, ['content', 'offset']);
  const content = required(o, 'content', path);
  blocks(content, join(path, 'content'), enclosing, false);
  bandBlocks(content as unknown[], join(path, 'content'));
  optional(o, 'offset', path, length);
}

/** True when `date` is `YYYY-MM-DD` and names a real calendar date from the year 1000 to the year 9999. */
function isCalendarDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1000 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0);
}

/**
 * Checks that `input` is a well-formed document and returns it unchanged, typed as a `DocumentNode`.
 * Throws `RenderError('DOCUMENT_INVALID', message, { path })` for the first problem found, also for a
 * number, string or language tag outside its bounds, blocks nested deeper than 64 levels, a block that
 * contains itself and a value that cannot be read.
 */
export function validateDocument(input: unknown): DocumentNode {
  return checkTree(input);
}

/**
 * `validateDocument` for the render, which passes its `checkpoint`: called for every block, and may throw
 * to stop. Not part of the public entry.
 */
export function checkTree(input: unknown, options: { checkpoint?: () => void } = {}): DocumentNode {
  reading = '';
  const checkpoint = options.checkpoint ?? (() => {});
  const outer = tick;
  tick = checkpoint;
  try {
    checkDocument(input, { blocks: new Set(), checkpoint });
  } catch (error) {
    if (error instanceof RenderError) throw error;
    // A getter or a proxy in the tree that throws: named where it was read, when that is known.
    fail(reading === '' ? '(document)' : reading, 'cannot be read');
  } finally {
    tick = outer;
  }
  return input as DocumentNode;
}

/** The document style, with a font: every text falls back to it. */
function documentStyleFields(value: unknown, path: string): void {
  const style = object(value, path, [...PARAGRAPH_KEYS, 'leading']);
  str(required(style, 'font', path), join(path, 'font'), true);
  paragraphStyle(style, path);
  optional(style, 'leading', path, (v, p) => oneOf(v, p, ['around', 'between']));
}

function checkDocument(input: unknown, enclosing: Enclosing): void {
  const doc = object(input, '', ['meta', 'page', 'style', 'content']);

  const meta = object(required(doc, 'meta', ''), 'meta', ['title', 'author', 'lang', 'creationDate', 'templateVersion', 'custom']);
  pdfString(required(meta, 'title', 'meta'), 'meta.title');
  pdfString(required(meta, 'author', 'meta'), 'meta.author');
  lang(required(meta, 'lang', 'meta'), 'meta.lang');
  const date = str(required(meta, 'creationDate', 'meta'), 'meta.creationDate');
  if (!isCalendarDate(date)) fail('meta.creationDate', 'must be a real date from the year 1000 to 9999, written YYYY-MM-DD');
  optional(meta, 'templateVersion', 'meta', (v, p) => pdfString(v, p));
  optional(meta, 'custom', 'meta', customMeta);

  const page = object(required(doc, 'page', ''), 'page', [
    'width', 'height', 'margins', 'header', 'footer', 'firstHeader', 'firstFooter',
  ]);
  const width = between(required(page, 'width', 'page'), 'page.width', MIN_PAGE, MAX_LENGTH);
  const height = between(required(page, 'height', 'page'), 'page.height', MIN_PAGE, MAX_LENGTH);
  const margins = object(required(page, 'margins', 'page'), 'page.margins', ['top', 'right', 'bottom', 'left']);
  const [top, right, bottom, left] = ['top', 'right', 'bottom', 'left'].map((side) =>
    length(required(margins, side, 'page.margins'), `page.margins.${side}`),
  ) as [number, number, number, number];
  if (width - left - right <= 0 || height - top - bottom <= 0) fail('page.margins', 'must leave a page body wider and higher than 0');
  for (const key of ['header', 'footer', 'firstHeader', 'firstFooter']) {
    optional(page, key, 'page', (v, p) => band(v, p, enclosing));
  }

  documentStyleFields(required(doc, 'style', ''), 'style');

  blocks(required(doc, 'content', ''), 'content', enclosing, false);
}

/** The input of a text check, as `readInput` copied it. */
export interface TextCheckInput {
  paragraph: unknown;
  options: { style: unknown; lang: unknown };
}

/**
 * Checks the input of a text check with the checks and messages of `validateDocument`, in the order it checks a
 * document: `options.lang` as `meta.lang`, `options.style` as the document style, then `paragraph` as a
 * paragraph or heading block, which is all it may be (anything else is refused at `paragraph.type`). Returns them
 * typed; throws `RenderError('DOCUMENT_INVALID', message, { path })` for the first problem found, with a path
 * rooted at `options.lang`, `options.style` or `paragraph`. `checkpoint` is called as `checkTree` calls it.
 */
export function checkTextInput(input: TextCheckInput, checkpoint: () => void = () => {}): {
  paragraph: Extract<Block, { type: 'paragraph' | 'heading' }>;
  style: DocumentNode['style'];
  lang: string;
} {
  reading = '';
  const outer = tick;
  tick = checkpoint;
  const { options, paragraph } = input;
  try {
    lang(required(options, 'lang', 'options'), 'options.lang');
    documentStyleFields(required(options, 'style', 'options'), 'options.style');
    if (!isObject(paragraph)) fail('paragraph', 'must be an object');
    if (!Object.hasOwn(paragraph, 'type')) fail('paragraph.type', 'is required');
    const type = paragraph.type;
    if (type !== 'paragraph' && type !== 'heading') fail('paragraph.type', 'must be "paragraph" or "heading"');
    textBlockFields(paragraph, 'paragraph', type);
  } catch (error) {
    if (error instanceof RenderError) throw error;
    fail(reading === '' ? 'paragraph' : reading, 'cannot be read');
  } finally {
    tick = outer;
  }
  return {
    paragraph: input.paragraph as Extract<Block, { type: 'paragraph' | 'heading' }>,
    style: options.style as DocumentNode['style'],
    lang: options.lang as string,
  };
}
