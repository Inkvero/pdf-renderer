// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Reads the tag structure and the marked content of a written PDF with pdf-lib, for the tagging tests.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  PDFHexString,
  decodePDFRawStream,
} from 'pdf-lib';
import type { PDFObject } from 'pdf-lib';
import { withPdfFile } from './checks.ts';

const execFileAsync = promisify(execFile);

export interface StructNode {
  type: string;
  alt?: string;
  lang?: string;
  /** Marked-content ids of this element, with the page index (from 0) each lies on. */
  content: { page: number; mcid: number }[];
  children: StructNode[];
}

export interface Operator {
  op: string;
  operands: string[];
}

/** One marked-content sequence of a page: an artifact or a tagged one with its id. */
export interface Sequence {
  tag: string;
  mcid?: number;
  /** The artifact type (`Layout`, `Pagination`), when the sequence is an artifact that names one. */
  artifactType?: string;
  /** Operators between BDC and EMC, nested sequences included. */
  operators: string[];
}

export interface PdfStructure {
  doc: PDFDocument;
  root: StructNode | null;
  /** Per page: its marked-content sequences, in order. */
  sequences: Sequence[][];
  /** Per page: drawing operators that occur outside any marked-content sequence. */
  unmarked: string[][];
}

const text = (object: PDFObject | undefined): string | undefined => {
  if (object instanceof PDFName) return object.decodeText();
  if (object instanceof PDFString || object instanceof PDFHexString) return object.decodeText();
  return undefined;
};

/** The content streams of a page, inflated and joined. */
const contentOf = (doc: PDFDocument, page: PDFDict): string => {
  const contents = doc.context.lookup(page.get(PDFName.of('Contents')));
  const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
  const parts = streams.map((stream) => {
    if (stream instanceof PDFRawStream) return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    if (stream instanceof PDFStream) return Buffer.from(stream.getContents()).toString('latin1');
    throw new Error('a page has no content stream');
  });
  return parts.join('\n');
};

/** Splits a content stream into operators and their operands. */
export const tokenize = (source: string): Operator[] => {
  const out: Operator[] = [];
  let operands: string[] = [];
  const stack: string[][] = [];
  let i = 0;
  const push = (token: string): void => {
    (stack.length > 0 ? stack[stack.length - 1]! : operands).push(token);
  };
  while (i < source.length) {
    const c = source[i]!;
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === '%') {
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i += 1;
    } else if (c === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < source.length && depth > 0) {
        if (source[j] === '\\') j += 1;
        else if (source[j] === '(') depth += 1;
        else if (source[j] === ')') depth -= 1;
        j += 1;
      }
      push(source.slice(i, j));
      i = j;
    } else if (source.startsWith('<<', i)) {
      stack.push([]);
      i += 2;
    } else if (source.startsWith('>>', i)) {
      const inner = stack.pop() ?? [];
      push(`<<${inner.join(' ')}>>`);
      i += 2;
    } else if (c === '<') {
      const j = source.indexOf('>', i);
      push(source.slice(i, j + 1));
      i = j + 1;
    } else if (c === '[' || c === ']') {
      if (c === '[') stack.push([]);
      else push(`[${(stack.pop() ?? []).join(' ')}]`);
      i += 1;
    } else {
      let j = i + 1;
      while (j < source.length && !/[\s()<>[\]/%]/.test(source[j]!)) j += 1;
      const token = source.slice(i, j);
      if (c === '/' || /^[-+.\d]/.test(token)) push(token);
      else {
        out.push({ op: token, operands });
        operands = [];
      }
      i = j;
    }
  }
  return out;
};

/** Operators that put something on the page: text, painted paths, images and shadings. */
const DRAWING = new Set(['Tj', 'TJ', "'", '"', 'S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'sh', 'Do', 'BI']);

const readStructure = (doc: PDFDocument): StructNode | null => {
  const rootDict = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  if (!rootDict) return null;
  const pageIndex = new Map<PDFRef, number>();
  doc.getPages().forEach((page, index) => pageIndex.set(page.ref, index));
  const pageOf = (dict: PDFDict, inherited: number | undefined): number | undefined => {
    const ref = dict.get(PDFName.of('Pg'));
    return ref instanceof PDFRef ? pageIndex.get(ref) : inherited;
  };

  const element = (dict: PDFDict, parentPage: number | undefined): StructNode => {
    const node: StructNode = { type: text(dict.get(PDFName.of('S'))) ?? '?', content: [], children: [] };
    const alt = text(dict.get(PDFName.of('Alt')));
    const lang = text(dict.get(PDFName.of('Lang')));
    if (alt !== undefined) node.alt = alt;
    if (lang !== undefined) node.lang = lang;
    const page = pageOf(dict, parentPage);
    const kids = doc.context.lookup(dict.get(PDFName.of('K')));
    const list = kids instanceof PDFArray ? kids.asArray() : kids === undefined ? [] : [kids];
    for (const kid of list) {
      const value = doc.context.lookup(kid);
      if (value instanceof PDFNumber) {
        node.content.push({ page: page ?? -1, mcid: value.asNumber() });
      } else if (value instanceof PDFDict) {
        if (text(value.get(PDFName.of('Type'))) === 'MCR') {
          const mcid = value.get(PDFName.of('MCID'));
          node.content.push({ page: pageOf(value, page) ?? -1, mcid: (mcid as PDFNumber).asNumber() });
        } else {
          node.children.push(element(value, page));
        }
      }
    }
    return node;
  };

  const top = doc.context.lookup(rootDict.get(PDFName.of('K')));
  const list = top instanceof PDFArray ? top.asArray().map((k) => doc.context.lookup(k)) : [top];
  const roots = list.filter((d): d is PDFDict => d instanceof PDFDict);
  if (roots.length !== 1) throw new Error(`the structure tree has ${roots.length} top-level elements`);
  return element(roots[0]!, undefined);
};

/** Reads the structure tree and the marked-content sequences of every page. */
export const readPdf = async (pdf: Uint8Array): Promise<PdfStructure> => {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const sequences: Sequence[][] = [];
  const unmarked: string[][] = [];
  for (const page of doc.getPages()) {
    const pageSequences: Sequence[] = [];
    const loose: string[] = [];
    const open: Sequence[] = [];
    for (const { op, operands } of tokenize(contentOf(doc, page.node))) {
      if (op === 'BMC' || op === 'BDC') {
        const properties = operands[1] ?? '';
        const artifactType = /\/Type\s*\/(\w+)/.exec(properties);
        const mcid = /\/MCID\s+(\d+)/.exec(properties);
        const sequence: Sequence = { tag: operands[0]!.slice(1), operators: [], ...(mcid ? { mcid: Number(mcid[1]) } : {}), ...(artifactType ? { artifactType: artifactType[1]! } : {}) };
        open.push(sequence);
        pageSequences.push(sequence);
      } else if (op === 'EMC') {
        open.pop();
      } else {
        for (const sequence of open) sequence.operators.push(op);
        if (DRAWING.has(op) && open.length === 0) loose.push(op);
      }
    }
    if (open.length > 0) throw new Error('a marked-content sequence is not closed');
    sequences.push(pageSequences);
    unmarked.push(loose);
  }
  return { doc, root: readStructure(doc), sequences, unmarked };
};

/** Every node of the tree, parents before children. */
export const flatten = (node: StructNode): StructNode[] => [node, ...node.children.flatMap(flatten)];

/**
 * The structure types `pdfinfo -struct` prints, in document order, or `null` when poppler is missing
 * locally (a failure in CI, like the other tool-based checks).
 */
export const pdfinfoStructTypes = (pdf: Uint8Array): Promise<string[] | null> =>
  withPdfFile(pdf, async (_dir, file) => {
    try {
      const { stdout } = await execFileAsync('pdfinfo', ['-struct', file], { maxBuffer: 64 * 1024 * 1024 });
      return stdout
        .split('\n')
        .map((line) => /^\s*([A-Za-z0-9]+)(?: .*)?$/.exec(line)?.[1])
        .filter((type): type is string => type !== undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (process.env.CI) throw new Error('pdfinfo is required in CI: pdfinfo is not available');
      console.warn('struct: skipping the pdfinfo -struct check (pdfinfo is not available)');
      return null;
    }
  });

/** One element as `pdfinfo -struct-text` prints it: its type and, in order, its text pieces and children. */
interface PopplerNode {
  type: string;
  parts: (string | PopplerNode)[];
}

/**
 * The text of every paragraph and heading as a reader of the tag tree gets it, in document order, or `null`
 * when poppler is missing locally. The text of each marked-content sequence comes from
 * `pdfinfo -struct-text`; poppler prints the glyphs of a `Span` element and not its `/ActualText`, so each
 * `Span` is replaced by the `/ActualText` that pdf-lib reads from the same element. `spans` lists every
 * `Span` with both texts.
 */
export const structureText = async (
  pdf: Uint8Array,
): Promise<{ blocks: { type: string; text: string }[]; spans: { glyphs: string; actual: string }[] } | null> => {
  const stdout = await withPdfFile(pdf, async (_dir, file) => {
    try {
      return (await execFileAsync('pdfinfo', ['-struct-text', file], { maxBuffer: 256 * 1024 * 1024 })).stdout;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (process.env.CI) throw new Error('pdfinfo is required in CI: pdfinfo is not available');
      console.warn('struct: skipping the pdfinfo -struct-text check (pdfinfo is not available)');
      return null;
    }
  });
  if (stdout === null) return null;

  // The printed tree: two spaces per level; a text piece is a quoted line and may hold line breaks.
  const top: PopplerNode = { type: '', parts: [] };
  const stack: { indent: number; node: PopplerNode }[] = [{ indent: -1, node: top }];
  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i]!;
    if (line.trim() === '') continue;
    const indent = /^ */.exec(line)![0].length;
    const body = line.slice(indent);
    while (stack[stack.length - 1]!.indent >= indent) stack.pop();
    const parent = stack[stack.length - 1]!.node;
    if (body.startsWith('"')) {
      while (!(line.endsWith('"') && line.length > indent + 1) && i + 1 < lines.length) {
        i += 1;
        line += `\n${lines[i]!}`;
      }
      parent.parts.push(line.slice(indent + 1, -1));
    } else {
      const node: PopplerNode = { type: /^[A-Za-z0-9]+/.exec(body)?.[0] ?? '?', parts: [] };
      parent.parts.push(node);
      stack.push({ indent, node });
    }
  }

  // The /ActualText of every Span, in the same order (parents before children) as poppler prints them.
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const actuals: string[] = [];
  const collect = (dict: PDFDict): void => {
    if (text(dict.get(PDFName.of('S'))) === 'Span') {
      const actual = text(dict.get(PDFName.of('ActualText')));
      if (actual === undefined) throw new Error('a Span element has no /ActualText');
      actuals.push(actual);
    }
    const kids = doc.context.lookup(dict.get(PDFName.of('K')));
    for (const kid of kids instanceof PDFArray ? kids.asArray() : kids === undefined ? [] : [kids]) {
      const value = doc.context.lookup(kid);
      if (value instanceof PDFDict && text(value.get(PDFName.of('Type'))) !== 'MCR') collect(value);
    }
  };
  const rootDict = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  if (rootDict) collect(rootDict);

  const blocks: { type: string; text: string }[] = [];
  const spans: { glyphs: string; actual: string }[] = [];
  let next = 0;
  const glyphsOf = (node: PopplerNode): string => node.parts.map((part) => (typeof part === 'string' ? part : glyphsOf(part))).join('');
  const textOf = (node: PopplerNode): string =>
    node.parts
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part.type !== 'Span') return textOf(part);
        const actual = actuals[next];
        if (actual === undefined) throw new Error('poppler prints more Span elements than the file has');
        next += 1;
        spans.push({ glyphs: glyphsOf(part), actual });
        return actual;
      })
      .join('');
  const walk = (node: PopplerNode): void => {
    if (/^(P|H[1-6])$/.test(node.type)) {
      blocks.push({ type: node.type, text: textOf(node) });
      return;
    }
    for (const part of node.parts) if (typeof part !== 'string') walk(part);
  };
  walk(top);
  if (next !== actuals.length) throw new Error(`the file has ${actuals.length} Span elements, poppler printed ${next}`);
  return { blocks, spans };
};
