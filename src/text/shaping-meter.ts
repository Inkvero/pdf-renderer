// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The work of laying out text, counted for one render (`ShapingMeter`, bounds of row 13 of the font rules): by the
// copied lookup code (`src/vendor/fontkit-lookups/`) where it is installed; by the meter of this file on fontkit's own
// processors where that copy stands aside (another fontkit); and on the processor of Apple's tables (`morx`), with its
// ligature step copied (`src/vendor/fontkit-lookups/apple-ligature.ts`) where fontkit's code is the code copied.
// Everything is put on the processors of one font object as own properties, never on their prototypes.

import type { Font } from 'fontkit';
import { RenderError } from '../errors.ts';
import { CAPS, CHARGES, ENFORCE_LAYOUT, TABLE_SIZES as S, enforced, most } from '../font-limits.ts';
import type { FontOwner, FontSession, TableReader } from '../font-reader.ts';
import { layer, layerOf } from '../list-layers.ts';
import { classless, markTests } from '../vendor/fontkit-lookups/counted.ts';
import type { LayoutMeter } from '../vendor/fontkit-lookups/counted.ts';
import { countedLigature } from '../vendor/fontkit-lookups/apple-ligature.ts';
import type { AppleLigatureProcessor } from '../vendor/fontkit-lookups/apple-ligature.ts';

interface Info {
  isMark: boolean;
  markAttachment: number | null;
  codePoints?: readonly number[];
}
interface Coverage {
  version: number;
  glyphs?: unknown[];
  rangeRecords?: { start: number; end: number }[];
}
type Sequence = readonly unknown[];
/** A rule of a context, plain (`classes` where it is by classes) or chained. */
interface Rule {
  backtrack?: Sequence;
  input?: Sequence;
  classes?: Sequence;
  lookahead?: Sequence;
}
interface ClassDef {
  version: number;
  classRangeRecord?: unknown[];
}
interface LookupRecord {
  sequenceIndex: number;
  lookupListIndex: number;
}
interface Lazy<T> {
  get(index: number): T | null | undefined;
}
type RuleSets = readonly (readonly Rule[] | null)[];
interface Subtable {
  version?: number;
  coverage?: Coverage;
  /** Of an extension: the type of what it stands for, and that itself. */
  lookupType?: number;
  extension?: Subtable;
  /** Of contexts. */
  ruleSets?: RuleSets;
  chainRuleSets?: RuleSets;
  classSet?: RuleSets;
  chainClassSet?: RuleSets;
  classDef?: ClassDef;
  backtrackClassDef?: ClassDef;
  inputClassDef?: ClassDef;
  lookaheadClassDef?: ClassDef;
  coverages?: readonly Coverage[];
  backtrackCoverage?: readonly Coverage[];
  inputCoverage?: readonly Coverage[];
  lookaheadCoverage?: readonly Coverage[];
  /** Of positioning. */
  classDef1?: ClassDef;
  classDef2?: ClassDef;
  markCoverage?: Coverage;
  baseCoverage?: Coverage;
  ligatureCoverage?: Coverage;
  mark1Coverage?: Coverage;
  mark2Coverage?: Coverage;
  sequences?: Lazy<Sequence>;
  ligatureSets?: Lazy<Sequence>;
  pairSets?: Lazy<Sequence>;
}
interface Lookup {
  lookupType: number;
  subTables: readonly Subtable[];
  flags: { flags: { useMarkFilteringSet?: boolean; ignoreMarks?: boolean; ignoreBaseGlyphs?: boolean; ignoreLigatures?: boolean }; markAttachmentType?: number };
  markFilteringSet?: number;
}
interface LookupEntry {
  feature: string;
  index: number;
  lookup: Lookup;
}
interface GlyphIterator {
  index: number;
  readonly cur: { features: object; codePoints?: readonly number[] };
  move(direction: number): unknown;
  reset(options: unknown, index: number, markFilteringSet: Set<number> | null): void;
}
/** fontkit's `OTProcessor`, as far as it is counted. */
interface Processor {
  font: Font;
  table: { lookupList: Lazy<Lookup> | null };
  glyphs: Info[];
  positions: unknown;
  glyphIterator: GlyphIterator;
  currentFeature: string | null;
  userFeatures: unknown;
  direction: string;
  ligatureID: number;
  isReverseLookup(lookup: Lookup): boolean;
  features: Record<string, { lookupListIndexes: number[] } | undefined>;
  lookupsForFeatures(features?: string[], exclude?: number[]): LookupEntry[];
  applyLookups(lookups: LookupEntry[], glyphs: Info[], positions: unknown): void;
  applyLookup(type: number, table: Subtable): unknown;
  applyLookupList(records: LookupRecord[], inputLength: number): unknown;
  coverageIndex(coverage: Coverage, glyph?: number): number;
  getClassID(glyph: number, classes: ClassDef): number;
  match(sequenceIndex: number, sequence: unknown[], fn: unknown, matched?: number[]): unknown;
  getMarkFilteringSet(lookup: Lookup): Set<number> | null;
  fixAttachments?(glyphs: Info[], positions: unknown): void;
}
interface Limits {
  ops: number;
  len: number;
}
interface AppleProcessor {
  limits: Limits;
  /** The glyph the contextual subtable that runs has marked. */
  markedGlyph: number | null;
  process(glyphs: unknown[], features?: unknown): unknown;
  processSubtable(subtable: unknown, glyphs: unknown[]): unknown;
  glyphs: unknown[];
  _insertGlyphs(index: number, action: number, count: number, before: boolean): number;
}
interface Inside extends Font {
  _variationProcessor?: unknown;
  _layoutEngine: { engine?: { GSUBProcessor?: Processor | null; GPOSProcessor?: Processor | null; morxProcessor?: AppleProcessor } };
  GDEF?: {
    glyphClassDef?: ClassDef | null;
    markAttachClassDef?: ClassDef | null;
    markGlyphSetsDef?: { coverage?: (Coverage | null)[] } | null;
  };
}

const TOO_MUCH = 'its layout rules take too much work';

/**
 * The work of laying out the runs of one render, counted where it is done, with the clock read every
 * `CAPS.clockSteps` steps at most and before each piece counted ahead. The run being laid out is the one `begin`
 * started: one at a time, and nothing in it waits.
 */
export class ShapingMeter {
  readonly session: FontSession;
  /** The font the run is laid out with. */
  owner: FontOwner | undefined;
  /** Steps of the run so far, and its characters. */
  steps = 0;
  characters = 0;
  nesting = 0;
  /** The bound of the steps of the run, and the steps up to which what the tables say is a good enough count (the fallback). */
  mostSteps = 0;
  roughly = 0;
  mostGlyphs = 0;
  /** Class ranges looked through for each glyph that is made or changed. */
  ranges = 0;
  /** The glyphs of the run, as the lookups change them (the fallback). */
  run: readonly Info[] = [];
  /** The result of the first coverage looked up since it was cleared (the fallback). */
  first: number | undefined;
  /** The distances of marks to what they are placed on, so far in the run. */
  distances = 0;
  /** The steps of the run at which the clock is read next. */
  #clockAt: number = CAPS.clockSteps;
  /** The steps of the run past which `add` looks at the clock and the bound: the nearer of the two. */
  #next: number = CAPS.clockSteps;
  /** Whether a bound refuses the run that passes it. */
  #enforce = false;

  constructor(session: FontSession) {
    this.session = session;
  }

  /** Starts counting a run of `characters` laid out with the font of `owner`, whose glyph class tables have `ranges`. */
  begin(owner: FontOwner | undefined, characters: number, ranges: number): void {
    this.owner = owner;
    // What is left until the clock, carried from the run before.
    this.#clockAt -= this.steps;
    this.steps = 0;
    this.nesting = 0;
    this.distances = 0;
    this.characters = characters;
    this.ranges = ranges;
    this.mostSteps = CAPS.stepsPerCharacter * (characters + 16);
    this.roughly = this.mostSteps / 4;
    this.mostGlyphs = Math.min(CAPS.runGlyphsPerCharacter * characters + CAPS.runGlyphsBase, Math.max(CAPS.runGlyphs, characters));
    this.#enforce = ENFORCE_LAYOUT && enforced();
    this.#next = this.#enforce ? Math.min(this.#clockAt, this.mostSteps) : this.#clockAt;
    // oxlint-disable-next-line no-this-alias -- the meter of the run being laid out, for the counts of the fallback
    running = this;
    // Each character is looked up among the classes when its glyph is set up.
    this.add(characters * (1 + ranges));
  }

  /** Ends the run: its counts are noted. */
  end(glyphs: number): void {
    if (running === this) running = undefined;
    this.run = [];
    if (this.characters > 0) {
      most('steps', this.steps);
      most('stepsPerCharacter', this.steps / this.characters);
      most('runGlyphs', glyphs);
      most('runGlyphsOverCap', glyphs / this.mostGlyphs);
    }
  }

  /** Counts `steps` about to be done (or, where they are known only then, just done), and reads the clock when it is time. */
  add(steps: number): void {
    // One comparison: with the nearer of the clock and the bound (`#next`), each looked at in `#due`; as everywhere here,
    // a count that is not a number is past every bound.
    if (!((this.steps += steps) <= this.#next)) this.#due();
  }

  /** Reads the clock without counting a step: for work on the font's tables rather than on the run. */
  tick(steps: number): void {
    this.#clockAt -= steps;
    if (!(this.#clockAt >= this.#next)) this.#next = this.#clockAt;
    if (!(this.steps <= this.#next)) this.#due();
  }

  /** Before a piece of at most `width` steps whose size the tables give: the bound and the clock, without counting it. */
  ahead(width: number): void {
    const after = this.steps + width;
    if (after <= this.#next) return;
    if (!(after <= this.mostSteps) && this.#enforce) this.refuse(TOO_MUCH);
    if (!(after <= this.#clockAt)) {
      this.#clockAt = this.steps + CAPS.clockSteps;
      this.session.ticks = -1;
      this.session.attend(this.owner);
      this.#next = this.#enforce && this.steps <= this.mostSteps ? Math.min(this.#clockAt, this.mostSteps) : this.#clockAt;
    }
  }

  #due(): void {
    if (!(this.steps <= this.mostSteps) && this.#enforce) this.refuse(TOO_MUCH);
    if (!(this.steps <= this.#clockAt)) {
      this.#clockAt = this.steps + CAPS.clockSteps;
      this.session.ticks = -1;
      this.session.attend(this.owner);
    }
    this.#next = this.#enforce && this.steps <= this.mostSteps ? Math.min(this.#clockAt, this.mostSteps) : this.#clockAt;
  }

  /** Begins a list of lookups that another one calls. */
  enter(): void {
    this.nesting += 1;
    most('nesting', this.nesting);
    if (this.nesting > CAPS.nesting && this.#enforce) this.refuse(`its layout rules are nested more than ${CAPS.nesting} deep`);
  }

  leave(): void {
    this.nesting -= 1;
  }

  /** Before the run gets `count` glyphs. */
  glyphs(count: number): void {
    most('runGlyphsOverCap', count / this.mostGlyphs);
    if (!(count <= this.mostGlyphs) && this.#enforce) this.refuse('its layout rules make too many glyphs of a text');
  }

  /** Before a set of marks of `width` glyphs is made. */
  markSet(width: number): void {
    most('markSetWidth', width);
    if (!(width <= CAPS.markSetWidth) && this.#enforce) this.refuse('it has a set of marks that is too large');
    this.add(width);
    this.session.hold(Math.min(width, 65_536) * CHARGES.setEntry);
  }

  /** A mark placed `distance` glyphs from what it is placed on. */
  markDistance(distance: number): void {
    this.distances += distance;
    most('markDistances', this.distances);
    if (!(this.distances <= CAPS.markDistances) && this.#enforce) this.refuse('its layout rules place marks too far away');
  }

  refuse(reason: string): never {
    if (this.owner === undefined) throw new Error(`internal error: ${reason}`);
    return this.session.refuse(this.owner, reason);
  }
}

/** The meter of the run being laid out, if any. */
let running: ShapingMeter | undefined;
const currentMeter = (): ShapingMeter | undefined => running;

/**
 * The meter of the run being laid out, whichever render lays it out: what is put on a layout engine counts into it, as
 * an engine of a kept font is used by many renders, each with its own meter. Outside a run it counts nothing.
 */
export const liveMeter: LayoutMeter = {
  add: (steps) => running?.add(steps),
  tick: (steps) => running?.tick(steps),
  ahead: (width) => running?.ahead(width),
  enter: () => running?.enter(),
  leave: () => running?.leave(),
  glyphs: (count) => running?.glyphs(count),
  markSet: (width) => running?.markSet(width),
  markDistance: (distance) => running?.markDistance(distance),
  get ranges() {
    return running?.ranges ?? 0;
  },
};

/**
 * The one error of a render that would lay text out with a font's layout tables where nothing can count that work:
 * the font library is not the version this package depends on, and has not the methods the counts need.
 */
export function unmeteredLayout(): RenderError {
  return new RenderError(
    'DOCUMENT_INVALID',
    'Text cannot be laid out with the layout tables of a font: the font library (fontkit) is not the version this package depends on.',
    { reason: 'font library version' },
  );
}

/** The glyph class ranges of the font's `GDEF`, which each glyph made or changed is looked up among. */
export const classRanges = (font: Font): number => {
  let ranges = rangesOf.get(font);
  if (ranges === undefined) {
    const inside = font as Inside;
    ranges = (inside.GDEF?.glyphClassDef?.classRangeRecord?.length ?? 0) + (inside.GDEF?.markAttachClassDef?.classRangeRecord?.length ?? 0);
    rangesOf.set(font, ranges);
  }
  most('classRanges', ranges);
  return ranges;
};
/** The class ranges of each font object: its GDEF table, read once, does not change. */
const rangesOf = new WeakMap<Font, number>();

/**
 * Puts the meter of this file on fontkit's own processors of a layout engine it has just made, for a font object the
 * copied lookup code is not on: the fallback by method name, and on Apple's tables. Throws `unmeteredLayout()` when
 * a processor lacks a method the counts need.
 */
export function meterEngine(engine: unknown, font: Font, meter: LayoutMeter, fallback: boolean, codeOf: (fn: object) => string): void {
  const inner = (engine as { engine?: { GSUBProcessor?: Processor | null; GPOSProcessor?: Processor | null; morxProcessor?: AppleProcessor } } | null)?.engine;
  if (typeof inner !== 'object' || inner === null) return;
  if (inner.morxProcessor) meterApple(inner.morxProcessor, meter, codeOf);
  if (!fallback) return;
  const ranges = classRanges(font);
  for (const processor of [inner.GSUBProcessor, inner.GPOSProcessor]) if (processor) meterProcessor(processor, ranges);
}

/** The methods a processor must have, and has from its prototype. */
const METHODS = ['lookupsForFeatures', 'applyLookups', 'applyLookup', 'applyLookupList', 'coverageIndex', 'getClassID', 'match', 'getMarkFilteringSet'] as const;

/**
 * What one place of the run costs in a lookup at most: `steps`, as the counted twin would count them and more, and
 * `walks`, how often it may walk over the run past glyphs it ignores. Both hold without the lists of lookups a context
 * calls, which are counted when they are.
 */
interface Weight {
  steps: number;
  walks: number;
}

/** The most steps done on one count. What may take more is done by the twin, which counts each step of it. */
const UNCOUNTED = 262_144;

/** The most steps of one count for the glyphs that one glyph becomes, which cannot be counted one at a time. */
const MADE = 1 << 26;
/** The most lookups put in order in one go. */
const LISTED = 4096;

/** What the tables say a lookup costs at most. `Infinity` where they do not, or only once more of them is read. */
class Scale {
  readonly positioning: boolean;
  readonly ranges: number;
  readonly #weights: (Weight | undefined)[] = [];
  readonly #lookups: Lazy<Lookup> | null;

  constructor(processor: Processor, ranges: number) {
    this.positioning = typeof processor.fixAttachments === 'function';
    this.ranges = ranges;
    this.#lookups = processor.table.lookupList;
  }

  /** The steps of the lookup at `index` of the list, at one place of a run of `length` glyphs. */
  at(index: number, length: number): number {
    const { steps, walks } = (this.#weights[index] ??= this.#weigh(this.#lookups?.get(index)));
    return walks === 0 ? steps : steps + walks * length;
  }

  #weigh(lookup: Lookup | null | undefined): Weight {
    if (this.#lookups) holdOf(this.#lookups, S.lookupWeight);
    // The library fails there: the twin does too.
    if (!lookup) return { steps: Infinity, walks: 0 };
    const { flags, markAttachmentType } = lookup.flags;
    const skips = flags.ignoreMarks || flags.ignoreBaseGlyphs || flags.ignoreLigatures || flags.useMarkFilteringSet || markAttachmentType;
    const weight = { steps: 1, walks: 0 };
    let walks = 0;
    for (const table of lookup.subTables) {
      running!.tick(1);
      walks += this.#subtable(lookup.lookupType, table, weight);
    }
    if (skips) weight.walks += walks;
    return weight;
  }

  /** Adds what a subtable costs to `weight`; returns how often it walks over the run, if its lookup ignores glyphs. */
  #subtable(type: number, table: Subtable | null | undefined, weight: Weight): number {
    weight.steps += 1;
    const context = this.positioning ? type - 2 : type;
    if (table && (context === 5 || context === 6)) return this.#context(table, weight);
    if (table && context === 7) {
      // One level, as fonts have it.
      if (table.lookupType !== type) return this.#subtable(table.lookupType!, table.extension, weight);
    } else if (table && this.positioning) {
      if (type === 1) return covered(weight, [table.coverage]);
      if (type === 2 && table.version === 1) {
        countLists(table.pairSets!, () => 1);
        return 1 + covered(weight, [table.coverage]);
      }
      if (type === 2 && table.version === 2) {
        weight.steps += 1 + classes(table.classDef1) + classes(table.classDef2);
        return 1 + covered(weight, [table.coverage]);
      }
      if (type === 3) return 1 + covered(weight, [table.coverage, table.coverage]);
      // The way back to the glyph a mark is placed on, whatever the lookup ignores.
      if (type === 4 || type === 5) weight.walks += 1;
      if (type === 4) return covered(weight, [table.markCoverage, table.baseCoverage]);
      if (type === 5) return covered(weight, [table.markCoverage, table.ligatureCoverage]);
      if (type === 6) return 1 + covered(weight, [table.mark1Coverage, table.mark2Coverage]);
    } else if (table) {
      weight.steps += this.ranges;
      if (type === 1 || type === 3) return covered(weight, [table.coverage]);
      if (type === 2) {
        const { ranges } = this;
        countLists(table.sequences!, () => 1 + ranges, true);
        return covered(weight, [table.coverage]);
      }
      if (type === 4) {
        // A ligature is put in its place, and what follows is moved up.
        weight.walks += 2;
        const components = (ligature: unknown): number => (ligature as { components?: Sequence } | null)?.components?.length ?? 0;
        countLists(table.ligatureSets!, (ligature) => 2 + components(ligature));
        // Each ligature of a set is tried in turn, and each of its parts may be found past glyphs the lookup ignores.
        return 1 + covered(weight, [table.coverage]) + mostOfLists(table.ligatureSets!, (ligature) => 1 + components(ligature));
      }
      if (type === 8) {
        weight.steps += 4 + 3 * table.backtrackCoverage!.length + table.lookaheadCoverage!.length;
        // Two matches, each walking to where it starts and on for each coverage, past glyphs the lookup ignores.
        return 2 + 2 * (table.backtrackCoverage!.length + table.lookaheadCoverage!.length) + covered(weight, [table.coverage]) + covered(weight, table.backtrackCoverage!) + covered(weight, table.lookaheadCoverage!);
      }
    }
    // Nothing the library knows.
    weight.steps = Infinity;
    return 0;
  }

  #context(table: Subtable, weight: Weight): number {
    const { backtrackCoverage, lookaheadCoverage } = table;
    const inputs = table.coverages ?? table.inputCoverage;
    if (inputs) {
      const back = backtrackCoverage?.length ?? 0;
      weight.steps += 4 + 4 * back + 2 * inputs.length + (lookaheadCoverage?.length ?? 0);
      for (const list of [inputs, backtrackCoverage, lookaheadCoverage]) covered(weight, list ?? []);
      // Three matches, each walking to where it starts and on for each glyph of it.
      return 3 + 2 * (back + inputs.length + (lookaheadCoverage?.length ?? 0));
    }
    // By glyphs, or by classes, each looked up again for each glyph of each rule.
    const sets = table.ruleSets ?? table.chainRuleSets ?? table.classSet ?? table.chainClassSet;
    const input = classes(table.classDef ?? table.inputClassDef);
    const back = classes(table.backtrackClassDef);
    const ahead = classes(table.lookaheadClassDef);
    weight.steps += covers(table.coverage) + input;
    let most = 0;
    let walks = 0;
    for (const set of sets ?? []) {
      let steps = 0;
      let walked = 0;
      for (const rule of set ?? []) {
        const backtrack = rule.backtrack?.length ?? 0;
        const inputLength = (rule.input ?? rule.classes ?? []).length;
        const lookahead = rule.lookahead?.length ?? 0;
        steps += 4 + backtrack * (4 + back) + inputLength * (2 + input) + lookahead * (1 + ahead);
        // Each rule is tried in turn: up to three matches, each walking to where it starts and on for each glyph of it.
        walked += 3 + 2 * (backtrack + inputLength + lookahead);
      }
      running!.tick(1 + (set?.length ?? 0));
      most = Math.max(most, steps);
      walks = Math.max(walks, walked);
    }
    weight.steps += most;
    return walks;
  }
}

/**
 * Has the lists of a subtable that are read when they are used counted then: each as a whole before it is gone through,
 * a long one as the library gets to each of its items. `made`: its items are glyphs put in the run for one.
 * @internal
 */
export function countLists(lists: Lazy<Sequence>, cost: (item: unknown) => number, made = false): void {
  // Done already, by a render that was stopped before the lookup was weighed.
  if (layerOf(lists.get) !== undefined) return;
  const costs = new Map<number, number>();
  // The `get` of the list, or the one that counts its memory, which may also come under this one later.
  const under = { get: lists.get };
  const get: Lazy<Sequence>['get'] = function (this: unknown, index) {
    const list = under.get.call(this as Lazy<Sequence>, index);
    // A table kept in the memory may be used by a render that counts nothing.
    const meter = currentMeter();
    if (!list || meter === undefined) return list;
    let steps = costs.get(index);
    if (steps === undefined) {
      steps = list.reduce<number>((sum, item) => sum + cost(item), 1);
      costs.set(index, steps);
      holdOf(lists, S.layoutItem);
    }
    if (made) {
      meter.glyphs(meter.run.length + list.length - 1);
      // Each of them is looked up among the classes, all in one go.
      if (steps > MADE) meter.refuse(TOO_MUCH);
    }
    if (steps <= UNCOUNTED || made) {
      meter.add(steps);
      return list;
    }
    return {
      *[Symbol.iterator]() {
        for (const item of list) {
          meter.add(cost(item));
          yield item;
        }
      },
    } as unknown as Sequence;
  };
  layer(get, under);
  lists.get = get;
  holdOf(lists, S.layoutList);
}

/** Counts `bytes` kept as long as a lazy list of a table: with the table, through the reader the list is read from. */
function holdOf(list: object, bytes: number): void {
  const { stream } = list as { stream?: Partial<Pick<TableReader, 'holdTable'>> | null };
  stream?.holdTable?.(bytes, 0);
}

/** The largest sum of `walks` over the items of one of the lists: each list is read (and counted) once here. */
function mostOfLists(lists: Lazy<Sequence>, walks: (item: unknown) => number): number {
  const length = (lists as { length?: number }).length ?? 0;
  let most = 0;
  for (let index = 0; index < length; index += 1) {
    let sum = 0;
    for (const item of lists.get(index) ?? []) sum += walks(item);
    most = Math.max(most, sum);
  }
  return most;
}

/** Adds the coverages a subtable looks through; that walks nowhere. */
const covered = (weight: Weight, coverages: readonly (Coverage | null | undefined)[]): number => {
  for (const coverage of coverages) weight.steps += covers(coverage);
  return 0;
};
const covers = (coverage: Coverage | null | undefined): number => 1 + (coverage?.glyphs?.length ?? coverage?.rangeRecords?.length ?? 0);
const classes = (definition: ClassDef | null | undefined): number => 1 + (definition?.classRangeRecord?.length ?? 0);

/** The scale of each table, kept with it: the copies of a font share what is read of it. */
const scales = new WeakMap<object, Scale>();

/** A processor whose work is counted. */
interface Metered extends Processor {
  scale: Scale;
  /** The most steps on one count. */
  limit: number;
  twin: Processor | undefined;
  /** The sets of marks made so far, by what they are made from. */
  markSets: Set<Coverage>;
}

/**
 * Counts the work of a processor before it is done, a lookup at a time, from what its tables say it costs at most. A
 * lookup of which they do not say it, or too much for one count, is done by a twin of the processor that counts every
 * step (`meterSteps`).
 */
function meterProcessor(processor: Processor, ranges: number): void {
  // Found by name on the library's class: the counts call the class's methods, and an own one of the same name is put aside.
  const ofClass = Object.getPrototypeOf(processor) as Partial<Processor> | null;
  for (const method of METHODS) {
    if (typeof ofClass?.[method] !== 'function') throw unmeteredLayout();
  }
  let scale = scales.get(processor.table);
  if (scale === undefined) {
    scale = new Scale(processor, ranges);
    scales.set(processor.table, scale);
  }
  library ??= Object.getPrototypeOf(processor) as Processor;
  const metered = processor as Metered;
  metered.scale = scale;
  // With variations a position is worked out from as many numbers as the font likes; without glyph classes a glyph set by
  // a substitution has its code points tested (`markTests`), which the tables do not tell: each step is counted.
  metered.limit = (processor.font as Inside)._variationProcessor || classless(processor.font) ? 0 : UNCOUNTED;
  metered.twin = undefined;
  metered.markSets = new Set();
  metered.lookupsForFeatures = lookupsForFeatures;
  metered.applyLookups = applyLookups;
  metered.applyLookupList = applyLookupList;
  metered.getMarkFilteringSet = getMarkFilteringSet;
  if (scale.positioning) metered.fixAttachments = fixAttachments;
}

/** The library's own methods: those used of it here are the same for both processors. */
let library: Processor | undefined;

/** The twin of a processor, where the processor is now. */
function twinOf(processor: Metered): Processor {
  let { twin } = processor;
  if (twin === undefined) {
    twin = Object.create(Object.getPrototypeOf(processor) as object) as Processor;
    twin.font = processor.font;
    twin.table = processor.table;
    twin.getMarkFilteringSet = (lookup) => processor.getMarkFilteringSet(lookup);
    meterSteps(twin, processor.scale);
    processor.twin = twin;
  }
  twin.glyphs = processor.glyphs;
  twin.positions = processor.positions;
  twin.glyphIterator = processor.glyphIterator;
  countWalks(processor.glyphIterator);
  twin.currentFeature = processor.currentFeature;
  twin.userFeatures = processor.userFeatures;
  twin.direction = processor.direction;
  twin.ligatureID = processor.ligatureID;
  return twin;
}

function lookupsForFeatures(this: Processor, features: string[] = [], exclude?: number[]): LookupEntry[] {
  let lists = 0;
  for (const tag of features) lists += this.features[tag]?.lookupListIndexes.length ?? 0;
  running!.add(lists * (1 + (exclude?.length ?? 0)));
  if (lists <= LISTED || features.length === 1) return library!.lookupsForFeatures.call(this, features, exclude);
  // Long lists a feature at a time, so that the clock is read between them. The order of equal indexes stays.
  const all: LookupEntry[] = [];
  for (const tag of features) for (const entry of this.lookupsForFeatures([tag], exclude)) all.push(entry);
  return all.sort((a, b) => a.index - b.index);
}

/**
 * Whether a glyph of the run holds more than a few code points: a ligature gathers them one by one, and a font without
 * glyph classes tests them each time a glyph's id is set, work the tables do not tell. Then each step of the lookup is
 * counted (the twin). Looked at once a lookup, a walk of the run as long as the lookup's own first one. A glyph of many
 * code points made later within the lookup (by a context, also ahead of the place it is at) is bounded by the estimate
 * `applyLookupList` makes before each call: the records, their places, the run and each called lookup's own estimate
 * (`scale.at`), at most `UNCOUNTED` together, else the twin counts each step, the code points its ligatures gather
 * included. A context called from a context has the called one's estimate in its own, and so goes to the twin as soon
 * as that is large; one level of records stays at its records times the code points of the glyph, which a piece of text
 * bounds.
 */
const holdsLongGlyph = (glyphs: readonly Info[]): boolean => {
  for (const glyph of glyphs) if ((glyph.codePoints?.length ?? 0) > 16) return true;
  return false;
};

/** As the library does it, but for the counts and the twin. */
function applyLookups(this: Processor, lookups: LookupEntry[], glyphs: Info[], positions: unknown): void {
  library!.applyLookups.call(this, [], glyphs, positions);
  const { scale, limit: most } = this as Metered;
  const meter = running!;
  meter.run = glyphs;
  const iterator = this.glyphIterator;
  for (const { feature, index, lookup } of lookups) {
    this.currentFeature = feature;
    const direction = this.isReverseLookup(lookup) ? -1 : 1;
    iterator.reset(lookup.flags, direction === -1 ? glyphs.length - 1 : 0, this.getMarkFilteringSet(lookup));
    let { length } = glyphs;
    let each = scale.at(index, length);
    // From a quarter of what the run may take each step is counted, so that no font is refused for work it does not do.
    const limit = meter.steps + each * length > meter.roughly || holdsLongGlyph(glyphs) ? 0 : most;
    let whole = each * length <= limit;
    meter.add(whole ? (1 + each) * length : length);
    let worker = each <= limit ? this : twinOf(this as Metered);
    while (iterator.index >= 0 && iterator.index < glyphs.length) {
      // A lookup it called made more glyphs.
      if (glyphs.length > length) {
        meter.add(glyphs.length - length);
        length = glyphs.length;
        each = scale.at(index, length);
        whole = false;
        if (each > limit) worker = twinOf(this as Metered);
      }
      if (feature in iterator.cur.features) {
        if (!whole && worker === this) meter.add(each);
        for (const table of lookup.subTables) if (worker.applyLookup(lookup.lookupType, table)) break;
      }
      iterator.move(direction);
    }
    if (worker !== this) this.ligatureID = worker.ligatureID;
  }
}

function applyLookupList(this: Processor, records: LookupRecord[], inputLength: number): unknown {
  const { scale, limit: most } = this as Metered;
  const limit = running!.steps > running!.roughly ? 0 : most;
  const { length } = this.glyphs;
  let steps = inputLength + length;
  for (const { sequenceIndex, lookupListIndex } of records) {
    steps += 1 + sequenceIndex + length + scale.at(lookupListIndex, length);
    if (steps > limit) break;
  }
  if (steps > limit) {
    const twin = twinOf(this as Metered);
    const done = twin.applyLookupList(records, inputLength);
    this.ligatureID = twin.ligatureID;
    return done;
  }
  running!.enter();
  running!.add(steps);
  const done = library!.applyLookupList.call(this, records, inputLength);
  running!.nesting -= 1;
  return done;
}

/** How deep the twin's calls are: while it works, each walk of the iterator is counted (`countWalks`). */
let twinWork = 0;
/** The iterators whose walks are counted while the twin works. */
const walksCounted = new WeakSet<GlyphIterator>();

/**
 * Has each walk of `iterator` counted, glyph for glyph, while the twin works: every walk of fontkit's iterator, past the
 * glyphs a lookup ignores, is a `move`, and each is at most the run, so it is counted once it is done.
 */
function countWalks(iterator: GlyphIterator): void {
  if (walksCounted.has(iterator)) return;
  const { move } = iterator;
  if (typeof move !== 'function') throw unmeteredLayout();
  iterator.move = function (direction) {
    const from = this.index;
    const glyph = move.call(this, direction);
    if (twinWork > 0) running?.add(Math.abs(this.index - from) || 0);
    return glyph;
  };
  walksCounted.add(iterator);
}

/**
 * Counts each step of a processor as it is done, into the meter of the run being laid out when it is done (a twin is
 * kept with its processor, which may serve another render).
 */
function meterSteps(processor: Processor, scale: Scale): void {
  const { applyLookup, applyLookupList, coverageIndex, getClassID, match } = processor;
  const { positioning } = scale;

  processor.applyLookup = function (type, table) {
    const meter = running!;
    meter.add(1);
    meter.first = undefined;
    // The glyph a substitution changes, whose code points fontkit may test one by one (`markTests`).
    const changed = positioning ? undefined : this.glyphIterator.cur;
    twinWork += 1;
    let done;
    try {
      done = applyLookup.call(this, type, table);
    } finally {
      twinWork -= 1;
    }
    if (positioning) {
      // Walked in one go by the step just done.
      if ((type === 4 || type === 5) && meter.first !== undefined && meter.first !== -1) meter.add(this.glyphIterator.index + 1 - markBase(this.glyphs, this.glyphIterator.index));
    } else if (done && type !== 5 && type !== 6 && type !== 7) {
      // A ligature is made of the code points of its parts, gathered one by one, and tested as a changed glyph's are.
      const made = this.glyphIterator.cur;
      const tests = type === 4 ? Math.max(markTests(this.font, made), (made.codePoints?.length ?? 0) > 16 ? made.codePoints!.length : 0) : markTests(this.font, changed);
      meter.add(meter.ranges + tests);
    }
    return done;
  };

  processor.applyLookupList = function (records, inputLength) {
    const meter = running!;
    meter.enter();
    // Each record walks to its place in the run, also past the end of it.
    let steps = inputLength;
    for (const { sequenceIndex, lookupListIndex } of records) {
      steps += 1 + sequenceIndex;
      // Not for what it says: it has the lists of the lookup counted.
      scale.at(lookupListIndex, 0);
    }
    meter.add(steps);
    twinWork += 1;
    let done;
    try {
      done = applyLookupList.call(this, records, inputLength);
    } finally {
      twinWork -= 1;
    }
    meter.nesting -= 1;
    return done;
  };

  processor.coverageIndex = function (coverage, glyph) {
    const meter = running!;
    meter.add(((coverage.version === 1 ? coverage.glyphs?.length : coverage.rangeRecords?.length) ?? 0) + 1);
    const index = coverageIndex.call(this, coverage, glyph);
    meter.first ??= index;
    return index;
  };

  processor.getClassID = function (glyph, classes) {
    running!.add(classes.version === 2 ? (classes.classRangeRecord?.length ?? 0) : 1);
    return getClassID.call(this, glyph, classes);
  };

  processor.match = function (sequenceIndex, sequence, fn, matched) {
    const meter = running!;
    meter.add(1 + Math.abs(sequenceIndex));
    const done = match.call(this, sequenceIndex, sequence, fn, matched);
    if (matched !== undefined) meter.add(matched.length);
    else if (done) meter.add(sequence.length);
    return done;
  };
}

/** Counts a set of marks when it is made, once for each copy of the font. */
function getMarkFilteringSet(this: Processor, lookup: Lookup): Set<number> | null {
  if (!lookup.flags.flags.useMarkFilteringSet) return null;
  const { markSets } = this as Metered;
  const coverage = (this.font as Inside).GDEF?.markGlyphSetsDef?.coverage?.[lookup.markFilteringSet!];
  if (coverage && !markSets.has(coverage)) {
    let width = coverage.glyphs?.length ?? 0;
    for (const { start, end } of coverage.rangeRecords ?? []) width += Math.max(0, end - start + 1);
    markSets.add(coverage);
    running!.markSet(width);
  }
  return library!.getMarkFilteringSet.call(this, lookup);
}

function fixAttachments(this: Processor, glyphs: Info[], positions: unknown): void {
  let distances = 0;
  for (let i = 0; i < glyphs.length; i++) {
    const { markAttachment } = glyphs[i]!;
    if (markAttachment !== null) distances += Math.abs(i - markAttachment);
  }
  running!.markDistance(distances);
  running!.add(glyphs.length + distances);
  (Object.getPrototypeOf(this) as Processor).fixAttachments!.call(this, glyphs, positions);
}

/** The glyph a mark at `index` is placed on, at most: the first one before it that is no mark. */
const markBase = (glyphs: readonly Info[], index: number): number => {
  let base = index - 1;
  while (base >= 0 && glyphs[base]!.isMark) base -= 1;
  return base;
};

/**
 * fontkit 3.0.0's functions of the processor of Apple's tables that the copied ligature step (`countedLigature`) stands
 * in for or rests on, by fingerprint (`fingerprint` in `src/fonts.ts`). Where they differ, fontkit's own ligature step
 * runs and the code points it joins are counted as it reads them (`countSpreads`).
 * @internal
 */
export const FONTKIT_APPLE_CODE: Readonly<Record<string, string>> = Object.freeze({
  'AATMorxProcessor.processLigature': '1de73def235b8c:1292',
  'AATMorxProcessor.getProcessor': '0cf1391f3e8a22:384',
});

/** The methods by which fontkit's code for Apple's tables changes an array; each is counted on the run's glyphs. */
export const COUNTED_ARRAY_METHODS = ['splice', 'push', 'pop', 'shift', 'unshift', 'reverse', 'sort', 'fill', 'copyWithin'] as const;

/**
 * The state machines of Apple's tables, counted in one place, the array of the run's glyphs that fontkit's code changes:
 * for the time of a layout it has methods of its own (`COUNTED_ARRAY_METHODS`) that count the glyphs each call moves,
 * wherever fontkit calls them (a verb that reorders, an insertion, the last pass that takes deleted glyphs out), so the
 * clock is read and the bound checked as they add up. The steps of the machines: the library holds each layout to a
 * number of steps that do not advance (and of glyphs inserted), `limits.ops`, which it counts down itself; a run of one
 * subtable is checked before it starts as if it took all the steps left, and counted exactly once it is done (one step
 * for each glyph it advances over, and the steps taken from `limits.ops`); inside it, the clock is read every
 * `CAPS.clockSteps` steps. The code points a ligature joins are counted inside its loop, by the copied ligature step
 * where fontkit's code is the code it was copied from, else as fontkit reads them. A glyph inserted is checked against
 * the cap on the glyphs of a run where it is inserted.
 */
function meterApple(processor: AppleProcessor, meter: LayoutMeter, codeOf: (fn: object) => string): void {
  const own = (name: string): boolean => Object.hasOwn(processor, name) && typeof (processor as unknown as Record<string, unknown>)[name] === 'function';
  if (typeof processor.process !== 'function' || typeof processor.processSubtable !== 'function' || typeof processor._insertGlyphs !== 'function') throw unmeteredLayout();
  if (!STEPS.every(own)) throw unmeteredLayout();
  const { process, processSubtable, _insertGlyphs } = processor;
  const proto = Object.getPrototypeOf(processor) as Record<string, unknown>;
  const copied = Object.entries(FONTKIT_APPLE_CODE).every(([key, code]) => {
    const fn = proto[key.slice(key.indexOf('.') + 1)];
    return typeof fn === 'function' && codeOf(fn) === code;
  });
  const steps = processor as unknown as Record<string, (glyph: unknown, entry: unknown, index: number) => unknown>;
  if (copied) steps.processLigature = countedLigature(meter).bind(processor as unknown as AppleLigatureProcessor) as never;
  // Each step a machine takes calls one of these; every `CAPS.clockSteps` of them the clock is read.
  let taken = 0;
  for (const name of STEPS) {
    const step = steps[name]!;
    steps[name] = (glyph, entry, index) => {
      if (++taken === TICK) {
        taken = 0;
        meter.tick(TICK);
      }
      return step(glyph, entry, index);
    };
  }
  // A contextual step asks fontkit for the glyph it puts in with the code points of the glyph it replaces, which fontkit
  // compares or joins: counted when there are more than a few.
  const contextual = steps.processContextualSubstitution!;
  steps.processContextualSubstitution = (glyph, entry, index) => {
    const { markIndex, currentIndex } = entry as { markIndex: number; currentIndex: number };
    const run = processor.glyphs as ({ codePoints?: unknown[] } | undefined)[];
    const marked = markIndex !== 0xffff ? (run[processor.markedGlyph ?? -1]?.codePoints?.length ?? 0) : 0;
    const current = currentIndex !== 0xffff ? (run[Math.max(0, Math.min(index, run.length - 1))]?.codePoints?.length ?? 0) : 0;
    if (marked > 16) meter.add(marked);
    if (current > 16) meter.add(current);
    return contextual(glyph, entry, index);
  };
  processor._insertGlyphs = function (index, action, count, before) {
    most('sequence', count);
    meter.glyphs(this.glyphs.length + count);
    return _insertGlyphs.call(this, index, action, count, before);
  };
  processor.processSubtable = function (subtable, glyphs) {
    const limits = this.limits;
    const left = limits.ops;
    meter.ahead(1 + glyphs.length + Math.max(0, left));
    // A subtable of one glyph for one asks fontkit for each glyph it changes with the code points of the glyph, which
    // fontkit compares one by one with those of the glyph of that id it holds: counted when there are more than a few.
    if ((subtable as { type?: unknown } | null)?.type === 4) {
      let asked = 0;
      for (const glyph of glyphs as ({ codePoints?: unknown[] } | undefined)[]) {
        const length = glyph?.codePoints?.length ?? 0;
        if (length > 16) asked += length;
      }
      meter.add(asked);
    }
    const done = processSubtable.call(this, subtable, glyphs);
    // The glyphs advanced over, at most the run as it ends, and the steps taken from the library's own count.
    meter.add(1 + glyphs.length + (left - limits.ops));
    most('runGlyphs', glyphs.length);
    return done;
  };
  processor.process = function (glyphs, features) {
    const spreads = copied ? undefined : countSpreads(this as unknown as AppleLigatureProcessor, glyphs as Spread[], meter);
    // For the time of the layout, the run's array counts its moves into this meter (`COUNTING_ARRAY`).
    const outer = movesMeter;
    const prototype = Object.getPrototypeOf(glyphs) as object | null;
    movesMeter = meter;
    Object.setPrototypeOf(glyphs, COUNTING_ARRAY);
    try {
      return process.call(this, glyphs, features);
    } finally {
      Object.setPrototypeOf(glyphs, prototype);
      movesMeter = outer;
      spreads?.();
    }
  };
}

/** The steps of fontkit's machines for Apple's tables, each its own property of the processor, bound to it. */
const STEPS = ['processIndicRearragement', 'processContextualSubstitution', 'processLigature', 'processGlyphInsertion'] as const;
/** Steps between two counts towards the clock: a power of two that divides `CAPS.clockSteps`. */
const TICK = 4096;

/** The meter of the layout under way of Apple's tables, which the methods of `COUNTING_ARRAY` count into. */
let movesMeter: LayoutMeter | undefined;

/** Where an array method that takes a start index starts, for an array of `length` elements. */
const startOf = (start: unknown, length: number): number => {
  const n = Math.trunc(Number(start)) || 0;
  return n < 0 ? Math.max(0, length + n) : Math.min(n, length);
};

/** The elements each counted array method moves or adds. */
const MOVES: Readonly<Record<(typeof COUNTED_ARRAY_METHODS)[number], (array: unknown[], args: unknown[]) => number>> = {
  // From where it starts to the end, all may move; and what it puts in.
  splice: (array, args) => array.length - startOf(args[0], array.length) + Math.max(0, args.length - 2),
  push: (_, args) => args.length,
  pop: () => 1,
  shift: (array) => array.length,
  unshift: (array, args) => array.length + args.length,
  reverse: (array) => array.length,
  sort: (array) => array.length * Math.max(1, Math.ceil(Math.log2(array.length + 1))),
  fill: (array) => array.length,
  copyWithin: (array) => array.length,
};

/**
 * The prototype the array of a run's glyphs has for the time of its layout: an array's, with array methods of its own
 * (`COUNTED_ARRAY_METHODS`) that count, into the meter of that layout (`movesMeter`), the elements each call moves or
 * adds. Made once, so that the array keeps its shape.
 */
const COUNTING_ARRAY: object = (() => {
  const proto = Array.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const counting = Object.create(Array.prototype) as object;
  for (const name of COUNTED_ARRAY_METHODS) {
    const method = proto[name]!;
    const moved = MOVES[name];
    Object.defineProperty(counting, name, {
      configurable: true,
      writable: true,
      enumerable: false,
      value(this: unknown[], ...args: unknown[]) {
        movesMeter!.add(1 + moved(this, args));
        return method.apply(this, args);
      },
    });
  }
  return counting;
})();

/** A glyph of the run, whose code points a ligature step of fontkit's own spreads. */
type Spread = { codePoints: number[] };

/**
 * Where fontkit's own ligature step runs (its code is not the code copied): gives the code points of each glyph of the
 * run, and of each glyph made while it is laid out, an own iterator that counts, into `meter`, each spread of them,
 * with all spread since the last glyph was made (which a step puts behind them): at most what the step moves. Returns
 * the function that takes them off again.
 */
function countSpreads(processor: AppleLigatureProcessor, glyphs: Spread[], meter: LayoutMeter): () => void {
  const lists = new Set<number[]>();
  let gathered = 0;
  const watch = (list: unknown): void => {
    if (!Array.isArray(list) || lists.has(list) || Object.hasOwn(list, Symbol.iterator)) return;
    lists.add(list);
    const values = Array.prototype[Symbol.iterator];
    Object.defineProperty(list, Symbol.iterator, {
      configurable: true,
      writable: true,
      enumerable: false,
      value(this: unknown[]) {
        meter.add(1 + gathered + this.length);
        gathered += this.length;
        return values.call(this);
      },
    });
  };
  for (const glyph of glyphs) watch(glyph?.codePoints);
  const font = processor.font;
  const hadOwn = Object.hasOwn(font, 'getGlyph');
  const getGlyph = font.getGlyph;
  Object.defineProperty(font, 'getGlyph', {
    configurable: true,
    writable: true,
    enumerable: false,
    value(this: unknown, id: number, codePoints?: number[]) {
      // A glyph made with code points ends what a step has gathered; one made without (a deleted glyph) does not.
      if (codePoints !== undefined) gathered = 0;
      const made = getGlyph.call(this, id, codePoints);
      watch(made?.codePoints);
      return made;
    },
  });
  return () => {
    if (hadOwn) Object.defineProperty(font, 'getGlyph', { configurable: true, writable: true, enumerable: false, value: getGlyph });
    else delete (font as unknown as Record<string, unknown>).getGlyph;
    for (const list of lists) delete (list as unknown as Record<symbol, unknown>)[Symbol.iterator];
  };
}

