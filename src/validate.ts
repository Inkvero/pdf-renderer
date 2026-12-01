// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';
import type { DocumentNode } from './tree.ts';

type Obj = Record<string, unknown>;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TEXT_KEYS = ['font', 'size', 'weight', 'italic', 'color', 'features', 'lang'];
const PARAGRAPH_KEYS = [...TEXT_KEYS, 'lineHeight', 'align', 'spaceAfter', 'hyphenate'];
const ALIGNS = ['left', 'right', 'center'];
/** Levels of blocks inside each other: a block in a group in a box is three levels deep. */
const MAX_NESTING = 64;

interface Enclosing {
  /** The blocks enclosing the one being checked: their number is the nesting depth. */
  blocks: Set<object>;
  /** Called for every block checked; may throw to stop. */
  checkpoint: () => void;
}

/** The path last about to be read, named when reading it throws (a getter or a proxy in the tree). */
let reading = '';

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

function num(value: unknown, path: string, min?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'must be a finite number');
  if (min !== undefined && value < min) fail(path, `must be at least ${min}`);
  return value;
}

function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'must be true or false');
  return value;
}

function oneOf(value: unknown, path: string, allowed: readonly (string | number)[]): void {
  if (!allowed.includes(value as string | number)) {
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

/** A length in points or `{ em }`; `positive` demands more than 0, otherwise 0 is allowed. */
function size(positive: boolean): (value: unknown, path: string) => void {
  const check = (value: unknown, path: string): void => {
    const n = num(value, path, positive ? undefined : 0);
    if (positive && n <= 0) fail(path, 'must be greater than 0');
  };
  return (value, path) => {
    if (isObject(value)) {
      const o = object(value, path, ['em']);
      check(required(o, 'em', path), join(path, 'em'));
    } else {
      check(value, path);
    }
  };
}

/** Validates each optional field present on `o` with the given checker. */
function optional(o: Obj, key: string, path: string, check: (value: unknown, path: string) => void): void {
  reading = join(path, key);
  if (has(o, key)) check(o[key], join(path, key));
}

function textStyle(o: Obj, path: string): void {
  optional(o, 'font', path, (v, p) => str(v, p, true));
  optional(o, 'size', path, (v, p) => num(v, p, 0));
  optional(o, 'weight', path, (v, p) => oneOf(v, p, [400, 600, 700]));
  optional(o, 'italic', path, bool);
  optional(o, 'color', path, color);
  optional(o, 'features', path, (v, p) => {
    array(v, p).forEach((f, i) => str(f, `${p}[${i}]`));
  });
  optional(o, 'lang', path, (v, p) => str(v, p));
}

function paragraphStyle(o: Obj, path: string): void {
  textStyle(o, path);
  optional(o, 'lineHeight', path, size(true));
  optional(o, 'align', path, (v, p) => oneOf(v, p, ALIGNS));
  optional(o, 'spaceAfter', path, size(false));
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
  list.forEach((col, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(col)) fail(p, 'must be an object');
    const o = object(col, p, ['width', 'fr', 'auto', 'align']);
    const kinds = ['width', 'fr', 'auto'].filter((k) => has(o, k));
    if (kinds.length !== 1) fail(p, 'must have exactly one of width, fr or auto');
    if (has(o, 'width')) num(o.width, join(p, 'width'), 0);
    if (has(o, 'fr')) {
      if (num(o.fr, join(p, 'fr')) <= 0) fail(join(p, 'fr'), 'must be greater than 0');
    }
    if (has(o, 'auto') && o.auto !== true) fail(join(p, 'auto'), 'must be true');
    optional(o, 'align', p, (v, q) => oneOf(v, q, ALIGNS));
  });
}

/**
 * Where a block stands: `noPlaced` names the container that refuses a `placed` block, and `noBreak` the one
 * (a box or a placed block, which never split) that refuses a page break or a section, when there is one.
 */
interface Within {
  noPlaced?: string;
  noBreak?: string;
}

function blocks(value: unknown, path: string, enclosing: Enclosing, inCell: boolean, within: Within = {}): void {
  array(value, path).forEach((block, i) => {
    block_(block, `${path}[${i}]`, enclosing, inCell, within);
  });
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

function blockFields(value: Obj, path: string, enclosing: Enclosing, inCell: boolean, within: Within): void {
  const { noPlaced, noBreak } = within;
  if (!Object.hasOwn(value, 'type')) fail(join(path, 'type'), 'is required');
  const type = value.type;
  const typePath = join(path, 'type');
  switch (type) {
    case 'heading':
    case 'paragraph': {
      const o = object(value, path, ['type', ...(type === 'heading' ? ['level'] : []), 'content', ...PARAGRAPH_KEYS]);
      if (type === 'heading') oneOf(required(o, 'level', path), join(path, 'level'), [1, 2]);
      inlines(required(o, 'content', path), join(path, 'content'));
      paragraphStyle(o, path);
      return;
    }
    case 'table': {
      const o = object(value, path, [
        'type', 'columns', 'header', 'rows', 'rules', 'inset', 'gutter', 'keepLastRows',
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
      optional(o, 'rules', path, bool);
      optional(o, 'inset', path, (v, p) => num(v, p, 0));
      optional(o, 'gutter', path, (v, p) => num(v, p, 0));
      optional(o, 'keepLastRows', path, (v, p) => num(v, p, 0));
      return;
    }
    case 'grid': {
      const o = object(value, path, ['type', 'columns', 'cells', 'gutter']);
      const cols = required(o, 'columns', path);
      columns(cols, join(path, 'columns'));
      const cellsPath = join(path, 'cells');
      array(required(o, 'cells', path), cellsPath).forEach((row, i) => {
        rowOfCells(row, `${cellsPath}[${i}]`, enclosing, (cols as unknown[]).length, true);
      });
      optional(o, 'gutter', path, (v, p) => num(v, p, 0));
      return;
    }
    case 'box': {
      const o = object(value, path, ['type', 'content', 'stroke', 'radius', 'inset']);
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, { noPlaced: noPlaced ?? 'a box', noBreak: noBreak ?? 'a box' });
      optional(o, 'stroke', path, (v, p) => {
        const s = object(v, p, ['width', 'color']);
        num(required(s, 'width', p), join(p, 'width'), 0);
        color(required(s, 'color', p), join(p, 'color'));
      });
      optional(o, 'radius', path, (v, p) => num(v, p, 0));
      optional(o, 'inset', path, (v, p) => num(v, p, 0));
      return;
    }
    case 'line': {
      const o = object(value, path, ['type', 'width', 'thickness', 'color']);
      optional(o, 'width', path, (v, p) => num(v, p, 0));
      optional(o, 'thickness', path, (v, p) => num(v, p, 0));
      optional(o, 'color', path, color);
      return;
    }
    case 'checkbox': {
      const o = object(value, path, ['type', 'size', 'checked', 'label']);
      optional(o, 'size', path, (v, p) => num(v, p, 0));
      optional(o, 'checked', path, bool);
      optional(o, 'label', path, inlines);
      return;
    }
    case 'image': {
      const o = object(value, path, ['type', 'asset', 'maxWidth', 'maxHeight', 'align', 'alt', 'decorative']);
      str(required(o, 'asset', path), join(path, 'asset'), true);
      num(required(o, 'maxWidth', path), join(path, 'maxWidth'), 0);
      num(required(o, 'maxHeight', path), join(path, 'maxHeight'), 0);
      optional(o, 'align', path, (v, p) => oneOf(v, p, ALIGNS));
      optional(o, 'alt', path, str);
      optional(o, 'decorative', path, bool);
      if (o.decorative !== true && (!has(o, 'alt') || o.alt === '')) {
        fail(join(path, 'alt'), 'is required and must not be empty unless the image is decorative');
      }
      return;
    }
    case 'qr': {
      const o = object(value, path, ['type', 'payload', 'size', 'ecc', 'quietZone', 'alt']);
      str(required(o, 'payload', path), join(path, 'payload'), true);
      num(required(o, 'size', path), join(path, 'size'), 0);
      optional(o, 'ecc', path, (v, p) => oneOf(v, p, ['L', 'M', 'Q', 'H']));
      optional(o, 'quietZone', path, (v, p) => num(v, p, 0));
      str(required(o, 'alt', path), join(path, 'alt'), true);
      return;
    }
    case 'placed': {
      const o = object(value, path, ['type', 'x', 'y', 'width', 'height', 'pages', 'content']);
      num(required(o, 'x', path), join(path, 'x'));
      num(required(o, 'y', path), join(path, 'y'));
      num(required(o, 'width', path), join(path, 'width'), 0);
      num(required(o, 'height', path), join(path, 'height'), 0);
      optional(o, 'pages', path, (v, p) => oneOf(v, p, ['first', 'all']));
      if (noPlaced !== undefined) fail(path, `a placed block may not appear inside ${noPlaced}`);
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, { noPlaced: 'a placed block', noBreak: 'a placed block' });
      return;
    }
    case 'group': {
      const o = object(value, path, ['type', 'content', 'keepTogether', 'keepWithNext']);
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, within);
      optional(o, 'keepTogether', path, bool);
      optional(o, 'keepWithNext', path, bool);
      return;
    }
    case 'section': {
      const o = object(value, path, ['type', 'lang', 'content']);
      if (inCell) fail(path, 'a section may not appear inside a table or grid cell');
      if (noBreak !== undefined) fail(path, `a section may not appear inside ${noBreak}`);
      optional(o, 'lang', path, (v, p) => str(v, p));
      blocks(required(o, 'content', path), join(path, 'content'), enclosing, inCell, within);
      return;
    }
    case 'pageBreak':
      object(value, path, ['type']);
      if (inCell) fail(path, 'a page break may not appear inside a table or grid cell');
      if (noBreak !== undefined) fail(path, `a page break may not appear inside ${noBreak}`);
      return;
    case 'spacer': {
      const o = object(value, path, ['type', 'height', 'keep']);
      num(required(o, 'height', path), join(path, 'height'), 0);
      optional(o, 'keep', path, bool);
      return;
    }
    default:
      fail(typePath, 'unknown block type');
  }
}

/** Block types that only make sense in the page flow, never in a header or footer: a table may span pages. */
const FLOW_ONLY = ['section', 'pageBreak', 'placed', 'table'];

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
  optional(o, 'offset', path, (v, p) => num(v, p, 0));
}

/** True when `date` is `YYYY-MM-DD` and names a real calendar date. */
function isCalendarDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0);
}

/**
 * Checks that `input` is a well-formed document and returns it unchanged.
 * Throws `RenderError('DOCUMENT_INVALID', message, { path })` for the first problem found, also for blocks
 * nested deeper than 64 levels, a block that contains itself and a value that cannot be read.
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
  try {
    checkDocument(input, { blocks: new Set(), checkpoint: options.checkpoint ?? (() => {}) });
  } catch (error) {
    if (error instanceof RenderError) throw error;
    // A getter or a proxy in the tree that throws: named where it was read, when that is known.
    fail(reading === '' ? '(document)' : reading, 'cannot be read');
  }
  return input as DocumentNode;
}

function checkDocument(input: unknown, enclosing: Enclosing): void {
  const doc = object(input, '', ['meta', 'page', 'style', 'content']);

  const meta = object(required(doc, 'meta', ''), 'meta', ['title', 'author', 'lang', 'creationDate', 'templateVersion']);
  str(required(meta, 'title', 'meta'), 'meta.title');
  str(required(meta, 'author', 'meta'), 'meta.author');
  str(required(meta, 'lang', 'meta'), 'meta.lang', true);
  const date = str(required(meta, 'creationDate', 'meta'), 'meta.creationDate');
  if (!isCalendarDate(date)) fail('meta.creationDate', 'must be a real date written YYYY-MM-DD');
  optional(meta, 'templateVersion', 'meta', (v, p) => str(v, p));

  const page = object(required(doc, 'page', ''), 'page', [
    'width', 'height', 'margins', 'header', 'footer', 'firstHeader', 'firstFooter',
  ]);
  num(required(page, 'width', 'page'), 'page.width', 0);
  num(required(page, 'height', 'page'), 'page.height', 0);
  const margins = object(required(page, 'margins', 'page'), 'page.margins', ['top', 'right', 'bottom', 'left']);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    num(required(margins, side, 'page.margins'), `page.margins.${side}`, 0);
  }
  for (const key of ['header', 'footer', 'firstHeader', 'firstFooter']) {
    optional(page, key, 'page', (v, p) => band(v, p, enclosing));
  }

  // The document style, with a font: every text falls back to it.
  const style = object(required(doc, 'style', ''), 'style', PARAGRAPH_KEYS);
  str(required(style, 'font', 'style'), 'style.font', true);
  paragraphStyle(style, 'style');

  blocks(required(doc, 'content', ''), 'content', enclosing, false);
}
