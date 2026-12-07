// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The `feature` key of an SVG refusal: filters, live text and blend modes are named, so a caller can map
// these three causes without reading the reason.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import { readSvg } from '../src/svg.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const svg = (body: string): string => `<svg ${NS} viewBox="0 0 100 50">${body}</svg>`;

/** The details of the refusal of an SVG, after checking that it is ASSET_INVALID for the asset `logo`. */
const details = (body: string): Record<string, unknown> => {
  try {
    readSvg(bytes(svg(body)), 'logo');
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    expect((error as RenderError).code).toBe('ASSET_INVALID');
    return (error as RenderError).details;
  }
  throw new Error('expected the SVG to be refused');
};

const RECT = 'width="10" height="10"';

/** One declaration on a rect as an attribute, in its style attribute, and in a style sheet. */
const routes = (name: string, value: string): [string, string][] => [
  ['attribute', `<rect ${name}="${value}" ${RECT}/>`],
  ['style attribute', `<rect style="${name}: ${value}" ${RECT}/>`],
  ['style sheet', `<style>rect { ${name}: ${value} }</style><rect ${RECT}/>`],
];

describe('the feature of a refusal', () => {
  it.each(routes('filter', 'url(#f)'))('names a filter property given as %s', (_route, body) => {
    expect(details(body)).toEqual({ asset: 'logo', reason: 'filter url(#f) is not supported', feature: 'filter' });
  });

  it.each(['filter', 'feGaussianBlur', 'feColorMatrix', 'feFlood', 'feMerge', 'feMergeNode', 'feOffset', 'feTurbulence'])(
    'names the element <%s> a filter',
    (name) => {
      expect(details(`<${name}/>`)).toEqual({ asset: 'logo', reason: `element <${name}> is not supported`, feature: 'filter' });
    },
  );

  it.each(['text', 'tspan', 'textPath', 'tref'])('names the element <%s> text', (name) => {
    expect(details(`<${name}>Name</${name}>`)).toEqual({ asset: 'logo', reason: `element <${name}> is not supported`, feature: 'text' });
  });

  it.each(routes('mix-blend-mode', 'multiply'))('names a blend mode given as %s', (_route, body) => {
    expect(details(body)).toEqual({ asset: 'logo', reason: 'mix-blend-mode multiply is not supported', feature: 'blend-mode' });
  });

  it('names the feature of a filter or blend mode too long to read', () => {
    const long = `url(#${'f'.repeat(5_000)})`;
    expect(details(`<rect filter="${long}" width="1" height="1"/>`)).toEqual({ asset: 'logo', reason: 'the value of filter is longer than 4096 characters', feature: 'filter' });
    expect(details(`<rect style="mix-blend-mode: ${'x'.repeat(5_000)}" width="1" height="1"/>`)).toEqual({
      asset: 'logo',
      reason: 'the value of mix-blend-mode is longer than 4096 characters',
      feature: 'blend-mode',
    });
    expect(Object.hasOwn(details(`<rect fill="${'x'.repeat(5_000)}" width="1" height="1"/>`), 'feature')).toBe(false);
  });

  it('gives no feature to any other refusal', () => {
    for (const body of [
      '<script/>',
      '<image/>',
      '<pattern/>',
      '<fe/>',
      '<rect flood-color="red" width="1" height="1"/>',
      '<rect isolation="isolate" width="1" height="1"/>',
      '<rect paint-order="stroke" width="1" height="1"/>',
      '<rect style="mix-blend-mode: normal; filter: none; color-interpolation-filters: sRGB" width="1" height="1"/>',
      '<rect fill="hsl(0, 0%, 0%)" width="1" height="1"/>',
    ]) {
      expect(Object.hasOwn(details(body), 'feature'), body).toBe(false);
    }
  });
});
