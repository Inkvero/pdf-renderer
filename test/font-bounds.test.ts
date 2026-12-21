// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The bounds a font is read and laid out within, each at its value (passes) and one past it (refused): the reads of a
// table, the memory the fonts of a render are counted for, the rules of text layout, and how often the clock is read.

import { describe, expect, it, vi } from 'vitest';
import { CAPS, CHARGES } from '../src/font-limits.ts';
import { FontOwner, FontSession, TableReader } from '../src/font-reader.ts';
import { FontBook } from '../src/fonts.ts';
import { RenderError } from '../src/index.ts';
import { ShapingMeter } from '../src/text/shaping-meter.ts';
import { withTable } from './support/font-tables.ts';
import { loadFont } from './support/fixtures.ts';

const INTER = loadFont('Inter-Regular.ttf');

/** A session of a render with `maxInputBytes`, one font adopted, and the times its clock was read. */
const opened = (maxInputBytes = 8_000_000): { session: FontSession; owner: FontOwner; clock: number[] } => {
  const clock: number[] = [];
  const session = new FontSession(maxInputBytes, () => void clock.push(clock.length));
  const owner = new FontOwner();
  session.adopt(owner, 'Test');
  return { session, owner, clock };
};

const errorOf = (work: () => unknown): RenderError => {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
  throw new Error('expected an error');
};

describe('the memory the fonts of a render are counted for', () => {
  it('is 32 times maxInputBytes, and at least 256,000,000 bytes', () => {
    expect(CHARGES.budget).toBe(32);
    expect(new FontSession(1_000_000).budget).toBe(256_000_000);
    expect(new FontSession(8_000_000).budget).toBe(256_000_000);
    expect(new FontSession(8_000_001).budget).toBe(256_000_032);
    expect(new FontSession(10_000_000).budget).toBe(320_000_000);
  });

  it('counts 1,048,576 bytes a font and the bytes of its file before anything of it is read', () => {
    expect(new FontOwner().charge).toBe(1_048_576);
    expect(new FontOwner(1_000).charge).toBe(1_049_576);
    // A font with a table of 2,000,000 bytes that nothing reads: its file is counted whole when it is opened.
    const data = withTable(INTER, 'fpgm', new Uint8Array(2_000_000));
    const book = new FontBook([{ family: 'Inter', weight: 400, style: 'normal', data }], {});
    expect(book.session.charge).toBeGreaterThanOrEqual(1_048_576 + data.length);
  });

  it('holds exactly the budget, and refuses one byte more with maxFontTables', () => {
    const { session, owner } = opened(1_000_000);
    session.enter(() => session.hold(session.budget - owner.charge));
    expect(session.charge).toBe(256_000_000);
    const error = errorOf(() => session.enter(() => session.hold(1)));
    expect([error.code, error.details]).toEqual(['LIMIT_EXCEEDED', { limit: 'maxFontTables', value: 256_000_000 }]);
  });
});

describe('the reads of a table', () => {
  const table = (length: number): Uint8Array => new Uint8Array(length);

  it('counts a number or a place read of a table for the time of the render alone: what the table makes is counted by its size', () => {
    const { session, owner } = opened();
    for (const tag of ['GPOS', 'GSUB', 'CFF ']) {
      const reader = new TableReader(owner, tag, table(16));
      const before = owner.charge;
      session.enter(() => reader.readUInt16BE());
      session.enter(() => reader.pos);
      expect([owner.charge - before, reader.reads, reader.positions]).toEqual([0, 1, 1]);
    }
  });

  it('counts a number of GPOS for 45 bytes and a place asked for for 112 bytes, 2.8 times those of other tables, once the tables are counted high', async () => {
    vi.resetModules();
    const reading = await import('../src/font-reader.ts');
    reading.standAside();
    const session = new reading.FontSession(8_000_000);
    const owner = new reading.FontOwner();
    session.adopt(owner, 'Test');
    for (const [tag, number, place] of [
      ['GPOS', 45, 112],
      ['GSUB', 16, 40],
    ] as const) {
      const reader = new reading.TableReader(owner, tag, table(16));
      const before = owner.charge;
      session.enter(() => reader.readUInt16BE());
      expect(owner.charge - before).toBe(number);
      session.enter(() => reader.pos);
      expect(owner.charge - before).toBe(number + place);
    }
    expect(CHARGES.timesGPOS).toBe(2.8);
  });

  it('may read 8 numbers a byte of the table and 4,096 more, and no number more', () => {
    const { session, owner } = opened();
    const reader = new TableReader(owner, 'GSUB', table(1000));
    const cap = CAPS.readsPerByte * 1000 + CAPS.readsBase;
    session.enter(() => {
      for (let read = 0; read < cap; read += 1) {
        reader.at = 0;
        reader.readUInt8();
      }
    });
    expect(reader.reads).toBe(cap);
    const error = errorOf(() =>
      session.enter(() => {
        reader.at = 0;
        reader.readUInt8();
      }),
    );
    expect(error.code).toBe('DOCUMENT_INVALID');
    expect(error.message).toContain('its tables refer to the same data too often');
  });

  it('reads the clock at least every 1,024 numbers', () => {
    const { session, owner, clock } = opened();
    const reader = new TableReader(owner, 'GSUB', table(64 * 1024));
    session.enter(() => {
      for (let read = 0; read < 10 * 1024; read += 1) reader.readUInt8();
    });
    expect(clock.length).toBeGreaterThanOrEqual(9);
  });

  it('fails a number past the end of the table, and gives the short maxp table 26 zero bytes behind it', () => {
    const { session, owner } = opened();
    const short = new TableReader(owner, 'hhea', table(4));
    expect(() => session.enter(() => short.readUInt32BE() + short.readUInt8())).toThrow();
    const maxp = new Uint8Array([0, 0, 0x50, 0, 0, 7]);
    const reader = new TableReader(owner, 'maxp', maxp);
    const read = session.enter(() => [reader.readUInt32BE(), reader.readUInt16BE(), ...Array.from({ length: 13 }, () => reader.readUInt16BE())]);
    expect(read).toEqual([0x5000, 7, ...Array.from({ length: 13 }, () => 0)]);
  });
});

describe('the layout of a run of text', () => {
  const run = (characters: number): { meter: ShapingMeter; session: FontSession; clock: number[]; owner: FontOwner } => {
    const { session, owner, clock } = opened();
    const meter = new ShapingMeter(session);
    session.enter(() => meter.begin(owner, characters, 0));
    return { meter, session, clock, owner };
  };

  it('nests lists of lookups 16 deep, and no deeper', () => {
    const { meter, session } = run(10);
    session.enter(() => {
      for (let level = 0; level < CAPS.nesting; level += 1) meter.enter();
    });
    expect(CAPS.nesting).toBe(16);
    expect(errorOf(() => session.enter(() => meter.enter())).message).toContain('nested more than 16 deep');
  });

  it('makes at most 16 glyphs a character and 64, at most 16,384 or the characters of the run', () => {
    for (const [characters, most] of [
      [10, 224],
      [1_020, 16_384],
      [2_000, 16_384],
      [20_000, 20_000],
    ] as const) {
      const { meter, session } = run(characters);
      expect(meter.mostGlyphs).toBe(most);
      session.enter(() => meter.glyphs(most));
      expect(errorOf(() => session.enter(() => meter.glyphs(most + 1))).message).toContain('too many glyphs');
    }
  });

  it('takes 2,000,000 counted steps a character and 16 characters more, and not one step more', () => {
    const { meter, session } = run(10);
    expect(meter.mostSteps).toBe(2_000_000 * 26);
    session.enter(() => meter.add(meter.mostSteps - meter.steps));
    expect(errorOf(() => session.enter(() => meter.add(1))).message).toContain('take too much work');
  });

  it('makes sets of marks of 262,144 glyphs, and none wider', () => {
    const { meter, session } = run(10);
    session.enter(() => meter.markSet(262_144));
    expect(errorOf(() => session.enter(() => meter.markSet(262_145))).message).toContain('set of marks that is too large');
  });

  it('places the marks of a run 50,000,000 glyphs away together, and no farther', () => {
    const { meter, session } = run(10);
    session.enter(() => meter.markDistance(50_000_000));
    expect(errorOf(() => session.enter(() => meter.markDistance(1))).message).toContain('place marks too far away');
  });

  it('reads the clock at least every 262,144 counted steps, across the runs of a render', () => {
    const { meter, session, clock, owner } = run(1_000);
    const at: number[] = [];
    let steps = 0;
    session.enter(() => {
      // Ten runs of 150,000 steps each, none of which alone reaches the clock's interval.
      for (let next = 0; next < 10; next += 1) {
        if (next > 0) meter.begin(owner, 1_000, 0);
        steps += meter.steps;
        for (let piece = 0; piece < 150; piece += 1) {
          const before = clock.length;
          meter.add(1_000);
          steps += 1_000;
          if (clock.length > before) at.push(steps);
        }
      }
    });
    expect(at.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < at.length; i += 1) expect(at[i]! - at[i - 1]!).toBeLessThanOrEqual(CAPS.clockSteps + 1_000);
  });

  it('checks a piece whose size the tables give before it runs, against the bound and the clock, without counting it', () => {
    const { meter, session, clock } = run(10);
    session.enter(() => meter.add(meter.mostSteps - 10_000 - meter.steps));
    const steps = meter.steps;
    const read = clock.length;
    session.enter(() => meter.ahead(10_000));
    expect(meter.steps).toBe(steps);
    expect(errorOf(() => session.enter(() => meter.ahead(10_001))).message).toContain('take too much work');
    // The clock is read before a piece within which it would be due.
    const fresh = run(10);
    const reads = fresh.clock.length;
    fresh.session.enter(() => fresh.meter.ahead(CAPS.clockSteps));
    expect(fresh.clock.length).toBe(reads + 1);
    expect(clock.length).toBeGreaterThanOrEqual(read);
  });

  it('stops a run when the clock says so', () => {
    const { owner } = opened();
    const session = new FontSession(8_000_000, () => {
      throw new RenderError('TIMEOUT', 'the render took longer than 1 ms', {});
    });
    session.adopt(owner, 'Test');
    const meter = new ShapingMeter(session);
    const error = errorOf(() =>
      session.enter(() => {
        meter.begin(owner, 1_000, 0);
        for (let piece = 0; piece < 1_000; piece += 1) meter.add(1_000);
      }),
    );
    expect(error.code).toBe('TIMEOUT');
  });
});
