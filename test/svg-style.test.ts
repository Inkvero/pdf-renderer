// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The SVG reader's property table, style sheets, `use` and `symbol`, and transparency.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import type { GroupShape, PathShape, Shape } from '../src/layout/items.ts';
import { readSvg } from '../src/svg.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const XLINK = 'xmlns:xlink="http://www.w3.org/1999/xlink"';
/** An SVG document with a 100 by 50 view box around `body`. */
const svg = (body: string): string => `<svg ${NS} ${XLINK} viewBox="0 0 100 50">${body}</svg>`;
const shapes = (body: string): Shape[] => readSvg(bytes(svg(body)), 'logo').items;
const paths = (body: string): PathShape[] => {
  const items = shapes(body);
  for (const item of items) expect(item.kind).toBe('path');
  return items as PathShape[];
};
const one = (body: string): PathShape => {
  const items = paths(body);
  expect(items).toHaveLength(1);
  return items[0]!;
};

/** The reason an SVG is refused, after checking that it is ASSET_INVALID for the asset `logo`. */
const refusal = (body: string, whole = false): string => {
  try {
    readSvg(bytes(whole ? body : svg(body)), 'logo');
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const e = error as RenderError;
    expect(e.code).toBe('ASSET_INVALID');
    return e.details.reason as string;
  }
  throw new Error('expected the SVG to be refused');
};

const RECT = 'width="10" height="10"';

/** One property declared on a rect as an attribute, in its style attribute, and in a style sheet. */
const routes = (name: string, value: string): [string, string][] => {
  const all: [string, string][] = [
    ['attribute', `<rect ${name}="${value}" ${RECT}/>`],
    ['style attribute', `<rect style="${name}: ${value}" ${RECT}/>`],
    ['style sheet', `<style>rect { ${name}: ${value} }</style><rect ${RECT}/>`],
  ];
  // A name that starts with a hyphen cannot be an XML attribute name.
  return name.startsWith('-') ? all.slice(1) : all;
};

describe('the property table, the same for attributes, style attributes and style sheets', () => {
  // Every applied property with a value; the drawing must be the same whichever way it is declared.
  const applied: [string, string][] = [
    ['fill', '#ff0000'],
    ['fill-opacity', '0.5'],
    ['fill-rule', 'evenodd'],
    ['stroke', 'blue'],
    ['stroke-width', '2'],
    ['stroke-opacity', '50%'],
    ['stroke-linecap', 'round'],
    ['stroke-linejoin', 'bevel'],
    ['stroke-miterlimit', '8'],
    ['clip-path', 'none'],
    ['clip-rule', 'evenodd'],
    ['display', 'inline'],
    ['visibility', 'visible'],
    ['opacity', '0.5'],
    ['stop-color', 'red'],
    ['stop-opacity', '0.5'],
    ['color', 'red'],
    ['overflow', 'visible'],
    ['mask', 'none'],
    ['mask-type', 'alpha'],
  ];
  it.each(applied)('applies %s the same way through every route', (name, value) => {
    // A stroke, so that the stroke properties show; in the stroke's own case, its value.
    const drawn = routes(name, value).map(([, body]) => shapes(name === 'stroke' ? body : body.replace('<rect ', '<rect stroke="black" ')));
    for (const result of drawn) expect(result).toEqual(drawn[0]);
  });

  it.each([
    ['fill', 'hsl(0, 0%, 0%)', 'colour "hsl(0, 0%, 0%)" is not supported'],
    ['opacity', 'half', 'invalid number "half"'],
    ['fill-rule', 'winding', 'fill-rule winding is not supported'],
    ['overflow', 'clip', 'overflow clip is not supported'],
  ])('refuses %s %s through every route', (name, value, reason) => {
    for (const [, body] of routes(name, value)) expect(refusal(body)).toBe(reason);
  });

  const ignored: [string, string][] = [
    ['enable-background', 'new'],
    ['shape-rendering', 'crispEdges'],
    ['text-rendering', 'geometricPrecision'],
    ['image-rendering', 'pixelated'],
    ['color-rendering', 'auto'],
    ['color-interpolation', 'sRGB'],
    ['font', '12px serif'],
    ['font-family', 'Arial'],
    ['font-size', '12px'],
    ['text-anchor', 'middle'],
    ['letter-spacing', '1'],
    ['word-spacing', '1'],
    ['line-height', '1.2'],
    ['inline-size', '10'],
    ['white-space', 'pre'],
    ['writing-mode', 'tb'],
    ['direction', 'rtl'],
    ['dominant-baseline', 'middle'],
    ['alignment-baseline', 'middle'],
    ['baseline-shift', 'super'],
    ['kerning', 'auto'],
    ['unicode-bidi', 'embed'],
    ['glyph-orientation-vertical', 'auto'],
    ['glyph-orientation-horizontal', '0'],
    ['pointer-events', 'none'],
    ['cursor', 'pointer'],
    ['--brand', 'red'],
    ['-inkscape-font-specification', 'Sans'],
    ['-webkit-tap-highlight-color', 'red'],
    ['-moz-user-select', 'none'],
    ['-ms-filter', 'x'],
  ];
  it.each(ignored)('ignores %s through every route', (name, value) => {
    for (const [, body] of routes(name, value)) expect(paths(body)).toEqual(paths(`<rect ${RECT}/>`));
  });

  it('ignores xml:space as an attribute', () => {
    expect(paths(`<rect xml:space="preserve" ${RECT}/>`)).toHaveLength(1);
  });

  const defaults: [string, string, string][] = [
    ['stroke-dasharray', 'none', '4 2'],
    ['stroke-dashoffset', '0', '3'],
    ['marker', 'none', 'url(#m)'],
    ['marker-start', 'none', 'url(#m)'],
    ['marker-mid', 'none', 'url(#m)'],
    ['marker-end', 'none', 'url(#m)'],
    ['paint-order', 'normal', 'stroke'],
    ['mix-blend-mode', 'normal', 'multiply'],
    ['isolation', 'auto', 'isolate'],
    ['filter', 'none', 'url(#f)'],
    ['vector-effect', 'none', 'non-scaling-stroke'],
  ];
  it.each(defaults)('accepts %s only at %s, through every route', (name, initial, other) => {
    for (const [, body] of routes(name, initial)) expect(paths(body)).toHaveLength(1);
    for (const [, body] of routes(name, other)) expect(refusal(`<g id="m"/><g id="f"/>${body}`)).toBe(`${name} ${other} is not supported`);
  });

  it.each([
    ['transform', 'scale(2)'],
    ['x', '5'],
    ['fill-color', 'red'],
    ['flood-color', 'red'],
  ])('refuses the property %s in a style attribute and a style sheet', (name, value) => {
    for (const [route, body] of routes(name, value)) {
      if (route !== 'attribute') expect(refusal(body)).toBe(`property ${name} is not supported`);
    }
  });

  it('refuses a presentation attribute outside the table, and ignores other attributes as before', () => {
    expect(refusal(`<rect flood-color="red" ${RECT}/>`)).toBe('property flood-color is not supported');
    expect(refusal(`<rect transform-origin="center" ${RECT}/>`)).toBe('property transform-origin is not supported');
    expect(paths(`<rect data-name="x" inkscape:label="y" fill-color="z" ${RECT}/>`)).toHaveLength(1);
  });

  it('checks a declaration even where another one wins', () => {
    expect(refusal(`<rect fill="chartreuse" style="fill: red" ${RECT}/>`)).toBe('colour "chartreuse" is not supported');
    expect(refusal(`<style>.unused { fill: chartreuse }</style><rect ${RECT}/>`)).toBe('colour "chartreuse" is not supported');
  });

  it('accepts overflow keywords on the root, use and symbol', () => {
    const root = `<svg ${NS} viewBox="0 0 10 10" overflow="hidden"><rect ${RECT}/></svg>`;
    expect(readSvg(bytes(root), 'logo').items).toHaveLength(1);
    expect(paths(`<symbol id="s" overflow="scroll"><rect ${RECT}/></symbol><use href="#s" overflow="hidden"/>`)).toHaveLength(1);
    expect(refusal(`<g overflow="hidden"><rect ${RECT}/></g>`)).toBe('overflow hidden is not supported');
  });

  it('draws currentColor in the colour property, inherited, also in gradient stops', () => {
    const [a, b, c] = paths(`
      <g color="red"><rect fill="currentColor" ${RECT}/><rect style="color: blue" fill="currentColor" stroke="currentColor" ${RECT}/></g>
      <linearGradient id="g" color="#00ff00"><stop stop-color="currentColor"/></linearGradient><rect fill="url(#g)" ${RECT}/>
    `);
    expect(a!.fill).toBe('#ff0000');
    expect(b!.fill).toBe('#0000ff');
    expect(b!.stroke!.color).toBe('#0000ff');
    expect(c!.fill).toBe('#00ff00');
    expect(one(`<rect fill="currentColor" ${RECT}/>`).fill).toBe('#000000');
  });
});

describe('style sheets', () => {
  it('applies attributes, then rules by specificity and order, then the style attribute', () => {
    const fills = paths(`
      <style>
        /* a comment */ * { fill: #000001 } rect { fill: #000002 } .a { fill: #000003 } .b { fill: #000004 } #x { fill: #000005 }
      </style>
      <style type="text/css" media="all">.late { fill: #000006 }</style>
      <circle fill="red" r="1"/>
      <rect fill="red" ${RECT}/>
      <rect class="a" ${RECT}/>
      <rect class="b a" ${RECT}/>
      <rect class="a" id="x" ${RECT}/>
      <rect class="a" id="x" style="fill: #000007" ${RECT}/>
      <rect class="a late" ${RECT}/>
    `).map((p) => p.fill);
    expect(fills).toEqual(['#000001', '#000002', '#000003', '#000004', '#000005', '#000007', '#000006']);
  });

  it('reads comma lists, several declarations and inherited values', () => {
    const [a, b] = paths(`<style>.s, #t { stroke: red; stroke-width: 3 } g { fill: blue }</style>
      <g><rect class="s" ${RECT}/><rect id="t" ${RECT}/></g>`);
    expect(a).toMatchObject({ fill: '#0000ff', stroke: { width: 3, color: '#ff0000' } });
    expect(b).toMatchObject({ fill: '#0000ff', stroke: { width: 3, color: '#ff0000' } });
  });

  it.each([
    ['@media print { rect { fill: red } }', '@-rule @media is not supported'],
    ['@import "x.css";', '@-rule @import is not supported'],
    ['g rect { fill: red }', 'selector combinators are not supported'],
    ['g > rect { fill: red }', 'selector combinators are not supported'],
    ['g+rect { fill: red }', 'selector combinators are not supported'],
    ['g.a { fill: red }', 'compound selectors are not supported'],
    ['.a.b { fill: red }', 'compound selectors are not supported'],
    ['rect#x { fill: red }', 'compound selectors are not supported'],
    ['rect:hover { fill: red }', 'pseudo-classes and pseudo-elements are not supported'],
    ['rect::before { fill: red }', 'pseudo-classes and pseudo-elements are not supported'],
    ['[fill] { fill: red }', 'attribute selectors are not supported'],
    ['rect { fill: red !important }', '!important is not supported'],
    ['rect { fill: red', 'invalid style sheet'],
    ['rect { fill red }', 'invalid style sheet'],
    ['rect { a { fill: red } }', 'invalid style sheet'],
    ['/* open', 'invalid style sheet'],
    ['.1a { fill: red }', 'invalid style sheet'],
    ['rect { fill: url(https://example.org/x.svg#a) }', 'only same-document references url(#id) are supported'],
    ['rect { fill: red } x { y: javascript:alert(1) }', 'javascript: is not supported'],
  ])('refuses the sheet %s', (sheet, reason) => {
    expect(refusal(`<style>${sheet}</style><rect ${RECT}/>`)).toBe(reason);
  });

  it('refuses !important in a style attribute, and a style element of another type or medium', () => {
    expect(refusal(`<rect style="fill: red ! important" ${RECT}/>`)).toBe('!important is not supported');
    expect(refusal('<style type="text/less"/>')).toBe('style type text/less is not supported');
    expect(refusal('<style media="print"/>')).toBe('style media print is not supported');
    expect(refusal('<style><g/></style>')).toBe('elements inside <style> are not supported');
  });

  it('takes 8 style elements, not 9', () => {
    expect(paths(`${'<style>rect { fill: red }</style>'.repeat(8)}<rect ${RECT}/>`)).toHaveLength(1);
    expect(refusal(`${'<style/>'.repeat(9)}<rect ${RECT}/>`)).toBe('more than 8 style elements');
  });

  it('takes 64 KB of style text, not more', () => {
    const comment = (n: number): string => `/*${'x'.repeat(n - 4)}*/`;
    expect(paths(`<style>${comment(32 * 1024)}</style><style>${comment(32 * 1024)}</style><rect ${RECT}/>`)).toHaveLength(1);
    expect(refusal(`<style>${comment(32 * 1024)}</style><style>${comment(32 * 1024 + 1)}</style>`)).toBe('style sheets larger than 64 KB');
  });

  it('takes 2,000 rules, not more', () => {
    const rules = (n: number): string => Array.from({ length: n }, (_, k) => `.c${k}{fill:red}`).join('');
    expect(paths(`<style>${rules(1_000)}</style><style>${rules(1_000)}</style><rect class="c5" ${RECT}/>`)[0]!.fill).toBe('#ff0000');
    expect(refusal(`<style>${rules(1_000)}</style><style>${rules(1_001)}</style>`)).toBe('more than 2000 style rules');
  });

  it('takes 64 selectors and 64 declarations in a rule, not more', () => {
    const selectors = (n: number): string => Array.from({ length: n }, (_, k) => `.c${k}`).join(',');
    const declarations = (n: number): string => Array.from({ length: n }, () => 'fill:red').join(';');
    expect(paths(`<style>${selectors(64)}{${declarations(64)}}</style><rect class="c63" ${RECT}/>`)[0]!.fill).toBe('#ff0000');
    expect(refusal(`<style>${selectors(65)}{fill:red}</style>`)).toBe('a style rule has more than 64 selectors');
    expect(refusal(`<style>rect{${declarations(65)}}</style>`)).toBe('a style rule has more than 64 declarations');
  });

  it('takes 16 classes on an element, not more', () => {
    const classes = (n: number): string => Array.from({ length: n }, (_, k) => `c${k}`).join(' ');
    expect(paths(`<style>.c15{fill:red}</style><rect class="${classes(16)}" ${RECT}/>`)[0]!.fill).toBe('#ff0000');
    expect(refusal(`<rect class="${classes(17)}" ${RECT}/>`)).toBe('an element has more than 16 classes');
  });

  it('reads quoted values with semicolons and comments in a style attribute', () => {
    expect(one(`<rect style="font-family: 'a;b'; /* c; */ fill: red" ${RECT}/>`).fill).toBe('#ff0000');
  });
});

describe('use and symbol', () => {
  it('draws the referenced content moved by x and y after the use transform, inheriting from the use', () => {
    const [item] = paths(`<defs><rect id="r" ${RECT}/></defs><use href="#r" x="5" y="6" transform="scale(2)" fill="red"/>`);
    expect(item!.transform).toEqual([2, 0, 0, 2, 10, 12]);
    expect(item!.fill).toBe('#ff0000');
    const [linked] = paths(`<defs><g id="g"><rect ${RECT}/></g></defs><use xlink:href="#g" x="1"/>`);
    expect(linked!.transform).toEqual([1, 0, 0, 1, 1, 0]);
  });

  it('draws a symbol only through use, clipped to the drawing size unless its overflow is visible', () => {
    expect(paths(`<symbol id="s"><rect ${RECT}/></symbol>`)).toEqual([]);
    const [clipped] = paths(`<symbol id="s"><rect ${RECT}/></symbol><use href="#s" x="3"/>`);
    expect(clipped!.clip).toHaveLength(2);
    expect(clipped!.clip![1]!.d).toBe('M 0 0 L 100 0 L 100 50 L 0 50 Z');
    const [open] = paths(`<symbol id="s" overflow="visible"><rect ${RECT}/></symbol><use href="#s"/>`);
    expect(open!.clip).toHaveLength(1);
    // A symbol's display does not stop a use from drawing it; a shape's does.
    expect(paths(`<symbol id="s" display="none"><rect ${RECT}/></symbol><use href="#s"/>`)).toHaveLength(1);
    expect(paths(`<rect id="r" display="none" ${RECT}/><use href="#r"/>`)).toEqual([]);
  });

  it('draws a shape through a use inside a clip path', () => {
    const [item] = paths(`<defs><rect id="r" x="1" ${RECT}/></defs><clipPath id="c"><use href="#r" x="2"/></clipPath><rect clip-path="url(#c)" ${RECT}/>`);
    expect(item!.clip![1]!.d).toBe('M 3 0 L 13 0 L 13 10 L 3 10 Z');
    expect(refusal(`<g id="g"/><clipPath id="c"><use href="#g"/></clipPath><rect clip-path="url(#c)" ${RECT}/>`)).toBe(
      'use of <g> inside a clipPath is not supported',
    );
  });

  it.each([
    ['an external reference', '<use href="other.svg#a"/>', 'only same-document references #id are supported'],
    ['a reference with a URL', '<use xlink:href="http://example.org/#a"/>', 'only same-document references #id are supported'],
    ['href on another element', `<rect href="#h" ${RECT}/>`, 'attribute href is not supported'],
    ['xlink:href on another element', '<g xlink:href="#h"/>', 'attribute xlink:href is not supported'],
    ['a gradient reference to another file', '<linearGradient id="g" href="other.svg#h"/>', 'only same-document references #id are supported'],
    ['another xlink attribute on use', `<rect id="r" ${RECT}/><use href="#r" xlink:title="x"/>`, 'attribute xlink:title is not supported'],
    ['a missing target', '<use href="#nowhere"/>', 'reference #nowhere not found'],
    ['no reference', '<use x="1"/>', 'use without a reference is not supported'],
    ['width on a use of a symbol', `<symbol id="s"><rect ${RECT}/></symbol><use href="#s" width="10"/>`, 'width and height on a use of a symbol are not supported'],
    ['height on a use of a symbol', `<symbol id="s"/><use href="#s" height="100%"/>`, 'width and height on a use of a symbol are not supported'],
    ['a gradient', '<linearGradient id="g"/><use href="#g"/>', 'use of <linearGradient> is not supported'],
    ['a clip path', '<clipPath id="c"/><use href="#c"/>', 'use of <clipPath> is not supported'],
    ['the root', '<use href="#root"/>', 'use of the root element is not supported'],
    ['another use', `<rect id="r" ${RECT}/><use id="u" href="#r"/><use href="#u"/>`, 'use of <use> is not supported'],
    ['an ancestor', '<g id="g"><use href="#g"/></g>', 'use elements form a cycle'],
    ['a cycle', '<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>', 'use elements form a cycle'],
    ['a symbol with a viewBox', '<symbol id="s" viewBox="0 0 1 1"/><use href="#s"/>', 'symbol with a viewBox is not supported'],
    ['a symbol with preserveAspectRatio', '<symbol id="s" preserveAspectRatio="none"/>', 'symbol with preserveAspectRatio is not supported'],
    ['a symbol with a width', '<symbol id="s" width="5"/>', 'width on symbol is not supported'],
    ['a symbol with a transform', '<symbol id="s" transform="scale(2)"/>', 'transform on symbol is not supported'],
  ])('refuses %s', (_name, body, reason) => {
    const text = `<svg ${NS} ${XLINK} id="root" viewBox="0 0 100 50">${body}</svg>`;
    expect(refusal(text, true)).toBe(reason);
  });

  it('ignores width and height on a use of anything but a symbol', () => {
    const plain = paths(`<rect id="r" ${RECT}/><use href="#r" x="2"/>`);
    expect(paths(`<rect id="r" ${RECT}/><use href="#r" x="2" width="10" height="100%"/>`)).toEqual(plain);
    expect(paths(`<g id="g"><rect ${RECT}/></g><use href="#g" width="5mm"/>`)).toHaveLength(2);
  });

  it('takes use nested 8 levels deep, not 9', () => {
    const chain = (n: number): string =>
      `<defs><g id="g0"><rect ${RECT}/></g>${Array.from({ length: n }, (_, k) => `<g id="g${k + 1}"><use href="#g${k}"/></g>`).join('')}</defs><use href="#g${n}"/>`;
    expect(paths(chain(7))).toHaveLength(1);
    expect(refusal(chain(8))).toBe('use elements nested deeper than 8 levels');
  });

  it('counts 20,000 elements after expansion before expanding', () => {
    // root, defs and a group of 998 elements (997 rects), used 19 times (each use 1 + 998), and fillers.
    const drawing = (fillers: number): string =>
      `<defs><g id="g">${`<rect ${RECT}/>`.repeat(997)}</g></defs>${'<use href="#g"/>'.repeat(19)}${'<g/>'.repeat(fillers)}`;
    expect(shapes(drawing(19))).toHaveLength(19 * 997);
    expect(refusal(drawing(20))).toBe('more than 20000 elements after use elements are expanded');
  });

  it('refuses a reference bomb before expanding it', () => {
    const levels = Array.from({ length: 8 }, (_, k) => `<g id="l${k + 1}"><use href="#l${k}"/><use href="#l${k}"/></g>`).join('');
    expect(refusal(`<defs><g id="l0">${`<rect ${RECT}/>`.repeat(100)}</g>${levels}</defs><use href="#l8"/>`)).toBe(
      'more than 20000 elements after use elements are expanded',
    );
  });
});

describe('gradient references', () => {
  const stops = '<stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/>';
  const RED_BLUE = [
    { offset: 0, color: '#ff0000' },
    { offset: 1, color: '#0000ff' },
  ];

  it('inherits the stops and the attributes a gradient does not set itself', () => {
    const item = one(`
      <linearGradient id="base" gradientUnits="userSpaceOnUse" x1="1" x2="9" gradientTransform="translate(1 2)">${stops}</linearGradient>
      <linearGradient id="g" xlink:href="#base" x2="5"/>
      <rect fill="url(#g)" ${RECT}/>`);
    expect(item.fill).toEqual({ gradient: 'linear', coords: [1, 0, 5, 0], transform: [1, 0, 0, 1, 1, 2], stops: RED_BLUE });
  });

  it('keeps its own stops and inherits through a chain', () => {
    const own = one(`<linearGradient id="a">${stops}</linearGradient><linearGradient id="b" href="#a"><stop stop-color="lime"/></linearGradient><rect fill="url(#b)" ${RECT}/>`);
    expect(own.fill).toBe('#00ff00');
    const chained = one(`<linearGradient id="a" x2="0.5">${stops}</linearGradient><linearGradient id="b" href="#a"/><linearGradient id="c" href="#b"/><rect fill="url(#c)" ${RECT}/>`);
    expect(chained.fill).toMatchObject({ coords: [0, 0, 0.5, 0], stops: RED_BLUE });
  });

  it('takes the common attributes and the stops, not the coordinates, across linear and radial', () => {
    const item = one(`
      <linearGradient id="l" gradientUnits="userSpaceOnUse" x1="3" gradientTransform="scale(2)">${stops}</linearGradient>
      <radialGradient id="r" href="#l" cx="5" cy="5" r="4"/>
      <rect fill="url(#r)" ${RECT}/>`);
    expect(item.fill).toEqual({ gradient: 'radial', coords: [5, 5, 0, 5, 5, 4], transform: [2, 0, 0, 2, 0, 0], stops: RED_BLUE });
    const back = one(`<radialGradient id="r" cx="0.2" spreadMethod="pad">${stops}</radialGradient><linearGradient id="l" href="#r"/><rect fill="url(#l)" ${RECT}/>`);
    expect(back.fill).toMatchObject({ gradient: 'linear', coords: [0, 0, 1, 0], stops: RED_BLUE });
  });

  it('refuses inherited settings outside the subset', () => {
    expect(refusal(`<linearGradient id="a" spreadMethod="reflect"/><linearGradient id="b" href="#a"/>`)).toBe('spreadMethod reflect is not supported');
  });

  it('takes a chain of 8 references, not 9', () => {
    const chain = (n: number): string =>
      `<linearGradient id="g0">${stops}</linearGradient>${Array.from({ length: n }, (_, k) => `<linearGradient id="g${k + 1}" href="#g${k}"/>`).join('')}<rect fill="url(#g${n})" ${RECT}/>`;
    expect(one(chain(8)).fill).toMatchObject({ stops: RED_BLUE });
    expect(refusal(chain(9))).toBe('gradient references nested deeper than 8 levels');
  });

  it.each([
    ['a self-reference', '<linearGradient id="a" href="#a"/>', 'gradient references form a cycle'],
    ['a cycle', '<linearGradient id="a" href="#b"/><radialGradient id="b" xlink:href="#a"/>', 'gradient references form a cycle'],
    ['a shape', `<rect id="r" ${RECT}/><linearGradient id="a" href="#r"/>`, '#r is not a gradient'],
    ['a missing gradient', '<linearGradient id="a" href="#nowhere"/>', 'reference #nowhere not found'],
  ])('refuses %s', (_name, body, reason) => {
    expect(refusal(body)).toBe(reason);
  });

  it('charges inherited stops to the stop budgets like own stops', () => {
    const many = Array.from({ length: 256 }, (_, i) => `<stop offset="${(i + 1) / 257}" stop-color="#0000${i.toString(16).padStart(2, '0')}"/>`).join('');
    const uses = (n: number): string =>
      `<linearGradient id="a">${many}</linearGradient><linearGradient id="b" href="#a"/>${`<rect fill="url(#b)" ${RECT}/>`.repeat(n)}`;
    expect(paths(uses(7))).toHaveLength(7);
    expect(refusal(uses(8))).toBe('the drawing uses too many gradient stops');
  });
});

describe('transparency', () => {
  it('takes opacity into the fill or the stroke of a shape with only one of them', () => {
    expect(one(`<rect opacity="0.5" ${RECT}/>`)).toMatchObject({ fill: '#000000', fillOpacity: 0.5 });
    const stroked = one(`<rect opacity="0.5" fill="none" stroke="red" stroke-opacity="0.5" ${RECT}/>`);
    expect(stroked.strokeOpacity).toBe(0.25);
    expect(stroked.fillOpacity).toBeUndefined();
  });

  it('reads fill-opacity and stroke-opacity, inherited, as numbers or percentages, clamped to 0 to 1', () => {
    const [a, b, c] = paths(`<g fill-opacity="25%" stroke="red" stroke-opacity="2">
      <rect ${RECT}/><rect fill-opacity="1" stroke-opacity=".75" ${RECT}/><rect fill-opacity="-3" ${RECT}/></g>`);
    expect(a).toMatchObject({ fillOpacity: 0.25 });
    expect(a!.strokeOpacity).toBeUndefined();
    expect(b!.fillOpacity).toBeUndefined();
    expect(b!.strokeOpacity).toBe(0.75);
    expect(c!.fill).toBeUndefined();
    expect(c!.stroke).toBeDefined();
  });

  it('draws nothing at opacity 0', () => {
    expect(shapes(`<g opacity="0"><rect ${RECT}/></g><rect opacity="0%" ${RECT}/><rect fill-opacity="0" ${RECT}/>`)).toEqual([]);
  });

  it('draws a shape with fill and stroke, a group and a use with opacity as a transparency group', () => {
    const [shape, group, use] = shapes(`
      <rect id="r" opacity="0.5" stroke="red" ${RECT}/>
      <g opacity="0.25"><rect ${RECT}/><circle r="3"/></g>
      <use href="#r" opacity="0.5"/>
    `) as GroupShape[];
    expect(shape).toMatchObject({ kind: 'group', opacity: 0.5, items: [{ kind: 'path', stroke: { color: '#ff0000' } }] });
    expect(group).toMatchObject({ kind: 'group', opacity: 0.25, items: [{ kind: 'path' }, { kind: 'path' }] });
    expect(use).toMatchObject({ kind: 'group', opacity: 0.5, items: [{ kind: 'group', opacity: 0.5 }] });
  });

  it('takes the opacity of a group with one shape of one paint into that paint', () => {
    expect(one(`<g opacity="0.5"><g><rect fill-opacity="0.5" ${RECT}/></g></g>`).fillOpacity).toBe(0.25);
  });

  it('carries stop-opacity into the gradient stops, and into the fill of a gradient drawn as one colour', () => {
    const item = one(`<linearGradient id="g"><stop offset="0" stop-color="red" stop-opacity="0.5"/><stop offset="1" stop-color="blue"/></linearGradient>
      <rect fill="url(#g)" ${RECT}/>`);
    expect(item.fill).toMatchObject({ stops: [{ offset: 0, color: '#ff0000', opacity: 0.5 }, { offset: 1, color: '#0000ff' }] });
    expect((item.fill as { stops: object[] }).stops[1]).not.toHaveProperty('opacity');
    const solid = one(`<linearGradient id="g"><stop stop-color="red" stop-opacity="0.4"/></linearGradient><rect fill="url(#g)" ${RECT}/>`);
    expect(solid).toMatchObject({ fill: '#ff0000', fillOpacity: 0.4 });
  });

  it('takes 256 transparency groups, not more', () => {
    const groups = (n: number): string => `<g opacity="0.5"><rect ${RECT}/><circle r="1"/></g>`.repeat(n);
    expect(shapes(groups(256))).toHaveLength(256);
    expect(refusal(groups(257))).toBe('more than 256 transparency groups');
  });

  it('takes transparency groups nested 8 levels deep, not 9', () => {
    const nested = (n: number): string => `${'<g opacity="0.5">'.repeat(n)}<rect ${RECT}/><circle r="1"/>${'</g>'.repeat(n)}`;
    expect(shapes(nested(8))).toHaveLength(1);
    expect(refusal(nested(9))).toBe('transparency groups nested deeper than 8 levels');
  });

  it('accepts huge and tiny numbers in opacity within the number range', () => {
    expect(one(`<rect opacity="1e6" ${RECT}/>`).fillOpacity).toBeUndefined();
    expect(one(`<rect opacity="1e-30" ${RECT}/>`).fillOpacity).toBe(1e-30);
    expect(refusal(`<rect opacity="1e300" ${RECT}/>`)).toBe('a number is out of range');
  });
});

describe('bounded work on hostile input', () => {
  /** Runs `fn` and returns how long it took, in milliseconds. */
  const timed = (fn: () => void): number => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  };
  const PROPERTIES = [
    'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
    'stroke-miterlimit', 'clip-path', 'clip-rule', 'display', 'visibility', 'opacity', 'stop-color', 'stop-opacity', 'color',
    'overflow', 'enable-background', 'shape-rendering', 'font-family', 'text-anchor', 'letter-spacing', 'pointer-events',
    '--brand', '-inkscape-font-specification', 'stroke-dasharray', 'stroke-dashoffset', 'marker', 'marker-end', 'paint-order',
    'mix-blend-mode', 'isolation', 'filter', 'mask', 'vector-effect', 'flood-color', 'unknown-property',
  ];

  it.each(PROPERTIES)('refuses a long value of %s through every route, quickly', (name) => {
    // As long as each route allows: the file is at most 512 KB, the style sheets at most 64 KB.
    const long = (n: number): string => `0${' '.repeat(n - 2)}0`;
    const bodies: [string, string][] = [
      ['attribute', `<rect ${name}="${long(500_000)}" ${RECT}/>`],
      ['style attribute', `<rect style="${name}: ${long(500_000)}" ${RECT}/>`],
      ['style sheet', `<style>rect { ${name}: ${long(60_000)} }</style><rect ${RECT}/>`],
    ];
    // A name that starts with a hyphen cannot be an attribute; an attribute that is no property is ignored.
    for (const [route, body] of name.startsWith('-') || name === 'unknown-property' ? bodies.slice(1) : bodies) {
      let reason = '';
      const ms = timed(() => {
        reason = refusal(body);
      });
      expect(reason, route).toBe(`the value of ${name} is longer than 4096 characters`);
      expect(ms, route).toBeLessThan(500);
    }
  });

  it('reads stroke-dashoffset zeros in one pass', () => {
    expect(paths(`<rect stroke-dashoffset="${'0'.repeat(4_000)}" ${RECT}/>`)).toHaveLength(1);
    const ms = timed(() => expect(refusal(`<rect stroke-dashoffset="${'0'.repeat(4_000)}1" ${RECT}/>`)).toMatch(/^stroke-dashoffset 0{64}… is not supported$/));
    expect(ms).toBeLessThan(100);
    expect(paths(`<rect style="stroke-dashoffset: -0.0px" ${RECT}/>`)).toHaveLength(1);
    expect(refusal(`<rect stroke-dashoffset="0.0.0" ${RECT}/>`)).toBe('stroke-dashoffset 0.0.0 is not supported');
  });

  it('repeats at most 64 characters of the input in a reason', () => {
    const name = `x${'y'.repeat(200)}`;
    expect(refusal(`<rect style="${name}: 1" ${RECT}/>`)).toBe(`property ${name.slice(0, 64)}… is not supported`);
    expect(refusal(`<rect fill="${'q'.repeat(100)}" ${RECT}/>`)).toBe(`colour "${'q'.repeat(64)}…" is not supported`);
    expect(refusal(`<${'e'.repeat(100)}/>`)).toBe(`element <${'e'.repeat(64)}…> is not supported`);
  });

  it('reads the path data of a shape once, however often use draws it', () => {
    // 440 KB of padding, 3 segments, drawn 9,500 times: each draw used to read the whole text again.
    for (const pad of [' '.repeat(440 * 1024), ','.repeat(440 * 1024)]) {
      const body = `<defs><path id="p" d="M0 0${pad}L9 0L9 9Z"/><g id="g">${'<use href="#p"/>'.repeat(100)}</g></defs>${'<use href="#g"/>'.repeat(95)}`;
      let count = 0;
      expect(timed(() => (count = paths(body).length))).toBeLessThan(2_000);
      expect(count).toBe(9_500);
    }
    const points = `<defs><polygon id="p" points="0,0${' '.repeat(440 * 1024)}9,0 9,9"/><g id="g">${'<use href="#p"/>'.repeat(100)}</g></defs>${'<use href="#g"/>'.repeat(95)}`;
    expect(timed(() => paths(points))).toBeLessThan(2_000);
  });

  it('reads a clip path child once, however often the clip path is applied', () => {
    const clip = `<clipPath id="c"><path d="M0 0${' '.repeat(440 * 1024)}L9 0L9 9Z"/></clipPath>`;
    const viaUse = `${clip}<defs><rect id="r" width="5" height="5" clip-path="url(#c)"/><g id="g">${'<use href="#r"/>'.repeat(100)}</g></defs>${'<use href="#g"/>'.repeat(95)}`;
    expect(timed(() => paths(viaUse))).toBeLessThan(2_000);
    const direct = `${clip.replace(' '.repeat(440 * 1024), ' '.repeat(400 * 1024))}${'<rect width="5" height="5" clip-path="url(#c)"/>'.repeat(2_000)}`;
    expect(timed(() => paths(direct))).toBeLessThan(2_000);
  });

  it('reads 100,000 zero-length arcs into an empty outline, quickly', () => {
    const arcs = 'a1 1 0 0 0 0 0'.repeat(30_000);
    let item: PathShape | undefined;
    expect(timed(() => (item = one(`<path d="M0 0${arcs}L1 1Z"/>`)))).toBeLessThan(1_000);
    expect(item!.d).toBe('M 0 0 L 1 1 Z');
    const many = `<defs><path id="p" d="M0 0${arcs}L1 1Z"/><g id="g">${'<use href="#p"/>'.repeat(100)}</g></defs>${'<use href="#g"/>'.repeat(95)}`;
    expect(timed(() => paths(many))).toBeLessThan(2_000);
  });

  it('reads the stops of a gradient once, however many gradients inherit them', () => {
    const body = `<linearGradient id="a">${'<desc/>'.repeat(10_000)}<stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>${Array.from({ length: 9_000 }, (_, k) => `<linearGradient id="b${k}" href="#a"/>`).join('')}<rect fill="url(#b1)" ${RECT}/>`;
    expect(timed(() => paths(body))).toBeLessThan(2_000);
  });
});

describe('display', () => {
  it('takes the display keywords in lower case and refuses anything else', () => {
    expect(paths(`<rect display="inline" ${RECT}/><rect style="display: block" ${RECT}/><rect display="none" ${RECT}/>`)).toHaveLength(2);
    expect(refusal(`<rect display="NONE" ${RECT}/>`)).toBe('display NONE is not supported');
    expect(refusal(`<rect style="display: maybe" ${RECT}/>`)).toBe('display maybe is not supported');
    expect(refusal(`<rect visibility="Hidden" ${RECT}/>`)).toBe('visibility Hidden is not supported');
  });
});

describe('use depth before the definitions', () => {
  it('counts use nesting when the use comes before the chain it draws', () => {
    const chain = (n: number): string =>
      `<use href="#g${n}"/><defs>${Array.from({ length: n }, (_, k) => `<g id="g${k + 1}"><use href="#g${k}"/></g>`).join('')}<g id="g0"><rect ${RECT}/></g></defs>`;
    expect(paths(chain(7))).toHaveLength(1);
    expect(refusal(chain(8))).toBe('use elements nested deeper than 8 levels');
  });
});

describe('the value cap', () => {
  it('takes a value of 4,096 characters and refuses one of 4,097, through every route', () => {
    // 0.5 with leading zeros, which no route trims away.
    const value = (n: number): string => `${'0'.repeat(n - 2)}.5`;
    for (const n of [4_096, 4_097]) expect(value(n)).toHaveLength(n);
    const bodies = (v: string): string[] => [
      `<rect opacity="${v}" ${RECT}/>`,
      `<rect style="opacity:${v}" ${RECT}/>`,
      `<style>rect{opacity:${v}}</style><rect ${RECT}/>`,
    ];
    for (const body of bodies(value(4_096))) expect(one(body).fillOpacity).toBe(0.5);
    for (const body of bodies(value(4_097))) expect(refusal(body)).toBe('the value of opacity is longer than 4096 characters');
  });
});

describe('display values outside the list', () => {
  it.each(['initial', 'unset', 'revert', 'inline list-item', 'block flow', '-webkit-box'])('refuses display %s', (value) => {
    expect(refusal(`<rect display="${value}" ${RECT}/>`)).toBe(`display ${value} is not supported`);
  });
});

describe('inherit, initial, unset and revert', () => {
  /** A child declaring `name: keyword` inside a group that sets `name: value`. */
  const nested = (route: string, name: string, keyword: string, value: string): string => {
    const child =
      route === 'attribute' ? `<rect ${name}="${keyword}" ${RECT}/>` : route === 'style attribute' ? `<rect style="${name}: ${keyword}" ${RECT}/>` : `<rect class="k" ${RECT}/>`;
    const sheet = route === 'style sheet' ? `<style>.k { ${name}: ${keyword} }</style>` : '';
    return `${sheet}<linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><g ${name}="${value}"${name === 'stroke' ? '' : ' stroke="black"'}>${child}<circle r="2"/></g>`;
  };
  const ROUTES = ['attribute', 'style attribute', 'style sheet'];

  // Not inherited by SVG and CSS: inherit would ask for the parent's value, which is not taken.
  const notInherited: [string, string][] = [
    ['opacity', '0.5'],
    ['stop-color', 'red'],
    ['stop-opacity', '0.5'],
    ['overflow', 'visible'],
    ['clip-path', 'none'],
    ['mask', 'none'],
    ['mask-type', 'alpha'],
  ];
  for (const [name, value] of notInherited) {
    it.each(ROUTES)(`refuses ${name}: inherit given as %s`, (route) => {
      expect(refusal(nested(route, name, 'inherit', value))).toBe(`${name} inherit is not supported`);
    });
  }

  it('draws display: inherit as before: a group that is not displayed hides its content anyway', () => {
    for (const route of ROUTES) {
      expect(paths(nested(route, 'display', 'inherit', 'inline'))).toEqual(paths(nested(route, 'display', 'inline', 'inline')));
      expect(shapes(nested(route, 'display', 'inherit', 'none'))).toEqual([]);
    }
  });

  // Inherited: inherit takes the parent's value, as when nothing is declared.
  const inherited: [string, string][] = [
    ['fill', '#ff0000'],
    ['fill-opacity', '0.5'],
    ['fill-rule', 'evenodd'],
    ['stroke', 'blue'],
    ['stroke-width', '3'],
    ['stroke-opacity', '0.25'],
    ['stroke-linecap', 'round'],
    ['stroke-linejoin', 'bevel'],
    ['stroke-miterlimit', '8'],
    ['clip-rule', 'evenodd'],
    ['visibility', 'hidden'],
    ['color', 'red'],
  ];
  it.each(inherited)('takes %s: inherit from the parent, through every route', (name, value) => {
    const plain = shapes(`<linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><g ${name}="${value}"${name === 'stroke' ? '' : ' stroke="black"'}><rect ${RECT}/><circle r="2"/></g>`);
    for (const route of ROUTES) expect(shapes(nested(route, name, 'inherit', value))).toEqual(plain);
  });

  it('refuses initial, unset and revert on every applied property, through every route', () => {
    for (const keyword of ['initial', 'unset', 'revert']) {
      for (const [name, value] of [...notInherited, ...inherited, ['display', 'inline']]) {
        if (name === 'clip-path' || name === 'mask') continue;
        for (const route of ROUTES) expect(() => readSvg(bytes(svg(nested(route, name!, keyword, value!))), 'logo'), `${name} ${keyword} ${route}`).toThrow(RenderError);
      }
      expect(refusal(`<rect mask="${keyword}" ${RECT}/>`)).toBe('invalid mask');
      expect(refusal(`<rect clip-path="${keyword}" ${RECT}/>`)).toBe('invalid clip-path');
    }
  });
});
