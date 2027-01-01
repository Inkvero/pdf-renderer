// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Generated `meta.custom` inputs, from fixed seeds, around every bound of the accepted form and with keys named like
// the methods of `Object.prototype`. Whether an input is accepted is decided by a predicate written here from the
// documented form, not from the renderer's code, with other means (Unicode properties, `TextEncoder`). Every input the
// predicate refuses must be refused with `DOCUMENT_INVALID`, and every input it accepts must render, with each value
// read back exactly from the information dictionary and from the XMP (parsed by expat), and an extension schema that
// lists exactly the keys. A sample of the rendered ones, taken from every value class, is validated by veraPDF.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { render } from '../src/index.ts';
import { checkPdfA, need, veraPdfPassCount } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { infoEntries, parseXmp, xmpPacket } from './support/xmp-read.ts';

const INPUTS = 2_000;
/** Rendered inputs validated by veraPDF, taken evenly from the value classes. */
const VERAPDF_SAMPLE = 50;

/** A small deterministic generator (mulberry32). */
const random = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// ---- The predicate, from the documented accepted form ----

const STANDARD_ENTRIES = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Trapped'];
const KEYS_NEVER_ALLOWED = ['__proto__', 'constructor', 'prototype'];
/** The names of `Object.prototype`'s own properties that match the key pattern; `constructor` among them is refused. */
const OBJECT_PROTOTYPE_NAMES = ['constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'toString', 'valueOf'];

/** Whether the documented form accepts `custom` as `meta.custom`. */
function accepts(custom: unknown): boolean {
  if (typeof custom !== 'object' || custom === null || Array.isArray(custom)) return false;
  const entries = Object.entries(custom);
  if (entries.length > 32) return false;
  let bytes = 0;
  for (const [key, value] of entries) {
    if (KEYS_NEVER_ALLOWED.includes(key)) return false;
    if (key.length < 1 || key.length > 64 || !/^[A-Za-z]/.test(key) || /[^A-Za-z0-9]/.test(key)) return false;
    if (STANDARD_ENTRIES.some((name) => name.toUpperCase() === key.toUpperCase())) return false;
    if (typeof value !== 'string') return false;
    if (value.length < 1 || value.length > 4_096) return false;
    // With the u flag a lone surrogate is a code point of its own, of the category Cs; a pair is one character.
    if (/\p{Cs}/u.test(value)) return false;
    if (/\p{Cc}/u.test(value) || /\p{Noncharacter_Code_Point}/u.test(value)) return false;
    bytes += new TextEncoder().encode(key).length + new TextEncoder().encode(value).length;
  }
  return bytes <= 16_384;
}

// ---- The generator ----

const VALUE_CLASSES = ['ascii', 'latin1', 'cjk', 'bidi', 'astral', 'xml', 'json', 'refused', 'other'] as const;
type ValueClass = (typeof VALUE_CLASSES)[number];

const POOLS: Record<Exclude<ValueClass, 'refused' | 'other'>, string[]> = {
  ascii: [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:;-_/()\\!?#%+*=~^`|@$'],
  latin1: [...'äöüßÄÖÜéèêçñøåæœ¡¿½±§©®°µ¶·¸¹º»¼¾ÿ\u00a0'],
  cjk: [...'文書版第三改訂日本語中国語한국어\u4e00\u9fff\u3042\u30a2'],
  bidi: [...'مرحباשלוםعربيעברית', '\u200e', '\u200f', '\u061c', '\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069', ' ', '1'],
  astral: ['\u{1F600}', '\u{1F4C4}', '\u{20000}', '\u{2A6DF}', '\u{10000}', '\u{10FFFD}', '\u{1FFFD}', 'a'],
  xml: ['&', '<', '>', '"', "'", ']]>', '&amp;', '<![CDATA[', '<?', '-->', 'a'],
  json: ['{', '}', '[', ']', '"', ':', ',', 'Größe', '3', 'b', ' '],
};
const REFUSED_CHARS = ['\u0000', '\u0009', '\u000a', '\u000d', '\u001f', '\u007f', '\u0085', '\u009f', '\ud800', '\udfff', '\ufdd0', '\ufdef', '\ufffe', '\uffff', '\u{1fffe}', '\u{10ffff}'];

const KEY_LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

interface Generated {
  custom: unknown;
  /** The class of its values, for the veraPDF sample. */
  kind: ValueClass;
}

function generate(next: () => number): Generated {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));

  const key = (): string => {
    const roll = next();
    if (roll < 0.04) return pick(STANDARD_ENTRIES.flatMap((name) => [name, name.toLowerCase(), name.toUpperCase(), name[0]!.toLowerCase() + name.slice(1)]));
    if (roll < 0.06) return pick(KEYS_NEVER_ALLOWED);
    if (roll < 0.1) return pick(OBJECT_PROTOTYPE_NAMES);
    const length = pick([0, 1, 2, 5, 12, 63, 64, 65]);
    let text = length > 0 ? pick([...KEY_LETTERS]) : '';
    while (text.length < length) text += pick([...KEY_LETTERS, ...'0123456789']);
    // A character from another class in a random place, sometimes.
    const other = next();
    if (other < 0.15 && text.length > 0) {
      const at = int(0, text.length - 1);
      text = text.slice(0, at) + pick(['_', '-', 'ä', '1', ' ', '.', '\u{1F600}']) + text.slice(at + 1);
    }
    return text;
  };

  const value = (kind: ValueClass): unknown => {
    if (kind === 'other') return pick([1, true, null, undefined, {}, [], ['a']]);
    const length = pick([0, 1, 2, 7, 40, 4_095, 4_096, 4_097]);
    const pool = kind === 'refused' ? POOLS.ascii : POOLS[kind];
    let text = '';
    while (text.length < length) text += pick(pool);
    if (kind === 'json' && length >= 44 && next() < 0.5) text = '{"form":"Größe","rev":[3,"b"],"note":"a: b"}';
    if (kind === 'refused') {
      const at = int(0, text.length);
      text = text.slice(0, at) + pick(REFUSED_CHARS) + text.slice(at);
    }
    // A string of about `length` code units: an astral character may end it one over.
    return text;
  };

  const shape = next();
  if (shape < 0.02) return { custom: pick(['x', 7, null, [], [['Key', 'v']], true]), kind: 'other' };
  const kind = pick(VALUE_CLASSES);
  const count = shape < 0.1 ? pick([31, 32, 33]) : shape < 0.15 ? 0 : int(1, 4);
  const custom: Record<string, unknown> = {};
  for (let i = 0; i < count; i += 1) {
    let name = key();
    // Unique keys for the counts near the cap, so the count is what is tested.
    if (count > 4) name = `K${i}`;
    const v = i === 0 || next() < 0.3 ? value(kind) : value(pick(['ascii', 'latin1', 'cjk', 'astral'] as const));
    if (name === '__proto__') Object.defineProperty(custom, name, { value: v, enumerable: true, writable: true, configurable: true });
    else custom[name] = v;
  }
  // Totals around the cap: values of at most 4,096 code units whose sum lands just under, on or over 16,384 bytes.
  if (shape >= 0.15 && shape < 0.25) {
    const total = 16_384 + pick([-1, 0, 0, 1, 2]);
    if (kind === 'cjk') {
      // 5 + 12,288 bytes, then the rest in CJK with up to two ASCII letters.
      const rest = total - 5 - 12_288 - 5;
      return { custom: { Key00: '\u4e00'.repeat(4_096), Key01: '\u4e00'.repeat(Math.floor(rest / 3)) + 'a'.repeat(rest % 3) }, kind: 'cjk' };
    }
    const rest = total - 4 * 5 - 3 * 4_096;
    return { custom: { Key00: 'a'.repeat(4_096), Key01: 'b'.repeat(4_096), Key02: 'c'.repeat(4_096), Key03: 'd'.repeat(rest) }, kind: 'ascii' };
  }
  return { custom, kind };
}

// ---- The run ----

describe('meta.custom, generated inputs', () => {
  const { document: base, fonts } = basicFixture();
  delete (base.meta as { templateVersion?: string }).templateVersion;
  const next = random(0x358);
  const inputs = Array.from({ length: INPUTS }, () => generate(next));

  const outcomes = (async () => {
    const plain = await render(base, { fonts });
    const results: ({ refused: RenderError } | { pdf: Uint8Array })[] = [];
    for (const { custom } of inputs) {
      const document = structuredClone(base);
      (document.meta as Record<string, unknown>).custom = custom;
      try {
        results.push({ pdf: (await render(document, { fonts })).pdf });
      } catch (error) {
        if (!(error instanceof RenderError)) throw error;
        results.push({ refused: error });
      }
    }
    return { plain: plain.pdf, results };
  })();
  // Awaited by the tests; handled here too, so a failure is not reported as unhandled before it is.
  outcomes.catch(() => {});

  it('covers both sides of every bound', () => {
    const accepted = inputs.filter(({ custom }) => accepts(custom)).length;
    expect(accepted).toBeGreaterThan(INPUTS * 0.2);
    expect(accepted).toBeLessThan(INPUTS * 0.8);
    const counts = inputs.map(({ custom }) => (typeof custom === 'object' && custom !== null ? Object.keys(custom).length : -1));
    for (const n of [0, 32, 33]) expect(counts).toContain(n);
    const values = inputs.flatMap(({ custom }) => (typeof custom === 'object' && custom !== null ? Object.values(custom) : []));
    const lengths = new Set(values.filter((v) => typeof v === 'string').map((v) => (v as string).length));
    for (const n of [0, 1, 4_096, 4_097]) expect(lengths).toContain(n);
    const totals = inputs.map(({ custom }) => (typeof custom === 'object' && custom !== null && !Array.isArray(custom)
      ? Object.entries(custom).reduce((n, [k, v]) => n + k.length + (typeof v === 'string' ? new TextEncoder().encode(v).length : 0), 0)
      : 0));
    for (const n of [16_383, 16_384, 16_385]) expect(totals).toContain(n);
    const keyLengths = new Set(inputs.flatMap(({ custom }) => (typeof custom === 'object' && custom !== null ? Object.keys(custom).map((k) => k.length) : [])));
    for (const n of [0, 1, 64, 65]) expect(keyLengths).toContain(n);
    // Every name of Object.prototype, in an accepted input and in one that is refused.
    for (const name of OBJECT_PROTOTYPE_NAMES) {
      const has = inputs.filter(({ custom }) => typeof custom === 'object' && custom !== null && Object.hasOwn(custom, name));
      if (name !== 'constructor') expect(has.some(({ custom }) => accepts(custom)), name).toBe(true);
      expect(has.some(({ custom }) => !accepts(custom)), name).toBe(true);
    }
  });

  it('refuses exactly what the documented form refuses, with DOCUMENT_INVALID', { timeout: 600_000 }, async () => {
    const { results } = await outcomes;
    const disagreements: string[] = [];
    for (const [i, { custom }] of inputs.entries()) {
      const outcome = results[i]!;
      const expected = accepts(custom);
      if ('refused' in outcome) {
        if (outcome.refused.code !== 'DOCUMENT_INVALID' || !String(outcome.refused.details.path).startsWith('meta.custom')) {
          disagreements.push(`${i}: refused with ${outcome.refused.code} at ${String(outcome.refused.details.path)}`);
        } else if (expected) disagreements.push(`${i}: refused at ${String(outcome.refused.details.path)}, accepted by the form`);
      } else if (!expected) disagreements.push(`${i}: rendered, refused by the form`);
    }
    expect(disagreements).toEqual([]);
  });

  it('writes every accepted value exactly into the information dictionary and the XMP', { timeout: 600_000 }, async ({ skip }) => {
    const { plain, results } = await outcomes;
    const rendered = inputs.flatMap(({ custom }, i) => {
      const outcome = results[i]!;
      return 'pdf' in outcome ? [{ custom: custom as Record<string, string>, pdf: outcome.pdf }] : [];
    });
    const packets = await Promise.all(rendered.map(({ pdf }) => xmpPacket(pdf)));
    const parsed = need(await parseXmp(packets), skip, 'python3');
    for (const [j, { custom, pdf }] of rendered.entries()) {
      const keys = Object.keys(custom).sort();
      if (keys.length === 0) {
        // No key: the bytes of a document without it.
        expect(Buffer.from(pdf).equals(Buffer.from(plain))).toBe(true);
        continue;
      }
      const info = await infoEntries(pdf);
      for (const key of keys) expect(info[key], `input ${j}, ${key}`).toBe(custom[key]);
      expect(parsed[j]!.values, `input ${j}`).toEqual(custom);
      expect(parsed[j]!.schemas).toEqual([{ prefix: 'pdfx', names: keys }]);
    }
  });

  it(`passes veraPDF PDF/A-2a on ${VERAPDF_SAMPLE} rendered inputs from every value class`, { timeout: 600_000 }, async ({ skip }) => {
    const { results } = await outcomes;
    const byClass = new Map<ValueClass, Uint8Array[]>();
    for (const [i, { custom, kind }] of inputs.entries()) {
      const outcome = results[i]!;
      if (!('pdf' in outcome) || Object.keys(custom as object).length === 0) continue;
      byClass.set(kind, [...(byClass.get(kind) ?? []), outcome.pdf]);
    }
    // Round robin over the classes, so each gives as many as it can up to an even share.
    const sample: Uint8Array[] = [];
    for (let round = 0; sample.length < VERAPDF_SAMPLE; round += 1) {
      const before = sample.length;
      for (const files of byClass.values()) if (files[round] && sample.length < VERAPDF_SAMPLE) sample.push(files[round]!);
      if (sample.length === before) break;
    }
    expect(sample).toHaveLength(VERAPDF_SAMPLE);
    expect(byClass.size).toBeGreaterThanOrEqual(7);
    const passed = veraPdfPassCount();
    if (!(await checkPdfA(sample))) skip('veraPDF is not available');
    expect(veraPdfPassCount() - passed).toBe(VERAPDF_SAMPLE);
  });
});
