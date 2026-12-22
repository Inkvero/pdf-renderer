// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The container of a font file, checked before the font library sees it: the form of a TrueType or OpenType file
// that a render reads, the tables it reads, and a WOFF file unpacked to such a file with those tables alone.

import { Inflate, Z_FINISH, Z_NO_FLUSH } from 'pako';
import { CAPS } from './font-limits.ts';

/** Why a file is refused: the reason after "Font ... cannot be used: ". */
export class FontRefusal extends Error {}
const refuse = (reason: string): never => {
  throw new FontRefusal(reason);
};

/** The tables a render reads. Every other one is left out of the directory the font library reads tables by. */
const KEPT: ReadonlySet<string> = new Set([
  ...['head', 'hhea', 'maxp', 'hmtx', 'cmap', 'name', 'OS/2', 'post', 'loca', 'glyf', 'cvt ', 'fpgm', 'prep', 'CFF '],
  ...['GSUB', 'GPOS', 'GDEF', 'kern', 'morx', 'vhea', 'vmtx'],
]);

const TRUETYPE = 0x00010000;
const APPLE = 0x74727565; // 'true'
const OPENTYPE = 0x4f54544f; // 'OTTO'
const WOFF = 0x774f4646; // 'wOFF'
const WOFF2 = 0x774f4632; // 'wOF2'
const COLLECTION = 0x74746366; // 'ttcf'

interface Entry {
  tag: string;
  checksum: number;
  offset: number;
  length: number;
}

const viewOf = (data: Uint8Array): DataView => new DataView(data.buffer, data.byteOffset, data.byteLength);
const tagAt = (data: Uint8Array, at: number): string => String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);

/** The entries of a directory whose tags are unique: of all, not only of the kept ones. */
function checkTags(entries: readonly { tag: string; length: number }[]): void {
  const tags = new Set(entries.map((entry) => entry.tag));
  if (tags.size !== entries.length) refuse('a table is listed twice');
  if (tags.has('fvar')) refuse('variable font');
  if (tags.has('CFF2')) refuse('the outlines are in a form that is not read (CFF2)');
  // Colour glyphs are made from a `COLR` and a `CPAL` table together; with one of them alone (an empty table counts as
  // absent, as everywhere) the glyphs are outlines, the table is left out, and the font is drawn as before.
  const holds = (tag: string): boolean => entries.some((entry) => entry.tag === tag && entry.length > 0);
  if (holds('COLR') && holds('CPAL')) refuse(COLOUR_REFUSED);
}

/** Why a font with colour glyphs (a `COLR` and a `CPAL` table) is refused: it would be drawn without them. */
export const COLOUR_REFUSED = 'colour fonts (COLR and CPAL) are not supported; pass a font whose glyphs are outlines';

function countOf(count: number): number {
  if (count > CAPS.tables) refuse(`more than ${CAPS.tables} tables`);
  return count;
}

/** A file in the form: the bytes the font library reads, and the tags of the tables it is to read, all others left out. */
export interface Contained {
  readonly data: Uint8Array;
  readonly kept: ReadonlySet<string>;
}

/**
 * The file as the font library is to read it: `data` itself, or the plain file a WOFF file holds (counted against the
 * bound on what WOFF files unpack to, `WOFF_UNPACKED`); and the tables of it that are read (`Contained`). Nothing of `data` is
 * changed. `room`: the bytes an unpacked file may have; past it `tooLarge` is thrown. `checkpoint` may throw to stop.
 * Throws a `FontRefusal` for a file outside the form.
 */
export function readContainer(data: Uint8Array, room: number, tooLarge: () => Error, checkpoint: () => void): Contained {
  if (data.length < 12) refuse('the file could not be read (too short)');
  const signature = viewOf(data).getUint32(0);
  if (signature === COLLECTION) refuse('font collection');
  if (signature === WOFF2) refuse(WOFF2_REFUSED);
  const plain = signature === WOFF ? unpack(data, room, tooLarge, checkpoint) : data;
  return { data: plain, kept: checkPlain(plain) };
}

/** Whether `data` is a WOFF file (which `readContainer` unpacks). */
export const isWoff = (data: Uint8Array): boolean => data.length >= 4 && viewOf(data).getUint32(0) === WOFF;

/**
 * The bytes the WOFF fonts of a render or a text checker may unpack to, all together: this many times `maxInputBytes`.
 * @internal
 */
export const WOFF_UNPACKED = 4;

/** Why a WOFF2 file is refused. */
export const WOFF2_REFUSED = 'a WOFF2 file is not read; pass the TrueType or OpenType file';

/** Rows 2 to 4 over a plain file; the tags of its tables that are read. */
function checkPlain(data: Uint8Array): ReadonlySet<string> {
  const view = viewOf(data);
  const signature = view.getUint32(0);
  if (signature !== TRUETYPE && signature !== APPLE && signature !== OPENTYPE) refuse('the file could not be read (not a TrueType or OpenType file)');
  const count = countOf(view.getUint16(4));
  const end = 12 + 16 * count;
  if (end > data.length) refuse('the list of tables passes the end of the file');
  const all: Entry[] = [];
  for (let at = 12; at < end; at += 16) {
    all.push({ tag: tagAt(data, at), checksum: view.getUint32(at + 4), offset: view.getUint32(at + 8), length: view.getUint32(at + 12) });
  }
  checkTags(all);
  const kept = all.filter((entry) => KEPT.has(entry.tag));
  // An empty table counts as absent everywhere, and takes no room.
  let last = end;
  for (const { tag, offset, length } of kept.filter((entry) => entry.length > 0).sort((a, b) => a.offset - b.offset)) {
    if (offset + length > data.length) refuse(`the table "${tag}" passes the end of the file`);
    if (offset < last) refuse(`the table "${tag}" overlaps another`);
    last = offset + length;
  }
  checkRelations(new Map(kept.map((entry) => [entry.tag, data.subarray(entry.offset, entry.offset + entry.length)])));
  return new Set(kept.map((entry) => entry.tag));
}

/** What the tables say about each other, as far as reading one is sized by another. */
function checkRelations(tables: ReadonlyMap<string, Uint8Array>): void {
  const need = (tag: string, length: number): DataView => {
    const table = tables.get(tag);
    if (table === undefined || table.length < length) return refuse(`the table "${tag}" is missing or too short`);
    return viewOf(table);
  };
  const truetype = tables.has('glyf') && tables.has('loca');
  if (truetype === tables.has('CFF ')) refuse(truetype ? 'it has outlines in two forms' : 'it has no outlines that are read');
  const head = need('head', 54);
  if (head.getUint16(18) < 1) refuse('the units of its grid are 0');
  const maxp = need('maxp', 6);
  if (maxp.getUint32(0) === TRUETYPE) need('maxp', 32);
  const glyphs = maxp.getUint16(4);
  const metrics = need('hhea', 36).getUint16(34);
  if (metrics > glyphs) refuse('it has more widths than glyphs');
  if (!truetype) return;

  const format = head.getInt16(50);
  if (format !== 0 && format !== 1) refuse('the form of its glyph offsets is not known');
  const loca = viewOf(tables.get('loca')!);
  const size = format === 0 ? 2 : 4;
  let last = 0;
  for (let at = 0; at + size <= loca.byteLength; at += size) {
    const offset = format === 0 ? loca.getUint16(at) * 2 : loca.getUint32(at);
    if (offset < last) refuse('its glyph offsets do not ascend');
    last = offset;
  }
  if (last > tables.get('glyf')!.length) refuse('its glyph offsets pass the end of the outlines');
}

/** Compressed bytes given to the inflate between two checkpoints; what they give out is checked in pieces of 64 KB. */
const PIECE = 16 * 1024;

/** Rows 1 and 11: the plain file in a WOFF file, with the kept tables in the order of its directory. */
function unpack(data: Uint8Array, room: number, tooLarge: () => Error, checkpoint: () => void): Uint8Array {
  if (data.length < 44) refuse('the file could not be read (too short)');
  const view = viewOf(data);
  const count = countOf(view.getUint16(12));
  if (44 + 20 * count > data.length) refuse('the list of tables passes the end of the file');
  const all = [];
  for (let i = 0; i < count; i += 1) {
    const at = 44 + 20 * i;
    all.push({ tag: tagAt(data, at), offset: view.getUint32(at + 4), packed: view.getUint32(at + 8), length: view.getUint32(at + 12), checksum: view.getUint32(at + 16) });
  }
  checkTags(all);
  const kept = all.filter((entry) => KEPT.has(entry.tag));
  // The declared sizes first: nothing is unpacked, and no memory taken, for a file that says it is too large.
  let size = 12 + 16 * kept.length;
  for (const { tag, offset, packed, length } of kept) {
    if (offset + packed > data.length) refuse(`the table "${tag}" passes the end of the file`);
    if (packed > length) refuse(`the table "${tag}" has the wrong size`);
    size += (length + 3) & ~3;
    if (length > room || size > room) throw tooLarge();
  }
  const out = new Uint8Array(size);
  const target = viewOf(out);
  target.setUint32(0, view.getUint32(4));
  target.setUint16(4, kept.length);
  let to = 12 + 16 * kept.length;
  kept.forEach(({ tag, offset, packed, length, checksum }, i) => {
    const at = 12 + 16 * i;
    for (let k = 0; k < 4; k += 1) out[at + k] = tag.charCodeAt(k);
    target.setUint32(at + 4, checksum);
    target.setUint32(at + 8, to);
    target.setUint32(at + 12, length);
    const source = data.subarray(offset, offset + packed);
    if (packed === length) out.set(source, to);
    else if (!inflateInto(out.subarray(to, to + length), source, checkpoint)) refuse(`the table "${tag}" has the wrong size`);
    to += (length + 3) & ~3;
  });
  return out;
}

/** Inflates `source` (a zlib stream, its header passed over) into `out`; `false` unless it gives exactly as many bytes. */
function inflateInto(out: Uint8Array, source: Uint8Array, checkpoint: () => void): boolean {
  const wrong = new Error('wrong size');
  const inflater = new Inflate({ raw: true, chunkSize: 64 * 1024 });
  let filled = 0;
  inflater.onData = (chunk: Uint8Array) => {
    checkpoint();
    if (filled + chunk.length > out.length) throw wrong;
    out.set(chunk, filled);
    filled += chunk.length;
  };
  try {
    for (let at = 2; at < source.length && !inflater.ended; at += PIECE) {
      checkpoint();
      inflater.push(source.subarray(at, at + PIECE), at + PIECE >= source.length ? Z_FINISH : Z_NO_FLUSH);
    }
  } catch (error) {
    if (error === wrong) return false;
    throw error;
  }
  return inflater.err === 0 && filled === out.length;
}
