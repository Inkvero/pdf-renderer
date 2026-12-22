// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as entry from '../src/index.ts';
import type { DocumentNode } from '../src/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Every name the public entry exports, values and types, as the published declaration file has it. */
const PUBLIC = [
  'A4', 'AutoShrink', 'Band', 'Block', 'CharacterRefusal', 'Column', 'DocumentNode', 'FontInput', 'Inline', 'Inset', 'Limits', 'PageSetup', 'ParagraphStyle', 'RefusedFeature', 'RenderError',
  'RenderErrorCode', 'RenderOptions', 'RenderResult', 'Size', 'TableRules', 'TextChecker', 'TextStyle', 'beside', 'box', 'checkAsset', 'checkbox', 'choices', 'clearMemory', 'createTextChecker', 'fontLookups', 'grid', 'group', 'heading', 'image',
  'line', 'mm', 'pageBreak', 'pageCount', 'pageNumber', 'paragraph', 'placed', 'qr', 'render', 'section', 'spacer', 'table', 'text',
  'validateDocument', 'version',
];

/**
 * The exported names of a bundled declaration file. Every statement that starts with `export` must have one
 * of the forms below, so a new form fails the test instead of slipping past it.
 */
function exportedNames(dts: string): string[] {
  const names: string[] = [];
  for (const statement of dts.split(/\n(?=export\b)/).filter((s) => s.startsWith('export'))) {
    const declared = /^export declare (?:const|function|class) (\w+)/.exec(statement);
    const typed = /^export (?:interface|type) (\w+)\b(?! *\{)/.exec(statement);
    const list = /^export (?:type )?\{([^}]*)\};?/.exec(statement);
    if (declared) names.push(declared[1]!);
    else if (typed) names.push(typed[1]!);
    else if (list) names.push(...list[1]!.split(',').map((part) => part.trim().split(/\s+as\s+/).pop()!).filter(Boolean));
    else throw new Error(`an export of an unknown form: ${statement.split('\n')[0]}`);
  }
  return names;
}

describe('the public entry', () => {
  let dir: string;
  let dts: string;

  beforeAll(async () => {
    // A build of its own into a temporary directory, so the test does not depend on `dist`.
    dir = await mkdtemp(join(tmpdir(), 'inkvero-exports-'));
    await new Promise<void>((resolve, reject) => {
      execFile(join(root, 'node_modules/.bin/tsdown'), ['--out-dir', dir, '--log-level', 'error'], { cwd: root }, (error, _stdout, stderr) =>
        error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(),
      );
    });
    dts = await readFile(join(dir, 'index.d.mts'), 'utf8');
  }, 60_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('exports exactly these values at run time', () => {
    expect(Object.keys(entry).sort()).toEqual(PUBLIC.filter((name) => name in entry).sort());
    expect(Object.keys(entry)).toHaveLength(29);
  });

  it('declares exactly these names, values and types, in the published declarations', () => {
    expect(exportedNames(dts).sort()).toEqual([...PUBLIC].sort());
  });

  it('publishes the nine limits, maxItems among them', () => {
    const limits = /interface Limits \{([\s\S]*?)\n\}/.exec(dts)?.[1] ?? '';
    const fields = [...limits.matchAll(/^ {2}(\w+): number;$/gm)].map((m) => m[1]);
    expect(fields).toEqual([
      'maxPages', 'maxInputBytes', 'maxGradientStops', 'maxGradients', 'maxImagePixels', 'maxDocumentImagePixels', 'maxPathSegments',
      'maxShapedCharacters', 'maxItems',
    ]);
  });

  it('publishes eight error codes, INTERNAL among them', () => {
    expect(dts).toContain(
      'type RenderErrorCode = "DOCUMENT_INVALID" | "MISSING_GLYPH" | "ASSET_INVALID" | "LIMIT_EXCEEDED" | "TIMEOUT" | "ABORTED" | "LAYOUT_IMPOSSIBLE" | "INTERNAL";',
    );
  });

  it('publishes render taking a DocumentNode', () => {
    expect(dts).toContain('declare function render(document: DocumentNode, options: RenderOptions): Promise<RenderResult>;');
  });

  it('publishes checkAsset with its options and result', () => {
    expect(dts).toContain(
      "declare function checkAsset(data: Uint8Array, options?: {\n  maxImagePixels?: number;\n  timeoutMs?: number;\n  signal?: AbortSignal;\n}): Promise<{\n  kind: \"png\" | \"svg\";\n  width: number;\n  height: number;\n}>;",
    );
  });

  it('publishes the feature of a refusal on the details of RenderError', () => {
    expect(dts).toContain('type RefusedFeature = "filter" | "text" | "blend-mode";');
    expect(dts).toContain('readonly details: Record<string, unknown> & {\n    feature?: RefusedFeature;\n  };');
  });

  it('publishes the reasons a character is refused by rule', () => {
    expect(dts).toContain('type CharacterRefusal = "private use" | "direction override" | "presentation form" | "script not accepted" | "not in Unicode 13" | "joining not supported";');
  });

  it('publishes clearMemory with its one option, and the options that allow each memory', () => {
    expect(dts).toContain('declare function clearMemory(options?: {\n  fonts?: boolean;\n}): void;');
    const options = /interface RenderOptions \{([\s\S]*?)\n\}/.exec(dts)?.[1] ?? '';
    const fields = [...options.matchAll(/^ {2}(\w+)\??: /gm)].map((m) => m[1]);
    expect(fields).toEqual(['fonts', 'fallbackFonts', 'assets', 'signal', 'timeoutMs', 'limits', 'rememberFonts', 'rememberText', 'rememberPictures', 'maxImageResolution']);
    expect(dts).toContain(
      'declare function createTextChecker(options: Omit<RenderOptions, "assets" | "rememberText" | "rememberPictures" | "maxImageResolution">): Promise<TextChecker>;',
    );
  });

  it('publishes fontLookups with its answer', () => {
    expect(dts).toContain('declare function fontLookups(): {\n  fast: boolean;\n  reason?: "version" | "shape";\n};');
  });

  it('publishes validateDocument with one argument', () => {
    expect(dts).toContain('export declare function validateDocument(input: unknown): DocumentNode;');
  });

  it('types a document style with a font as required, and a text run without a line height', () => {
    const meta = { title: 't', author: 'a', lang: 'en', creationDate: '2026-12-01' };
    const page = { ...entry.A4, margins: { top: 10, right: 10, bottom: 10, left: 10 } };
    // @ts-expect-error a document needs a style
    const noStyle: DocumentNode = { meta, page, content: [] };
    // @ts-expect-error the style needs a font
    const noFont: DocumentNode = { meta, page, style: { size: 10 }, content: [] };
    // @ts-expect-error a text run has no line height
    const run = entry.text('x', { lineHeight: 12 });
    // @ts-expect-error validateDocument takes the document only
    const checked = () => entry.validateDocument(noStyle, { checkpoint: () => {} });
    const parsed: unknown = JSON.parse('{}');
    // @ts-expect-error render takes a DocumentNode: parsed JSON goes through validateDocument first
    const unchecked = () => entry.render(parsed, { fonts: [] });
    const checkedFirst = () => entry.render(entry.validateDocument(parsed), { fonts: [] });
    expect([noStyle, noFont, run, checked, unchecked, checkedFirst]).toHaveLength(6);
  });
});
