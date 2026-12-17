// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A newline in the text, read through the tag tree: the last word of a line that a newline ends and the first
// word of the next line are read with a space between them, in every block that holds text. The space is drawn
// after the line and takes no room, so the page and its text by position stay as they were; a document without
// a newline keeps its bytes.

import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PDFArray, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { FontBook } from '../src/fonts.ts';
import type { FontInput } from '../src/fonts.ts';
import { beside, box, checkbox, choices, group, heading, pageNumber, paragraph, placed, render, table, text } from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';
import { createLayoutContext } from '../src/layout/blocks.ts';
import type { Item } from '../src/layout/items.ts';
import { paginate } from '../src/layout/paginate.ts';
import type { Block, Inline } from '../src/tree.ts';
import { validateDocument } from '../src/validate.ts';
import { checkPdf, rasterize, withPdfFile } from './support/checks.ts';
import { basicFixture, loadFont } from './support/fixtures.ts';
import { pinnedHash } from './support/pinned.ts';
import { scaledFont } from './support/scaled-fonts.ts';
import { flatten, readPdf, structureText, tokenize } from './support/struct.ts';

const execFileAsync = promisify(execFile);
const { fonts } = basicFixture();

const HEBREW = 'Noto Sans Hebrew';
const MONO = 'DejaVu Sans Mono';
const withFallbacks: FontInput[] = [
  ...fonts,
  { family: HEBREW, weight: 400, style: 'normal', data: loadFont('NotoSansHebrew-Regular.ttf') },
  { family: MONO, weight: 400, style: 'normal', data: loadFont('DejaVuSansMono.ttf') },
];

/** Inter without a space and without a no-break space in its character map. */
const NO_SPACE = 'No Space';
const noSpaceFonts: FontInput[] = [
  ...fonts,
  { family: NO_SPACE, weight: 400, style: 'normal', data: scaledFont(loadFont('Inter-Regular.ttf'), { drop: [' ', '\u00a0'] }) },
];

const META = { title: 'Line breaks', author: 'Example Author', lang: 'en', creationDate: '2026-12-01' };
const documentOf = (content: Block[], extra: Partial<DocumentNode['page']> = {}, font = 'Inter'): DocumentNode => ({
  meta: META,
  page: { width: 300, height: 400, margins: { top: 60, right: 40, bottom: 60, left: 40 }, ...extra },
  style: { font, size: 10, lineHeight: 13, spaceAfter: 4 },
  content,
});

/**
 * Every text piece of `pdfinfo -struct-text` joined with nothing between them: what a reader gets that takes
 * the characters of the tag tree as they are. Null without poppler.
 */
const tagText = (pdf: Uint8Array): Promise<string | null> =>
  withPdfFile(pdf, async (_dir, file) => {
    try {
      const { stdout } = await execFileAsync('pdfinfo', ['-struct-text', file], { maxBuffer: 64 * 1024 * 1024 });
      return stdout
        .split('\n')
        .map((line) => /^\s+"(.*)"$/.exec(line)?.[1])
        .filter((piece): piece is string => piece !== undefined)
        .join('');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (process.env.CI) throw new Error('pdfinfo is required in CI: pdfinfo is not available');
      return null;
    }
  });

/** Text read by position, as `pdftotext` gives it, or null without poppler. */
const pageText = (pdf: Uint8Array, layout = false): Promise<string | null> =>
  withPdfFile(pdf, async (_dir, file) => {
    try {
      return (await execFileAsync('pdftotext', [...(layout ? ['-layout'] : []), file, '-'])).stdout;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (process.env.CI) throw new Error('pdftotext is required in CI: pdftotext is not available');
      return null;
    }
  });

/** The blocks that hold text, each with the given inline content. */
const CONTAINERS: Record<string, (inl: Inline[]) => Block[]> = {
  body: (inl) => [paragraph(inl)],
  heading: (inl) => [heading(1, inl)],
  'table cell': (inl) => [table({ columns: [{ fr: 1 }, { fr: 1 }], header: [[paragraph(['One']), paragraph(['Two'])]], rows: [[paragraph(inl), paragraph(['Cell'])]] })],
  'table header cell': (inl) => [table({ columns: [{ fr: 1 }, { fr: 1 }], header: [[paragraph(inl), paragraph(['Two'])]], rows: [[paragraph(['A']), paragraph(['B'])]] })],
  'beside, content': (inl) => [beside({ width: 60, gap: 10, side: paragraph(['Side note']), content: [paragraph(inl)] })],
  'beside, side': (inl) => [beside({ width: 90, gap: 10, side: paragraph(inl), content: [paragraph(['Main text.'])] })],
  placed: (inl) => [paragraph(['Lead in.']), placed({ x: 40, y: 150, width: 150, height: 60, content: [paragraph(inl)] })],
  box: (inl) => [box([paragraph(inl)], { stroke: { width: 0.6, color: '#333333' }, inset: 6 })],
  group: (inl) => [group([paragraph(inl)], { keepTogether: true })],
  checkbox: (inl) => [checkbox({ label: inl })],
  choices: (inl) => [choices({ items: [{ label: inl }, { label: ['Other'] }] })],
};

const bold = (value: string): Inline => text(value, { weight: 700 });

/** Where the newline stands: the inline content and the text a reader of the tag tree must find. */
const POSITIONS: [string, Inline[], string][] = [
  ['in the middle', ['Door 3.\nPlease ring'], 'Door 3. Please ring'],
  ['twice', ['Door 3.\n\nPlease ring'], 'Door 3. Please ring'],
  ['after a space', ['Door 3. \nPlease ring'], 'Door 3. Please ring'],
  ['before a space', ['Door 3.\n Please ring'], 'Door 3.  Please ring'],
  ['at the end of a run', ['Door 3.\n', bold('Please ring')], 'Door 3. Please ring'],
  ['at the start of a run', ['Door 3.', bold('\nPlease ring')], 'Door 3. Please ring'],
  ['as a run of its own', [bold('Door 3.'), '\n', bold('Please ring')], 'Door 3. Please ring'],
  ['inside a bold run', ['Note: ', bold('Door 3.\nPlease ring'), ' now'], 'Note: Door 3. Please ring now'],
  ['twice in a paragraph', ['Door 3.\nPlease ring\nThank you'], 'Door 3. Please ring Thank you'],
];

const readable = async (document: DocumentNode, renderFonts: FontInput[] = fonts, fallbackFonts?: string[]): Promise<{ tag: string; pdf: Uint8Array } | null> => {
  const { pdf } = await render(document, { fonts: renderFonts, ...(fallbackFonts ? { fallbackFonts } : {}) });
  const tag = await tagText(pdf);
  return tag === null ? null : { tag, pdf };
};

describe('a newline read through the tag tree', () => {
  it('reads a space between the lines in every block that holds text, for every kind of line end', async ({ skip }) => {
    for (const [name, make] of Object.entries(CONTAINERS)) {
      for (const newline of ['\n', '\r\n', '\r', '\u000b', '\u000c', '\u0085', '\u2028', '\u2029']) {
        const result = await readable(documentOf(make([`Door 3.${newline}Please ring`])));
        if (!result) skip('poppler is not installed');
        const label = `${name} ${JSON.stringify(newline)}`;
        expect(result!.tag, label).toContain('Door 3. Please ring');
        expect(result!.tag, label).not.toContain('3.Please');
      }
    }
  }, 120_000);

  it('reads a space between the lines wherever the newline stands', async ({ skip }) => {
    for (const [name, inl, want] of POSITIONS) {
      for (const container of ['body', 'table cell']) {
        const result = await readable(documentOf(CONTAINERS[container]!(inl)));
        if (!result) skip('poppler is not installed');
        expect(result!.tag, `${name}, ${container}`).toContain(want);
      }
    }
  }, 120_000);

  it('reads a space after a typed soft hyphen that ends a line at a newline', async ({ skip }) => {
    const result = await readable(documentOf([paragraph(['Door\u00ad\nPlease ring'])]));
    if (!result) skip('poppler is not installed');
    expect(result!.tag.replaceAll('\u00ad', '')).toContain('Door Please ring');
  });

  it('reads a space after a symbol from a fallback font at the end of the line', async ({ skip }) => {
    const result = await readable(documentOf([paragraph(['Check \u2654\nDone, A \u2654 B:\nopen'])]), withFallbacks, [MONO]);
    if (!result) skip('poppler is not installed');
    expect(result!.tag).toContain('Check \u2654 Done, A \u2654 B: open');
  });

  it('reads a space after a page number at the end of a line', async ({ skip }) => {
    const result = await readable(documentOf([paragraph(['Page ', pageNumber(), '\nof the set'])]));
    if (!result) skip('poppler is not installed');
    expect(result!.tag).toContain('Page 1 of the set');
  });

  it('reads a space between the lines of a paragraph and of a table row that run over a page break', async ({ skip }) => {
    const lines = Array.from({ length: 40 }, (_, k) => `Line ${k + 1}.`);
    const result = await readable(documentOf([
      paragraph([lines.join('\n')]),
      table({ columns: [{ fr: 1 }, { fr: 1 }], rows: [[paragraph([lines.join('\n')]), paragraph(['Cell'])]], splitRows: true }),
    ]));
    if (!result) skip('poppler is not installed');
    const expected = lines.join(' ');
    expect(result!.tag.split(expected)).toHaveLength(3);
    await checkPdf(result!.pdf);
  }, 60_000);

  it('ends the typed text of a right-to-left line that a newline ends with a space', async ({ skip }) => {
    const document = documentOf([paragraph(['\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd\n\u05ea\u05d5\u05d3\u05d4 \u05e8\u05d1\u05d4'])]);
    const { pdf } = await render(document, { fonts: withFallbacks, fallbackFonts: [HEBREW] });
    const structure = await structureText(pdf);
    if (!structure) skip('poppler is not installed');
    expect(structure!.spans.map((span) => span.actual)).toEqual(['\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd ', '\u05ea\u05d5\u05d3\u05d4 \u05e8\u05d1\u05d4']);
    await checkPdf(pdf);
  }, 60_000);

  it('draws the same page and page text for a right-aligned paragraph as for its lines as paragraphs', async ({ skip }) => {
    const pageOf = async (content: Block[]): Promise<{ png: Uint8Array | null; text: string | null; layout: string | null }> => {
      const document = documentOf(content);
      const { pdf } = await render({ ...document, style: { ...document.style, spaceAfter: 0 } }, { fonts });
      return { png: await rasterize(pdf, 200), text: await pageText(pdf), layout: await pageText(pdf, true) };
    };
    for (const align of ['right', 'center', 'left'] as const) {
      const joined = await pageOf([paragraph(['Door 3.\nPlease ring'], { align })]);
      const apart = await pageOf([paragraph(['Door 3.'], { align }), paragraph(['Please ring'], { align })]);
      if (!joined.png || !apart.png) skip('poppler is not installed');
      expect(Buffer.from(joined.png!).equals(Buffer.from(apart.png!)), align).toBe(true);
      expect(joined.text, align).toBe(apart.text);
      expect(joined.layout, align).toBe(apart.layout);
    }
  }, 60_000);
});

describe('the space at the end of a line that a newline ends', () => {
  it('is drawn inside the marked content of its paragraph, also when the next text on the baseline is another column', async () => {
    // The side column has text level with both lines of the paragraph.
    const document = documentOf([beside({ width: 90, gap: 10, side: paragraph(['Side one\nSide two']), content: [paragraph(['Door 3.\nPlease ring'])] })]);
    const { pdf } = await render(document, { fonts });
    const { doc, root } = await readPdf(pdf);
    const [content, side] = flatten(root!).filter((node) => node.type === 'P');
    expect(content!.content).toHaveLength(1);
    const page = doc.getPages()[0]!.node;
    const streams = doc.context.lookup(page.get(PDFName.of('Contents')));
    const source = (streams instanceof PDFArray ? streams.asArray().map((ref) => doc.context.lookup(ref)) : [streams])
      .map((stream) => Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString('latin1'))
      .join('\n');
    // The text shown in each marked-content sequence: where (x, baseline) and how many glyphs.
    const shown = new Map<number, { x: number; y: number; glyphs: number }[]>();
    let current: number | undefined;
    let at = { x: 0, y: 0 };
    for (const { op, operands } of tokenize(source)) {
      if (op === 'BDC') current = Number(/\/MCID\s+(\d+)/.exec(operands[1] ?? '')?.[1] ?? Number.NaN);
      else if (op === 'EMC') current = undefined;
      else if (op === 'Tm') at = { x: Number(operands[4]), y: Number(operands[5]) };
      else if (op === 'TJ' && current !== undefined) {
        const glyphs = (operands[0]!.match(/<([0-9a-f]+)>/gi) ?? []).reduce((n, hex) => n + (hex.length - 2) / 4, 0);
        shown.set(current, [...(shown.get(current) ?? []), { ...at, glyphs }]);
      }
    }
    const lines = shown.get(content!.content[0]!.mcid)!;
    const sideShown = shown.get(side!.content[0]!.mcid)!;
    // The first line, then one glyph on its baseline to its right, before the sequence ends; then the second line.
    expect(lines).toHaveLength(3);
    expect(lines[1]!.glyphs).toBe(1);
    expect(lines[1]!.y).toBe(lines[0]!.y);
    expect(lines[1]!.x).toBeGreaterThan(lines[0]!.x);
    expect(lines[2]!.y).toBeLessThan(lines[0]!.y);
    // The side column has text on that baseline, to the right.
    expect(sideShown.some((one) => one.y === lines[0]!.y && one.x > lines[1]!.x)).toBe(true);
    // That glyph is the space the paragraph is read with.
    const tag = await tagText(pdf);
    if (tag !== null) expect(tag).toContain('Door 3. Please ring');
  });
});

type TextItem = Extract<Item, { kind: 'text' }>;
const laidOut = (document: DocumentNode): TextItem[] => {
  const valid = validateDocument(document);
  const { pages } = paginate(valid, createLayoutContext(valid, new FontBook(fonts)), { maxPages: 100 });
  return pages.flatMap((page) => page.items.filter((item): item is TextItem => item.kind === 'text'));
};

describe('a newline in a header or footer', () => {
  it('ends the line with a space, as a line broken at a space', () => {
    for (const band of ['header', 'footer'] as const) {
      const items = laidOut(documentOf([paragraph(['Body.'])], { [band]: { content: [paragraph(['Door 3.\nPlease ring'])] } }));
      const inBand = items.filter((item) => 'artifact' in item);
      expect(inBand.map((item) => [item.text, item.end]), band).toEqual([['Door 3.', 'space'], ['Please ring', undefined]]);
    }
  });
});

describe('a font without a space and a newline', () => {
  // Pinned from version 0.16.0, in which a newline added nothing to the tag text: the bytes stay those.
  const BEFORE: Record<string, string> = {
    'LF': '0e2ac4f4fc96dc5e77fc295f813f071fa82cc2fb063e83264be6830c9c518c11',
    'CRLF': '0e2ac4f4fc96dc5e77fc295f813f071fa82cc2fb063e83264be6830c9c518c11',
    'two LF': '3a36a3ed79a759dc7ec8564989a5ab270d0f29a124f20ac7436b43358d80102a',
    'LF in a table cell': 'eaa7e94e0ca7c3921e8bb46eccf9740057df0fcfc43b7c952bba9d91e1c9eb66',
    'LF, fallback': '0e2ac4f4fc96dc5e77fc295f813f071fa82cc2fb063e83264be6830c9c518c11',
    'CRLF, fallback': '0e2ac4f4fc96dc5e77fc295f813f071fa82cc2fb063e83264be6830c9c518c11',
    'two LF, fallback': '3a36a3ed79a759dc7ec8564989a5ab270d0f29a124f20ac7436b43358d80102a',
    'LF in a table cell, fallback': 'eaa7e94e0ca7c3921e8bb46eccf9740057df0fcfc43b7c952bba9d91e1c9eb66',
  };
  const CASES: [string, Block[]][] = [
    ['LF', [paragraph(['One\nTwo'])]],
    ['CRLF', [paragraph(['One\r\nTwo'])]],
    ['two LF', [paragraph(['One\n\nTwo'])]],
    ['LF in a table cell', [table({ columns: [{ fr: 1 }, { fr: 1 }], header: [[paragraph(['H1']), paragraph(['H2'])]], rows: [[paragraph(['One\nTwo']), paragraph(['X'])]] })]],
  ];
  it('renders the line without the space, with and without a fallback font that has one', async () => {
    for (const fallback of [false, true]) {
      for (const [name, content] of CASES) {
        const { pdf } = await render(documentOf(content, {}, NO_SPACE), { fonts: noSpaceFonts, ...(fallback ? { fallbackFonts: ['Inter'] } : {}) });
        const key = `${name}${fallback ? ', fallback' : ''}`;
        expect(pinnedHash(pdf), key).toBe(BEFORE[key]);
      }
    }
  });
});

describe('a document without a newline', () => {
  // Pinned from version 0.16.0, in which a newline added nothing to the tag text: the bytes stay those.
  const BEFORE: Record<string, string> = {
    'body': 'ee14fb9df2b6ed185781d73b18d21aedf096318c096ead6b4af470be5adbd076',
    'heading': 'ee2a4ff1d2071e9c9e8c276c048c34aaa1adc783af6470db2f9556d6189d4a8c',
    'table cell': '68d14a8dffa806a551c843675021d528b49c4922f1148539487a6ac78d6f32b2',
    'table header cell': '9e530693071721db4cf54e0fc6d9ea2d07e15d5aaf46860254dc90ddbb8db457',
    'beside, content': '60864088f7b7ab4536e307db18fa84f10bbce5cc27a2a18286d360c05e8cafdb',
    'beside, side': '88585888f803e839a6f761edbe9299f9d70ddeea691c51a848e0e1654765708a',
    'placed': 'b8af75b682a42b3626c480ff7cb46c3e932ef01c1211f5f920dd199daf3178a5',
    'box': 'b6aa697c12ab48b3ad29f16bc1794ce4456513b6d92a16d275d9929fa34e4e1b',
    'group': 'ee14fb9df2b6ed185781d73b18d21aedf096318c096ead6b4af470be5adbd076',
    'checkbox': '4e90183ef48b87282020190174d3d1ccb9cf479ae0749b4ef8d221f9e914f5f2',
    'choices': '4d249872ec0a0af870269639bda5bc0b8fd01a44347afb02e9b1636dd7c95ae9',
    'header and footer': 'aef3453fbfb51501283787ed39d8ab9c1bb55c01d0f66eb0ea462bed1b8b46bc',
    'soft wraps': '316c1c34b54c922cbae5f65aa081da01596e06fe8e3fa4ab3354e830f705ec4f',
  };
  it('keeps its bytes, in every block that holds text and in a header and footer', async () => {
    const documents: [string, DocumentNode][] = [
      ...Object.entries(CONTAINERS).map(([name, make]): [string, DocumentNode] => [name, documentOf(make(['Door 3. Please ring']))]),
      ['header and footer', documentOf([paragraph(['Body.'])], { header: { content: [paragraph(['Door 3. Please ring'])] }, footer: { content: [paragraph(['Page ', pageNumber()])] } })],
      ['soft wraps', documentOf([paragraph([Array.from({ length: 60 }, (_, k) => `word${k}`).join(' ')], { align: 'right' })])],
    ];
    for (const [name, document] of documents) {
      const { pdf } = await render(document, { fonts });
      expect(pinnedHash(pdf), name).toBe(BEFORE[name]);
    }
  });
});

describe('a newline followed by nothing drawn', () => {
  // Pinned from version 0.16.0: with no drawn text after the newline the line gets no space, so the bytes stay those.
  const BEFORE: Record<string, string> = {
    'two newlines': '529a0aeaf382c0f7f430c5fdd504654fa0f380ebe8c37397cf92264cfea8bfc0',
    'a newline and spaces': '529a0aeaf382c0f7f430c5fdd504654fa0f380ebe8c37397cf92264cfea8bfc0',
    'a newline and characters never drawn': '529a0aeaf382c0f7f430c5fdd504654fa0f380ebe8c37397cf92264cfea8bfc0',
    'newlines around a character never drawn': '529a0aeaf382c0f7f430c5fdd504654fa0f380ebe8c37397cf92264cfea8bfc0',
    'a run of spaces after the newline': '529a0aeaf382c0f7f430c5fdd504654fa0f380ebe8c37397cf92264cfea8bfc0',
    'a heading': '9d1dfea63d06c63a0b6794f830eaf6abe5be779f58c99df7d5467383a5a73618',
    'a table cell': '6845b12cd51b7a817fa91dd4674a754a6e4bc529bc1fa65a9ffe2c9464bd4272',
    'a table cell, spaces': '6845b12cd51b7a817fa91dd4674a754a6e4bc529bc1fa65a9ffe2c9464bd4272',
    'a header band': '295c1beebfcba092a4a28916138e0b9ebb49a7a7b89833ec766ef7e0975cc4dd',
    'a footer band': '817c074e57570e404245187304000ea16e9bc8b85d491a5d1bf539ed477233bf',
  };
  const cell = (inl: Inline[]): Block[] => [table({ columns: [{ fr: 1 }, { fr: 1 }], header: [[paragraph(['One']), paragraph(['Two'])]], rows: [[paragraph(inl), paragraph(['Cell'])]] })];
  const CASES: [string, DocumentNode][] = [
    ['two newlines', documentOf([paragraph(['Door 3.\n\n'])])],
    ['a newline and spaces', documentOf([paragraph(['Door 3.\n   '])])],
    ['a newline and characters never drawn', documentOf([paragraph(['Door 3.\n\u200b\u00ad\u2060'])])],
    ['newlines around a character never drawn', documentOf([paragraph(['Door 3.\n\u200b\n'])])],
    ['a run of spaces after the newline', documentOf([paragraph(['Door 3.\n', bold('  ')])])],
    ['a heading', documentOf([heading(1, ['Door 3.\n\n'])])],
    ['a table cell', documentOf(cell(['Door 3.\n\n']))],
    ['a table cell, spaces', documentOf(cell(['Door 3.\n   ']))],
    ['a header band', documentOf([paragraph(['Body.'])], { header: { content: [paragraph(['Door 3.\n '])] } })],
    ['a footer band', documentOf([paragraph(['Body.'])], { footer: { content: [paragraph(['Door 3.\n\u200b'])] } })],
  ];
  it('keeps its bytes, in a paragraph, a heading, a table cell and a header and footer', async () => {
    for (const [name, document] of CASES) {
      const { pdf } = await render(document, { fonts });
      expect(pinnedHash(pdf), name).toBe(BEFORE[name]);
    }
  });

  it('ends the line with a space when drawn text follows after characters that are not drawn', () => {
    const items = laidOut(documentOf([paragraph(['Door 3.\n\u200b\n  Please ring\n\n'])]));
    expect(items.map((item) => [item.text, item.end])).toEqual([['Door 3.', 'space'], ['  Please ring', undefined]]);
  });

  it('ends the line with a space when only a character that the font draws as an empty glyph follows', () => {
    // The combining grapheme joiner (U+034F) is in the font as a glyph without ink. It is none of white space,
    // the characters that are never drawn or the direction characters, so it is visible text as the docs define
    // it, and the line before it gets the space.
    const items = laidOut(documentOf([paragraph(['Door 3.\n͏'])]));
    expect(items.map((item) => [item.text, item.end])).toEqual([['Door 3.', 'space'], ['͏', undefined]]);
  });
});

describe('a newline followed only by a no-break space or a zero width no-break space', () => {
  // Both are white space for this rule, so they add no space after the newline. Pinned from version 0.16.1,
  // where a newline added nothing to the tag text: the bytes stay those.
  const BEFORE: Record<string, string> = {
    'a paragraph': '1336f18f75b0cc87142ae7c51a1ce2130dee082909a048152e7158bd6933772a',
    'a heading': '33066b7cf16bfa33db079954f274dd946382fafa7bc21cf6a8af69d653dfa2a6',
    'a table cell': 'b86f96dbfe28448dda1e027315e1e8110d3e43584fcc54a4cc2057731ebc65e7',
    'a footer band': 'ea265af7429753aa1a728c71bc79a636be184b7f3cdc40cd1b76652f48e783d6',
    'a no-break space after spaces and newlines': '6b07d03c1cf8a28ca7998f54a39bad0c768aa2d779da70baed0e629053a0135d',
    'a zero width no-break space': 'acb8c0f5093be6f8cb83554be35640d633061b9df40cac4b3121f9e01d16225d',
  };
  const cell = (inl: Inline[]): Block[] => [table({ columns: [{ fr: 1 }, { fr: 1 }], header: [[paragraph(['One']), paragraph(['Two'])]], rows: [[paragraph(inl), paragraph(['Cell'])]] })];
  const CASES: [string, DocumentNode][] = [
    ['a paragraph', documentOf([paragraph(['Door 3.\n\u00a0'])])],
    ['a heading', documentOf([heading(1, ['Door 3.\n\u00a0'])])],
    ['a table cell', documentOf(cell(['Door 3.\n\u00a0']))],
    ['a footer band', documentOf([paragraph(['Body.'])], { footer: { content: [paragraph(['Door 3.\n\u00a0'])] } })],
    ['a no-break space after spaces and newlines', documentOf([paragraph(['Door 3.\n \u00a0\n'])])],
    ['a zero width no-break space', documentOf([paragraph(['Door 3.\n\ufeff'])])],
  ];
  it('keeps its bytes, in a paragraph, a heading, a table cell and a footer', async () => {
    for (const [name, document] of CASES) {
      const { pdf } = await render(document, { fonts });
      expect(pinnedHash(pdf), name).toBe(BEFORE[name]);
    }
  });

  it.each([
    ['a no-break space', '\u00a0'],
    ['a zero width no-break space', '\ufeff'],
  ])('does not end the line with a space when only %s follows', (_name, tail) => {
    const items = laidOut(documentOf([paragraph([`Door 3.\n${tail}`])]));
    expect(items.map((item) => [item.text, item.end])).toEqual([['Door 3.', undefined], [tail, undefined]]);
  });
});

describe('a newline followed only by direction marks, spaces and newlines', () => {
  // Pinned from version 0.16.0. LRO and RLO are left out: they are refused there and here alike.
  const BEFORE: Record<string, string> = {
    'ltr, LRM': 'd98303662a6b555f40e67337cb49962850b1b8b6d08d2f9852bbe2515b3c28fc',
    'ltr, RLM and space': 'd98303662a6b555f40e67337cb49962850b1b8b6d08d2f9852bbe2515b3c28fc',
    'ltr, ALM and newline': 'd98303662a6b555f40e67337cb49962850b1b8b6d08d2f9852bbe2515b3c28fc',
    'ltr, LRI PDI': 'd98303662a6b555f40e67337cb49962850b1b8b6d08d2f9852bbe2515b3c28fc',
    'ltr, RLI FSI PDI PDI': 'd98303662a6b555f40e67337cb49962850b1b8b6d08d2f9852bbe2515b3c28fc',
    'ltr, LRE PDF': 'd98303662a6b555f40e67337cb49962850b1b8b6d08d2f9852bbe2515b3c28fc',
    'ltr, RLE PDF and newline': 'd98303662a6b555f40e67337cb49962850b1b8b6d08d2f9852bbe2515b3c28fc',
    'ltr, all marks': '65994878fd1771be6f76ece47b5cfe60743d7ea0e520d11c896e481488afc8d8',
    'rtl, LRM': 'db08546b5c3aa1ae9be29d0f957143902348879be307cf400372f64ba47efdb8',
    'rtl, RLM and space': 'db08546b5c3aa1ae9be29d0f957143902348879be307cf400372f64ba47efdb8',
    'rtl, ALM and newline': 'db08546b5c3aa1ae9be29d0f957143902348879be307cf400372f64ba47efdb8',
    'rtl, LRI PDI': 'db08546b5c3aa1ae9be29d0f957143902348879be307cf400372f64ba47efdb8',
    'rtl, RLI FSI PDI PDI': 'db08546b5c3aa1ae9be29d0f957143902348879be307cf400372f64ba47efdb8',
    'rtl, LRE PDF': 'db08546b5c3aa1ae9be29d0f957143902348879be307cf400372f64ba47efdb8',
    'rtl, RLE PDF and newline': 'db08546b5c3aa1ae9be29d0f957143902348879be307cf400372f64ba47efdb8',
    'rtl, all marks': '00c7a3f98b153f16f77e0dd9b876a9a93f55cf40b77e465783c2659756ce8eb0',
    'ltr with Hebrew, LRM': '4e845125f41f869820d9a39cf47e8e6031e930d6aa5712a3b3e20dfc7f4e2eaf',
    'ltr with Hebrew, RLM and space': '4e845125f41f869820d9a39cf47e8e6031e930d6aa5712a3b3e20dfc7f4e2eaf',
    'ltr with Hebrew, ALM and newline': '4e845125f41f869820d9a39cf47e8e6031e930d6aa5712a3b3e20dfc7f4e2eaf',
    'ltr with Hebrew, LRI PDI': '4e845125f41f869820d9a39cf47e8e6031e930d6aa5712a3b3e20dfc7f4e2eaf',
    'ltr with Hebrew, RLI FSI PDI PDI': '4e845125f41f869820d9a39cf47e8e6031e930d6aa5712a3b3e20dfc7f4e2eaf',
    'ltr with Hebrew, LRE PDF': '4e845125f41f869820d9a39cf47e8e6031e930d6aa5712a3b3e20dfc7f4e2eaf',
    'ltr with Hebrew, RLE PDF and newline': '4e845125f41f869820d9a39cf47e8e6031e930d6aa5712a3b3e20dfc7f4e2eaf',
    'ltr with Hebrew, all marks': '3ec8b8997c3d2917c4f5ff91242c05dc9e242deffd99c0e82644a599173d9668',
    'cell, ltr, all marks': 'fd573bb73ff59cd0cf57b77bc9f151cdd5626f1521271c5e1cdaf8af82ce9c29',
    'cell, rtl, all marks': '0c278b739d3aa9f91f5495f549ecb97307178a7878a4d7a0d1233f8e742d8fdc',
    'cell, rtl, RLM and space': '438ad9d0effb5c7a2416faa06a5e86a046b5e883385ac5afabaef5d6215a9b6a',
  };
  const cell = (inl: Inline[]): Block[] => [table({ columns: [{ fr: 1 }, { fr: 1 }], header: [[paragraph(['One']), paragraph(['Two'])]], rows: [[paragraph(inl), paragraph(['Cell'])]] })];
  const TAILS: [string, string][] = [
    ['LRM', '\n\u200e'], ['RLM and space', '\n\u200f '], ['ALM and newline', '\n\u061c\n'],
    ['LRI PDI', '\n\u2066\u2069'], ['RLI FSI PDI PDI', '\n\u2067\u2068\u2069\u2069 '],
    ['LRE PDF', '\n\u202a\u202c'], ['RLE PDF and newline', '\n\u202b\u202c\n'],
    ['all marks', '\n\u200e\u200f\u061c \u2066\u2067\u2068\u2069\u2069\u2069\n'],
  ];
  const LTR = 'Door 3.';
  const RTL = '\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd';
  const ALL = TAILS[7]![1];
  const CASES: [string, DocumentNode][] = [
    ...TAILS.map(([name, tail]): [string, DocumentNode] => [`ltr, ${name}`, documentOf([paragraph([LTR + tail])])]),
    ...TAILS.map(([name, tail]): [string, DocumentNode] => [`rtl, ${name}`, documentOf([paragraph([RTL + tail])])]),
    ...TAILS.map(([name, tail]): [string, DocumentNode] => [`ltr with Hebrew, ${name}`, documentOf([paragraph([`${LTR} ${RTL}${tail}`])])]),
    ['cell, ltr, all marks', documentOf(cell([LTR + ALL]))],
    ['cell, rtl, all marks', documentOf(cell([RTL + ALL]))],
    ['cell, rtl, RLM and space', documentOf(cell([RTL + TAILS[1]![1]]))],
  ];
  it('keeps its bytes, in left-to-right and right-to-left paragraphs and in a table cell', async () => {
    for (const [name, document] of CASES) {
      const { pdf } = await render(document, { fonts: withFallbacks, fallbackFonts: [HEBREW] });
      expect(pinnedHash(pdf), name).toBe(BEFORE[name]);
    }
  });
});
