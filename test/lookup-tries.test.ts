import { describe, expect, it } from 'vitest';
import { countedMethods, countedTries, PIECE_STEPS, type LayoutMeter } from '../src/vendor/fontkit-lookups/counted.ts';

// A meter that records each count it is given, and refuses once its total passes `bound`.
function recordingMeter(bound = Number.POSITIVE_INFINITY): LayoutMeter & { counts: number[]; total: number } {
  const meter = {
    counts: [] as number[],
    total: 0,
    add(steps: number) {
      meter.counts.push(steps);
      meter.total += steps;
      if (meter.total > bound) throw new Error('past the bound');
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
});

