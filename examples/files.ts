// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Reading files is the application's part: the renderer takes fonts and pictures as bytes and never opens a
// file itself. These helpers load what the examples use.

import { readFileSync } from 'node:fs';
import type { DocumentNode, FontInput, RenderOptions } from '@inkvero/pdf-renderer';

/** A document and the pictures it names, ready for `render(document, { fonts, assets })`. */
export interface Example {
  document: DocumentNode;
  assets: NonNullable<RenderOptions['assets']>;
}

const read = (path: string): Uint8Array => new Uint8Array(readFileSync(new URL(path, import.meta.url)));

/**
 * The fonts of the examples: the static faces of Inter and DejaVu Sans Mono, taken from the test fonts of
 * this repository. The renderer bundles no fonts; an application ships its own.
 */
export function loadFonts(): FontInput[] {
  return [
    { family: 'Inter', weight: 400, style: 'normal', data: read('../test/fonts/Inter-Regular.ttf') },
    { family: 'Inter', weight: 400, style: 'italic', data: read('../test/fonts/Inter-Italic.ttf') },
    { family: 'Inter', weight: 600, style: 'normal', data: read('../test/fonts/Inter-SemiBold.ttf') },
    { family: 'Inter', weight: 700, style: 'normal', data: read('../test/fonts/Inter-Bold.ttf') },
    { family: 'DejaVu Sans Mono', weight: 400, style: 'normal', data: read('../test/fonts/DejaVuSansMono.ttf') },
  ];
}

/** A file from `examples/assets`. */
export const readAsset = (file: string): Uint8Array => read(`./assets/${file}`);

/**
 * An amount in cents written the Austrian way, `1.234,56`. Written out by hand rather than with
 * `Intl.NumberFormat`: the locale data differs between Node versions, and the bytes of the PDF must not.
 */
export function euros(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${whole},${String(abs % 100).padStart(2, '0')}`;
}
