// Parts of fontkit 3.0.0 (https://github.com/foliojs/fontkit), Copyright (c) 2014-present Devon Govett, under the
// MIT License in LICENSE.txt beside this file: `GSUBProcessor.applyLookup`, `GPOSProcessor.applyLookup`,
// `OTProcessor.applyLookupList`, `OTProcessor.applyChainingContext`, `OTProcessor.coverageIndex` and
// `OTProcessor.match`, line for line, changed for this
// library only to count the work they do and to check it against bounds: see README.md beside this file.
// The changes are Copyright 2026 The Inkvero Authors, under the Apache License 2.0 of this library.

/**
 * Where the copied code counts its work: the work of laying out the run being laid out, with its bounds and the clock
 * (`ShapingMeter` in `src/text/shaping-meter.ts`). Each method may throw to stop the layout.
 */
export interface LayoutMeter {
  /** Steps about to be done, or just done where only then known. */
  add(steps: number): void;
  /** Reads the clock when it is time, without counting a step of the run. */
  tick(steps: number): void;
  /**
   * Before a piece of at most `width` steps runs, whose size the tables give: checks the steps so far and `width`
   * against the bound, and reads the clock if it would be due within them, without counting them (the piece is counted
   * when it is done).
   */
  ahead(width: number): void;
  /** A list of lookups called by a context begins, and ends. */
  enter(): void;
  leave(): void;
  /** The run is about to have `count` glyphs. */
  glyphs(count: number): void;
  /** A set of marks of `width` glyphs is about to be made. */
  markSet(width: number): void;
  /** A mark is placed `distance` glyphs from what it is placed on. */
  markDistance(distance: number): void;
  /** The glyph class ranges each glyph made or changed is looked up among. */
  readonly ranges: number;
}

/** fontkit's glyph iterator, as the copied code uses it. */
interface Iterator {
  index: number;
  options: unknown;
  flags: { rightToLeft?: unknown };
  markFilteringSet: unknown;
  readonly cur: GlyphInfo;
  reset(options: unknown, index: number, markFilteringSet: unknown): void;
  move(direction: number): unknown;
  next(): GlyphInfo | null;
  increment(count: number): GlyphInfo | undefined;
}
interface GlyphInfo {
  id: number;
  codePoints: number[];
  features: Record<string, unknown>;
  ligatureID: number | null;
  ligatureComponent: number | null;
  isLigated: boolean;
  isMark: boolean;
  shaperInfo: unknown;
  substituted: boolean;
  isMultiplied: boolean;
  cursiveAttachment: number | null;
  markAttachment: number | null;
}
type GlyphInfoClass = new (font: unknown, id: number, codePoints: number[] | undefined, features: unknown) => GlyphInfo;
// The tables are as fontkit decodes them; what is read of them is fontkit's code, unchanged.
// oxlint-disable-next-line no-explicit-any
type Table = any;
interface Lookup {
  flags: { flags: { useMarkFilteringSet?: unknown } };
  markFilteringSet?: number;
  lookupType: number;
  subTables: Iterable<Table>;
}
interface Processor {
  font: Table;
  table: { lookupList: { get(index: number): Lookup } };
  glyphs: GlyphInfo[];
  positions: { xAdvance: number; yAdvance: number; xOffset: number; yOffset: number }[];
  glyphIterator: Iterator;
  currentFeature: string;
  userFeatures: Record<string, unknown> | undefined;
  direction: string;
  ligatureID: number;
  _coverageSetCache?: Map<unknown, unknown>;
  applyLookup(lookupType: number, table: Table): boolean;
  applyLookupList(lookupRecords: Iterable<{ sequenceIndex: number; lookupListIndex: number }>, inputLength: number): boolean;
  coverageIndex(coverage: Table, glyph?: number | null): number;
  match(sequenceIndex: number, sequence: ArrayLike<unknown>, fn: (item: unknown, glyph: GlyphInfo) => unknown, matched?: number[]): unknown;
  getMarkFilteringSet(lookup: Lookup): unknown;
  getClassID(glyph: number, classDef: Table): number;
  sequenceMatchIndices(sequenceIndex: number, sequence: ArrayLike<unknown>): number[] | false;
  sequenceMatches(sequenceIndex: number, sequence: ArrayLike<unknown>): unknown;
  classSequenceMatches(sequenceIndex: number, sequence: ArrayLike<unknown>, classDef: Table): unknown;
  coverageSequenceMatches(sequenceIndex: number, sequence: ArrayLike<unknown>): unknown;
  applyContext(table: Table): boolean;
  applyChainingContext(table: Table): boolean;
  applyPositionValue(sequenceIndex: number, value: Table): void;
  applyAnchor(markRecord: Table, baseAnchor: Table, baseGlyphIndex: number): void;
  getAnchor(anchor: Table): { x: number; y: number };
}

/** Whether each font object has no glyph classes in its `GDEF` table: read once, as the table does not change. */
const classlessFonts = new WeakMap<object, boolean>();

/**
 * Whether `font` has no glyph classes in its `GDEF` table: fontkit's `GlyphInfo` then tests the code points of a glyph,
 * one by one, for being marks each time the glyph is made or its id is set, where it otherwise looks up its class.
 * @internal
 */
export function classless(font: unknown): boolean {
  if (typeof font !== 'object' || font === null) return false;
  let none = classlessFonts.get(font);
  if (none === undefined) {
    none = !(font as { GDEF?: { glyphClassDef?: unknown } | null }).GDEF?.glyphClassDef;
    classlessFonts.set(font, none);
  }
  return none;
}

/**
 * The code points of `glyph` tested one by one when its id is set, in a font without glyph classes (`classless`):
 * counted where there are more than a few, as the characters a glyph is asked for with are.
 * @internal
 */
export function markTests(font: unknown, glyph: { codePoints?: ArrayLike<unknown> } | null | undefined): number {
  const length = glyph?.codePoints?.length ?? 0;
  return length > 16 && classless(font) ? length : 0;
}

const markCoverages = new WeakMap<object, WeakMap<Lookup, Table | null>>();

/**
 * Counts the glyphs of a set of marks before fontkit's `getMarkFilteringSet` makes it (once a processor, as fontkit
 * keeps it): the width of its coverage, read without making anything. fontkit's own function makes it after.
 */
export function countMarkSet(processor: Processor, lookup: Lookup, meter: LayoutMeter): void {
  if (!lookup?.flags?.flags?.useMarkFilteringSet || typeof processor.font !== 'object' || processor.font === null) return;
  // The coverage a lookup names, found once a font object: both are read once and do not change.
  let byLookup = markCoverages.get(processor.font);
  if (byLookup === undefined) markCoverages.set(processor.font, (byLookup = new WeakMap()));
  let coverage: Table | null | undefined = byLookup.get(lookup);
  if (coverage === undefined) {
    coverage = processor.font?.GDEF?.markGlyphSetsDef?.coverage?.[lookup.markFilteringSet as number] ?? null;
    byLookup.set(lookup, coverage);
  }
  if (!coverage || processor._coverageSetCache?.has(coverage)) return;
  let width = 0;
  if (Array.isArray(coverage.glyphs)) width = coverage.glyphs.length;
  else if (Array.isArray(coverage.rangeRecords)) {
    meter.tick(coverage.rangeRecords.length);
    for (const range of coverage.rangeRecords) {
      const span = (range?.end ?? 0) - (range?.start ?? 0) + 1;
      if (span > 0) width += span;
    }
  }
  meter.markSet(width);
}

/**
 * The copied methods for one GSUB (`gpos` false) or GPOS processor, counting into `meter`. `GlyphInfo` is fontkit's
 * glyph info class, as checked by the caller.
 * @internal
 */
export function countedMethods(
  meter: LayoutMeter,
  gpos: boolean,
  GlyphInfo: GlyphInfoClass,
): CountedMethods {
  return madeFor(meter, gpos, GlyphInfo).methods;
}

/**
 * Where `applyLookups` begins and ends the tries of the methods `countedMethods` gives for the same arguments.
 * @internal
 */
export function countedTries(meter: LayoutMeter, gpos: boolean, GlyphInfo: GlyphInfoClass): LookupTries {
  return madeFor(meter, gpos, GlyphInfo).tries;
}

function madeFor(meter: LayoutMeter, gpos: boolean, GlyphInfo: GlyphInfoClass): Made {
  // The same functions for every processor with the same meter and glyph class, made once: so that the engine of each
  // font object runs code that has already been run, rather than new functions of its own.
  // GPOS makes no glyphs: its methods do not depend on the class.
  let byClass = made.get(meter);
  if (byClass === undefined) made.set(meter, (byClass = new Map()));
  const key = gpos ? 'GPOS' : GlyphInfo;
  let found = byClass.get(key);
  if (found === undefined) byClass.set(key, (found = makeCountedMethods(meter, gpos, GlyphInfo)));
  return found;
}

/** Steps summed within a lookup try before they are counted (see `makeCountedMethods`). */
export const PIECE_STEPS = 4096;

type CountedMethods = Pick<Processor, 'applyLookup' | 'applyLookupList' | 'applyChainingContext' | 'coverageIndex' | 'match'>;
/** The tries of lookups of the copied methods: `pass` before each pass of `applyLookups`, `begin` and `end` around each try. */
export interface LookupTries {
  pass(): void;
  begin(): void;
  end(): void;
}
type Made = { methods: CountedMethods; tries: LookupTries };
const made = new WeakMap<LayoutMeter, Map<GlyphInfoClass | 'GPOS', Made>>();

function makeCountedMethods(meter: LayoutMeter, gpos: boolean, GlyphInfo: GlyphInfoClass): Made {
  // The steps of the lookup being tried (`tries`), summed and given to the meter in one count once the try ends, or as soon as
  // the sum passes `PIECE_STEPS`: a piece of more steps than that is counted and checked at once, before the work it
  // counts where that work comes after it. Outside a try, each count goes to the meter as it comes. Before anything
  // else the meter checks (glyphs, mark sets and distances, nesting), the sum so far is counted, so that the bounds
  // are checked in the same order.
  let pending = 0;
  let depth = 0;
  const flush = (): void => {
    if (pending !== 0) {
      const steps = pending;
      pending = 0;
      meter.add(steps);
    }
  };
  const add = (steps: number): void => {
    pending += steps;
    if (pending > PIECE_STEPS || depth === 0) flush();
  };
  // A piece whose size the tables give, before it runs: a piece larger than a sum is checked against the bound and the
  // clock with the sum so far before it runs; its exact count is added once it is done.
  const before = (width: number): void => {
    if (width > PIECE_STEPS) {
      flush();
      meter.ahead(width);
    }
  };
  // A walk of the iterator from `from` to where it is now, counted once it is done: it is at most the run.
  const walked = (iterator: Iterator, from: number): void => {
    add(Math.abs(iterator.index - from) || 0);
  };

  // fontkit 3.0.0's `OTProcessor.coverageIndex`, counting the glyphs or ranges looked through.
  function coverageIndex(this: Processor, coverage: Table, glyph?: number | null): number {
    if (glyph == null) glyph = this.glyphIterator.cur.id;
    switch (coverage.version) {
      case 1: {
        before(1 + coverage.glyphs.length);
        const index = coverage.glyphs.indexOf(glyph);
        add(index === -1 ? 1 + coverage.glyphs.length : 1 + index);
        return index;
      }
      case 2: {
        before(1 + coverage.rangeRecords.length);
        let looked = 1;
        for (let range of coverage.rangeRecords) {
          looked += 1;
          if (range.start <= glyph && glyph <= range.end) {
            add(looked);
            return range.startCoverageIndex + glyph - range.start;
          }
        }
        add(looked);
      }
    }
    return -1;
  }

  // fontkit 3.0.0's `OTProcessor.match`, counting each glyph compared and each glyph walked past, in one count once the
  // match is done: the first walk is of `sequenceIndex` glyphs and those passed over, and the loop takes at most
  // `sequence.length` steps, each walking forward, so the sum of its walks is the distance from where the first step
  // starts to where the last ends. All of it is at most the run.
  function match(this: Processor, sequenceIndex: number, sequence: ArrayLike<unknown>, fn: (item: unknown, glyph: GlyphInfo) => unknown, matched?: number[]): unknown {
    // The first walk is as long as the table says (a backtrack's length, at most); it is checked before it is made.
    before(Math.abs(sequenceIndex) || 0);
    let pos = this.glyphIterator.index;
    let glyph: GlyphInfo | null | undefined = this.glyphIterator.increment(sequenceIndex);
    const start = this.glyphIterator.index;
    let walks = 1 + (Math.abs(sequenceIndex) || 0) + (Math.abs(start - (pos + sequenceIndex)) || 0);
    let idx = 0;
    while (idx < sequence.length && glyph && fn(sequence[idx], glyph)) {
      if (matched) matched.push(this.glyphIterator.index);
      idx++;
      glyph = this.glyphIterator.next();
    }
    walks += Math.abs(this.glyphIterator.index - start) || 0;
    add(walks);
    this.glyphIterator.index = pos;
    if (idx < sequence.length) return false;
    return matched || true;
  }

  // fontkit 3.0.0's `OTProcessor.applyLookupList`, counting the nesting, the walks and the subtables tried.
  function applyLookupList(this: Processor, lookupRecords: Iterable<{ sequenceIndex: number; lookupListIndex: number }>, inputLength: number): boolean {
    flush();
    meter.enter();
    let options = this.glyphIterator.options;
    let markFilteringSet = this.glyphIterator.markFilteringSet;
    let glyphIndex = this.glyphIterator.index;
    add(1 + (Math.abs(inputLength - 1) || 0));
    // `peekIndex`, inline: the same walk, counted.
    this.glyphIterator.increment(inputLength - 1);
    walked(this.glyphIterator, glyphIndex + inputLength - 1);
    let end = this.glyphIterator.index + 1;
    this.glyphIterator.index = glyphIndex;
    for (let lookupRecord of lookupRecords) {
      this.glyphIterator.reset(options, glyphIndex, markFilteringSet);
      add(1 + (Math.abs(lookupRecord.sequenceIndex) || 0));
      this.glyphIterator.increment(lookupRecord.sequenceIndex);
      walked(this.glyphIterator, glyphIndex + lookupRecord.sequenceIndex);
      let index = this.glyphIterator.index;
      let lookup = this.table.lookupList.get(lookupRecord.lookupListIndex);
      flush();
      countMarkSet(this, lookup, meter);
      this.glyphIterator.reset(lookup.flags, index, this.getMarkFilteringSet(lookup));
      let length = this.glyphs.length;
      for (let table of lookup.subTables) {
        add(1);
        if (this.applyLookup(lookup.lookupType, table)) break;
      }
      end = Math.max(end + this.glyphs.length - length, index);
    }
    this.glyphIterator.reset(options, end - 1, markFilteringSet);
    flush();
    meter.leave();
    return true;
  }

  // fontkit 3.0.0's `OTProcessor.applyChainingContext`, with each backtrack, which is copied before it is matched,
  // checked before the copy.
  function applyChainingContext(this: Processor, table: Table): boolean {
    let index;
    switch (table.version) {
      case 1:
        index = this.coverageIndex(table.coverage);
        if (index === -1) return false;
        let set = table.chainRuleSets[index];
        for (let rule of set) {
          before(rule.backtrack.length);
          if (this.sequenceMatches(-rule.backtrack.length, [...rule.backtrack].reverse()) && this.sequenceMatches(1, rule.input) && this.sequenceMatches(1 + rule.input.length, rule.lookahead)) return this.applyLookupList(rule.lookupRecords, rule.inputGlyphCount);
        }
        break;
      case 2:
        if (this.coverageIndex(table.coverage) === -1) return false;
        index = this.getClassID(this.glyphIterator.cur.id, table.inputClassDef);
        let rules = table.chainClassSet[index];
        if (!rules) return false;
        for (let rule of rules) {
          before(rule.backtrack.length);
          if (this.classSequenceMatches(-rule.backtrack.length, [...rule.backtrack].reverse(), table.backtrackClassDef) && this.classSequenceMatches(1, rule.input, table.inputClassDef) && this.classSequenceMatches(1 + rule.input.length, rule.lookahead, table.lookaheadClassDef)) return this.applyLookupList(rule.lookupRecords, rule.inputGlyphCount);
        }
        break;
      case 3:
        before(table.backtrackCoverage.length);
        if (this.coverageSequenceMatches(-table.backtrackGlyphCount, [...table.backtrackCoverage].reverse()) && this.coverageSequenceMatches(0, table.inputCoverage) && this.coverageSequenceMatches(table.inputGlyphCount, table.lookaheadCoverage)) return this.applyLookupList(table.lookupRecords, table.inputGlyphCount);
    }
    return false;
  }

  // fontkit 3.0.0's `GSUBProcessor.applyLookup`, counting; a glyph is counted against the run's bound before it is made.
  function applyGsub(this: Processor, lookupType: number, table: Table): boolean {
    switch (lookupType) {
      case 1: {
        let index = this.coverageIndex(table.coverage);
        if (index === -1) return false;
        let glyph = this.glyphIterator.cur;
        add(meter.ranges + markTests(this.font, glyph));
        switch (table.version) {
          case 1:
            glyph.id = (glyph.id + table.deltaGlyphID) & 65535;
            break;
          case 2:
            glyph.id = table.substitute.get(index);
        }
        return true;
      }
      case 2: {
        let index = this.coverageIndex(table.coverage);
        if (index !== -1) {
          let sequence = table.sequences.get(index);
          if (sequence.length === 0) {
            add(1 + this.glyphs.length);
            this.glyphs.splice(this.glyphIterator.index, 1);
            this.glyphIterator.index--;
            return true;
          }
          flush();
          meter.glyphs(this.glyphs.length + sequence.length - 1);
          add(this.glyphs.length + sequence.length * (1 + meter.ranges) + markTests(this.font, this.glyphIterator.cur));
          this.glyphIterator.cur.id = sequence[0];
          this.glyphIterator.cur.ligatureComponent = 0;
          let features = this.glyphIterator.cur.features;
          let curGlyph = this.glyphIterator.cur;
          let replacement = sequence.slice(1).map((gid: number, i: number) => {
            let glyph = new GlyphInfo(this.font, gid, undefined, features);
            glyph.shaperInfo = curGlyph.shaperInfo;
            glyph.isLigated = curGlyph.isLigated;
            glyph.ligatureComponent = i + 1;
            glyph.substituted = true;
            glyph.isMultiplied = true;
            return glyph;
          });
          this.glyphs.splice(this.glyphIterator.index + 1, 0, ...replacement);
          this.glyphIterator.index += replacement.length;
          return true;
        }
        return false;
      }
      case 3: {
        let index = this.coverageIndex(table.coverage);
        if (index !== -1) {
          let alt = this.userFeatures && this.userFeatures[this.currentFeature];
          let userIndex = Number.isInteger(alt) && (alt as number) > 0 ? (alt as number) - 1 : 0;
          let alternates = table.alternateSet.get(index);
          if (userIndex >= alternates.length) userIndex = 0;
          add(meter.ranges + markTests(this.font, this.glyphIterator.cur));
          this.glyphIterator.cur.id = alternates[userIndex];
          return true;
        }
        return false;
      }
      case 4: {
        let index = this.coverageIndex(table.coverage);
        if (index === -1) return false;
        const ligatures = table.ligatureSets.get(index);
        // One step a ligature of the set, counted for the whole set before it is tried.
        add(ligatures?.length ?? 0);
        for (let ligature of ligatures) {
          let matched = this.sequenceMatchIndices(1, ligature.components);
          if (!matched) continue;
          let curGlyph = this.glyphIterator.cur;
          let characters = curGlyph.codePoints.slice();
          for (let index of matched) characters.push(...this.glyphs[index]!.codePoints);
          // The ligature made, the glyphs up to its last part gone through, those after it with the same ligature,
          // and each part taken out of the run.
          add(characters.length + meter.ranges + (1 + matched.length) * this.glyphs.length);
          let ligatureGlyph = new GlyphInfo(this.font, ligature.glyph, characters, curGlyph.features);
          ligatureGlyph.shaperInfo = curGlyph.shaperInfo;
          ligatureGlyph.isLigated = true;
          ligatureGlyph.substituted = true;
          let isMarkLigature = curGlyph.isMark;
          for (let i = 0; i < matched.length && isMarkLigature; i++) isMarkLigature = this.glyphs[matched[i]!]!.isMark;
          ligatureGlyph.ligatureID = isMarkLigature ? null : this.ligatureID++;
          let lastLigID = curGlyph.ligatureID;
          let lastNumComps = curGlyph.codePoints.length;
          let curComps = lastNumComps;
          let idx = this.glyphIterator.index + 1;
          for (let matchIndex of matched) {
            if (isMarkLigature) idx = matchIndex;
            else
              while (idx < matchIndex) {
                var ligatureComponent = curComps - lastNumComps + Math.min(this.glyphs[idx]!.ligatureComponent || 1, lastNumComps);
                this.glyphs[idx]!.ligatureID = ligatureGlyph.ligatureID;
                this.glyphs[idx]!.ligatureComponent = ligatureComponent;
                idx++;
              }
            lastLigID = this.glyphs[idx]!.ligatureID;
            lastNumComps = this.glyphs[idx]!.codePoints.length;
            curComps += lastNumComps;
            idx++;
          }
          if (lastLigID && !isMarkLigature)
            for (let i = idx; i < this.glyphs.length; i++)
              if (this.glyphs[i]!.ligatureID === lastLigID) {
                var ligatureComponent = curComps - lastNumComps + Math.min(this.glyphs[i]!.ligatureComponent || 1, lastNumComps);
                this.glyphs[i]!.ligatureComponent = ligatureComponent;
              } else break;
          for (let i = matched.length - 1; i >= 0; i--) this.glyphs.splice(matched[i]!, 1);
          this.glyphs[this.glyphIterator.index] = ligatureGlyph;
          return true;
        }
        return false;
      }
      case 5:
        return this.applyContext(table);
      case 6:
        return this.applyChainingContext(table);
      case 7:
        add(1);
        return this.applyLookup(table.lookupType, table.extension);
      case 8: {
        let index = this.coverageIndex(table.coverage);
        if (index === -1) return false;
        if (this.coverageSequenceMatches(-table.backtrackGlyphCount, table.backtrackCoverage) && this.coverageSequenceMatches(1, table.lookaheadCoverage)) {
          add(meter.ranges + markTests(this.font, this.glyphIterator.cur));
          this.glyphIterator.cur.id = table.substitute.get(index);
          return true;
        }
        return false;
      }
      default:
        throw new Error(`GSUB lookupType ${lookupType} is not supported`);
    }
  }

  // Type 3 of fontkit 3.0.0's `GPOSProcessor.applyLookup`, counting.
  function applyCursive(this: Processor, table: Table): boolean {
    // `peekIndex()`
    let at = this.glyphIterator.index;
    this.glyphIterator.increment(1);
    walked(this.glyphIterator, at);
    let nextIndex = this.glyphIterator.index;
    this.glyphIterator.index = at;
    let nextGlyph = this.glyphs[nextIndex];
    if (!nextGlyph) return false;
    let curRecord = table.entryExitRecords[this.coverageIndex(table.coverage)];
    if (!curRecord || !curRecord.exitAnchor) return false;
    let nextRecord = table.entryExitRecords[this.coverageIndex(table.coverage, nextGlyph.id)];
    if (!nextRecord || !nextRecord.entryAnchor) return false;
    let entry = this.getAnchor(nextRecord.entryAnchor);
    let exit = this.getAnchor(curRecord.exitAnchor);
    let cur = this.positions[this.glyphIterator.index]!;
    let next = this.positions[nextIndex]!;
    let d;
    switch (this.direction) {
      case 'ltr':
        cur.xAdvance = exit.x + cur.xOffset;
        d = entry.x + next.xOffset;
        next.xAdvance -= d;
        next.xOffset -= d;
        break;
      case 'rtl':
        d = exit.x + cur.xOffset;
        cur.xAdvance -= d;
        cur.xOffset -= d;
        next.xAdvance = entry.x + next.xOffset;
    }
    if (this.glyphIterator.flags.rightToLeft) {
      this.glyphIterator.cur.cursiveAttachment = nextIndex;
      cur.yOffset = entry.y - exit.y;
    } else {
      nextGlyph.cursiveAttachment = this.glyphIterator.index;
      cur.yOffset = exit.y - entry.y;
    }
    return true;
  }

  // fontkit 3.0.0's `GPOSProcessor.applyLookup`, counting; the iterator's `peek` and `peekIndex` written out, so that
  // their walks are counted. The distance of each mark placed is counted against the run's bound.
  function applyGpos(this: Processor, lookupType: number, table: Table): boolean {
    switch (lookupType) {
      case 1: {
        let index = this.coverageIndex(table.coverage);
        if (index === -1) return false;
        switch (table.version) {
          case 1:
            this.applyPositionValue(0, table.value);
            break;
          case 2:
            this.applyPositionValue(0, table.values.get(index));
        }
        return true;
      }
      case 2: {
        // `peek()`
        let at = this.glyphIterator.index;
        let nextGlyph = this.glyphIterator.increment(1);
        walked(this.glyphIterator, at);
        this.glyphIterator.index = at;
        if (!nextGlyph) return false;
        let index = this.coverageIndex(table.coverage);
        if (index === -1) return false;
        switch (table.version) {
          case 1:
            let set = table.pairSets.get(index);
            before(1 + set.length);
            let looked = 1;
            for (let pair of set) {
              looked += 1;
              if (pair.secondGlyph === nextGlyph.id) {
                add(looked);
                this.applyPositionValue(0, pair.value1);
                this.applyPositionValue(1, pair.value2);
                return true;
              }
            }
            add(looked);
            return false;
          case 2:
            let class1 = this.getClassID(this.glyphIterator.cur.id, table.classDef1);
            let class2 = this.getClassID(nextGlyph.id, table.classDef2);
            if (class1 === -1 || class2 === -1) return false;
            var pair = table.classRecords.get(class1).get(class2);
            this.applyPositionValue(0, pair.value1);
            this.applyPositionValue(1, pair.value2);
            return true;
        }
        // As in fontkit, which falls through to type 3 here.
        return applyCursive.call(this, table);
      }
      case 3:
        return applyCursive.call(this, table);
      case 4: {
        let markIndex = this.coverageIndex(table.markCoverage);
        if (markIndex === -1) return false;
        let baseGlyphIndex = this.glyphIterator.index;
        while (--baseGlyphIndex >= 0 && (this.glyphs[baseGlyphIndex]!.isMark || this.glyphs[baseGlyphIndex]!.ligatureComponent! > 0));
        add(this.glyphIterator.index - baseGlyphIndex);
        if (baseGlyphIndex < 0) return false;
        let baseIndex = this.coverageIndex(table.baseCoverage, this.glyphs[baseGlyphIndex]!.id);
        if (baseIndex === -1) return false;
        let markRecord = table.markArray[markIndex];
        let baseAnchor = table.baseArray[baseIndex][markRecord.class];
        flush();
        meter.markDistance(this.glyphIterator.index - baseGlyphIndex);
        this.applyAnchor(markRecord, baseAnchor, baseGlyphIndex);
        return true;
      }
      case 5: {
        let markIndex = this.coverageIndex(table.markCoverage);
        if (markIndex === -1) return false;
        let baseGlyphIndex = this.glyphIterator.index;
        while (--baseGlyphIndex >= 0 && this.glyphs[baseGlyphIndex]!.isMark);
        add(this.glyphIterator.index - baseGlyphIndex);
        if (baseGlyphIndex < 0) return false;
        let ligIndex = this.coverageIndex(table.ligatureCoverage, this.glyphs[baseGlyphIndex]!.id);
        if (ligIndex === -1) return false;
        let ligAttach = table.ligatureArray[ligIndex];
        let markGlyph = this.glyphIterator.cur;
        let ligGlyph = this.glyphs[baseGlyphIndex]!;
        let compIndex =
          ligGlyph.ligatureID && ligGlyph.ligatureID === markGlyph.ligatureID && markGlyph.ligatureComponent! > 0
            ? Math.min(markGlyph.ligatureComponent!, ligGlyph.codePoints.length) - 1
            : ligGlyph.codePoints.length - 1;
        let markRecord = table.markArray[markIndex];
        let baseAnchor = ligAttach[compIndex][markRecord.class];
        flush();
        meter.markDistance(this.glyphIterator.index - baseGlyphIndex);
        this.applyAnchor(markRecord, baseAnchor, baseGlyphIndex);
        return true;
      }
      case 6: {
        let mark1Index = this.coverageIndex(table.mark1Coverage);
        if (mark1Index === -1) return false;
        // `peekIndex(-1)`
        let at = this.glyphIterator.index;
        this.glyphIterator.increment(-1);
        walked(this.glyphIterator, at);
        let prevIndex = this.glyphIterator.index;
        this.glyphIterator.index = at;
        let prev = this.glyphs[prevIndex];
        if (!prev || !prev.isMark) return false;
        let cur = this.glyphIterator.cur;
        let good = false;
        if (cur.ligatureID === prev.ligatureID) {
          if (!cur.ligatureID) good = true;
          else if (cur.ligatureComponent === prev.ligatureComponent) good = true;
        } else if ((cur.ligatureID && !cur.ligatureComponent) || (prev.ligatureID && !prev.ligatureComponent)) good = true;
        if (!good) return false;
        let mark2Index = this.coverageIndex(table.mark2Coverage, prev.id);
        if (mark2Index === -1) return false;
        let markRecord = table.mark1Array[mark1Index];
        let baseAnchor = table.mark2Array[mark2Index][markRecord.class];
        flush();
        meter.markDistance(this.glyphIterator.index - prevIndex);
        this.applyAnchor(markRecord, baseAnchor, prevIndex);
        return true;
      }
      case 7:
        return this.applyContext(table);
      case 8:
        return this.applyChainingContext(table);
      case 9:
        add(1);
        return this.applyLookup(table.lookupType, table.extension);
      default:
        throw new Error(`Unsupported GPOS table: ${lookupType}`);
    }
  }

  // The try of one lookup at one glyph, which `applyLookups` begins and ends around the subtables it tries: its steps are
  // counted when it ends. A try that ends in an error leaves its sum behind, and the next pass begins with none.
  const tries: LookupTries = {
    pass() {
      depth = 0;
      pending = 0;
    },
    begin() {
      depth = 1;
    },
    end() {
      depth = 0;
      flush();
    },
  };

  return { methods: { applyLookup: gpos ? applyGpos : applyGsub, applyLookupList, applyChainingContext, coverageIndex, match }, tries };
}

/**
 * fontkit's glyph info class, as fontkit's GSUB `applyLookup` (`apply`) makes one, run on a stand-in that reads
 * nothing of a font: `undefined` when it makes none.
 * @internal
 */
export function glyphInfoOf(apply: (this: unknown, lookupType: number, table: unknown) => unknown): GlyphInfoClass | undefined {
  const glyph = { id: 0, codePoints: [], features: {}, ligatureComponent: 0, shaperInfo: null, isLigated: false };
  const stand = {
    font: {},
    glyphs: [glyph] as unknown[],
    glyphIterator: { index: 0, cur: glyph },
    coverageIndex: () => 0,
  };
  try {
    apply.call(stand, 2, { coverage: {}, sequences: { get: () => [0, 1] } });
  } catch {
    return undefined;
  }
  const made = (stand.glyphs[1] as { constructor?: unknown } | undefined)?.constructor;
  return typeof made === 'function' ? (made as GlyphInfoClass) : undefined;
}
