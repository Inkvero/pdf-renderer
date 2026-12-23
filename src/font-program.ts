// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The check of one glyph before the font library draws or embeds it: how much work and memory its program takes.
// Each walker goes through a program as the library does (fontkit 3.0.0), without making anything.

import { CAPS, most } from './font-limits.ts';
import { session } from './font-reader.ts';

/** Where a program or a subroutine lies in its table. */
interface Span {
  offset: number;
  length: number;
}

/** What the library holds of a `CFF ` table, as far as its programs need it. */
export interface CffTable {
  topDict: { CharStrings: Span[] };
  globalSubrIndex?: Span[];
  privateDictForGlyph(glyph: number): { Subrs?: Span[] | null } | null | undefined;
}

/** The subroutines a glyph program calls, by the number the library keeps them under, in the order they are called. */
export interface CalledSubroutines {
  local: number[];
  global: number[];
}

const bias = (count: number): number => (count < 1240 ? 107 : count < 33900 ? 1131 : 32768);

/** Operands each operator of the escape byte takes from the stack: the four flexes, and nothing else. */
const FLEX: Readonly<Record<number, number>> = { 34: 7, 35: 13, 36: 9, 37: 11 };

/**
 * Walks the charstring of a glyph. Gives the path commands it draws, or the reason the glyph is refused: an operator
 * that does not draw, hint or call; more nested calls, operands or operators than a glyph may have. A program that ends in the
 * middle of a number, or a glyph without one, is left to the library, which fails there too. `called`, if given, gets the
 * number of each subroutine the program calls, as the library numbers it, local and global apart, once for each call.
 */
export function walkCharstring(cff: CffTable, bytes: Uint8Array, glyph: number, called?: CalledSubroutines): number | string {
  const program = cff.topDict.CharStrings[glyph];
  if (program === undefined) return 0;
  const globals = cff.globalSubrIndex ?? [];
  const locals = cff.privateDictForGlyph(glyph)?.Subrs ?? [];
  const now = session();
  // The operands. The library takes them from the front, which only their number and the last one matter for here.
  const stack: number[] = [];
  let taken = 0;
  let stems = 0;
  let commands = 0;
  let operators = 0;
  let at = program.offset;
  let end = at + program.length;
  let widthSeen = false;
  let open = false;
  let deepest = 0;
  let highest = 0;

  const size = (): number => stack.length - taken;
  const clear = (): void => {
    stack.length = 0;
    taken = 0;
  };
  const shift = (count: number): void => {
    taken += Math.min(count, size());
    if (taken === stack.length) clear();
  };
  const width = (): void => {
    if (!widthSeen) shift(1);
    widthSeen = true;
  };
  const move = (operands: number): void => {
    if (size() > operands) width();
    shift(operands);
    commands += open ? 2 : 1;
    open = true;
  };
  const hints = (): void => {
    if (size() % 2 !== 0) width();
    stems += size() >> 1;
    clear();
  };
  /** Operands in groups of `each`, as many as there are beyond `rest`, a command for each group. */
  const groups = (each: number, rest = 0): void => {
    while (size() >= each + rest) {
      shift(each);
      commands += 1;
    }
  };

  /** Runs from `at` to `end`; a reason stops everything. `undefined`: ran through. */
  const run = (depth: number): string | undefined => {
    if (depth > CAPS.programDepth) return `a glyph nests more than ${CAPS.programDepth} subroutines`;
    if (depth > deepest) deepest = depth;
    while (at < end) {
      // Past the end of the table the library's next read fails.
      if (at >= bytes.length) return CUT;
      const op = bytes[at]!;
      at += 1;
      if (op >= 32 || op === 28) {
        const more = op === 28 ? 2 : op < 247 ? 0 : op < 255 ? 1 : 4;
        if (at + more > bytes.length) return CUT;
        // Fractions name no subroutine: the library finds none and goes on.
        stack.push(
          op === 28
            ? ((bytes[at]! << 24) | (bytes[at + 1]! << 16)) >> 16
            : op < 247
              ? op - 139
              : op < 251
                ? (op - 247) * 256 + bytes[at]! + 108
                : op < 255
                  ? -(op - 251) * 256 - bytes[at]! - 108
                  : ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) / 65536,
        );
        at += more;
        if (size() > highest) highest = size();
        if (size() > CAPS.programStack) return `a glyph has more than ${CAPS.programStack} operands at once`;
        continue;
      }
      operators += 1;
      now.tick(1);
      if (operators > CAPS.programOperators) return `a glyph has more than ${CAPS.programOperators} operators`;
      switch (op) {
        case 1:
        case 3:
        case 18:
        case 23:
          hints();
          break;
        case 19:
        case 20:
          hints();
          at += (stems + 7) >> 3;
          break;
        case 4:
        case 22:
          move(1);
          break;
        case 21:
          move(2);
          break;
        case 5:
          groups(2);
          break;
        case 6:
        case 7:
          groups(1);
          break;
        case 8:
          // The library takes a last, short group too.
          while (size() > 0) {
            shift(6);
            commands += 1;
          }
          break;
        case 24:
          groups(6, 2);
          shift(2);
          commands += 1;
          break;
        case 25:
          groups(2, 6);
          shift(6);
          commands += 1;
          break;
        case 26:
        case 27:
          if (size() % 2 !== 0) shift(1);
          groups(4);
          break;
        case 30:
        case 31:
          while (size() >= 4) {
            shift(4);
            if (size() === 1) shift(1);
            commands += 1;
          }
          break;
        case 14:
          if (size() > 0) width();
          if (open) commands += 1;
          open = false;
          break;
        case 11:
          return undefined;
        case 10:
        case 29: {
          const subroutines = op === 10 ? locals : globals;
          // As the library: an operand that is missing makes no index, and so calls nothing.
          const operand = size() > 0 ? stack.pop()! : NaN;
          if (taken >= stack.length) clear();
          const index = operand + bias(subroutines.length);
          const subroutine = subroutines[index];
          if (subroutine === undefined) break;
          called?.[op === 10 ? 'local' : 'global'].push(index);
          const back = at;
          const until = end;
          at = subroutine.offset;
          end = at + subroutine.length;
          const reason = run(depth + 1);
          if (reason !== undefined) return reason;
          at = back;
          end = until;
          break;
        }
        case 12: {
          if (at >= bytes.length) return CUT;
          const operands = FLEX[bytes[at]!];
          at += 1;
          if (operands === undefined) return 'a glyph uses an operator that does not draw';
          shift(operands);
          commands += 2;
          break;
        }
        default:
          return 'a glyph uses an operator that does not draw';
      }
    }
    return undefined;
  };

  const reason = run(0);
  most('operators', operators);
  most('depth', deepest);
  most('stack', highest);
  return reason === undefined || reason === CUT ? commands + (open ? 1 : 0) : reason;
}
/** The program is cut off: the library fails at the same place. */
const CUT = 'cut';

/** What the check of TrueType glyphs remembers: for each composite and its parts the points with repeats and the depth. */
export interface Outline {
  points: number;
  depth: number;
}

/**
 * Walks the outline of a TrueType glyph and of the glyphs it is put together from. Gives 0, or the reason the glyph
 * is refused: points and contours whose product is too large; parts that lead back to the glyph, are not in the font, are nested
 * too deep or have too many points together. `offsets`: the glyph offsets; `known` keeps what was found of each glyph.
 */
export function walkOutline(bytes: Uint8Array, offsets: readonly number[], glyphs: number, glyph: number, known: Map<number, Outline | undefined>): number | string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const now = session();

  const walk = (id: number, level: number): Outline | string => {
    if (known.has(id)) return known.get(id) ?? 'the parts of a glyph lead back to it';
    // Before any part is looked at, so that the walk itself is no deeper.
    if (level > CAPS.compositeDepth) return `the parts of a glyph are nested more than ${CAPS.compositeDepth} deep`;
    known.set(id, undefined);
    const found = look(id, level);
    // A refusal is that of the glyph asked for: a part of it may be sound by itself.
    if (typeof found === 'string') known.delete(id);
    else known.set(id, found);
    return found;
  };

  const look = (id: number, level: number): Outline | string => {
    const start = offsets[id];
    if (start === undefined || start === offsets[id + 1] || start + 10 > bytes.length) return { points: 0, depth: 0 };
    const contours = view.getInt16(start);
    if (contours === 0) return { points: 0, depth: 0 };
    if (contours > 0) {
      const last = start + 10 + 2 * (contours - 1);
      if (last + 2 > bytes.length) return { points: 0, depth: 0 };
      // A repeated flag may run up to 254 points past the last one.
      const points = view.getUint16(last) + 1;
      most('pointsTimesContours', points * contours);
      if (points * contours > CAPS.pointsTimesContours) return 'a glyph has too many points and contours';
      return { points, depth: 0 };
    }
    let points = 0;
    let depth = 0;
    let at = start + 10;
    let flags = MORE;
    while ((flags & MORE) !== 0) {
      now.tick(1);
      if (at + 4 > bytes.length) break;
      flags = view.getUint16(at);
      const part = view.getUint16(at + 2);
      at += 4 + (flags & WORDS ? 4 : 2) + (flags & SCALE ? 2 : flags & TWO_SCALES ? 4 : flags & MATRIX ? 8 : 0);
      if (part >= glyphs) return 'a glyph has a part that is not in the font';
      const found = walk(part, level + 1);
      if (typeof found === 'string') return found;
      points += found.points;
      if (found.depth + 1 > depth) depth = found.depth + 1;
      if (points > CAPS.compositePoints) return `the parts of a glyph have more than ${CAPS.compositePoints} points together`;
      if (depth > CAPS.compositeDepth) return `the parts of a glyph are nested more than ${CAPS.compositeDepth} deep`;
    }
    most('compositeDepth', depth);
    most('compositePoints', points);
    return { points, depth };
  };

  const found = walk(glyph, 0);
  return typeof found === 'string' ? found : 0;
}
const WORDS = 1;
const SCALE = 8;
const MORE = 32;
const TWO_SCALES = 64;
const MATRIX = 128;
