// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import type { Item, Paint } from '../src/layout/items.ts';
import { pathBounds } from '../src/path.ts';
import { readSvg } from '../src/svg.ts';

type PathItem = Extract<Item, { kind: 'path' }>;

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const asset = (file: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./assets/${file}`, import.meta.url)));
const NS = 'xmlns="http://www.w3.org/2000/svg"';
/** An SVG document with a 100 by 50 view box around `body`. */
const svg = (body: string, attrs = 'viewBox="0 0 100 50"'): string => `<svg ${NS} ${attrs}>${body}</svg>`;
const read = (text: string): PathItem[] => readSvg(bytes(text), 'logo').items;
const one = (body: string, attrs?: string): PathItem => {
  const items = read(svg(body, attrs));
  expect(items).toHaveLength(1);
  return items[0]!;
};

/** The reason an SVG is refused, after checking that it is ASSET_INVALID for the asset `logo`. */
const refusal = (input: string | Uint8Array): string => {
  try {
    readSvg(typeof input === 'string' ? bytes(input) : input, 'logo');
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const e = error as RenderError;
    expect(e.code).toBe('ASSET_INVALID');
    expect(e.details.asset).toBe('logo');
    expect(typeof e.details.reason).toBe('string');
    return e.details.reason as string;
  }
  throw new Error('expected the SVG to be refused');
};

const IDENTITY = [1, 0, 0, 1, 0, 0];

describe('readSvg: refused input', () => {
  it.each([
    ['a DOCTYPE with a system identifier', asset('doctype-system.svg'), 'DOCTYPE is not supported'],
    ['the billion laughs entity expansion', asset('billion-laughs.svg'), 'DOCTYPE is not supported'],
    ['an entity declaration', `<!ENTITY x "y">${svg('')}`, 'entity declarations are not supported'],
    ['another markup declaration', `<!ELEMENT svg ANY>${svg('')}`, 'markup declarations are not supported'],
    ['an undeclared entity reference', svg('<title>&lol;</title>'), 'entity reference &lol; is not supported'],
    ['an entity reference in an attribute', svg('<rect id="&ext;" width="1" height="1"/>'), 'entity reference &ext; is not supported'],
    ['an entity named like an object property', svg('<title>&constructor;&toString;</title>'), 'entity reference &constructor; is not supported'],
    ['a character reference to code point 0', svg('<title>&#0;</title>'), 'invalid character reference'],
    ['a character reference to a surrogate', svg('<rect id="&#xD800;" width="1" height="1"/>'), 'invalid character reference'],
    ['a character reference beyond U+10FFFF', svg('<title>&#x110000;</title>'), 'invalid character reference'],
    ['a character reference to a control character', svg('<title>&#8;</title>'), 'invalid character reference'],
    ['a character reference to U+FFFE', svg('<title>&#xFFFE;</title>'), 'invalid character reference'],
    ['a character reference without digits', svg('<title>&#x;</title>'), 'invalid character reference'],
    ['a character reference with too many digits', svg(`<title>&#${'0'.repeat(30)}65;</title>`), 'invalid character reference'],
    ['a bare ampersand', svg('<title>A & B</title>'), 'entity reference'],
    ['a CDATA section', svg('<title><![CDATA[x]]></title>'), 'CDATA sections are not supported'],
    ['a processing instruction', svg('<?xml-stylesheet href="https://example.org/s.css"?>'), 'processing instructions are not supported'],
    ['an XML declaration after the start', ` <?xml version="1.0"?>${svg('')}`, 'processing instructions are not supported'],
    ['an unclosed comment', svg('<!-- open'), 'unclosed comment'],
    ['a mismatched closing tag', svg('<g></rect>'), 'mismatched closing tag </rect>'],
    ['an unclosed element', `<svg ${NS} viewBox="0 0 1 1"><g>`, 'unclosed element <g>'],
    ['a duplicate attribute', svg('<rect width="1" width="2" height="1"/>'), 'duplicate attribute width'],
    ['an unquoted attribute', svg('<rect width=1 height="1"/>'), 'malformed tag'],
    ['a second root element', `${svg('')}<svg ${NS}/>`, 'content after the root element'],
    ['text after the root element', `${svg('')}text`, 'content after the root element'],
    ['a root that is not svg', `<g ${NS}/>`, 'the root element must be <svg>'],
    ['an empty input', '', 'the root element must be <svg>'],
  ])('refuses %s', (_name, input, reason) => {
    expect(refusal(input)).toContain(reason);
  });

  it.each([
    ['script', '<script>alert(1)</script>'],
    ['image', '<image href="http://x" width="10" height="10"/>'],
    ['use', '<use x="1"/>'],
    ['text', '<text x="1" y="1">Hallo</text>'],
    ['style', '<style>rect { fill: red }</style>'],
    ['filter', '<filter id="f"/>'],
    ['mask', '<mask id="m"/>'],
    ['foreignObject', '<foreignObject width="1" height="1"/>'],
    ['a', '<a><rect width="1" height="1"/></a>'],
    ['symbol', '<symbol id="s"/>'],
    ['pattern', '<pattern id="p"/>'],
    ['marker', '<marker id="m"/>'],
    ['metadata', '<metadata/>'],
    ['animate', '<animate attributeName="x"/>'],
    ['blink', '<blink/>'],
    ['svg:rect', '<svg:rect width="1" height="1"/>'],
  ])('refuses the element <%s>', (name, body) => {
    expect(refusal(svg(body))).toBe(`element <${name}> is not supported`);
  });

  it('refuses an element inside defs and title too', () => {
    expect(refusal(svg('<defs><script/></defs>'))).toBe('element <script> is not supported');
    expect(refusal(svg('<title><image/></title>'))).toBe('element <image> is not supported');
  });

  it('refuses a nested svg', () => {
    expect(refusal(svg(`<g><svg ${NS}/></g>`))).toBe('nested <svg> is not supported');
  });

  it.each([
    ['onload on the root', `<svg ${NS} viewBox="0 0 1 1" onload="alert(1)"/>`, 'attribute onload is not supported'],
    ['ONCLICK in capitals', svg('<rect ONCLICK="x()" width="1" height="1"/>'), 'attribute ONCLICK is not supported'],
    ['href', svg('<linearGradient id="g" href="#h"/>'), 'attribute href is not supported'],
    ['xlink:href', svg('<linearGradient id="g" xlink:href="#h"/>'), 'attribute xlink:href is not supported'],
    ['another xlink attribute', svg('<rect xlink:title="x" width="1" height="1"/>'), 'attribute xlink:title is not supported'],
    [
      'an attribute in the xlink namespace under another prefix',
      `<svg ${NS} xmlns:q="http://www.w3.org/1999/xlink" viewBox="0 0 1 1"><rect q:role="x" width="1" height="1"/></svg>`,
      'attribute q:role is not supported',
    ],
    ['href under any prefix', svg('<rect q:href="x" width="1" height="1"/>'), 'attribute q:href is not supported'],
  ])('refuses %s', (_name, input, reason) => {
    expect(refusal(input)).toBe(reason);
  });

  it.each([
    ['url() to an external file', svg('<rect fill="url(https://example.org/g.svg#a)" width="1" height="1"/>')],
    ['url() to a file in style', svg('<rect style="fill: url(file:///etc/passwd)" width="1" height="1"/>')],
    ['url() in an attribute that is not paint', svg('<rect id="url(x)" width="1" height="1"/>')],
    ['url() in a clip-path', svg('<g clip-path="url(other.svg#c)"/>')],
  ])('refuses %s', (_name, input) => {
    expect(refusal(input)).toBe('only same-document references url(#id) are supported');
  });

  it('decodes numeric character references before the attribute policy sees the value', () => {
    expect(refusal(svg('<rect fill="&#117;rl(http://example.org/g.svg#a)" width="1" height="1"/>'))).toBe(
      'only same-document references url(#id) are supported',
    );
    expect(refusal(svg('<rect id="&#x6A;avascript:alert(1)" width="1" height="1"/>'))).toBe('javascript: is not supported');
    expect(refusal(svg('<rect style="fill: red; x: &#100;ata:text/html,1" width="1" height="1"/>'))).toBe('data: is not supported');
    expect(refusal(svg('<rect clip-path="url(&#104;ttp://x/c.svg#c)" width="1" height="1"/>'))).toBe(
      'only same-document references url(#id) are supported',
    );
  });

  it('refuses javascript: and data: anywhere in a value', () => {
    expect(refusal(svg('<rect id="javascript:alert(1)" width="1" height="1"/>'))).toBe('javascript: is not supported');
    expect(refusal(svg('<rect class="JavaScript:x" width="1" height="1"/>'))).toBe('javascript: is not supported');
    expect(refusal(svg('<rect style="fill: red; x: data:text/html,1" width="1" height="1"/>'))).toBe('data: is not supported');
  });

  it('refuses a reference to a missing id and one to the wrong kind of element', () => {
    expect(refusal(svg('<rect fill="url(#nowhere)" width="1" height="1"/>'))).toBe('reference #nowhere not found');
    expect(refusal(svg('<rect stroke="url(#nowhere)" width="1" height="1"/>'))).toBe('reference #nowhere not found');
    expect(refusal(svg('<rect clip-path="url(#nowhere)" width="1" height="1"/>'))).toBe('reference #nowhere not found');
    expect(refusal(svg('<clipPath id="c"/><rect fill="url(#c)" width="1" height="1"/>'))).toBe('#c is not a gradient');
    expect(refusal(svg('<linearGradient id="g"/><rect clip-path="url(#g)" width="1" height="1"/>'))).toBe('#g is not a clipPath');
  });

  it.each([
    ['opacity', '<rect opacity="0.5" width="1" height="1"/>'],
    ['fill-opacity', '<rect fill-opacity="0" width="1" height="1"/>'],
    ['stroke-opacity in style', '<rect style="stroke-opacity: .9" width="1" height="1"/>'],
    ['stop-opacity', '<linearGradient id="g"><stop offset="0" stop-opacity="0.2"/></linearGradient>'],
  ])('refuses %s below 1', (_name, body) => {
    expect(refusal(svg(body))).toBe('transparency is not supported');
  });

  it('accepts opacity 1', () => {
    expect(read(svg('<rect opacity="1" style="fill-opacity: 1.0" width="1" height="1"/>'))).toHaveLength(1);
  });

  it.each([
    ['hsl()', 'hsl(0, 100%, 50%)'],
    ['a colour name outside the basic 16', 'chartreuse'],
    ['four-digit hex', '#ffff'],
    ['rgba()', 'rgba(0, 0, 0, 1)'],
    ['an out-of-range component', 'rgb(300, 0, 0)'],
    ['a name taken from an object property', 'constructor'],
  ])('refuses the colour %s', (_name, value) => {
    expect(refusal(svg(`<rect fill="${value}" width="1" height="1"/>`))).toBe(`colour "${value}" is not supported`);
  });

  it('refuses lengths in other units', () => {
    expect(refusal(`<svg ${NS} width="10mm" height="10mm"/>`)).toBe('the unit in "10mm" is not supported');
    expect(refusal(svg('<rect stroke="red" stroke-width="2em" width="1" height="1"/>'))).toBe('the unit in "2em" is not supported');
    expect(refusal(svg('<rect width="50%" height="1"/>'))).toBe('the unit in "50%" is not supported');
    expect(refusal(svg('<linearGradient id="g" gradientUnits="userSpaceOnUse" x2="50%"/>'))).toBe('the unit in "50%" is not supported');
  });

  it('refuses bad numbers, path data, points and transforms', () => {
    expect(refusal(svg('<rect width="abc" height="1"/>'))).toBe('invalid number "abc"');
    expect(refusal(svg('<path d="M 0 0 L Infinity 0"/>'))).toBe('invalid path data');
    expect(refusal(svg('<path d="M 0 0 L NaN 0"/>'))).toBe('invalid path data');
    expect(refusal(svg('<path d="M 0 0 L 2e7 0"/>'))).toBe('a number is out of range');
    expect(refusal(svg('<path d="L 0 0"/>'))).toBe('invalid path data');
    expect(refusal(svg('<path d="M 0 0 L 1"/>'))).toBe('invalid path data');
    expect(refusal(svg('<path d="M 0 0 A 1 1 0 2 0 2 2"/>'))).toBe('invalid path data');
    expect(refusal(svg('<polygon points="0,0 1"/>'))).toBe('invalid points');
    expect(refusal(svg('<rect transform="rotate(a)" width="1" height="1"/>'))).toBe('invalid transform');
    expect(refusal(svg('<rect transform="perspective(1)" width="1" height="1"/>'))).toBe('invalid transform');
    expect(refusal(svg('<g transform="scale(1e6)"><rect transform="scale(1e6)" width="1" height="1"/></g>'))).toBe(
      'a number is out of range',
    );
  });

  it('refuses unsupported gradient and clip settings', () => {
    expect(refusal(svg('<linearGradient id="g" spreadMethod="reflect"/>'))).toBe('spreadMethod reflect is not supported');
    expect(refusal(svg('<radialGradient id="g" gradientUnits="strokeBox"/>'))).toBe('gradientUnits strokeBox is not supported');
    expect(refusal(svg('<clipPath id="c" clipPathUnits="objectBoundingBox"/>'))).toBe('clipPathUnits objectBoundingBox is not supported');
    expect(refusal(svg('<clipPath id="c"><rect clip-path="url(#c)" width="1" height="1"/></clipPath>'))).toBe(
      'clip-path inside a clipPath is not supported',
    );
    expect(
      refusal(svg('<clipPath id="d"><rect width="1" height="1"/></clipPath><clipPath id="c" clip-path="url(#d)"><rect width="2" height="2"/></clipPath>')),
    ).toBe('clip-path on a clipPath is not supported');
    expect(read(svg('<clipPath id="c" clip-path="none"><rect width="2" height="2"/></clipPath><rect clip-path="url(#c)" width="5" height="5"/>'))).toHaveLength(1);
    expect(refusal(svg('<rect fill-rule="winding" width="1" height="1"/>'))).toBe('fill-rule winding is not supported');
    expect(
      refusal(svg('<clipPath id="c" clip-rule="evenodd"><rect width="1" height="1"/><rect width="2" height="2"/></clipPath><rect clip-path="url(#c)" width="1" height="1"/>')),
    ).toBe('clip-rule evenodd with several clip shapes is not supported');
  });

  it('refuses an SVG without a size or with a size that is not positive', () => {
    expect(refusal(`<svg ${NS}/>`)).toBe('the SVG has no size');
    expect(refusal(`<svg ${NS} width="10"/>`)).toBe('the SVG has no size');
    expect(refusal(`<svg ${NS} viewBox="0 0 0 10"/>`)).toBe('the SVG size must be positive');
    expect(refusal(`<svg ${NS} viewBox="0 0 10"/>`)).toBe('invalid viewBox');
    expect(refusal(`<svg ${NS} width="-5" height="5"/>`)).toBe('the SVG size must be positive');
  });

  it('takes a width and a height from 0.01 to 100,000 units, so that placing it keeps numbers in range', () => {
    const range = 'the SVG width and height must each be from 0.01 to 100000';
    expect(refusal(`<svg ${NS} viewBox="0 0 1e-20 1e-20"><rect width="1e-20" height="1e-20"/></svg>`)).toBe(range);
    expect(refusal(`<svg ${NS} viewBox="0 0 0.009 10"/>`)).toBe(range);
    expect(refusal(`<svg ${NS} viewBox="0 0 10 100001"/>`)).toBe(range);
    expect(refusal(`<svg ${NS} width="1e-7" height="5"/>`)).toBe(range);
    expect(readSvg(bytes(`<svg ${NS} viewBox="0 0 0.01 100000"><rect width="0.01" height="100000"/></svg>`), 'logo')).toMatchObject({
      width: 0.01,
      height: 100_000,
    });
  });

  it('refuses input over 512 KB', () => {
    const big = svg(`<!--${'x'.repeat(512 * 1024)}-->`);
    expect(refusal(big)).toBe('larger than 512 KB');
  });

  it('refuses more than 20000 elements and nesting deeper than 64', () => {
    expect(refusal(svg('<g/>'.repeat(20_000)))).toBe('more than 20000 elements');
    expect(read(svg('<g/>'.repeat(19_999)))).toEqual([]);
    expect(refusal(svg(`${'<g>'.repeat(64)}${'</g>'.repeat(64)}`))).toBe('nested deeper than 64 levels');
    expect(read(svg(`${'<g>'.repeat(63)}${'</g>'.repeat(63)}`))).toEqual([]);
  });

  it('refuses invalid UTF-8 and UTF-16', () => {
    const latin1 = Uint8Array.from([...bytes(`<svg ${NS} viewBox="0 0 1 1"><title>`), 0xe4, ...bytes('</title></svg>')]);
    expect(refusal(latin1)).toBe('not valid UTF-8');
    expect(refusal(Uint8Array.from([0xff, 0xfe, 0x3c, 0x00]))).toBe('UTF-16 is not supported');
    expect(refusal(Uint8Array.from([0xfe, 0xff, 0x00, 0x3c]))).toBe('UTF-16 is not supported');
  });

  it('refuses a gradient with more than 256 stops', () => {
    const stops = (n: number): string => Array.from({ length: n }, (_, i) => `<stop offset="${i / n}" stop-color="#${(i % 256).toString(16).padStart(2, '0')}0000"/>`).join('');
    expect(refusal(svg(`<linearGradient id="g">${stops(257)}</linearGradient>`))).toBe('a gradient has more than 256 stops');
    // The probe from the review: 1,000 stops used by 1,000 shapes.
    const rects = '<rect width="10" height="10" fill="url(#g)"/>'.repeat(1_000);
    expect(refusal(svg(`<linearGradient id="g">${stops(1_000)}</linearGradient>${rects}`))).toBe('a gradient has more than 256 stops');
    expect(read(svg(`<linearGradient id="g">${stops(256)}</linearGradient><rect width="1" height="1" fill="url(#g)"/>`))).toHaveLength(1);
  });

  it('refuses a drawing that uses more than 2000 gradient stops, counting every fill and stroke', () => {
    // 256 stops strictly inside (0, 1): with the two end stops added, each use carries 258.
    const stops = Array.from({ length: 256 }, (_, i) => `<stop offset="${(i + 1) / 257}" stop-color="#0000${i.toString(16).padStart(2, '0')}"/>`).join('');
    const drawing = (shapes: string[]): string => svg(`<linearGradient id="g">${stops}</linearGradient>${shapes.join('')}`);
    const filled = (n: number): string[] => Array.from({ length: n }, (_, i) => `<rect x="${i}" width="10" height="10" fill="url(#g)"/>`);
    const both = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => `<rect x="${i}" width="10" height="10" fill="url(#g)" stroke="url(#g)"/>`);
    // 7 uses: 1,806 stops.
    const items = read(drawing(filled(7)));
    expect(items).toHaveLength(7);
    expect(items.reduce((n, item) => n + (typeof item.fill === 'object' ? item.fill.stops.length : 0), 0)).toBe(7 * 258);
    expect(refusal(drawing(filled(8)))).toBe('the drawing uses too many gradient stops');
    // Fill and stroke both count: 3 shapes are 6 uses, 4 shapes are 8.
    expect(read(drawing(both(3)))).toHaveLength(3);
    expect(refusal(drawing(both(4)))).toBe('the drawing uses too many gradient stops');
    // The review's worst case of 950 shapes is far beyond it.
    expect(refusal(drawing(both(950)))).toBe('the drawing uses too many gradient stops');
  });

  it('keeps refusing a drawing that is too complex after clip paths are copied into every shape', () => {
    const clip = `<clipPath id="c"><path d="M0 0${' L1 1'.repeat(20_000)} Z"/></clipPath>`;
    const shapes = '<rect width="1" height="1"/>'.repeat(200);
    expect(refusal(svg(`${clip}<g clip-path="url(#c)">${shapes}</g>`))).toBe('the drawing is too complex');
    // Children that draw nothing count too.
    const empty = `<clipPath id="e">${'<g/>'.repeat(9_000)}<rect width="1" height="1"/></clipPath>`;
    expect(refusal(svg(`${empty}${'<rect clip-path="url(#e)" width="1" height="1"/>'.repeat(100)}`))).toBe('the drawing is too complex');
  });
});

describe('readSvg: accepted input', () => {
  it('takes its size from the view box and moves the view box origin to 0,0', () => {
    const drawing = readSvg(bytes(svg('<rect x="10" y="20" width="5" height="5"/>', 'viewBox="10 20 100 50" width="1cm"')), 'logo');
    expect(drawing).toMatchObject({ width: 100, height: 50 });
    expect(drawing.items[0]!.transform).toEqual([1, 0, 0, 1, -10, -20]);
  });

  it('takes its size from width and height without a view box', () => {
    const drawing = readSvg(bytes(`<svg ${NS} width="120px" height="30"><rect width="5" height="5"/></svg>`), 'logo');
    expect(drawing).toMatchObject({ width: 120, height: 30 });
  });

  it('turns a rect into a closed path filled black by default, without a stroke', () => {
    const item = one('<rect x="10" y="10" width="20" height="5"/>');
    expect(item).toMatchObject({ kind: 'path', d: 'M 10 10 L 30 10 L 30 15 L 10 15 Z', transform: IDENTITY, fill: '#000000' });
    expect(item.stroke).toBeUndefined();
    expect(item.fillRule).toBeUndefined();
  });

  it('clips every shape to the view box', () => {
    const item = one('<rect width="200" height="5"/>', 'viewBox="0 0 100 50"');
    expect(item.clip).toEqual([{ d: 'M 0 0 L 100 0 L 100 50 L 0 50 Z', rule: 'nonzero' }]);
  });

  it('draws rects with rounded corners, circles, ellipses, lines, polylines and polygons', () => {
    const items = read(svg(`
      <rect width="20" height="10" rx="3"/>
      <circle cx="50" cy="25" r="10"/>
      <ellipse cx="50" cy="25" rx="10" ry="5"/>
      <line x1="0" y1="0" x2="10" y2="10" stroke="red"/>
      <polyline points="0,0 10,0 10,10" fill="none" stroke="black"/>
      <polygon points="0 0 10 0 10 10"/>
      <rect width="0" height="10"/>
      <circle r="0"/>
    `));
    expect(items).toHaveLength(6);
    const bounds = items.map((i) => pathBounds(i.d, i.transform));
    expect(bounds[0]).toEqual({ minX: 0, minY: 0, maxX: 20, maxY: 10 });
    for (const [k, v] of Object.entries({ minX: 40, minY: 15, maxX: 60, maxY: 35 })) expect(bounds[1]![k as 'minX']).toBeCloseTo(v, 9);
    for (const [k, v] of Object.entries({ minX: 40, minY: 20, maxX: 60, maxY: 30 })) expect(bounds[2]![k as 'minX']).toBeCloseTo(v, 9);
    expect(items[3]).toMatchObject({ d: 'M 0 0 L 10 10', stroke: { width: 1, color: '#ff0000' } });
    expect(items[4]).toMatchObject({ d: 'M 0 0 L 10 0 L 10 10' });
    expect(items[4]!.fill).toBeUndefined();
    expect(items[5]).toMatchObject({ d: 'M 0 0 L 10 0 L 10 10 Z' });
  });

  it('normalises every path command, absolute and relative, to absolute M, L, C and Z', () => {
    const item = one('<path d="M10 10 h 10 v 10 H 10 z m 30 0 l 5 5 L 50 10 V 20"/>');
    expect(item.d).toBe('M 10 10 L 20 10 L 20 20 L 10 20 Z M 40 10 L 45 15 L 50 10 L 50 20');
    const curves = one('<path d="M0 0 C 10 0 10 10 0 10 S -10 20 0 20 Q 10 30 0 40 T 0 60 c 1 1 2 2 3 3 s 1 1 2 2 q 1 1 2 2 t 2 2 a5 5 0 0 1 10 0 A 5 5 0 1 0 0 0 Z"/>');
    expect(curves.d).toMatch(/^M 0 0 C 10 0 10 10 0 10 C -10 10 -10 20 0 20 C /);
    expect(curves.d).not.toMatch(/[SsQqTtAaHhVvl]/);
    for (const token of curves.d.split(' ')) if (!/^[MLCZ]$/.test(token)) expect(Number.isFinite(Number(token))).toBe(true);
  });

  it('turns arcs into curves that pass through the right points', () => {
    // A half circle of radius 10 from (0,10) to (20,10), sweeping through (10,0).
    const half = one('<path d="M0 10 A 10 10 0 0 1 20 10" fill="none" stroke="black"/>');
    const b = pathBounds(half.d, IDENTITY)!;
    expect(b.minX).toBeCloseTo(0, 6);
    expect(b.maxX).toBeCloseTo(20, 6);
    expect(b.minY).toBeCloseTo(0, 3);
    expect(b.maxY).toBeCloseTo(10, 9);
    // Radii too small are scaled up; flags packed without separators.
    const packed = one('<path d="M0 0a1 1 0 0020 0" fill="none" stroke="black"/>');
    expect(pathBounds(packed.d, IDENTITY)!.maxY).toBeCloseTo(10, 3);
  });

  it('inherits fill and stroke from groups, with style winning over attributes', () => {
    const items = read(svg(`
      <g fill="blue" stroke="red" stroke-width="2" style="fill: lime">
        <rect width="1" height="1"/>
        <rect width="1" height="1" fill="#abc" style="stroke: none"/>
        <g stroke-width="4"><rect width="1" height="1" stroke-linecap="round" stroke-linejoin="bevel" stroke-miterlimit="8"/></g>
      </g>
    `));
    expect(items.map((i) => i.fill)).toEqual(['#00ff00', '#aabbcc', '#00ff00']);
    expect(items[0]!.stroke).toEqual({ width: 2, color: '#ff0000', miterLimit: 4 });
    expect(items[1]!.stroke).toBeUndefined();
    expect(items[2]!.stroke).toEqual({ width: 4, color: '#ff0000', cap: 'round', join: 'bevel', miterLimit: 8 });
  });

  it('reads the colour forms', () => {
    const fills = read(svg(`
      <rect width="1" height="1" fill="#f0a"/>
      <rect width="1" height="1" fill="#FF00aa"/>
      <rect width="1" height="1" fill="rgb(255, 0, 170)"/>
      <rect width="1" height="1" fill="rgb(100%,0%,50%)"/>
      <rect width="1" height="1" fill="Teal"/>
      <rect width="1" height="1" fill="currentColor"/>
      <rect width="1" height="1" fill="none" stroke="silver"/>
    `)).map((i) => i.fill);
    expect(fills).toEqual(['#ff00aa', '#ff00aa', '#ff00aa', '#ff0080', '#008080', '#000000', undefined]);
  });

  it('skips elements with display none and their children, and draws nothing from defs, gradients or clip paths', () => {
    const items = read(svg(`
      <g display="none"><rect width="1" height="1"/></g>
      <g style="display:none"><rect width="1" height="1"/></g>
      <rect width="1" height="1" style="display: none"/>
      <defs><rect width="1" height="1"/></defs>
      <clipPath id="c"><rect width="1" height="1"/></clipPath>
      <rect width="2" height="2"/>
    `));
    expect(items).toHaveLength(1);
    expect(items[0]!.d).toBe('M 0 0 L 2 0 L 2 2 L 0 2 Z');
  });

  it('composes transforms from the root down', () => {
    const item = one('<g transform="translate(10,20)"><rect transform="scale(2)" width="1" height="1"/></g>');
    expect(item.transform).toEqual([2, 0, 0, 2, 10, 20]);
    const [a, b, c, d, e, f] = one('<rect transform="rotate(90 10 10)" width="1" height="1"/>').transform;
    expect([a, b, c, d, e, f].map((v) => Math.round(v! * 1e9) / 1e9)).toEqual([0, 1, -1, 0, 20, 0]);
    expect(one('<rect transform="matrix(1 2 3 4 5 6)" width="1" height="1"/>').transform).toEqual([1, 2, 3, 4, 5, 6]);
    const skew = one('<rect transform="skewX(45) skewY(45)" width="1" height="1"/>').transform.map((v) => Math.round(v * 1e9) / 1e9);
    expect(skew).toEqual([2, 1, 1, 1, 0, 0]);
    expect(one('<rect transform="translate(5) scale(2 3)" width="1" height="1"/>').transform).toEqual([2, 0, 0, 3, 5, 0]);
  });

  it('reads the fill rule, inherited', () => {
    expect(one('<g fill-rule="evenodd"><rect width="1" height="1"/></g>').fillRule).toBe('evenodd');
    expect(one('<rect fill-rule="nonzero" width="1" height="1"/>').fillRule).toBeUndefined();
  });

  it('resolves a linear gradient in objectBoundingBox units from the shape bounds', () => {
    const item = one(`
      <linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="100%" style="stop-color:#0000ff"/></linearGradient>
      <rect x="10" y="20" width="40" height="10" fill="url(#g)"/>
    `);
    expect(item.fill).toEqual({
      gradient: 'linear',
      coords: [0, 0, 1, 0],
      transform: [40, 0, 0, 10, 10, 20],
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    } satisfies Paint);
  });

  it('includes curve extrema in the bounding box of a gradient in objectBoundingBox units', () => {
    const item = one(`
      <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
      <circle cx="50" cy="25" r="10" fill="url(#g)"/>
    `);
    const t = (item.fill as { transform: number[] }).transform.map((v) => Math.round(v * 1e6) / 1e6);
    expect(t).toEqual([20, 0, 0, 20, 40, 15]);
  });

  it('resolves a linear gradient in userSpaceOnUse with a gradient transform', () => {
    const item = one(`
      <linearGradient id="g" gradientUnits="userSpaceOnUse" x1="5" y1="6" x2="70" y2="8" gradientTransform="translate(1 2)">
        <stop offset=".25" stop-color="red"/><stop offset=".75" stop-color="blue"/>
      </linearGradient>
      <rect width="100" height="50" stroke="url(#g)" fill="none"/>
    `);
    expect(item.fill).toBeUndefined();
    expect(item.stroke!.color).toEqual({
      gradient: 'linear',
      coords: [5, 6, 70, 8],
      transform: [1, 0, 0, 1, 1, 2],
      // Stops before the first and after the last offset keep the end colours.
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.25, color: '#ff0000' },
        { offset: 0.75, color: '#0000ff' },
        { offset: 1, color: '#0000ff' },
      ],
    });
  });

  it('resolves a radial gradient with its focal point', () => {
    const item = one(`
      <radialGradient id="g" fx="0.25"><stop offset="0" stop-color="yellow"/><stop offset="1" stop-color="maroon"/></radialGradient>
      <rect width="10" height="10" fill="url(#g)"/>
    `);
    expect(item.fill).toMatchObject({ gradient: 'radial', coords: [0.25, 0.5, 0, 0.5, 0.5, 0.5], transform: [10, 0, 0, 10, 0, 0] });
  });

  it('paints a gradient with one stop in its colour and one without stops not at all', () => {
    const items = read(svg(`
      <linearGradient id="one"><stop offset="0.3" stop-color="olive"/></linearGradient>
      <linearGradient id="none"/>
      <rect width="1" height="1" fill="url(#one)"/>
      <rect width="1" height="1" fill="url(#none)" stroke="black"/>
    `));
    expect(items[0]!.fill).toBe('#808000');
    expect(items[1]!.fill).toBeUndefined();
  });

  it('accepts a fallback after a same-document reference', () => {
    const item = one('<linearGradient id="g"><stop stop-color="red"/></linearGradient><rect width="1" height="1" fill="url(#g) blue"/>');
    expect(item.fill).toBe('#ff0000');
    expect(one("<linearGradient id='g'><stop stop-color='red'/></linearGradient><rect width='1' height='1' fill=\"url('#g')\"/>").fill).toBe('#ff0000');
  });

  it('clips a shape with a clip path in the user space of the element that uses it', () => {
    const item = one(`
      <clipPath id="c"><rect x="10" y="10" width="20" height="20"/></clipPath>
      <rect transform="scale(2)" clip-path="url(#c)" width="40" height="40"/>
    `);
    expect(item.transform).toEqual([2, 0, 0, 2, 0, 0]);
    expect(item.clip).toEqual([
      { d: 'M 0 0 L 50 0 L 50 25 L 0 25 Z', rule: 'nonzero' },
      { d: 'M 10 10 L 30 10 L 30 30 L 10 30 Z', rule: 'nonzero' },
    ]);
  });

  it('clips the children of a clipped group, mapped into each child space, and intersects nested clips', () => {
    const [item] = read(svg(`
      <clipPath id="outer" transform="translate(1 0)"><rect width="50" height="50"/><circle cx="80" cy="20" r="5"/></clipPath>
      <clipPath id="inner"><path d="M0 0 H 10 V 10 Z" clip-rule="evenodd"/></clipPath>
      <g clip-path="url(#outer)"><g transform="translate(10 0)"><rect clip-path="url(#inner)" width="5" height="5"/></g></g>
    `));
    expect(item!.clip).toHaveLength(3);
    expect(item!.clip![1]!.d).toMatch(/^M -9 0 L 41 0 L 41 50 L -9 50 Z M /);
    expect(item!.clip![1]!.rule).toBe('nonzero');
    expect(item!.clip![2]).toEqual({ d: 'M 0 0 L 10 0 L 10 10 Z', rule: 'evenodd' });
  });

  it('draws nothing under an empty clip path', () => {
    expect(read(svg('<clipPath id="c"/><rect clip-path="url(#c)" width="1" height="1"/>'))).toEqual([]);
  });

  it('decodes numeric character references in text and attribute values', () => {
    const item = one('<title>Logo &#169; &#xE9;t&#xe9;</title><rect id="&#x72;" width="&#49;0" height="1" fill="&#35;f00"/>');
    expect(item.fill).toBe('#ff0000');
    expect(item.d).toBe('M 0 0 L 10 0 L 10 1 L 0 1 Z');
    expect(read(svg('<title>&#x1F600; &#9; &#xA;</title><rect width="1" height="1"/>'))).toHaveLength(1);
  });

  it('ignores comments, the XML declaration, title and desc text, and unknown harmless attributes', () => {
    const items = read(
      `<?xml version="1.0" encoding="UTF-8"?>\n<!-- c --><svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" viewBox="0 0 1 1" data-name="x" class="a">` +
        '<title>A &amp; B &lt;&gt; &quot;&apos;</title><desc>Text</desc><!-- more --><rect width="1" height="1" id="r" stroke-dasharray="none"/></svg>',
    );
    expect(items).toHaveLength(1);
  });

  it('reads the test logo with gradients, a clip path, transforms and a style attribute', () => {
    const drawing = readSvg(asset('logo.svg'), 'logo');
    expect(drawing).toMatchObject({ width: 200, height: 100 });
    // The ellipse is not displayed.
    expect(drawing.items).toHaveLength(5);
    const [sky, sun, arc, bar, triangle] = drawing.items;
    expect(sky!.fill).toMatchObject({ gradient: 'linear', transform: [100, 0, 0, 80, 0, 0] });
    expect(sky!.clip).toHaveLength(2);
    expect(sky!.transform).toEqual([1, 0, 0, 1, 5, 0]);
    expect(sun!.fill).toMatchObject({ gradient: 'radial', coords: [0.35, 0.35, 0, 0.5, 0.5, 0.5] });
    expect(sun!.stroke).toMatchObject({ width: 2, color: '#402000' });
    expect(arc!.stroke).toMatchObject({ width: 3, color: '#000080', cap: 'round' });
    expect(bar!.fill).toMatchObject({ gradient: 'linear', coords: [0, 80, 200, 80] });
    expect(triangle).toMatchObject({ fill: '#00aa00', fillRule: 'evenodd' });
  });
});

describe('pathBounds', () => {
  it('covers curve extrema, not control points, after the transform', () => {
    // The control points reach y = -10, the curve itself only -7.5.
    expect(pathBounds('M 0 0 C 0 -10 10 -10 10 0', [1, 0, 0, 1, 0, 0])).toEqual({ minX: 0, minY: -7.5, maxX: 10, maxY: 0 });
    expect(pathBounds('M 0 0 L 10 5', [2, 0, 0, 2, 1, 1])).toEqual({ minX: 1, minY: 1, maxX: 21, maxY: 11 });
    expect(pathBounds('', [1, 0, 0, 1, 0, 0])).toBeNull();
  });
});
