import { describe, expect, it } from 'vitest';
import { countedMethods, countedTries, PIECE_STEPS, type LayoutMeter } from '../src/vendor/fontkit-lookups/counted.ts';

// A meter that records each count it is given, and refuses once its total passes `bound`.
// A check before a piece (`ahead`) is recorded too, and refuses if the piece could take the total past `bound`.
function recordingMeter(bound = Number.POSITIVE_INFINITY): LayoutMeter & { counts: number[]; total: number; aheads: number[] } {
  const meter = {
    counts: [] as number[],
    aheads: [] as number[],
    total: 0,
    add(steps: number) {
      meter.counts.push(steps);
      meter.total += steps;
      if (meter.total > bound) throw new Error('past the bound');
    },
    ahead(width: number) {
      meter.aheads.push(width);
      if (meter.total + width > bound) throw new Error('past the bound');
    },
    tick() {},
    enter() {},
    leave() {},
    glyphs() {},
    markSet() {},
    markDistance() {},
    ranges: 0,
  };
  return meter;
}

class Info {}

// One try of a lookup at one glyph, begun and ended as the loop over the glyphs of a pass does.
function attempt(meter: LayoutMeter, p: { applyLookup: (this: never, lookupType: number, table: unknown) => boolean }, lookupType: number, table: unknown): boolean {
  const tries = countedTries(meter, false, Info as never);
  tries.begin();
  const applied = p.applyLookup.call(p as never, lookupType, table);
  tries.end();
  return applied;
}

// A GSUB processor at one glyph, with the copied methods on it.
function processor(meter: LayoutMeter, extra: Record<string, unknown> = {}) {
  const methods = countedMethods(meter, false, Info as never);
  return Object.assign(
    {
      font: {},
      glyphs: [{ id: 5, codePoints: [0x41], features: {} }],
      positions: [],
      glyphIterator: { index: 0, cur: { id: 5, codePoints: [0x41], features: {} } },
    },
    methods,
    extra,
  ) as Record<string, unknown> & typeof methods;
}

const ranges = (count: number, last: number) =>
  ({ version: 2, rangeRecords: Array.from({ length: count }, (_, i) => (i === count - 1 ? { start: last, end: last, startCoverageIndex: 0 } : { start: 1000 + i, end: 1000 + i, startCoverageIndex: 0 })) });

describe('the steps of a lookup try', () => {
  it('are counted once the try ends, as the sum the pieces count one by one', () => {
    const meter = recordingMeter();
    const p = processor(meter);
    // An extension (1 step) around a single substitution whose glyph is in the third range (1 + 3 looks).
    const applied = attempt(meter, p, 7, { lookupType: 1, extension: { version: 1, coverage: ranges(3, 5), deltaGlyphID: 1 } });
    expect(applied).toBe(true);
    expect(meter.counts).toEqual([5]);
  });

  it('are counted at once outside a try', () => {
    const meter = recordingMeter();
    const p = processor(meter);
    expect(p.coverageIndex.call(p, ranges(4, 7), 7)).toBe(0);
    expect(p.coverageIndex.call(p, { version: 1, glyphs: [1, 2, 3] }, 9)).toBe(-1);
    expect(meter.counts).toEqual([5, 4]);
  });

  it(`are counted and checked before the work they count when one piece is over ${PIECE_STEPS}`, () => {
    let tried = 0;
    let refuse = true;
    const meter = recordingMeter();
    const add = meter.add;
    meter.add = (steps: number) => {
      add(steps);
      if (refuse) {
        refuse = false;
        throw new Error('past the bound');
      }
    };
    const p = processor(meter, {
      sequenceMatchIndices: () => {
        tried++;
        return false;
      },
    });
    const ligatures = Array.from({ length: PIECE_STEPS + 1 }, () => ({ glyph: 1, components: [6] }));
    const table = { coverage: { version: 1, glyphs: [5] }, ligatureSets: { get: () => ligatures } };
    expect(() => attempt(meter, p, 4, table)).toThrow('past the bound');
    expect(tried).toBe(0);
    expect(meter.counts).toEqual([1 + PIECE_STEPS + 1]);
    // Nothing of the refused try is carried into the next pass.
    countedTries(meter, false, Info as never).pass();
    p.coverageIndex.call(p, { version: 1, glyphs: [1, 2] }, 2);
    expect(meter.counts.at(-1)).toBe(2);
  });

  it(`are checked within the try once they sum past ${PIECE_STEPS}`, () => {
    const looks = 1001;
    const wide = { version: 1, glyphs: Array.from({ length: looks - 1 }, (_, i) => 2000 + i) };
    let tried = 0;
    const meter = recordingMeter(3000);
    const p: Record<string, unknown> & ReturnType<typeof countedMethods> = processor(meter, {
      sequenceMatchIndices(this: typeof p) {
        tried++;
        this.coverageIndex.call(this, wide, 6);
        return false;
      },
    });
    const ligatures = Array.from({ length: 10 }, () => ({ glyph: 1, components: [6] }));
    const table = { coverage: { version: 1, glyphs: [5] }, ligatureSets: { get: () => ligatures } };
    expect(() => attempt(meter, p, 4, table)).toThrow('past the bound');
    // 1 look, 10 ligatures, then 1001 looks a ligature tried: the sum passes 4096 at the fifth.
    expect(tried).toBe(5);
    expect(meter.counts).toEqual([1 + 10 + 5 * looks]);
  });

  it('come to the same total as when each piece is counted as it comes', () => {
    const looks = 1001;
    const wide = { version: 1, glyphs: Array.from({ length: looks - 1 }, (_, i) => 2000 + i) };
    const meter = recordingMeter();
    const p: Record<string, unknown> & ReturnType<typeof countedMethods> = processor(meter, {
      sequenceMatchIndices(this: typeof p) {
        this.coverageIndex.call(this, wide, 6);
        return false;
      },
    });
    const ligatures = Array.from({ length: 10 }, () => ({ glyph: 1, components: [6] }));
    expect(attempt(meter, p, 4, { coverage: { version: 1, glyphs: [5] }, ligatureSets: { get: () => ligatures } })).toBe(false);
    expect(meter.total).toBe(1 + 10 + 10 * looks);
    expect(meter.counts.every((count) => count <= PIECE_STEPS + looks)).toBe(true);
    expect(meter.counts).toEqual([1 + 10 + 5 * looks, 5 * looks]);
  });

  it('of a try that ends in an error are not carried into the next pass', () => {
    const meter = recordingMeter();
    const p = processor(meter, {
      sequenceMatchIndices: () => {
        throw new Error('stopped');
      },
    });
    const table = { coverage: { version: 1, glyphs: [9, 5] }, ligatureSets: { get: () => [{ glyph: 1, components: [6] }] } };
    expect(() => attempt(meter, p, 4, table)).toThrow('stopped');
    expect(meter.counts).toEqual([]);
    countedTries(meter, false, Info as never).pass();
    p.coverageIndex.call(p, { version: 1, glyphs: [1, 2, 3] }, 3);
    expect(meter.counts).toEqual([3]);
  });

  it('before them are counted before the meter checks the nesting of lookups', () => {
    const events: string[] = [];
    const meter = recordingMeter();
    const add = meter.add;
    meter.add = (steps: number) => {
      events.push(`steps ${steps}`);
      add(steps);
    };
    meter.enter = () => void events.push('enter');
    meter.leave = () => void events.push('leave');
    const p: Record<string, unknown> & ReturnType<typeof countedMethods> = processor(meter, {
      sequenceMatchIndices(this: typeof p) {
        this.applyLookupList.call(this, [], 1);
        return false;
      },
    });
    Object.assign(p.glyphIterator as object, { options: {}, increment() {}, reset() {} });
    const table = { coverage: { version: 1, glyphs: [9, 5] }, ligatureSets: { get: () => [{ glyph: 1, components: [6] }] } };
    expect(attempt(meter, p, 4, table)).toBe(false);
    expect(events).toEqual(['steps 3', 'enter', 'steps 1', 'leave']);
  });

  // A list as long as `length` that records whether it was looked through.
  const watched = <T,>(length: number, item: (i: number) => T) => {
    const list = Array.from({ length }, (_, i) => item(i));
    const seen = { looked: false };
    const iterate = list[Symbol.iterator].bind(list);
    const indexOf = list.indexOf.bind(list);
    Object.assign(list, {
      [Symbol.iterator]: () => ((seen.looked = true), iterate()),
      indexOf: (value: T) => ((seen.looked = true), indexOf(value)),
    });
    return { list, seen };
  };
  const width = PIECE_STEPS * 4;

  it(`are checked before a piece of more than ${PIECE_STEPS} whose size the tables give, which is refused before it runs if it could pass the bound`, () => {
    const pieces: [string, (p: ReturnType<typeof processor>, list: unknown[]) => unknown][] = [
      ['glyphs of a coverage', (p, list) => p.coverageIndex.call(p as never, { version: 1, glyphs: list }, 5)],
      ['ranges of a coverage', (p, list) => p.coverageIndex.call(p as never, { version: 2, rangeRecords: list }, 5)],
    ];
    for (const [, run] of pieces) {
      const meter = recordingMeter(width);
      const p = processor(meter);
      const { list, seen } = watched(width, (i) => ({ start: 10_000 + i, end: 10_000 + i, startCoverageIndex: 0 }));
      meter.add(PIECE_STEPS);
      expect(() => run(p, list)).toThrow('past the bound');
      expect(seen.looked).toBe(false);
      // Within the bound, the piece runs and its exact count is added after it.
      const room = recordingMeter(width * 2);
      const q = processor(room);
      const { list: other, seen: otherSeen } = watched(width, (i) => ({ start: 10_000 + i, end: 10_000 + i, startCoverageIndex: 0 }));
      run(q, other);
      expect(otherSeen.looked).toBe(true);
      expect(room.aheads).toEqual([width + 1]);
      expect(room.counts).toEqual([width + 1]);
    }
  });

  it('are checked before the pairs of a pair set are looked through', () => {
    const meter = recordingMeter(width);
    const { list, seen } = watched(width, (i) => ({ secondGlyph: 10_000 + i, value1: null, value2: null }));
    const p = Object.assign(processor(meter), countedMethods(meter, true, Info as never));
    Object.assign(p.glyphIterator as object, { increment: () => ({ id: 6 }) });
    meter.add(PIECE_STEPS);
    expect(() => p.applyLookup.call(p as never, 2, { version: 1, coverage: { version: 1, glyphs: [5] }, pairSets: { get: () => list } })).toThrow('past the bound');
    expect(seen.looked).toBe(false);
  });

  it('are checked before the backtrack of a chaining context is copied, in each of its forms', () => {
    const tables = (backtrack: unknown[]) => [
      { version: 1, coverage: { version: 1, glyphs: [5] }, chainRuleSets: [[{ backtrack, input: [], lookahead: [], lookupRecords: [], inputGlyphCount: 1 }]] },
      { version: 2, coverage: { version: 1, glyphs: [5] }, inputClassDef: {}, chainClassSet: [[{ backtrack, input: [], lookahead: [], lookupRecords: [], inputGlyphCount: 1 }]] },
      { version: 3, backtrackGlyphCount: backtrack.length, backtrackCoverage: backtrack, inputCoverage: [], lookaheadCoverage: [], lookupRecords: [], inputGlyphCount: 1 },
    ];
    for (let form = 0; form < 3; form += 1) {
      const meter = recordingMeter(width);
      const { list, seen } = watched(width, () => 7);
      const p = processor(meter, { getClassID: () => 0, sequenceMatches: () => false, classSequenceMatches: () => false, coverageSequenceMatches: () => false });
      meter.add(PIECE_STEPS);
      expect(() => p.applyChainingContext.call(p as never, tables(list)[form])).toThrow('past the bound');
      expect(seen.looked).toBe(false);
    }
  });
});
