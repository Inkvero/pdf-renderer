// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// How a render reads its fonts: the tables through readers of our own, each of which sees one table and counts what is
// read of it, within the budget and on the clock of the render that reads (`FontSession`).

import { RenderError } from './errors.ts';
import { CAPS, CHARGES, counts, enforced, most, tally } from './font-limits.ts';
import type { OutlinesGiven } from './font-limits.ts';
import { ShapingMeter } from './text/shaping-meter.ts';

/** Steps of work between two looks at the clock. */
const CLOCK_EVERY = 1024;

/** What is known of one parsed font, shared by every render that uses it. */
export class FontOwner {
  /** The memory its tables are counted for, in bytes (row 12): a fixed part with the font's bytes, and what is read of them. */
  charge: number;
  /** Why the font was refused at a bound on reading it, the first time: the reason given again if it is refused again. */
  failed: string | undefined;
  /** Renders and checkers that were given the font. */
  uses = 0;
  readonly readers: Map<string, TableReader> = new Map();
  /** What was found of the glyphs used so far (`font-program.ts`): the path commands of each, or why it is refused. */
  readonly programs: Map<number, number | string> = new Map();
  /**
   * Of the CFF glyphs found sound so far, by glyph id: the maps of the subroutines each one's program calls, made once
   * (`font-guard.ts`), which its glyph objects keep in place of the library's.
   */
  readonly subroutineKeys: Map<number, SubroutineKeys> = new Map();
  /** Takes the font out of the font memory. */
  forget: () => void = () => {};

  /** `bytes`: the size of the font file the font library reads (a WOFF file unpacked), held by its table readers. */
  constructor(bytes = 0) {
    this.charge = CHARGES.fixed + bytes;
  }
}

/** The maps of the subroutines a CFF glyph's program calls, local and global, and what a glyph object keeping them is counted for. */
export interface SubroutineKeys {
  readonly local: object;
  readonly global: object;
  readonly bytes: number;
}

/**
 * The fonts of one render (or one checker) while they are read: whose clock and whose budget count. Every call of a
 * font goes through `enter`. The font library swallows errors while it reads a table, so a stop is noted here, makes
 * every further read fail, and is thrown on leaving.
 */
export class FontSession {
  /** Why the work on fonts stopped; thrown by `enter`. */
  stop: Error | undefined;
  /** Whether the stop may not be one on fonts read for this render alone: it came from a count kept on a font. */
  counted = false;
  /**
   * What is left of the budget, in bytes, and steps until the clock is read. Below 0, or not a number: something is to be
   * done (`attend`).
   */
  left: number;
  ticks: number = CLOCK_EVERY;
  /** The part of the budget used by what the render itself holds: glyphs and sets of them. */
  programs = 0;
  /** Of `programs`: the numbers read while glyph programs ran, so far. */
  programNumbers = 0;
  checkpoint: () => void;
  /** The lists of subroutines counted so far (see `font-guard.ts`). */
  readonly subroutines: Set<unknown> = new Set();
  /** The work of laying out text, counted for this render. */
  readonly meter: ShapingMeter;
  /**
   * The outlines of glyphs made in this session and kept until it ends, by glyph object (`font-guard.ts`): a glyph's
   * outline is then made once a render, not each time it is asked for.
   */
  readonly outlines: Map<object, unknown> = new Map();
  /** What the kept outlines are counted for, in bytes: a part of `programs`, given back when they are let go. */
  outlineBytes = 0;
  /**
   * Whether outlines made now are kept: set by a render and a text checker for their sessions. Off once the kept
   * outlines were let go because they passed their bound or before the session would be refused for memory: from then
   * on each outline is made again when it is asked for.
   */
  keepsOutlines = false;
  readonly #owners = new Map<FontOwner, string>();
  readonly #max: number;
  /** Whether this is the session of no render: no budget, no clock, nothing kept stopped. */
  readonly #loose: boolean;
  /** This session's number, by which `last` knows it. */
  readonly #number: number = (sessions += 1);

  constructor(maxInputBytes: number, checkpoint: () => void = () => {}, loose = false) {
    this.#max = loose ? Number.MAX_SAFE_INTEGER : Math.min(Math.max(CHARGES.budgetFloor, CHARGES.budget * maxInputBytes), Number.MAX_SAFE_INTEGER);
    this.left = this.#max;
    this.checkpoint = checkpoint;
    this.#loose = loose;
    this.meter = new ShapingMeter(this);
  }

  /** Adds a font of the render, under the family it is registered as. */
  adopt(owner: FontOwner, family: string): void {
    if (this.#owners.has(owner)) return;
    owner.uses += 1;
    this.#owners.set(owner, family);
    if (last === this.#number) last = undefined;
  }

  /** The family a font was adopted under. */
  familyOf(owner: FontOwner): string {
    return this.#owners.get(owner) ?? '';
  }

  /** Whether another render or checker uses, or used, one of the fonts: what was counted on it may not be ours. */
  get shared(): boolean {
    for (const owner of this.#owners.keys()) if (owner.uses > 1) return true;
    return false;
  }

  /** The charge of the fonts, whoever caused it, and of what this render holds. */
  get charge(): number {
    let sum = this.programs;
    for (const owner of this.#owners.keys()) sum += owner.charge;
    return sum;
  }

  /** The memory the fonts of the render may be counted for. */
  get budget(): number {
    return this.#max;
  }

  /** Runs `work`, all of whose reads of fonts are counted here; nothing in it may wait. Throws what stopped the reading. */
  enter<T>(work: () => T): T {
    if (active === this) return work();
    if (this.stop) throw this.stop;
    const outer = active;
    // oxlint-disable-next-line no-this-alias -- the module's pointer to the session whose reads count now
    active = this;
    const numbers = this.programNumbers;
    try {
      // Another render may have read more of a font the two share.
      if (last !== this.#number) {
        last = this.#number;
        this.left = this.#max;
        this.take(this.charge, 0);
      }
      const result = work();
      // Set by a read inside `work`, whatever became of the error there.
      if (this.stop as Error | undefined) throw this.stop;
      return result;
    } catch (error) {
      throw this.stop ?? error;
    } finally {
      // The glyph programs that ran in `work` have ended, and what they read was let go with them.
      this.endPrograms(numbers);
      active = outer;
    }
  }

  /**
   * Gives back the numbers glyph programs read since `programNumbers` was `from`, once those programs have ended (what
   * they read them into is let go with them), and with them `more` bytes held for those programs. What they made that is
   * kept stays counted, by what counts it.
   */
  endPrograms(from: number, more = 0): void {
    const read = Math.max(0, this.programNumbers - from);
    this.programNumbers -= read;
    if (read + more > 0) this.giveBack(read + more);
  }

  /**
   * Takes `bytes` off what is left of the budget and `steps` off those until the clock is read: the one place both are
   * taken. Stops the render unless a number of 0 or more is left; a count below 0, or not a number, is one of nothing
   * this code holds, and stops it too. `owner`: the font being read.
   */
  take(bytes: number, steps: number, owner?: FontOwner): void {
    this.left -= bytes >= 0 ? bytes : Infinity;
    this.ticks -= steps;
    if (!(this.left >= 0 && this.ticks >= 0)) this.attend(owner);
  }

  /** Counts `bytes` held by the render itself. */
  hold(bytes: number): void {
    this.programs += bytes;
    this.take(bytes, 0);
  }

  /** Gives back `bytes` counted by `hold` once what they stood for is let go: once for each `hold`, never below none. */
  giveBack(bytes: number): void {
    const given = Math.min(bytes, this.programs);
    this.programs -= given;
    this.left += given;
  }

  /** Counts `steps` of work about to be done, or just done, and reads the clock when it is time. */
  tick(steps: number): void {
    this.take(0, steps);
  }

  /** Lets the kept outlines go and gives back what they were counted for. `reason`: why, for a measuring build. */
  letOutlinesGo(reason: OutlinesGiven): void {
    const bytes = this.outlineBytes;
    if (bytes === 0 && this.outlines.size === 0) return;
    counts()?.outlinesGiven?.(bytes, reason, this.outlines.size);
    this.outlines.clear();
    this.outlineBytes = 0;
    this.giveBack(bytes);
  }

  /** Looks at what ran out. */
  attend(owner?: FontOwner): void {
    if (this.stop) throw this.stop;
    // Over the budget: the kept outlines are let go first, and none is kept for the rest of the session; only what is
    // over without them is refused.
    if (!(this.left >= 0) && this.outlineBytes > 0) {
      this.keepsOutlines = false;
      this.letOutlinesGo('memory');
    }
    // A count that is not a number says nothing of what is held: it is over the budget.
    if (!(this.left >= 0) || Number.isNaN(this.ticks)) {
      if (enforced()) this.#overBudget();
      this.left = Number.MAX_SAFE_INTEGER;
    }
    if (!(this.ticks >= 0)) {
      this.ticks = CLOCK_EVERY;
      try {
        this.checkpoint();
      } catch (error) {
        // What was being read is dropped half read, but stays counted on the font.
        owner?.forget();
        this.#halt(error as Error);
      }
    }
  }

  /** Stops the render for what the font is. `counted`: for a count that renders before this one may have added to. */
  refuse(owner: FontOwner, reason: string, counted = false): never {
    owner.forget();
    const family = this.#owners.get(owner) ?? '';
    this.counted = counted;
    return this.#halt(new RenderError('DOCUMENT_INVALID', `Font "${family}" cannot be used: ${reason}.`, { family, reason }));
  }

  /** Stops the render with `error`, which says what is wrong with something other than a font. */
  fail(error: Error): never {
    return this.#halt(error);
  }

  #overBudget(): never {
    for (const owner of this.#owners.keys()) owner.forget();
    this.counted = true;
    return this.#halt(
      new RenderError('LIMIT_EXCEEDED', `the tables read from the fonts take more than ${this.#max} bytes`, { limit: 'maxFontTables', value: this.#max }),
    );
  }

  #halt(error: Error): never {
    // The session of no render is never kept stopped: the next read starts afresh.
    if (this.#loose) {
      this.left = this.#max;
      this.programs = 0;
      this.ticks = CLOCK_EVERY;
      throw error;
    }
    this.stop = error;
    this.left = -1;
    this.ticks = -1;
    throw error;
  }

  /** For a checker, whose checks have a clock each: a check that was stopped by its clock does not stop the next. */
  renew(checkpoint: () => void): void {
    this.checkpoint = checkpoint;
    if (this.stop instanceof RenderError && (this.stop.code === 'TIMEOUT' || this.stop.code === 'ABORTED')) {
      this.stop = undefined;
      this.ticks = CLOCK_EVERY;
      last = undefined;
    }
  }

  /** Writes what was counted of the fonts into the counts object of counting mode, if it is set. */
  report(): void {
    const seen = counts();
    if (!seen) return;
    seen.budget = this.#max;
    seen.charge = this.charge;
    seen.programs = this.programs;
    seen.tables = {};
    for (const [owner, family] of this.#owners) {
      for (const [tag, reader] of owner.readers) {
        seen.tables[`${family}/${tag}`] = { reads: reader.reads, positions: reader.positions, copied: reader.copied, programReads: reader.programReads, length: reader.length };
      }
    }
  }
}

/**
 * The number of the session that counted last: only then is its `left` up to date. A number, so that nothing of a render
 * that has ended (its fonts, their tables, the glyph objects it made) is held by it, not even until the end of the turn.
 */
let last: number | undefined;
/** Sessions made so far: each gets the next number. */
let sessions = 0;

/**
 * Set once the font library is found not to be the code the sizes of what it makes rest on (`TABLE_CODE`): from then on
 * every number and position read of a table is counted as well, at rates that are never under what the tables make.
 */
let aside = false;
/** Whether the tables are counted high (`standAside`). */
export const tablesAside = (): boolean => aside;
/** Counts the tables high from now on (see `aside`). */
export function standAside(): void {
  aside = true;
}

/** Whoever reads a font outside `enter` (a font book made directly, a test): counted, without a budget or a clock. */
const loose: FontSession = new FontSession(Infinity, () => {}, true);

let active: FontSession = loose;

/** The session whose work runs now. */
export const session = (): FontSession => active;

/**
 * One table of a font as the font library reads it: a stream like the one it makes itself, over the bytes of the table
 * alone, its positions from 0. A number past its end fails, a range of bytes is cut there.
 */
export class TableReader {
  readonly buffer: Uint8Array;
  readonly view: DataView;
  readonly length: number;
  /** Where the next read begins. */
  at = 0;
  reads = 0;
  /** Numbers read while glyph programs run. */
  programReads = 0;
  positions = 0;
  copied = 0;
  /** Set when what is read from now on are glyph programs, run by each render again and held by none of the tables. */
  #programs: boolean;
  readonly #cap: number;
  /** What a number and a position of the table are counted for where its objects cannot be counted by their size (`standAside`). */
  readonly #asideNumber: number;
  readonly #asidePosition: number;
  #perNumber: number;
  readonly #owner: FontOwner;

  constructor(owner: FontOwner, tag: string, bytes: Uint8Array) {
    this.#owner = owner;
    this.length = bytes.length;
    // The one table read past its end in fonts that are sound: its short form is read as if it were the long one.
    this.buffer = tag === 'maxp' ? padded(bytes, 26) : bytes;
    this.view = new DataView(this.buffer.buffer, this.buffer.byteOffset, this.buffer.byteLength);
    this.#programs = false;
    this.#cap = CAPS.readsPerByte * bytes.length + CAPS.readsBase;
    const times = tag === 'GPOS' ? CHARGES.timesGPOS : tag === 'GDEF' ? CHARGES.timesGDEF : tag === 'CFF ' ? CHARGES.timesCFF : 1;
    this.#asideNumber = Math.round(CHARGES.number * times);
    this.#asidePosition = Math.round(CHARGES.position * times);
    this.#perNumber = 0;
    this.runPrograms(tag === 'glyf');
  }

  /**
   * Whether the table is read for glyph programs from now on: counted for the render, not for the table. What the table
   * itself makes is counted by its size where it is made (`table-memory.ts`), not by what is read for it.
   */
  runPrograms(on: boolean): void {
    this.#programs = on;
    this.#perNumber = on ? CHARGES.programNumber : 0;
  }

  get pos(): number {
    this.positions += 1;
    if (aside && !this.#programs) this.#spend(this.#asidePosition);
    return this.at;
  }
  set pos(at: number) {
    this.at = at;
  }

  /** Counts `bytes` the font library holds of the table, made in `steps` objects: for the font, whichever render read it. */
  holdTable(bytes: number, steps: number): void {
    this.#owner.charge += bytes;
    active.take(bytes, steps, this.#owner);
  }

  #spend(bytes: number): void {
    const now = active;
    if (this.#programs) now.programs += bytes;
    else this.#owner.charge += bytes;
    now.take(bytes, 0, this.#owner);
  }

  /** Counts a number about to be read, `size` bytes long, and gives its place. */
  #next(size: number): number {
    const at = this.at;
    const now = active;
    const bytes = this.#programs ? this.#perNumber : aside ? this.#asideNumber : 0;
    if (this.#programs) {
      this.programReads += 1;
      now.programs += bytes;
      now.programNumbers += bytes;
    } else {
      this.reads += 1;
      this.#owner.charge += bytes;
    }
    if (now === loose) tally('outsideReads');
    now.take(bytes, 1, this.#owner);
    if (this.reads > this.#cap) this.#tooMuch();
    this.at = at + size;
    return at;
  }

  #tooMuch(): void {
    if (!enforced()) {
      most('readsOverCap', this.reads / this.#cap);
      return;
    }
    this.#owner.failed ??= 'its tables refer to the same data too often';
    active.refuse(this.#owner, this.#owner.failed, true);
  }

  readUInt8(): number {
    return this.view.getUint8(this.#next(1));
  }
  readInt8(): number {
    return this.view.getInt8(this.#next(1));
  }
  readUInt16BE(): number {
    return this.view.getUint16(this.#next(2));
  }
  readInt16BE(): number {
    return this.view.getInt16(this.#next(2));
  }
  readUInt24BE(): number {
    const at = this.#next(3);
    return (this.view.getUint16(at) << 8) + this.view.getUint8(at + 2);
  }
  readInt24BE(): number {
    const at = this.#next(3);
    return (this.view.getInt16(at) << 8) + this.view.getUint8(at + 2);
  }
  readUInt32BE(): number {
    return this.view.getUint32(this.#next(4));
  }
  readInt32BE(): number {
    return this.view.getInt32(this.#next(4));
  }
  readUInt16LE(): number {
    return this.view.getUint16(this.#next(2), true);
  }
  readUInt32LE(): number {
    return this.view.getUint32(this.#next(4), true);
  }

  readBuffer(length: number): Uint8Array {
    // Never more than the table, whatever `length` is; counted before it is copied.
    const bytes = Math.max(0, Math.min(length, this.buffer.length)) || 0;
    this.#next(0);
    this.copied += bytes;
    this.#spend(CHARGES.copy + CHARGES.copyByte * bytes);
    active.tick(bytes >> 6);
    return this.buffer.slice(this.at, (this.at += length));
  }

  readString(length: number, encoding = 'ascii'): string | Uint8Array {
    const bytes = this.readBuffer(length);
    try {
      return decoderFor(ENCODINGS[encoding] ?? encoding).decode(bytes);
    } catch {
      return bytes;
    }
  }
}

const ENCODINGS: Readonly<Record<string, string>> = { utf16le: 'utf-16le', ucs2: 'utf-16le', utf16be: 'utf-16be' };
const decoders = new Map<string, InstanceType<typeof TextDecoder>>();
/** A decoder for the encoding, which keeps nothing from one text to the next. Throws for an unknown one. */
function decoderFor(encoding: string): InstanceType<typeof TextDecoder> {
  let decoder = decoders.get(encoding);
  if (decoder === undefined) {
    decoder = new TextDecoder(encoding);
    decoders.set(encoding, decoder);
  }
  return decoder;
}

function padded(bytes: Uint8Array, more: number): Uint8Array {
  const out = new Uint8Array(bytes.length + more);
  out.set(bytes);
  return out;
}
