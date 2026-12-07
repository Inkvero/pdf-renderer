// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The closed table of the properties the SVG reader knows. The same table serves presentation attributes,
// the inline `style` attribute and style sheets: a property is applied, ignored by name because it cannot
// change what is drawn, accepted only at its initial value, or refused.

/** Properties that change the drawing; their values are read and checked by the reader. */
export const APPLIED = new Set([
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'clip-path',
  'clip-rule',
  'display',
  'visibility',
  'opacity',
  'stop-color',
  'stop-opacity',
  // What currentColor stands for.
  'color',
  // Read per element: `visible` everywhere, any keyword on the root, `use` and `symbol` (see the reader).
  'overflow',
  // On shapes, groups and use; `mask-type` is read on mask elements and changes nothing elsewhere.
  'mask',
  'mask-type',
]);

/**
 * Applied properties that SVG and CSS do not inherit. For them `inherit` means the parent's value, which the
 * reader does not take, so it is refused. `display` is left out: a parent that is not displayed hides its
 * content anyway, so taking the initial value draws the same.
 */
export const NOT_INHERITED = new Set(['opacity', 'stop-color', 'stop-opacity', 'overflow', 'clip-path', 'mask', 'mask-type']);

/** Properties that only affect text, rendering hints or interaction: no text is drawn and hints change nothing. */
const IGNORED = new Set([
  'enable-background',
  'xml:space',
  'shape-rendering',
  'text-rendering',
  'image-rendering',
  'color-rendering',
  'color-interpolation',
  'font',
  'letter-spacing',
  'word-spacing',
  'line-height',
  'inline-size',
  'white-space',
  'writing-mode',
  'direction',
  'dominant-baseline',
  'alignment-baseline',
  'baseline-shift',
  'kerning',
  'unicode-bidi',
  'glyph-orientation-horizontal',
  'glyph-orientation-vertical',
  'pointer-events',
  'cursor',
]);

/** Name prefixes of ignored properties: text properties, custom properties and those of editors and browsers. */
const IGNORED_PREFIXES = ['font-', 'text-', '--', '-inkscape-', '-webkit-', '-moz-', '-ms-'];

/** Properties accepted only at their initial value (compared in lower case). */
const DEFAULT_ONLY: Record<string, readonly string[]> = {
  'stroke-dasharray': ['none'],
  'stroke-dashoffset': ['0', '0px'],
  marker: ['none'],
  'marker-start': ['none'],
  'marker-mid': ['none'],
  'marker-end': ['none'],
  'paint-order': ['normal'],
  'mix-blend-mode': ['normal'],
  isolation: ['auto'],
  filter: ['none'],
  'vector-effect': ['none'],
};

/**
 * The presentation attributes of SVG 1.1 and SVG 2: an attribute of this name is a property and goes through
 * the table. Any other attribute is not a property.
 */
export const PRESENTATION_ATTRIBUTES = new Set([
  ...APPLIED,
  ...IGNORED,
  ...Object.keys(DEFAULT_ONLY),
  'font-family',
  'font-size',
  'font-size-adjust',
  'font-stretch',
  'font-style',
  'font-variant',
  'font-weight',
  'text-anchor',
  'text-decoration',
  'text-overflow',
  'clip',
  'color-interpolation-filters',
  'color-profile',
  'flood-color',
  'flood-opacity',
  'lighting-color',
  'mask-type',
  'solid-color',
  'solid-opacity',
  'transform-origin',
]);

export type PropertyKind = 'applied' | 'ignored' | 'default' | 'unknown';

/** How the table treats a property, by its name in lower case. */
export function propertyKind(name: string): PropertyKind {
  if (APPLIED.has(name)) return 'applied';
  if (Object.hasOwn(DEFAULT_ONLY, name)) return 'default';
  if (IGNORED.has(name) || IGNORED_PREFIXES.some((prefix) => name.startsWith(prefix))) return 'ignored';
  return 'unknown';
}

/** Whether `value` is the initial value of a property accepted only there (`inherit` is too). */
export function isDefaultValue(name: string, value: string): boolean {
  const lower = value.trim().toLowerCase();
  if (lower === 'inherit') return true;
  if (name === 'stroke-dashoffset' && isZero(lower)) return true;
  return DEFAULT_ONLY[name]!.includes(lower);
}

/** A zero length: a sign, zeros with at most one decimal point, and `px`, in one pass over the text. */
function isZero(text: string): boolean {
  const end = text.endsWith('px') ? text.length - 2 : text.length;
  let zeros = 0;
  let points = 0;
  for (let at = text[0] === '+' || text[0] === '-' ? 1 : 0; at < end; at += 1) {
    if (text[at] === '0') zeros += 1;
    else if (text[at] === '.') points += 1;
    else return false;
  }
  return zeros > 0 && points <= 1;
}
