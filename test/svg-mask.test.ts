// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// SVG masks: the `mask` property through every route, the mask element and its region, luminance and alpha,
// the user space of the masked element, the refusals and the caps.

import { describe, expect, it } from 'vitest';
import { RenderError } from '../src/errors.ts';
import type { GroupShape, PathShape, Shape } from '../src/layout/items.ts';
import { readSvg } from '../src/svg.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const XLINK = 'xmlns:xlink="http://www.w3.org/1999/xlink"';
/** An SVG document with a 100 by 50 view box around `body`. */
const svg = (body: string): string => `<svg ${NS} ${XLINK} viewBox="0 0 100 50">${body}</svg>`;
const read = (body: string) => readSvg(bytes(svg(body)), 'logo');
const shapes = (body: string): Shape[] => read(body).items;
/** The one masked group the drawing makes. */
const masked = (body: string): GroupShape => {
  const items = shapes(body);
  expect(items).toHaveLength(1);
  const group = items[0]!;
  expect(group.kind).toBe('group');
  expect((group as GroupShape).mask).toBeDefined();
  return group as GroupShape;
};
const path = (shape: Shape | undefined): PathShape => {
  expect(shape?.kind).toBe('path');
  return shape as PathShape;
};

/** The reason an SVG is refused, after checking that it is ASSET_INVALID for the asset `logo`. */
const refusal = (body: string): string => {
  try {
    read(body);
  } catch (error) {
    expect(error).toBeInstanceOf(RenderError);
    const e = error as RenderError;
    expect(e.code).toBe('ASSET_INVALID');
    expect(Object.hasOwn(e.details, 'feature')).toBe(false);
    return e.details.reason as string;
  }
  throw new Error('expected the SVG to be refused');
};

const WHITE = '<mask id="m"><rect width="100" height="50" fill="white"/></mask>';
const RECT = 'x="10" y="10" width="40" height="20" fill="#c00000"';

describe('the mask property', () => {
  it('is read the same way as an attribute, in a style attribute and in a style sheet', () => {
    const drawn = [
      shapes(`${WHITE}<rect mask="url(#m)" ${RECT}/>`),
      shapes(`${WHITE}<rect style="mask: url(#m)" ${RECT}/>`),
      shapes(`${WHITE}<style>rect { stroke-width: 1 }</style><style>.a { mask: url(#m) }</style><rect class="a" ${RECT}/>`),
      shapes(`${WHITE}<style>#r { mask: url('#m') }</style><rect id="r" ${RECT}/>`),
    ];
    expect(drawn[0]).toHaveLength(1);
    expect((drawn[0]![0] as GroupShape).mask).toBeDefined();
    // The style sheet route is checked through the property table too; its selectors differ from the first rule.
    for (const result of drawn.slice(1)) expect(result).toEqual(drawn[0]);
  });

  it('accepts none, as before, through every route', () => {
    const plain = shapes(`<rect ${RECT}/>`);
    expect(shapes(`<rect mask="none" ${RECT}/>`)).toEqual(plain);
    expect(shapes(`<rect style="mask:none" ${RECT}/>`)).toEqual(plain);
    expect(shapes(`<style>rect{mask:none}</style><rect ${RECT}/>`)).toEqual(plain);
  });

  it('applies to shapes, groups and use', () => {
    expect(masked(`${WHITE}<circle cx="20" cy="20" r="10" mask="url(#m)"/>`).items).toHaveLength(1);
    expect(masked(`${WHITE}<g mask="url(#m)"><rect ${RECT}/><circle r="5"/></g>`).items).toHaveLength(2);
    expect(masked(`${WHITE}<defs><g id="p"><rect ${RECT}/></g></defs><use href="#p" mask="url(#m)"/>`).items).toHaveLength(1);
  });

  it('refuses a missing target, a target that is not a mask, and a malformed value', () => {
    expect(refusal(`<rect mask="url(#none)" ${RECT}/>`)).toBe('reference #none not found');
    expect(refusal(`<linearGradient id="g"/><rect mask="url(#g)" ${RECT}/>`)).toBe('#g is not a mask');
    expect(refusal(`${WHITE}<rect mask="#m" ${RECT}/>`)).toBe('invalid mask');
    expect(refusal(`${WHITE}<rect style="mask: url(#m) luminance" ${RECT}/>`)).toBe('invalid mask');
  });

  it('refuses a mask on the root, a symbol, a clipPath and inside one', () => {
    expect(refusal(`${WHITE}<symbol id="s" mask="url(#m)"/>`)).toBe('mask on <symbol> is not supported');
    expect(() => readSvg(bytes(`<svg ${NS} viewBox="0 0 10 10" mask="url(#m)">${WHITE}</svg>`), 'logo')).toThrow('mask on <svg> is not supported');
    expect(refusal(`${WHITE}<clipPath id="c"><rect mask="url(#m)" ${RECT}/></clipPath>`)).toBe('mask inside a clipPath is not supported');
    expect(refusal(`${WHITE}<clipPath id="c" mask="url(#m)"><rect ${RECT}/></clipPath>`)).toBe('mask on <clipPath> is not supported');
  });
});

describe('the mask element', () => {
  it('is never drawn where it stands', () => {
    expect(shapes(`${WHITE}<rect ${RECT}/>`)).toEqual(shapes(`<rect ${RECT}/>`));
    expect(shapes(`<g>${WHITE}</g><rect ${RECT}/>`)).toEqual(shapes(`<rect ${RECT}/>`));
  });

  it('reads luminance by default: the content is drawn in grey of its luminance (0.2125 R + 0.7154 G + 0.0721 B)', () => {
    const group = masked(
      `<mask id="m"><rect width="10" height="10" fill="#ff0000"/><rect width="10" height="10" fill="#00ff00" stroke="#0000ff"/><rect width="10" height="10" fill="url(#g)"/></mask>` +
        `<linearGradient id="g"><stop offset="0" stop-color="#808080"/><stop offset="1" stop-color="white" stop-opacity="0.5"/></linearGradient>` +
        `<rect mask="url(#m)" ${RECT}/>`,
    );
    expect(group.mask!.type).toBe('luminance');
    const [red, green, gradient] = group.mask!.items.map(path);
    expect(red!.fill).toBe('#363636');
    expect(green!.fill).toBe('#b6b6b6');
    expect(green!.stroke!.color).toBe('#121212');
    expect(gradient!.fill).toMatchObject({ stops: [{ color: '#808080' }, { color: '#ffffff', opacity: 0.5 }] });
  });

  it('reads alpha from mask-type as an attribute, in a style attribute or in a style sheet, keeping the colours', () => {
    const content = '<rect width="10" height="10" fill="#ff0000" fill-opacity="0.5"/>';
    for (const mask of [
      `<mask id="m" mask-type="alpha">${content}</mask>`,
      `<mask id="m" style="mask-type:alpha">${content}</mask>`,
      `<style>mask { mask-type: alpha }</style><mask id="m">${content}</mask>`,
    ]) {
      const group = masked(`${mask}<rect mask="url(#m)" ${RECT}/>`);
      expect(group.mask!.type).toBe('alpha');
      expect(path(group.mask!.items[0]).fill).toBe('#ff0000');
      expect(path(group.mask!.items[0]).fillOpacity).toBe(0.5);
    }
    expect(masked(`<mask id="m" mask-type="luminance">${content}</mask><rect mask="url(#m)" ${RECT}/>`).mask!.type).toBe('luminance');
    expect(refusal(`<mask id="m" mask-type="shape">${content}</mask><rect mask="url(#m)" ${RECT}/>`)).toBe('mask-type shape is not supported');
  });

  it('draws the content in the user space of the masked element, its own transform included', () => {
    const group = masked(
      `<mask id="m" maskUnits="userSpaceOnUse"><rect width="10" height="10" fill="white" transform="scale(2)"/></mask>` +
        `<g transform="translate(5, 0)"><rect mask="url(#m)" transform="translate(10, 20)" ${RECT}/></g>`,
    );
    expect(path(group.items[0]).transform).toEqual([1, 0, 0, 1, 15, 20]);
    expect(path(group.mask!.items[0]).transform).toEqual([2, 0, 0, 2, 15, 20]);
  });

  it('inherits the properties of the mask element and its ancestors into the content', () => {
    const group = masked(`<g fill="#ffffff"><mask id="m" stroke="#000000"><rect width="10" height="10"/></mask></g><rect mask="url(#m)" ${RECT}/>`);
    const content = path(group.mask!.items[0]);
    expect(content.fill).toBe('#ffffff');
    expect(content.stroke!.color).toBe('#000000');
  });

  it('clips the content to the mask region: by default -10 % to 120 % of the bounding box', () => {
    const group = masked(`${WHITE}<rect mask="url(#m)" ${RECT}/>`);
    // The masked rect is 40 by 20 at 10, 10: the region is 6, 8 to 54, 32, in the content's own coordinates.
    expect(path(group.mask!.items[0]).clip).toEqual([{ d: 'M 6 8 L 54 8 L 54 32 L 6 32 Z', rule: 'nonzero' }]);
  });

  it('reads a region in bounding-box units as fractions or percentages, and in user space as lengths or percentages of the drawing', () => {
    const clipOf = (attrs: string): unknown =>
      path(masked(`<mask id="m" ${attrs}><rect width="100" height="50" fill="white"/></mask><rect mask="url(#m)" ${RECT}/>`).mask!.items[0]).clip;
    expect(clipOf('x="0" y="0.5" width="0.5" height="50%"')).toEqual([{ d: 'M 10 20 L 30 20 L 30 30 L 10 30 Z', rule: 'nonzero' }]);
    expect(clipOf('maskUnits="userSpaceOnUse" x="5" y="5px" width="50%" height="10"')).toEqual([
      { d: 'M 5 5 L 55 5 L 55 15 L 5 15 Z', rule: 'nonzero' },
    ]);
    expect(clipOf('maskUnits="userSpaceOnUse"')).toEqual([{ d: 'M -10 -5 L 110 -5 L 110 55 L -10 55 Z', rule: 'nonzero' }]);
  });

  it('takes the bounding box of a group from what it draws, in its own coordinates', () => {
    const group = masked(`${WHITE}<g mask="url(#m)" transform="scale(2)"><rect width="10" height="10"/><rect x="40" y="20" width="10" height="10"/></g>`);
    expect(path(group.mask!.items[0]).clip).toEqual([{ d: 'M -5 -3 L 55 -3 L 55 33 L -5 33 Z', rule: 'nonzero' }]);
  });

  it('draws nothing for a mask without content, or an element that draws nothing', () => {
    expect(shapes(`<mask id="m"/><rect mask="url(#m)" ${RECT}/>`)).toEqual([]);
    expect(shapes(`<mask id="m"><rect width="10" height="10" fill="none"/></mask><rect mask="url(#m)" ${RECT}/>`)).toEqual([]);
    expect(shapes(`${WHITE}<rect mask="url(#m)" x="10" y="10" width="40" height="20" fill="none"/>`)).toEqual([]);
  });

  it('takes opacity, gradients, clip paths and use in the content, and opacity on the masked element', () => {
    const group = masked(
      `<clipPath id="c"><rect width="50" height="50"/></clipPath><linearGradient id="g"><stop stop-color="white"/><stop offset="1" stop-color="black"/></linearGradient>` +
        `<defs><circle id="d" r="5" fill="white"/></defs>` +
        `<mask id="m"><g opacity="0.5"><rect width="100" height="50" fill="url(#g)"/><rect width="10" height="10" fill="white" stroke="white"/></g><use href="#d" clip-path="url(#c)"/></mask>` +
        `<g mask="url(#m)" opacity="0.5"><rect ${RECT}/><circle r="5"/></g>`,
    );
    expect(group.opacity).toBe(0.5);
    // A shape with one paint takes its own opacity into that paint, inside the masked group.
    const shape = masked(`${WHITE}<rect mask="url(#m)" opacity="0.5" ${RECT}/>`);
    expect(shape.opacity).toBe(1);
    expect(path(shape.items[0]).fillOpacity).toBe(0.5);
    expect(group.mask!.items.map((s) => s.kind)).toEqual(['group', 'path']);
    expect(path(group.mask!.items[1]).clip).toHaveLength(2);
  });

  it('refuses content units in bounding-box units, other units and a region of no size', () => {
    const use = `<rect mask="url(#m)" ${RECT}/>`;
    expect(refusal(`<mask id="m" maskContentUnits="objectBoundingBox"/>${use}`)).toBe('maskContentUnits objectBoundingBox is not supported');
    expect(refusal(`<mask id="m" maskContentUnits="strokeBox"/>${use}`)).toBe('maskContentUnits strokeBox is not supported');
    expect(refusal(`<mask id="m" maskUnits="viewport"/>${use}`)).toBe('maskUnits viewport is not supported');
    expect(refusal(`<mask id="m" width="0"/>${use}`)).toBe('a mask region of zero or negative size is not supported');
    expect(refusal(`<mask id="m" height="-1"/>${use}`)).toBe('a mask region of zero or negative size is not supported');
    expect(refusal(`<mask id="m" x="1mm"/>${use}`)).toBe('the unit in "1mm" is not supported');
  });

  it('refuses a bounding-box region on an element with an empty bounding box', () => {
    expect(refusal(`${WHITE}<line x1="0" y1="10" x2="50" y2="10" stroke="black" mask="url(#m)"/>`)).toBe(
      'a mask in objectBoundingBox units on an element with an empty bounding box is not supported',
    );
    expect(shapes(`<mask id="m" maskUnits="userSpaceOnUse"><rect width="100" height="50" fill="white"/></mask><line x2="50" stroke="black" mask="url(#m)"/>`)).toHaveLength(1);
  });

  it('refuses transform, clip-path and opacity on the mask element, and a mask on it', () => {
    const use = `<rect mask="url(#m)" ${RECT}/>`;
    expect(refusal(`<mask id="m" transform="scale(2)"/>${use}`)).toBe('transform on mask is not supported');
    expect(refusal(`<clipPath id="c"/><mask id="m" clip-path="url(#c)"/>${use}`)).toBe('clip-path on mask is not supported');
    expect(refusal(`<mask id="m" opacity="0.5"/>${use}`)).toBe('opacity on mask is not supported');
    expect(shapes(`<mask id="m" opacity="1"/>${use}`)).toEqual([]);
    expect(refusal(`<mask id="n"/><mask id="m" mask="url(#n)"/>${use}`)).toBe('mask on a mask element is not supported');
  });

  it('refuses a mask inside mask content, directly, deeper, or through use, and so every cycle through masks', () => {
    const use = `<rect mask="url(#m)" ${RECT}/>`;
    const inner = '<mask id="n"><rect width="1" height="1" fill="white"/></mask>';
    expect(refusal(`${inner}<mask id="m"><rect mask="url(#n)" width="1" height="1"/></mask>${use}`)).toBe('mask inside a mask is not supported');
    expect(refusal(`${inner}<mask id="m"><g><g><rect mask="url(#n)" width="1" height="1"/></g></g></mask>${use}`)).toBe('mask inside a mask is not supported');
    expect(refusal(`${inner}<defs><g id="p"><rect mask="url(#n)" width="1" height="1"/></g></defs><mask id="m"><use href="#p"/></mask>${use}`)).toBe(
      'mask inside a mask is not supported',
    );
    // The masked element itself, through use: a cycle.
    expect(refusal(`<mask id="m"><use href="#r"/></mask><rect id="r" mask="url(#m)" ${RECT}/>`)).toBe('mask inside a mask is not supported');
    expect(refusal(`<mask id="m"><use href="#g"/></mask><g id="g"><rect mask="url(#m)" ${RECT}/></g>`)).toBe('mask inside a mask is not supported');
    // A mask element inside mask content is not drawn there, so it is no mask inside a mask.
    expect(masked(`<mask id="m"><mask id="n"><rect width="1" height="1"/></mask><rect width="9" height="9" fill="white"/></mask>${use}`).mask!.items).toHaveLength(1);
    // Every mask element is checked, used or not.
    expect(refusal(`${inner}<mask id="u"><rect mask="url(#n)" width="1" height="1"/></mask><rect ${RECT}/>`)).toBe('mask inside a mask is not supported');
  });
});

describe('long and odd values', () => {
  const long = 'a'.repeat(400_000);
  const shown = `${'a'.repeat(64)}…`;
  const use = `<rect mask="url(#m)" ${RECT}/>`;

  it('refuses long values quickly, echoing at most 64 characters, through every route', () => {
    // mask and mask-type are properties: past 4,096 characters the value is refused before it is read;
    // up to that, the reason repeats 64. The mask element's attributes are not properties.
    const near = 'a'.repeat(4_000);
    const cases: [string, string][] = [
      [`<mask id="m" maskUnits="${long}"/>${use}`, `maskUnits ${shown} is not supported`],
      [`<mask id="m" maskContentUnits="${long}"/>${use}`, `maskContentUnits ${shown} is not supported`],
      [`<mask id="m" mask-type="${long}"/>${use}`, 'the value of mask-type is longer than 4096 characters'],
      [`<mask id="m" style="mask-type: ${long}"/>${use}`, 'the value of mask-type is longer than 4096 characters'],
      [`<style>mask { mask-type: ${long.slice(0, 60_000)} }</style><mask id="m"/>${use}`, 'the value of mask-type is longer than 4096 characters'],
      [`<mask id="m" mask-type="${near}"/>${use}`, `mask-type ${shown} is not supported`],
      [`<mask id="m" style="mask-type: ${near}"/>${use}`, `mask-type ${shown} is not supported`],
      [`<style>mask { mask-type: ${near} }</style><mask id="m"/>${use}`, `mask-type ${shown} is not supported`],
      [`<mask id="m" x="${'1'.repeat(400_000)}"/>${use}`, `invalid number "${'1'.repeat(64)}…"`],
      [`<mask id="m" height="1${' '.repeat(400_000)}x"/>${use}`, `invalid number "1${' '.repeat(63)}…"`],
      [`${WHITE}<rect mask="url(#m)${' '.repeat(400_000)}x" ${RECT}/>`, 'the value of mask is longer than 4096 characters'],
      [`${WHITE}<rect mask="url(#m)${' '.repeat(4_000)}x" ${RECT}/>`, 'invalid mask'],
      [`${WHITE}<rect style="mask: url(#${long})" ${RECT}/>`, 'the value of mask is longer than 4096 characters'],
      [`${WHITE}<rect style="mask: url(#${near})" ${RECT}/>`, `reference #${shown} not found`],
      [`${WHITE}<style>rect { mask: url(${' '.repeat(4_000)}#m) x }</style><rect ${RECT}/>`, 'invalid mask'],
    ];
    for (const [body, reason] of cases) {
      const started = performance.now();
      expect(refusal(body)).toBe(reason);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });

  it('takes a number of the mask region of 64 characters, not 65', () => {
    const number = (length: number): string => `${'0'.repeat(length - 2)}.5`;
    expect(masked(`<mask id="m" x="${number(64)}"><rect width="100" height="50" fill="white"/></mask>${use}`).mask).toBeDefined();
    expect(refusal(`<mask id="m" x="${number(65)}"/>${use}`)).toBe(`invalid number "${number(65).slice(0, 64)}…"`);
  });

    it('reads keywords case-sensitively', () => {
    expect(refusal(`<mask id="m" maskUnits="UserSpaceOnUse"/>${use}`)).toBe('maskUnits UserSpaceOnUse is not supported');
    expect(refusal(`<mask id="m" maskContentUnits="userspaceonuse"/>${use}`)).toBe('maskContentUnits userspaceonuse is not supported');
    expect(refusal(`<mask id="m" mask-type="Alpha"/>${use}`)).toBe('mask-type Alpha is not supported');
    expect(refusal(`${WHITE}<rect mask="URL(#m)" ${RECT}/>`)).toMatch(/^(invalid mask|only same-document references url\(#id\) are supported)$/);
    expect(refusal(`${WHITE}<rect mask="None" ${RECT}/>`)).toBe('invalid mask');
  });

  it('reads url() with quotes and spaces as other references are read', () => {
    for (const value of ['url(#m)', 'url( #m )', "url('#m')", 'url("#m")', '  url(#m)  ']) {
      expect(masked(`${WHITE}<rect mask='${value.replace(/'/g, '&apos;')}' ${RECT}/>`).mask).toBeDefined();
    }
    // Some are refused earlier, by the check every attribute gets for references.
    for (const value of ['url(#m', 'url(m)', "url('#m)", 'url(#m m)', 'url()', 'url(#)', 'url(#m))']) {
      expect(refusal(`${WHITE}<rect mask="${value}" ${RECT}/>`)).toMatch(/^(invalid mask|only same-document references url\(#id\) are supported)$/);
    }
  });
});

describe('x and y of a use move its clip path and mask with it', () => {
  // SVG 2: x and y are one more translation of the use element, after its own transform.
  const defs =
    '<defs><g id="pair"><rect width="20" height="20" fill="#c00000"/><circle cx="25" cy="10" r="10" fill="navy"/></g></defs>' +
    '<clipPath id="c"><rect x="5" y="5" width="20" height="10"/></clipPath>';
  const masks = {
    bbox: '<mask id="m" x="0.1" y="0" width="0.5" height="1"><rect width="100" height="50" fill="white"/></mask>',
    user: '<mask id="m" maskUnits="userSpaceOnUse" x="5" y="0" width="20" height="50"><rect width="100" height="50" fill="white"/></mask>',
  };
  const effects = { mask: 'mask="url(#m)"', clip: 'clip-path="url(#c)"', both: 'mask="url(#m)" clip-path="url(#c)"' };
  const transforms = ['', 'transform="rotate(10) scale(1.5)"'];
  for (const [units, mask] of Object.entries(masks)) {
    for (const [effect, attrs] of Object.entries(effects)) {
      for (const transform of transforms) {
        it(`draws a use with x and y and ${effect} (${units} units${transform ? ', its own transform' : ''}) as a translated use`, () => {
          const moved = shapes(`${defs}${mask}<use href="#pair" x="30" y="7" ${transform} ${attrs}/>`);
          const translated = shapes(`${defs}${mask}<use href="#pair" transform="${transform ? 'rotate(10) scale(1.5) ' : ''}translate(30 7)" ${attrs}/>`);
          expect(moved).toEqual(translated);
        });
      }
    }
  }

  it('does the same for a use inside a transformed group', () => {
    const inside = (use: string): Shape[] => shapes(`${defs}${masks.bbox}<g transform="translate(3 4) rotate(5)">${use}</g>`);
    expect(inside('<use href="#pair" x="30" y="7" mask="url(#m)" clip-path="url(#c)"/>')).toEqual(
      inside('<use href="#pair" transform="translate(30 7)" mask="url(#m)" clip-path="url(#c)"/>'),
    );
  });
});

describe('inherit, and masks inside clip paths through use', () => {
  it('refuses inherit for mask and clip-path, through every route', () => {
    for (const name of ['mask', 'clip-path']) {
      expect(refusal(`${WHITE}<g ${name}="url(#m)"><rect ${name}="inherit" ${RECT}/></g>`.replace(`${name}="url(#m)"`, name === 'mask' ? 'mask="url(#m)"' : ''))).toBe(`${name} inherit is not supported`);
      expect(refusal(`${WHITE}<rect style="${name}: inherit" ${RECT}/>`)).toBe(`${name} inherit is not supported`);
      expect(refusal(`${WHITE}<style>rect { ${name}: inherit }</style><rect ${RECT}/>`)).toBe(`${name} inherit is not supported`);
    }
  });

  it('refuses a masked shape drawn through use inside a clip path', () => {
    expect(refusal(`${WHITE}<rect id="r" mask="url(#m)" ${RECT}/><clipPath id="c"><use href="#r"/></clipPath><rect clip-path="url(#c)" ${RECT}/>`)).toBe(
      'mask inside a clipPath is not supported',
    );
  });
});

describe('bounds on masks', () => {
  const content = '<rect width="10" height="10" fill="white"/>';
  it('takes 64 mask elements, not 65', () => {
    const masks = (n: number): string => Array.from({ length: n }, (_, k) => `<mask id="m${k}">${content}</mask>`).join('');
    expect(shapes(`${masks(64)}<rect mask="url(#m63)" ${RECT}/>`)).toHaveLength(1);
    expect(refusal(`${masks(65)}<rect ${RECT}/>`)).toBe('more than 64 mask elements');
  });

  it('takes 256 uses of masks, not 257, counted where they are drawn', () => {
    expect(shapes(`<mask id="m">${content}</mask>${`<rect mask="url(#m)" ${RECT}/>`.repeat(256)}`)).toHaveLength(256);
    expect(refusal(`<mask id="m">${content}</mask>${`<rect mask="url(#m)" ${RECT}/>`.repeat(257)}`)).toBe('more than 256 mask uses');
    expect(refusal(`<mask id="m">${content}</mask><defs><rect id="r" mask="url(#m)" ${RECT}/></defs>${'<use href="#r"/>'.repeat(257)}`)).toBe(
      'more than 256 mask uses',
    );
  });

  it('counts a masked element as one transparency group of the 256, whatever its opacity', () => {
    expect(shapes(`<mask id="m">${content}</mask>${`<rect mask="url(#m)" ${RECT}/>`.repeat(128)}${'<g opacity="0.5"><rect width="1" height="1"/><circle r="1"/></g>'.repeat(128)}`)).toHaveLength(256);
    expect(refusal(`<mask id="m">${content}</mask>${`<rect mask="url(#m)" ${RECT}/>`.repeat(128)}${'<g opacity="0.5"><rect width="1" height="1"/><circle r="1"/></g>'.repeat(129)}`)).toBe(
      'more than 256 transparency groups',
    );
  });

  it('counts the groups of mask content once per use, and nests a masked group above its content and its mask', () => {
    const grouped = '<g opacity="0.5"><rect width="9" height="9" fill="white"/><circle r="1" fill="white"/></g>';
    // 85 uses, each a masked group with two groups in its mask: 255 groups; one more use passes 256.
    expect(shapes(`<mask id="m">${grouped}${grouped}</mask>${`<rect mask="url(#m)" ${RECT}/>`.repeat(85)}`)).toHaveLength(85);
    expect(refusal(`<mask id="m">${grouped}${grouped}</mask>${`<rect mask="url(#m)" ${RECT}/>`.repeat(86)}`)).toBe('more than 256 transparency groups');
    const nested = (depth: number): string => `${'<g opacity="0.5"><circle r="1" fill="white"/>'.repeat(depth)}<rect width="9" height="9" fill="white"/>${'</g>'.repeat(depth)}`;
    expect(shapes(`<mask id="m">${nested(7)}</mask><rect mask="url(#m)" ${RECT}/>`)).toHaveLength(1);
    expect(refusal(`<mask id="m">${nested(8)}</mask><rect mask="url(#m)" ${RECT}/>`)).toBe('transparency groups nested deeper than 8 levels');
  });

  it('counts mask content against the 20,000 elements once per use, before anything is expanded', () => {
    const big = `<mask id="m">${'<rect width="1" height="1" fill="white"/>'.repeat(4_000)}</mask>`;
    expect(shapes(`${big}${`<rect mask="url(#m)" ${RECT}/>`.repeat(3)}`)).toHaveLength(3);
    expect(refusal(`${big}${`<rect mask="url(#m)" ${RECT}/>`.repeat(5)}`)).toBe('more than 20000 elements after use elements are expanded');
  });

  it('charges the segments of mask content to the drawing once per use', () => {
    const d = `M 0 0 ${'L 1 1 '.repeat(9_998)}Z`;
    const mask = `<mask id="m" maskUnits="userSpaceOnUse"><path d="${d}" fill="white"/></mask>`;
    const one = read(`${mask}<rect mask="url(#m)" ${RECT}/>`);
    const plain = read(`<rect ${RECT}/>`);
    // The mask's path (10,000 segments) and its region (5) on top of the rect.
    expect(one.segments).toBe(plain.segments + 10_000 + 5);
    expect(refusal(`${mask}${`<rect mask="url(#m)" ${RECT}/>`.repeat(50)}`)).toBe('the drawing is too complex');
  });

  it('charges the bounding box of a bounding-box region: the segments of what is masked, once more', () => {
    const d = `M 0 0 ${'L 1 1 '.repeat(9_998)}Z`;
    const uses = (n: number, units = ''): string =>
      `<mask id="m" ${units}><rect width="9" height="9" fill="white"/></mask><defs><path id="p" d="${d}" fill="red"/></defs>${'<use href="#p" mask="url(#m)"/>'.repeat(n)}`;
    // Each use: 10,000 drawn, 10,000 read again for the bounding box, 10 for the mask's rect and its region.
    expect(shapes(uses(24))).toHaveLength(24);
    expect(refusal(uses(25))).toBe('the drawing is too complex');
    expect(shapes(uses(25, 'maskUnits="userSpaceOnUse"'))).toHaveLength(25);
  });
});
