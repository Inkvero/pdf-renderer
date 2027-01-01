// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `meta.custom`: the document's own named text values, written into the document information dictionary and the XMP
// metadata. Every accepted form is read back through readers independent of the writer (pdf-lib, Poppler's
// `pdfinfo -custom`, and `pdfinfo -meta` parsed by Python's expat) and validated by veraPDF; every refused form is
// refused with `DOCUMENT_INVALID` and its path; and a document without values is written byte for byte as before.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { render } from '../src/index.ts';
import type { RenderResult } from '../src/index.ts';
import type { DocumentNode } from '../src/tree.ts';
import { checkTree, validateDocument } from '../src/validate.ts';
import { checkPdfA, need, veraPdfPassCount } from './support/checks.ts';
import { basicFixture } from './support/fixtures.ts';
import { infoEntries, parseXmp, popplerRead, xmpPacket } from './support/xmp-read.ts';

/** The entries 0.22.0 writes into the document information dictionary of every document. */
const STANDARD = ['Author', 'CreationDate', 'Creator', 'ModDate', 'Producer', 'Title'];

/** The basic fixture with `change` applied to its metadata. */
const withMeta = (change: (meta: Record<string, unknown>) => void): { document: DocumentNode; fonts: ReturnType<typeof basicFixture>['fonts'] } => {
  const { document, fonts } = basicFixture();
  change(document.meta as Record<string, unknown>);
  return { document, fonts };
};

const renderWith = (custom: unknown, change: (meta: Record<string, unknown>) => void = () => {}): Promise<RenderResult> => {
  const { document, fonts } = withMeta((meta) => {
    if (custom !== undefined) meta.custom = custom;
    change(meta);
  });
  return render(document, { fonts });
};

/** Keys `Key00`, `Key01`, ... with the values given. */
const numbered = (values: string[]): Record<string, string> =>
  Object.fromEntries(values.map((value, i) => [`Key${String(i).padStart(2, '0')}`, value]));

const utf8 = (text: string): number => new TextEncoder().encode(text).length;
const totalBytes = (custom: Record<string, string>): number =>
  Object.entries(custom).reduce((n, [key, value]) => n + utf8(key) + utf8(value), 0);

/**
 * The names of `Object.prototype`'s own properties that the key form accepts (`constructor` is refused). A value under
 * such a name is an own property of the objects the values are kept in, where it hides the method of that name.
 */
const OBJECT_PROTOTYPE_KEYS = ['hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'toString', 'valueOf'];

/** The fixed accepted cases of the exit test. */
const ACCEPTED: [string, Record<string, string>][] = [
  ['one key', { DocumentRevision: '3.2.1' }],
  ['32 keys', numbered(Array.from({ length: 32 }, (_, i) => `value ${i}`))],
  ['a value of 4,096 code units', { Long: 'abcdefgh'.repeat(512) }],
  ['ASCII, with every printable character', { Ascii: Array.from({ length: 95 }, (_, i) => String.fromCharCode(0x20 + i)).join('') }],
  ['Latin-1', { Latin: 'Größe, Maße, café, señor, ¡hola!, ½ ± § © ÿ\u00a0' }],
  ['CJK', { Cjk: '文書の版 第三版 문서 버전' }],
  ['Arabic and Hebrew with bidirectional controls', { Rtl: '\u202bمرحبا\u202c \u2067שלום\u2069 \u200f123\u200e \u202eabc\u202c \u2066x\u2069 \u061c' }],
  ['non-BMP characters', { Astral: '\u{1F600} \u{20000} \u{2A6DF} \u{10FFFD} \u{1FFFD}' }],
  ['every XML special and ]]>', { Xml: `& < > " ' ]]> &amp; <![CDATA[x]]> <a b="c">` }],
  ['a JSON value', { Json: '{"form":"Größe","rev":[3,"b"],"note":"a: b"}' }],
  ['a PDF string special', { Pdf: 'a (b) \\c\\ ((d) \\) e)' }],
  ['leading and trailing spaces', { Spaces: '  two before, one after ' }],
  ['the characters next to the refused ones', { Edges: '\u00a0\ufdcf\ufdf0\ufffd\ufefftext' }],
  ['a key of 64 characters', { ['K' + 'a1'.repeat(31) + 'z']: 'x' }],
  ['a total of exactly 16,384 bytes', numbered(['a'.repeat(4_096), 'b'.repeat(4_096), 'c'.repeat(4_096), 'd'.repeat(4_076)])],
  ['the value cap in CJK (12,288 bytes)', { Key00: '\u4e00'.repeat(4_096) }],
  ['the value cap with a pair at the end', { Key00: 'a'.repeat(4_094) + '\u{1F600}' }],
  ['the key hasOwnProperty alone', { hasOwnProperty: 'x' }],
  ['the key hasOwnProperty beside other keys', { Alpha: '1', hasOwnProperty: 'own', Zeta: '2' }],
  ['every accepted key named like a method of Object.prototype', Object.fromEntries(OBJECT_PROTOTYPE_KEYS.map((key, i) => [key, `value ${i}`]))],
];

describe('meta.custom, accepted forms', () => {
  it('has the fixed cases at the caps it claims', () => {
    expect(totalBytes(ACCEPTED.find(([name]) => name.includes('16,384'))![1])).toBe(16_384);
    expect(Object.keys(ACCEPTED.find(([name]) => name === '32 keys')![1])).toHaveLength(32);
    expect(Object.keys(ACCEPTED.find(([name]) => name === 'a key of 64 characters')![1])[0]).toHaveLength(64);
    expect(ACCEPTED.find(([name]) => name.includes('pair at the end'))![1].Key00).toHaveLength(4_096);
  });

  const rendered = Promise.all(ACCEPTED.map(async ([, custom]) => (await renderWith(custom)).pdf));
  // Awaited by the tests; handled here too, so a failure is not reported as unhandled before it is.
  rendered.catch(() => {});

  it.for(ACCEPTED.map(([name, custom], i) => [name, custom, i] as const))(
    'reads back %s exactly from the information dictionary and the XMP',
    { timeout: 60_000 },
    async ([, custom, i], { skip }) => {
      const pdf = (await rendered)[i]!;
      const keys = Object.keys(custom).sort();

      // pdf-lib: the fixed entries and exactly the keys given, each with its value.
      const info = await infoEntries(pdf);
      expect(Object.keys(info).sort()).toEqual([...STANDARD, ...keys].sort());
      for (const key of keys) expect(info[key]).toBe(custom[key]);

      // pdf-lib's XMP packet parsed by expat: exactly the keys given, each with its value, and one extension schema
      // that lists exactly them.
      const fromStream = need(await parseXmp([await xmpPacket(pdf)]), skip, 'python3')[0]!;
      expect(fromStream.values).toEqual(custom);
      expect(fromStream.schemas).toEqual([{ prefix: 'pdfx', names: keys }]);
    },
  );

  it.for(ACCEPTED.map(([name, custom], i) => [name, custom, i] as const))(
    'reads back %s exactly through pdfinfo -custom and pdfinfo -meta',
    { timeout: 60_000 },
    async ([, custom, i], { skip }) => {
      const pdf = (await rendered)[i]!;
      const poppler = need(await popplerRead(pdf), skip, 'pdfinfo');
      for (const key of Object.keys(custom)) expect(poppler.info[key]).toBe(custom[key]);
      const xmp = need(await parseXmp([poppler.xmp]), skip, 'python3')[0]!;
      expect(xmp.values).toEqual(custom);
      expect(xmp.schemas).toEqual([{ prefix: 'pdfx', names: Object.keys(custom).sort() }]);
    },
  );

  it('passes veraPDF PDF/A-2a on every fixed case', { timeout: 600_000 }, async ({ skip }) => {
    const before = veraPdfPassCount();
    if (!(await checkPdfA(await rendered))) skip('veraPDF is not available');
    expect(veraPdfPassCount() - before).toBe(ACCEPTED.length);
  });

  it('has every name of Object.prototype that the key form accepts among the fixed cases', () => {
    const names = Object.getOwnPropertyNames(Object.prototype).filter((name) => /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) && name !== 'constructor');
    expect(names.sort()).toEqual(OBJECT_PROTOTYPE_KEYS);
    for (const name of names) expect(refusal({ [name]: 'v' }), name).toBeNull();
  });

  it('writes the same bytes for the same values given in another order, and other bytes for other values', async () => {
    const a = await renderWith({ Beta: '2', Alpha: '1' });
    const b = await renderWith({ Alpha: '1', Beta: '2' });
    const c = await renderWith({ Alpha: '1', Beta: '3' });
    expect(a.sha256).toBe(b.sha256);
    expect(c.sha256).not.toBe(a.sha256);
    // Sorted by key in the XMP.
    const xmp = await xmpPacket(a.pdf);
    expect(xmp.indexOf('<pdfx:Alpha>')).toBeLessThan(xmp.indexOf('<pdfx:Beta>'));
  });
});

describe('meta.custom absent, empty, or meta.templateVersion alone', () => {
  it('writes exactly the bytes of a document without it', { timeout: 60_000 }, async () => {
    const none = await renderWith(undefined, (meta) => delete meta.templateVersion);
    const empty = await renderWith({}, (meta) => delete meta.templateVersion);
    const undef = await renderWith(undefined, (meta) => {
      delete meta.templateVersion;
      meta.custom = undefined;
    });
    const version = await renderWith(undefined);
    expect(empty.sha256).toBe(none.sha256);
    expect(undef.sha256).toBe(none.sha256);
    // `templateVersion` is returned and never written.
    expect(version.sha256).toBe(none.sha256);
    expect(version.templateVersion).toBe('basic-1');
    expect(none.templateVersion).toBeUndefined();
    // The pin of 0.22.0 for the basic fixture (with `templateVersion`), at the tests' fixed version.
    expect(version.sha256).toBe(BASIC_0_22_0);
    const info = await infoEntries(version.pdf);
    expect(Object.keys(info).sort()).toEqual(STANDARD);
    expect(await xmpPacket(version.pdf)).not.toContain('pdfx');
  });

  it('shows nothing of meta.templateVersion in pdfinfo -custom and pdfinfo -meta', async ({ skip }) => {
    const version = await renderWith(undefined, (meta) => (meta.templateVersion = 'template-version-7'));
    const poppler = need(await popplerRead(version.pdf), skip, 'pdfinfo');
    expect(Object.values(poppler.info).join('\n')).not.toContain('template-version-7');
    expect(poppler.xmp).not.toContain('template-version-7');
    expect(version.templateVersion).toBe('template-version-7');
  });

  it('writes meta.templateVersion only when it is given in meta.custom as well', async () => {
    const both = await renderWith({ TemplateRevision: 'template-version-7' }, (meta) => (meta.templateVersion = 'template-version-7'));
    expect(both.templateVersion).toBe('template-version-7');
    expect((await infoEntries(both.pdf)).TemplateRevision).toBe('template-version-7');
    expect((await xmpPacket(both.pdf)).split('template-version-7')).toHaveLength(2);
  });
});

/** The pin of 0.22.0 for the basic fixture, rendered by 0.22.0's source at the tests' fixed version. */
const BASIC_0_22_0 = 'ec2e6079f47c1063306711fcdcfa787be6fa54087d5a3e1c851f35f36b311ee3';

/** The error of validating the basic fixture with `custom`, or `null` when it is accepted. */
const refusal = (custom: unknown): RenderError | null => {
  const { document } = withMeta((meta) => (meta.custom = custom));
  try {
    validateDocument(document);
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    return error as RenderError;
  }
};

const expectRefused = (custom: unknown, path: string): void => {
  const error = refusal(custom);
  expect(error, `accepted: ${path}`).not.toBeNull();
  expect(error!.code).toBe('DOCUMENT_INVALID');
  expect(error!.details).toEqual({ path });
  expect(error!.message.startsWith(`${path}: `)).toBe(true);
};

describe('meta.custom, refused forms', () => {
  it('refuses anything but a plain object', () => {
    for (const custom of ['x', 1, true, null, [], [['A', 'b']], () => {}]) expectRefused(custom, 'meta.custom');
  });

  it('refuses 33 keys, and accepts 32', () => {
    expectRefused(numbered(Array.from({ length: 33 }, () => 'v')), 'meta.custom');
    expect(refusal(numbered(Array.from({ length: 32 }, () => 'v')))).toBeNull();
  });

  it('refuses a key outside the key form, shown escaped and at most 64 characters', () => {
    expectRefused({ '': 'v' }, 'meta.custom.""');
    expectRefused({ '1a': 'v' }, 'meta.custom."1a"');
    expectRefused({ 'a-b': 'v' }, 'meta.custom."a-b"');
    expectRefused({ a_b: 'v' }, 'meta.custom."a_b"');
    expectRefused({ 'a b': 'v' }, 'meta.custom."a b"');
    expectRefused({ 'a.b': 'v' }, 'meta.custom."a.b"');
    expectRefused({ Größe: 'v' }, 'meta.custom."Größe"');
    expectRefused({ 'a\n"b': 'v' }, 'meta.custom."a\\n\\"b"');
    expectRefused({ ['K' + 'a'.repeat(64)]: 'v' }, `meta.custom."${'K' + 'a'.repeat(63)}"...`);
    expect(refusal({ ['K' + 'a'.repeat(63)]: 'v' })).toBeNull();
  });

  it('refuses the keys the existing rule forbids', () => {
    expectRefused(JSON.parse('{"__proto__": "v"}'), 'meta.custom."__proto__"');
    expectRefused({ constructor: 'v' }, 'meta.custom.constructor');
    expectRefused({ prototype: 'v' }, 'meta.custom.prototype');
  });

  it('refuses each standard entry in any case', () => {
    for (const name of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Trapped']) {
      for (const key of [name, name.toLowerCase(), name.toUpperCase()]) expectRefused({ [key]: 'v' }, `meta.custom.${key}`);
    }
    // Only these: a longer name is the caller's own.
    expect(refusal({ Titles: 'v', SubjectLine: 'v', Trap: 'v' })).toBeNull();
  });

  it('refuses a value that is not a string', () => {
    for (const value of [1, true, null, undefined, {}, [], ['a']]) expectRefused({ Key: value }, 'meta.custom.Key');
  });

  it('refuses an empty value and one of 4,097 code units, and accepts 1 and 4,096', () => {
    expectRefused({ Key: '' }, 'meta.custom.Key');
    expectRefused({ Key: 'a'.repeat(4_097) }, 'meta.custom.Key');
    expectRefused({ Key: '\u{1F600}'.repeat(2_048) + 'a' }, 'meta.custom.Key');
    expectRefused({ Key: '\u4e00'.repeat(4_097) }, 'meta.custom.Key');
    expect(refusal({ Key: 'a' })).toBeNull();
    expect(refusal({ Key: '\u{1F600}'.repeat(2_048) })).toBeNull();
  });

  it('refuses every refused character class, anywhere in the value', () => {
    const refused = [
      '\u0000', '\u0001', '\t', '\n', '\r', '\u001f', '\u007f', '\u0080', '\u0085', '\u009f',
      '\ud800', '\udbff', '\udc00', '\udfff', '\udc00\ud800',
      '\ufdd0', '\ufdef', '\ufffe', '\uffff', '\u{1fffe}', '\u{1ffff}', '\u{2fffe}', '\u{10fffe}', '\u{10ffff}',
    ];
    for (const char of refused) {
      for (const value of [char, `a${char}`, `${char}b`, `a${char}b`]) expectRefused({ Key: value }, 'meta.custom.Key');
    }
  });

  it('refuses 16,385 bytes in keys and values of at most 4,096 code units each', () => {
    const custom = numbered(['a'.repeat(4_096), 'b'.repeat(4_096), 'c'.repeat(4_096), 'd'.repeat(4_077)]);
    expect(totalBytes(custom)).toBe(16_385);
    expectRefused(custom, 'meta.custom');
    const multibyte = { Key00: '\u4e00'.repeat(4_096), Key01: '\u4e00'.repeat(1_360), Key02: 'aa' };
    expect(totalBytes(multibyte)).toBe(16_385);
    expectRefused(multibyte, 'meta.custom');
  });

  it('refuses through render with the same error', async () => {
    const error = await renderWith({ Title: 'x' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('DOCUMENT_INVALID');
    expect((error as RenderError).details).toEqual({ path: 'meta.custom.Title' });
  });

  it('calls the time check of the validation once for every key', () => {
    const count = (custom: unknown): number => {
      let calls = 0;
      const { document } = withMeta((meta) => {
        if (custom !== undefined) meta.custom = custom;
      });
      checkTree(document, { checkpoint: () => (calls += 1) });
      return calls;
    };
    expect(count(numbered(Array.from({ length: 32 }, () => 'v'))) - count(undefined)).toBe(32);
    // A time limit passed while the keys are checked stops the validation there, with the guard's own error.
    const stop = new RenderError('TIMEOUT', 'the time limit passed');
    const { document } = withMeta((meta) => (meta.custom = { Alpha: 'a' }));
    expect(() => checkTree(document, { checkpoint: () => { throw stop; } })).toThrow(stop);
  });

  it('names a value whose getter throws where it was read', () => {
    const custom = {};
    Object.defineProperty(custom, 'Key', { enumerable: true, get: () => { throw new Error('no'); } });
    expectRefused(custom, 'meta.custom.Key');
  });
});
