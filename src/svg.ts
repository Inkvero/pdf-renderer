// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A strict reader for a small subset of SVG, for logos and similar drawings supplied by users.
//
// The reader works only on the bytes it is given. It has no access to files, URLs or the network: nothing
// here imports such an API, there is no XML library underneath, no DOCTYPE or entity is ever expanded,
// and every reference must point to an element of the same document (`url(#id)`, and `#id` for `use`).
// Work is bounded by the input size, the element count (also once `use` is expanded, counted before), the
// nesting depth, the size of style sheets and the number of path segments produced.

import { RenderError } from './errors.ts';
import { sameClip } from './layout/items.ts';
import type { GroupShape, Paint, PathShape, PathStroke, Shape, SvgDrawing } from './layout/items.ts';
import { IDENTITY, formatPath, invert, multiply, pathBounds, transformPath } from './path.ts';
import type { Bounds, Matrix, PathCommand } from './path.ts';
import { NOT_INHERITED, PRESENTATION_ATTRIBUTES, isDefaultValue, propertyKind } from './svg-properties.ts';
import { MAX_MASK_USES, MAX_MASKS, drawnBounds, maskRegion, readMaskReference, readMaskSettings, readMaskType, toLuminance } from './svg-mask.ts';
import type { MaskSettings } from './svg-mask.ts';
import { Refused, elementFeature, propertyFeature, refuse, shown } from './svg-refusal.ts';
import { StyleIndex, parseStyleAttribute, parseStyleSheet } from './svg-style.ts';

const MAX_BYTES = 512 * 1024;
const MAX_ELEMENTS = 20_000;
const MAX_DEPTH = 64;
/** Larger numbers, in the input or after transforms, are refused. */
const MAX_NUMBER = 1e7;
/** The smallest and the largest width and height of a drawing, in its own units. */
const MIN_SIZE = 0.01;
const MAX_SIZE = 100_000;
/** Path segments the drawing may produce, clip paths and gradient stops counted once per shape they are used by. */
const MAX_SEGMENTS = 500_000;
/** Stops a gradient may have; each use of a gradient also charges its stops to the segment budget. */
const MAX_STOPS = 256;
/** Gradient stops a drawing may use in all, each stop counted once per fill or stroke that uses it. */
const MAX_STOPS_USED = 2_000;
/**
 * The longest value of one property declaration, in characters, checked before the value is read: as a
 * presentation attribute, in a style attribute or in a style sheet.
 */
const MAX_VALUE = 4_096;
/** References from a gradient to the gradients it inherits from, followed one after another. */
const MAX_GRADIENT_REFERENCES = 8;
/** Style elements, and the UTF-8 bytes of their text in all. */
const MAX_STYLE_ELEMENTS = 8;
const MAX_STYLE_BYTES = 64 * 1024;
/** Classes in the `class` attribute of one element. */
const MAX_CLASSES = 16;
/** `use` elements inside the content of a `use` element, counted from the outermost. */
const MAX_USE_DEPTH = 8;
/**
 * Elements nested inside one another once every `use` is replaced by what it draws and every masked element
 * by its mask's content, the root counted: what the drawing walk recurses through, so it stays well inside
 * a small stack.
 */
const MAX_EXPANDED_DEPTH = 128;
/** Transparency groups a drawing makes, and how deep they may be nested in one another. */
const MAX_GROUPS = 256;
const MAX_GROUP_DEPTH = 8;
/** 4/3 (sqrt 2 - 1): control point distance for a quarter circle drawn as one cubic curve. */
const KAPPA = 0.5522847498307936;

const XLINK = 'http://www.w3.org/1999/xlink';
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'title', 'desc', 'style', 'use', 'symbol', 'mask',
  ...SHAPES,
]);
/**
 * Containers whose content is never drawn where it stands; a `symbol` is drawn only through `use`, a `mask`
 * only as the mask of an element.
 */
const NOT_DRAWN = new Set(['defs', 'linearGradient', 'radialGradient', 'clipPath', 'title', 'desc', 'stop', 'style', 'symbol', 'mask']);
/** The elements a `mask` property may apply to. */
const MASKABLE = new Set(['g', 'use', ...SHAPES]);
const BASIC_COLOURS: Record<string, string> = {
  black: '#000000', silver: '#c0c0c0', gray: '#808080', white: '#ffffff', maroon: '#800000', red: '#ff0000',
  purple: '#800080', fuchsia: '#ff00ff', green: '#008000', lime: '#00ff00', olive: '#808000', yellow: '#ffff00',
  navy: '#000080', blue: '#0000ff', teal: '#008080', aqua: '#00ffff',
};
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;

/**
 * Reads an SVG drawing. Throws `RenderError('ASSET_INVALID', ..., { asset, reason })` for anything outside the
 * subset. `checkpoint` is called for every piece of markup read and every element checked and drawn, and may
 * throw to stop.
 */
export function readSvg(data: Uint8Array, asset: string, checkpoint: () => void = () => {}): SvgDrawing {
  try {
    return read(data, checkpoint);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const details = { asset, reason: error.reason, ...(error.feature !== undefined ? { feature: error.feature } : {}) };
    throw new RenderError('ASSET_INVALID', `asset "${asset}": ${error.reason}`, details);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Tokenizer and tree

interface Element {
  name: string;
  attrs: Map<string, string>;
  children: Element[];
  props?: Props;
}

const NAME = /[A-Za-z_][\w.:-]*/y;
const SPACE = /\s*/y;

const PREDEFINED = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

/**
 * The character of a numeric reference (`&#N;` or `&#xH;`, given without `&#` and `;`). Only characters
 * XML allows are accepted: no 0, no other control besides tab, line feed and carriage return, no
 * surrogates, no U+FFFE or U+FFFF, nothing above U+10FFFF.
 */
function characterReference(digits: string, terminated: boolean): string {
  const m = /^(?:x([0-9A-Fa-f]{1,8})|([0-9]{1,8}))$/.exec(digits);
  const code = m ? (m[1] !== undefined ? parseInt(m[1], 16) : parseInt(m[2]!, 10)) : -1;
  const allowed =
    code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff);
  if (!terminated || !allowed) return refuse('invalid character reference');
  return String.fromCodePoint(code);
}

/** Replaces the five predefined entity references and numeric character references; refuses every other reference. */
function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&([^;&\s<]*);?/g, (match, name: string) => {
    if (name.startsWith('#')) return characterReference(name.slice(1), match.endsWith(';'));
    const value = PREDEFINED.get(name);
    if (value !== undefined && match.endsWith(';')) return value;
    if (/^[A-Za-z_][\w.-]*$/.test(name) && match.endsWith(';')) return refuse(`entity reference &${shown(name)}; is not supported`);
    return refuse('invalid entity reference');
  });
}

/** The elements that may name another element of the file with `href` or `xlink:href`. */
const REFERRING = new Set(['use', 'linearGradient', 'radialGradient']);

/** A same-document reference as `use` and gradients take it: `#` and an id, nothing else. */
const LOCAL_REFERENCE = /^#([^\s#'"()]+)$/;

/**
 * Refuses the attribute names and values that could reach outside the document or run code. Only `href`
 * and `xlink:href` of a `use` or gradient element may name an address, and only one in the same document
 * (`#id`).
 */
function checkAttribute(element: string, name: string, value: string, namespaces: Map<string, string>): void {
  const colon = name.indexOf(':');
  const prefix = colon >= 0 ? name.slice(0, colon) : '';
  const local = colon >= 0 ? name.slice(colon + 1) : name;
  const xlinkPrefix = prefix !== '' && (prefix === 'xlink' || namespaces.get(prefix) === XLINK);
  const useHref =
    REFERRING.has(element) && (name === 'href' || (name === 'xlink:href' && (namespaces.get('xlink') ?? XLINK) === XLINK));
  if (useHref) {
    if (!LOCAL_REFERENCE.test(value.trim())) refuse('only same-document references #id are supported');
  } else if (/^on/i.test(local) || local.toLowerCase() === 'href' || xlinkPrefix) {
    refuse(`attribute ${shown(name)} is not supported`);
  }
  const lower = value.toLowerCase();
  if (lower.includes('javascript:')) refuse('javascript: is not supported');
  if (lower.includes('data:')) refuse('data: is not supported');
  checkUrls(value);
}

/** Refuses a `url()` anywhere in the text that is not a same-document reference `url(#id)`. */
function checkUrls(value: string): void {
  const lower = value.toLowerCase();
  for (let at = lower.indexOf('url('); at >= 0; at = lower.indexOf('url(', at + 4)) {
    const reference = /url\(\s*(['"]?)#[^'"()\s]+\1\s*\)/y;
    reference.lastIndex = at;
    if (!reference.test(value)) refuse('only same-document references url(#id) are supported');
  }
}

/** The document: its root and the text of its style elements, in document order. */
interface Tree {
  root: Element;
  sheets: string[];
}

/**
 * Parses the document into a tree of the accepted elements; `ids` gets the first element of each id. The
 * text of style elements is kept, checked for references like an attribute value.
 */
function parseTree(text: string, ids: Map<string, Element>, checkpoint: () => void): Tree {
  let pos = 0;
  if (/^<\?xml[\s?]/.test(text)) {
    const end = text.indexOf('?>');
    if (end < 0) refuse('malformed XML declaration');
    pos = end + 2;
  }
  const stack: { element: Element; namespaces: Map<string, string> }[] = [];
  let root: Element | undefined;
  let count = 0;
  let masks = 0;
  const sheets: string[] = [];
  let styleBytes = 0;

  const readName = (): string => {
    NAME.lastIndex = pos;
    const m = NAME.exec(text);
    if (!m) return refuse('malformed tag');
    pos = NAME.lastIndex;
    return m[0];
  };
  const skipSpace = (): boolean => {
    SPACE.lastIndex = pos;
    SPACE.exec(text);
    const moved = SPACE.lastIndex > pos;
    pos = SPACE.lastIndex;
    return moved;
  };

  while (pos < text.length) {
    checkpoint();
    const lt = text.indexOf('<', pos);
    const chunk = text.slice(pos, lt < 0 ? text.length : lt);
    if (chunk !== '') {
      // Text is never drawn; it is checked for references and must not stand outside the root.
      if (stack.length === 0 && chunk.trim() !== '') refuse(root ? 'content after the root element' : 'the root element must be <svg>');
      const decoded = decodeEntities(chunk);
      if (stack[stack.length - 1]?.element.name === 'style') {
        styleBytes += new TextEncoder().encode(decoded).length;
        if (styleBytes > MAX_STYLE_BYTES) refuse('style sheets larger than 64 KB');
        sheets[sheets.length - 1] += decoded;
      }
    }
    if (lt < 0) break;
    pos = lt;
    if (text.startsWith('<!--', pos)) {
      const end = text.indexOf('-->', pos + 4);
      if (end < 0) refuse('unclosed comment');
      pos = end + 3;
    } else if (text.startsWith('<![CDATA[', pos)) {
      refuse('CDATA sections are not supported');
    } else if (/^<!doctype/i.test(text.slice(pos, pos + 9))) {
      refuse('DOCTYPE is not supported');
    } else if (text.startsWith('<!ENTITY', pos)) {
      refuse('entity declarations are not supported');
    } else if (text.startsWith('<!', pos)) {
      refuse('markup declarations are not supported');
    } else if (text.startsWith('<?', pos)) {
      refuse('processing instructions are not supported');
    } else if (text.startsWith('</', pos)) {
      pos += 2;
      const name = readName();
      skipSpace();
      if (text[pos] !== '>') refuse('malformed tag');
      pos += 1;
      const open = stack.pop();
      if (!open || open.element.name !== name) refuse(`mismatched closing tag </${shown(name)}>`);
    } else {
      pos += 1;
      if (root && stack.length === 0) refuse('content after the root element');
      const name = readName();
      if (stack[stack.length - 1]?.element.name === 'style') refuse('elements inside <style> are not supported');
      if (!root && name !== 'svg') refuse('the root element must be <svg>');
      if (root && name === 'svg') refuse('nested <svg> is not supported');
      if (!ELEMENTS.has(name)) refuse(`element <${shown(name)}> is not supported`, elementFeature(name));
      count += 1;
      if (count > MAX_ELEMENTS) refuse(`more than ${MAX_ELEMENTS} elements`);
      if (name === 'mask' && ++masks > MAX_MASKS) refuse(`more than ${MAX_MASKS} mask elements`);
      if (stack.length + 1 > MAX_DEPTH) refuse(`nested deeper than ${MAX_DEPTH} levels`);

      const attrs = new Map<string, string>();
      let selfClosing = false;
      for (;;) {
        const spaced = skipSpace();
        if (text.startsWith('/>', pos)) {
          selfClosing = true;
          pos += 2;
          break;
        }
        if (text[pos] === '>') {
          pos += 1;
          break;
        }
        if (!spaced) refuse('malformed tag');
        const attr = readName();
        skipSpace();
        if (text[pos] !== '=') refuse('malformed tag');
        pos += 1;
        skipSpace();
        const quote = text[pos];
        if (quote !== '"' && quote !== "'") refuse('malformed tag');
        const end = text.indexOf(quote!, pos + 1);
        if (end < 0) refuse('malformed tag');
        const raw = text.slice(pos + 1, end);
        if (raw.includes('<')) refuse('malformed tag');
        pos = end + 1;
        if (attrs.has(attr)) refuse(`duplicate attribute ${shown(attr)}`);
        attrs.set(attr, decodeEntities(raw));
      }

      const outer = stack[stack.length - 1]?.namespaces ?? new Map<string, string>();
      let namespaces = outer;
      for (const [attr, value] of attrs) {
        if (attr.startsWith('xmlns:')) {
          if (namespaces === outer) namespaces = new Map(outer);
          namespaces.set(attr.slice(6), value);
        }
      }
      for (const [attr, value] of attrs) checkAttribute(name, attr, value, namespaces);
      if (name === 'style') {
        if (sheets.length + 1 > MAX_STYLE_ELEMENTS) refuse(`more than ${MAX_STYLE_ELEMENTS} style elements`);
        const type = attrs.get('type')?.trim();
        if (type !== undefined && type.toLowerCase() !== 'text/css') refuse(`style type ${shown(type)} is not supported`);
        const media = attrs.get('media')?.trim();
        if (media !== undefined && media.toLowerCase() !== 'all') refuse(`style media ${shown(media)} is not supported`);
        sheets.push('');
      }
      const element: Element = { name, attrs, children: [] };
      const id = attrs.get('id');
      if (id !== undefined && !ids.has(id)) ids.set(id, element);
      if (root) stack[stack.length - 1]!.element.children.push(element);
      else root = element;
      if (!selfClosing) stack.push({ element, namespaces });
    }
  }
  if (stack.length > 0) refuse(`unclosed element <${shown(stack[stack.length - 1]!.element.name)}>`);
  if (!root) return refuse('the root element must be <svg>');
  for (const sheet of sheets) {
    const lower = sheet.toLowerCase();
    if (lower.includes('javascript:')) refuse('javascript: is not supported');
    if (lower.includes('data:')) refuse('data: is not supported');
    checkUrls(sheet);
  }
  return { root, sheets };
}

// ---------------------------------------------------------------------------------------------------------
// Values

const inRange = (n: number): number => {
  if (!Number.isFinite(n) || Math.abs(n) > MAX_NUMBER) refuse('a number is out of range');
  return n;
};

/** A number with an optional unit; `units` lists the units allowed besides none. */
function parseNumber(value: string, units: string[] = []): { n: number; unit: string } {
  const text = value.trim();
  const m = NUMBER.exec(text);
  if (!m) return refuse(`invalid number "${shown(value)}"`);
  const unit = text.slice(m[0].length);
  if (unit !== '' && !units.includes(unit)) {
    return /^[A-Za-z%]+$/.test(unit) ? refuse(`the unit in "${shown(value)}" is not supported`) : refuse(`invalid number "${shown(value)}"`);
  }
  return { n: inRange(Number(m[0])), unit };
}

/** A length in user units: a plain number or `px`. */
const parseLength = (value: string): number => parseNumber(value, ['px']).n;

/** Numbers separated by white space or commas. */
function parseList(value: string): number[] | null {
  const parts = value.trim().split(/\s*,\s*|\s+/);
  if (parts.length === 1 && parts[0] === '') return [];
  const out: number[] = [];
  for (const part of parts) {
    const m = NUMBER.exec(part);
    if (!m || m[0] !== part) return null;
    out.push(inRange(Number(part)));
  }
  return out;
}

/** Stands for `currentColor` until the `color` property of the element is known. */
const CURRENT = 'currentColor';

/** A colour as `#rrggbb`, or `CURRENT` for `currentColor`. */
function parseColour(value: string): string {
  const text = value.trim();
  const lower = text.toLowerCase();
  if (lower === 'currentcolor') return CURRENT;
  if (Object.hasOwn(BASIC_COLOURS, lower)) return BASIC_COLOURS[lower]!;
  let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(lower);
  if (m) return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`;
  if (/^#[0-9a-f]{6}$/.test(lower)) return lower;
  m = /^rgb\(\s*([^,\s]+)\s*,\s*([^,\s]+)\s*,\s*([^,\s)]+)\s*\)$/.exec(lower);
  if (m) {
    const parts = [m[1]!, m[2]!, m[3]!];
    const percent = parts.every((p) => /^\d+(\.\d+)?%$/.test(p));
    const integer = parts.every((p) => /^\d+$/.test(p));
    const values = percent ? parts.map((p) => Math.round((Number(p.slice(0, -1)) * 255) / 100)) : integer ? parts.map(Number) : [];
    if (values.length === 3 && values.every((v) => v <= 255)) return `#${values.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }
  return refuse(`colour "${shown(value)}" is not supported`);
}

const TRANSFORM = /\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)\s*,?/y;
const ARGUMENTS: Record<string, number[]> = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] };

function parseTransform(value: string | undefined): Matrix {
  if (value === undefined || value.trim() === '') return IDENTITY;
  let m: Matrix = IDENTITY;
  let pos = 0;
  while (pos < value.length) {
    TRANSFORM.lastIndex = pos;
    const match = TRANSFORM.exec(value);
    if (!match) {
      if (value.slice(pos).trim() === '') break;
      return refuse('invalid transform');
    }
    pos = TRANSFORM.lastIndex;
    const name = match[1]!;
    const args = parseList(match[2]!);
    if (!args || !ARGUMENTS[name]!.includes(args.length)) return refuse('invalid transform');
    const rad = (deg: number): number => (deg * Math.PI) / 180;
    let next: Matrix;
    switch (name) {
      case 'matrix':
        next = args as Matrix;
        break;
      case 'translate':
        next = [1, 0, 0, 1, args[0]!, args[1] ?? 0];
        break;
      case 'scale':
        next = [args[0]!, 0, 0, args[1] ?? args[0]!, 0, 0];
        break;
      case 'rotate': {
        const [deg, cx = 0, cy = 0] = args as [number, number?, number?];
        const [cos, sin] = [Math.cos(rad(deg)), Math.sin(rad(deg))];
        next = multiply(multiply([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
        break;
      }
      case 'skewX':
        next = [1, 0, Math.tan(rad(args[0]!)), 1, 0, 0];
        break;
      default:
        next = [1, Math.tan(rad(args[0]!)), 0, 1, 0, 0];
    }
    m = multiply(m, next);
  }
  return checkMatrix(m);
}

const checkMatrix = (m: Matrix): Matrix => {
  for (const v of m) inRange(v);
  return m;
};

/** A paint: none, a colour (or `CURRENT`), or a reference to a gradient by id. */
type PaintSpec = { none: true } | { color: string } | { ref: string };

/** `url(#id)` at the start of a value. */
const REFERENCE = /^url\(\s*(['"]?)#([^'"()\s]+)\1\s*\)/i;

/** A same-document reference `url(#id)`, then nothing or white space and a fallback on one line. */
function splitReference(text: string): { id: string; fallback?: string } | null {
  const m = REFERENCE.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  if (rest === '') return { id: m[2]! };
  // White space, then at least one character, none of them a line break.
  let at = 0;
  while (at < rest.length && /\s/.test(rest[at]!)) at += 1;
  if (at === 0) return null;
  const fallback = rest.slice(at === rest.length ? at - 1 : at);
  for (const c of fallback) if (c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029') return null;
  return { id: m[2]!, fallback };
}

/** The id of a same-document reference that must name an element `kind` accepts. */
function reference(value: string, ids: Map<string, Element>, kind: 'gradient' | 'clipPath'): { id: string; fallback?: string } {
  const m = splitReference(value.trim());
  if (!m) return refuse(kind === 'clipPath' ? 'invalid clip-path' : `colour "${shown(value)}" is not supported`);
  const target = ids.get(m.id);
  if (!target) return refuse(`reference #${shown(m.id)} not found`);
  const ok = kind === 'clipPath' ? target.name === 'clipPath' : target.name === 'linearGradient' || target.name === 'radialGradient';
  if (!ok) refuse(`#${shown(m.id)} is not a ${kind === 'clipPath' ? 'clipPath' : 'gradient'}`);
  return m;
}

function parsePaint(value: string, ids: Map<string, Element>): PaintSpec {
  const text = value.trim();
  if (text === 'none') return { none: true };
  if (/^url\(/i.test(text)) {
    const { id, fallback } = reference(text, ids, 'gradient');
    if (fallback !== undefined && fallback.trim() !== 'none') parseColour(fallback);
    return { ref: id };
  }
  return { color: parseColour(text) };
}

const oneOf = <T extends string>(property: string, value: string, allowed: readonly T[]): T => {
  if (!(allowed as readonly string[]).includes(value)) refuse(`${property} ${shown(value)} is not supported`);
  return value as T;
};

/** An opacity: a number or a percentage, clamped to 0 to 1 as CSS does. */
function parseOpacity(value: string): number {
  const { n, unit } = parseNumber(value, ['%']);
  return Math.min(1, Math.max(0, unit === '%' ? n / 100 : n));
}

const OVERFLOW = ['visible', 'hidden', 'scroll', 'auto'] as const;
/** The keywords of `display` in SVG 1.1 and CSS; every one but `none` draws the element. */
const DISPLAY = [
  'inline', 'block', 'list-item', 'run-in', 'compact', 'marker', 'table', 'inline-table', 'table-row-group',
  'table-header-group', 'table-footer-group', 'table-row', 'table-column-group', 'table-column', 'table-cell',
  'table-caption', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'flow-root', 'contents', 'none',
] as const;

/**
 * The value of an applied property (see `src/svg-properties.ts`), read and checked; refuses a value outside
 * the subset. Every declaration of an applied property passes here, whichever way it is given.
 */
function parseValue(name: string, value: string, ids: Map<string, Element>): unknown {
  switch (name) {
    case 'fill':
    case 'stroke':
      return parsePaint(value, ids);
    case 'stroke-width': {
      const width = parseLength(value);
      return width < 0 ? refuse(`invalid number "${shown(value)}"`) : width;
    }
    case 'fill-rule':
    case 'clip-rule':
      return oneOf(name, value, ['nonzero', 'evenodd'] as const);
    case 'stroke-linecap':
      return oneOf(name, value, ['butt', 'round', 'square'] as const);
    case 'stroke-linejoin':
      return oneOf(name, value, ['miter', 'round', 'bevel'] as const);
    case 'stroke-miterlimit': {
      const limit = parseNumber(value).n;
      return limit < 1 ? refuse(`invalid number "${shown(value)}"`) : limit;
    }
    case 'visibility':
      return oneOf(name, value, ['visible', 'hidden', 'collapse'] as const) === 'visible';
    case 'clip-path':
      return value === 'none' ? undefined : reference(value, ids, 'clipPath').id;
    case 'stop-color':
      return parseColour(value);
    case 'color':
      // `color: currentColor` is the inherited value.
      return value.toLowerCase() === 'currentcolor' ? undefined : parseColour(value);
    case 'opacity':
    case 'fill-opacity':
    case 'stroke-opacity':
    case 'stop-opacity':
      return parseOpacity(value);
    case 'overflow':
      return oneOf(name, value, OVERFLOW);
    case 'mask':
      return readMaskReference(value, (id) => {
        const target = ids.get(id);
        return target === undefined ? undefined : target.name === 'mask' ? 'mask' : 'other';
      });
    case 'mask-type':
      return readMaskType(value);
    default:
      // display: any keyword but none shows the element.
      return oneOf(name, value, DISPLAY) !== 'none';
  }
}

/**
 * Checks one declaration of a property, given as a presentation attribute, in a `style` attribute or in a
 * style sheet, against the property table. Returns whether the property is applied, so the declaration
 * takes part in the cascade; ignored properties and those at their initial value do not.
 */
function checkDeclaration(name: string, value: string, ids: Map<string, Element>): boolean {
  // A filter or blend mode this long is not the initial value either: the refusal names its feature too.
  if (value.length > MAX_VALUE) refuse(`the value of ${shown(name)} is longer than ${MAX_VALUE} characters`, propertyFeature(name));
  switch (propertyKind(name)) {
    case 'unknown':
      return refuse(`property ${shown(name)} is not supported`);
    case 'ignored':
      return false;
    case 'default':
      if (!isDefaultValue(name, value)) refuse(`${name} ${shown(value.trim())} is not supported`, propertyFeature(name));
      return false;
    default:
      // For a property that is not inherited, `inherit` asks for the parent's value: refused (see NOT_INHERITED).
      if (value.trim() === 'inherit' && NOT_INHERITED.has(name)) refuse(`${name} inherit is not supported`);
      if (value.trim() !== 'inherit') parseValue(name, value.trim(), ids);
      return true;
  }
}

/** The classes of an element, at most `MAX_CLASSES`. */
function classesOf(el: Element): string[] {
  const value = el.attrs.get('class');
  if (value === undefined) return [];
  const classes = value.split(/[ \t\n\r\f]+/).filter((name) => name !== '');
  if (classes.length > MAX_CLASSES) refuse(`an element has more than ${MAX_CLASSES} classes`);
  return classes;
}

/**
 * The value of each applied property an element declares, after the cascade: presentation attributes,
 * then the style sheets by specificity and order, then the `style` attribute.
 */
function declaredValues(el: Element, ids: Map<string, Element>, sheets: StyleIndex): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of el.attrs) {
    if (PRESENTATION_ATTRIBUTES.has(name) && checkDeclaration(name, value, ids)) out.set(name, value);
  }
  for (const [name, value] of sheets.match(el.name, el.attrs.get('id'), classesOf(el))) out.set(name, value);
  const style = el.attrs.get('style');
  if (style !== undefined) {
    for (const { name, value } of parseStyleAttribute(style)) if (checkDeclaration(name, value, ids)) out.set(name, value);
  }
  return out;
}

/** The presentation properties an element sets itself; `undefined` where it inherits. */
interface Props {
  fill?: PaintSpec;
  stroke?: PaintSpec;
  strokeWidth?: number;
  fillRule?: 'nonzero' | 'evenodd';
  clipRule?: 'nonzero' | 'evenodd';
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
  miterLimit?: number;
  visible?: boolean;
  displayed: boolean;
  transform: Matrix;
  /** The id of the clip path, unless none. */
  clip?: string;
  /** `#rrggbb`; `CURRENT` until `prepare` resolves it. */
  stopColor?: string;
  stopOpacity?: number;
  /** The `color` property, which `currentColor` stands for. */
  color?: string;
  fillOpacity?: number;
  strokeOpacity?: number;
  /** The element's own opacity, not inherited: below 1, what it draws is drawn as a transparency group. */
  opacity?: number;
  overflow?: (typeof OVERFLOW)[number];
  /** The id of the mask, unless none. */
  mask?: string;
  /** Read on a mask element: how its content gives the mask. */
  maskType?: 'luminance' | 'alpha';
}

/** Reads and checks the presentation properties of an element. */
function readProps(el: Element, ids: Map<string, Element>, sheets: StyleIndex, parsed: Map<string, Map<string, unknown>>): Props {
  const declared = declaredValues(el, ids, sheets);
  const get = <T>(name: string): T | undefined => {
    const value = declared.get(name)?.trim();
    if (value === undefined || value === 'inherit') return undefined;
    // A value a style sheet gives many elements is read once.
    let byValue = parsed.get(name);
    if (!byValue) parsed.set(name, (byValue = new Map()));
    if (!byValue.has(value)) byValue.set(value, parseValue(name, value, ids));
    return byValue.get(value) as T;
  };
  const props: Props = { displayed: get<boolean>('display') ?? true, transform: parseTransform(el.attrs.get('transform')) };
  const set = <K extends keyof Props>(key: K, value: Props[K] | undefined): void => {
    if (value !== undefined) props[key] = value;
  };
  set('fill', get('fill'));
  set('stroke', get('stroke'));
  set('strokeWidth', get('stroke-width'));
  set('fillRule', get('fill-rule'));
  set('clipRule', get('clip-rule'));
  set('cap', get('stroke-linecap'));
  set('join', get('stroke-linejoin'));
  set('miterLimit', get('stroke-miterlimit'));
  set('visible', get('visibility'));
  set('clip', get('clip-path'));
  set('stopColor', get('stop-color'));
  set('color', get('color'));
  set('stopOpacity', get('stop-opacity'));
  set('fillOpacity', get('fill-opacity'));
  set('strokeOpacity', get('stroke-opacity'));
  set('opacity', get('opacity'));
  set('mask', get('mask'));
  set('maskType', get('mask-type'));
  const overflow = get<Props['overflow']>('overflow');
  // Overflow changes nothing on the root (always clipped to its view box) or on `use`, and decides the clip
  // of a `symbol`; elsewhere only its initial value is accepted.
  if (overflow !== undefined && overflow !== 'visible' && el.name !== 'svg' && el.name !== 'use' && el.name !== 'symbol') {
    refuse(`overflow ${overflow} is not supported`);
  }
  set('overflow', overflow);
  return props;
}

// ---------------------------------------------------------------------------------------------------------
// Geometry

/** Absolute normalised commands for SVG path data. */
function parsePathData(d: string): PathCommand[] {
  const out: PathCommand[] = [];
  let pos = 0;
  const NUM = /[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y;
  const FLAG = /[\s,]*([01])/y;
  const invalid = (): never => refuse('invalid path data');
  const num = (): number => {
    NUM.lastIndex = pos;
    const m = NUM.exec(d);
    if (!m) return invalid();
    pos = NUM.lastIndex;
    return inRange(Number(m[1]));
  };
  const flag = (): number => {
    FLAG.lastIndex = pos;
    const m = FLAG.exec(d);
    if (!m) return invalid();
    pos = FLAG.lastIndex;
    return Number(m[1]);
  };

  let [x, y, sx, sy] = [0, 0, 0, 0];
  /** The second control point of the last cubic, or the control point of the last quadratic curve. */
  let control: [number, number] | null = null;
  let command = '';
  let lastCommand = '';
  let closed = false;
  const at = (px: number, py: number): [number, number] => [inRange(px), inRange(py)];
  const begin = (): void => {
    // After a close, drawing goes on from the start of the subpath, which PDF needs as an explicit move.
    if (closed) out.push({ op: 'M', points: [sx, sy] });
    closed = false;
  };
  const cubic = (c1x: number, c1y: number, c2x: number, c2y: number, ex: number, ey: number): void => {
    begin();
    out.push({ op: 'C', points: [...at(c1x, c1y), ...at(c2x, c2y), ...at(ex, ey)] });
    [x, y] = [ex, ey];
  };
  const line = (ex: number, ey: number): void => {
    begin();
    out.push({ op: 'L', points: at(ex, ey) });
    [x, y] = [ex, ey];
  };

  for (;;) {
    while (pos < d.length && /[\s,]/.test(d[pos]!)) pos += 1;
    if (pos >= d.length) break;
    const c = d[pos]!;
    if (/[MmLlHhVvCcSsQqTtAaZz]/.test(c)) {
      command = c;
      pos += 1;
    } else if (command === '' || command === 'Z' || command === 'z') {
      invalid();
    } else if (command === 'M') {
      command = 'L';
    } else if (command === 'm') {
      command = 'l';
    }
    if (out.length === 0 && command !== 'M' && command !== 'm') invalid();
    const rel = command === command.toLowerCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    let next: [number, number] | null = null;
    switch (command.toUpperCase()) {
      case 'M': {
        const [px, py] = at(ox + num(), oy + num());
        out.push({ op: 'M', points: [px, py] });
        [x, y, sx, sy] = [px, py, px, py];
        closed = false;
        break;
      }
      case 'L':
        line(ox + num(), oy + num());
        break;
      case 'H':
        line(ox + num(), y);
        break;
      case 'V':
        line(x, oy + num());
        break;
      case 'C': {
        const [c1x, c1y, c2x, c2y, ex, ey] = [ox + num(), oy + num(), ox + num(), oy + num(), ox + num(), oy + num()];
        cubic(c1x, c1y, c2x, c2y, ex, ey);
        next = [c2x, c2y];
        break;
      }
      case 'S': {
        const smooth: [number, number] | null = control && /[CcSs]/.test(lastCommand) ? control : null;
        const [c1x, c1y] = smooth ? [2 * x - smooth[0], 2 * y - smooth[1]] : [x, y];
        const [c2x, c2y, ex, ey] = [ox + num(), oy + num(), ox + num(), oy + num()];
        cubic(c1x, c1y, c2x, c2y, ex, ey);
        next = [c2x, c2y];
        break;
      }
      case 'Q': {
        const [qx, qy, ex, ey] = [ox + num(), oy + num(), ox + num(), oy + num()];
        cubic(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey);
        next = [qx, qy];
        break;
      }
      case 'T': {
        const smooth: [number, number] | null = control && /[QqTt]/.test(lastCommand) ? control : null;
        const [qx, qy]: [number, number] = smooth ? [2 * x - smooth[0], 2 * y - smooth[1]] : [x, y];
        const [ex, ey] = [ox + num(), oy + num()];
        cubic(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey);
        next = [qx, qy];
        break;
      }
      case 'A': {
        const [rx, ry, rotation] = [num(), num(), num()];
        const [large, sweep] = [flag(), flag()];
        const [ex, ey] = [ox + num(), oy + num()];
        const curves = arcToCubics(x, y, rx, ry, rotation, large === 1, sweep === 1, ex, ey);
        if (curves === null) line(ex, ey);
        else for (const k of curves) cubic(k[0]!, k[1]!, k[2]!, k[3]!, k[4]!, k[5]!);
        break;
      }
      default:
        out.push({ op: 'Z', points: [] });
        [x, y] = [sx, sy];
        closed = true;
    }
    lastCommand = command;
    control = next;
  }
  return out;
}

/**
 * An elliptical arc as cubic curves of at most a quarter turn each (SVG 1.1, appendix F.6), or `null` when
 * it is a straight line (a radius of 0). An arc that ends where it starts draws nothing.
 */
function arcToCubics(
  x1: number, y1: number, rx0: number, ry0: number, degrees: number, large: boolean, sweep: boolean, x2: number, y2: number,
): number[][] | null {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rx0);
  let ry = Math.abs(ry0);
  if (rx === 0 || ry === 0) return null;
  const phi = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number): number => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const theta = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / segments;
  const t = (4 / 3) * Math.tan(step / 4);
  const map = (ux: number, uy: number): [number, number] => [cx + rx * ux * cos - ry * uy * sin, cy + rx * ux * sin + ry * uy * cos];
  const out: number[][] = [];
  for (let k = 0; k < segments; k += 1) {
    const a1 = theta + k * step;
    const a2 = a1 + step;
    const [c1, s1, c2, s2] = [Math.cos(a1), Math.sin(a1), Math.cos(a2), Math.sin(a2)];
    const end = k === segments - 1 ? [x2, y2] : map(c2, s2);
    out.push([...map(c1 - t * s1, s1 + t * c1), ...map(c2 + t * s2, s2 - t * c2), ...end]);
  }
  return out;
}

/** An axis-aligned ellipse as four cubic curves, clockwise from its rightmost point. */
function ellipse(cx: number, cy: number, rx: number, ry: number): PathCommand[] {
  const [kx, ky] = [rx * KAPPA, ry * KAPPA];
  return [
    { op: 'M', points: [cx + rx, cy] },
    { op: 'C', points: [cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry] },
    { op: 'C', points: [cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy] },
    { op: 'C', points: [cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry] },
    { op: 'C', points: [cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy] },
    { op: 'Z', points: [] },
  ];
}

function rect(x: number, y: number, w: number, h: number, rx: number, ry: number): PathCommand[] {
  if (rx <= 0 || ry <= 0) {
    return [
      { op: 'M', points: [x, y] },
      { op: 'L', points: [x + w, y] },
      { op: 'L', points: [x + w, y + h] },
      { op: 'L', points: [x, y + h] },
      { op: 'Z', points: [] },
    ];
  }
  const [kx, ky] = [rx * (1 - KAPPA), ry * (1 - KAPPA)];
  const [r, b] = [x + w, y + h];
  return [
    { op: 'M', points: [x + rx, y] },
    { op: 'L', points: [r - rx, y] },
    { op: 'C', points: [r - kx, y, r, y + ky, r, y + ry] },
    { op: 'L', points: [r, b - ry] },
    { op: 'C', points: [r, b - ky, r - kx, b, r - rx, b] },
    { op: 'L', points: [x + rx, b] },
    { op: 'C', points: [x + kx, b, x, b - ky, x, b - ry] },
    { op: 'L', points: [x, y + ry] },
    { op: 'C', points: [x, y + ky, x + kx, y, x + rx, y] },
    { op: 'Z', points: [] },
  ];
}

/**
 * The outlines read so far, by element, and their bounding boxes: the text of a shape is read once,
 * however often `use` draws it or a clip path applies it, and so is the box an objectBoundingBox gradient
 * needs.
 */
const outlines = new WeakMap<Element, PathCommand[] | null>();
const boxes = new WeakMap<PathCommand[], ReturnType<typeof pathBounds>>();

/** The outline of a shape element in its own coordinates, or `null` when it draws nothing; read once. */
function outlineOf(el: Element): PathCommand[] | null {
  let outline = outlines.get(el);
  if (outline === undefined) {
    outline = geometry(el);
    outlines.set(el, outline);
  }
  return outline;
}

/** The bounding box of an outline in its own coordinates; computed once. */
function boundsOf(outline: PathCommand[]): ReturnType<typeof pathBounds> {
  let box = boxes.get(outline);
  if (box === undefined) {
    box = pathBounds(outline, IDENTITY);
    boxes.set(outline, box);
  }
  return box;
}

/** The outline of a shape element in its own coordinates, or `null` when it draws nothing. */
function geometry(el: Element): PathCommand[] | null {
  const length = (name: string, fallback = 0): number => {
    const value = el.attrs.get(name);
    return value === undefined ? fallback : parseLength(value);
  };
  switch (el.name) {
    case 'rect': {
      const [w, h] = [length('width'), length('height')];
      if (w <= 0 || h <= 0) return null;
      const rxSet = el.attrs.has('rx');
      const rySet = el.attrs.has('ry');
      let rx = rxSet ? length('rx') : 0;
      let ry = rySet ? length('ry') : 0;
      if (rxSet && !rySet) ry = rx;
      if (rySet && !rxSet) rx = ry;
      return rect(length('x'), length('y'), w, h, Math.min(rx, w / 2), Math.min(ry, h / 2));
    }
    case 'circle': {
      const r = length('r');
      return r > 0 ? ellipse(length('cx'), length('cy'), r, r) : null;
    }
    case 'ellipse': {
      const [rx, ry] = [length('rx'), length('ry')];
      return rx > 0 && ry > 0 ? ellipse(length('cx'), length('cy'), rx, ry) : null;
    }
    case 'line':
      return [
        { op: 'M', points: [length('x1'), length('y1')] },
        { op: 'L', points: [length('x2'), length('y2')] },
      ];
    case 'polyline':
    case 'polygon': {
      const values = parseList(el.attrs.get('points') ?? '');
      if (!values || values.length % 2 !== 0) return refuse('invalid points');
      if (values.length < 4) return null;
      const out: PathCommand[] = [];
      for (let k = 0; k < values.length; k += 2) out.push({ op: k === 0 ? 'M' : 'L', points: [values[k]!, values[k + 1]!] });
      if (el.name === 'polygon') out.push({ op: 'Z', points: [] });
      return out;
    }
    default: {
      const d = el.attrs.get('d') ?? '';
      if (d.trim() === '' || d.trim() === 'none') return null;
      const commands = parsePathData(d);
      return commands.some((c) => c.op !== 'M') ? commands : null;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Gradients

interface Gradient {
  kind: 'linear' | 'radial';
  boundingBox: boolean;
  /** Linear: x1 y1 x2 y2; radial: cx cy r fx fy. */
  values: number[];
  transform: Matrix;
  stops: { offset: number; color: string; opacity: number }[];
}

/** The stops of each gradient element, read from its own children; `null` when it has no stop element. */
const stopLists = new WeakMap<Element, Gradient['stops'] | null>();

function stopsOf(el: Element): Gradient['stops'] | null {
  const known = stopLists.get(el);
  if (known !== undefined) return known;
  let stops: Gradient['stops'] | null = null;
  for (const child of el.children) {
    if (child.name !== 'stop') continue;
    stops ??= [];
    if (!child.props?.displayed) continue;
    const raw = child.attrs.get('offset');
    let offset = 0;
    if (raw !== undefined) {
      const { n, unit } = parseNumber(raw, ['%']);
      offset = Math.min(1, Math.max(0, unit === '%' ? n / 100 : n));
    }
    // Offsets never go back.
    offset = Math.max(offset, stops[stops.length - 1]?.offset ?? 0);
    stops.push({ offset, color: child.props.stopColor ?? '#000000', opacity: child.props.stopOpacity ?? 1 });
    if (stops.length > MAX_STOPS) refuse(`a gradient has more than ${MAX_STOPS} stops`);
  }
  stopLists.set(el, stops);
  return stops;
}

/** The id an element names with `href` or `xlink:href`, if any. */
function hrefOf(el: Element): string | undefined {
  return parsedAttribute(el, 'href', () => {
    const href = el.attrs.get('href');
    const xlinkHref = el.attrs.get('xlink:href');
    if (href !== undefined && xlinkHref !== undefined && href.trim() !== xlinkHref.trim()) {
      refuse(`${el.name} with two different references is not supported`);
    }
    return (href ?? xlinkHref)?.trim().slice(1);
  });
}

/**
 * Attribute values read so far, by element and key: a value that many gradients inherit, or a reference
 * followed from many places, is read once.
 */
const parsedAttributes = new WeakMap<Element, Map<string, unknown>>();

function parsedAttribute<T>(el: Element, key: string, read: () => T): T {
  let known = parsedAttributes.get(el);
  if (!known) {
    known = new Map();
    parsedAttributes.set(el, known);
  }
  if (!known.has(key)) known.set(key, read());
  return known.get(key) as T;
}

/**
 * The gradient and the gradients it inherits from through `href`, nearest first: at most
 * `MAX_GRADIENT_REFERENCES` references, no cycle, each naming a gradient.
 */
function gradientChain(el: Element, ids: Map<string, Element>): Element[] {
  const chain = [el];
  for (let id = hrefOf(el); id !== undefined; id = hrefOf(chain[chain.length - 1]!)) {
    const target = ids.get(id);
    if (!target) return refuse(`reference #${shown(id)} not found`);
    if (target.name !== 'linearGradient' && target.name !== 'radialGradient') refuse(`#${shown(id)} is not a gradient`);
    if (chain.includes(target)) refuse('gradient references form a cycle');
    chain.push(target);
    if (chain.length - 1 > MAX_GRADIENT_REFERENCES) refuse(`gradient references nested deeper than ${MAX_GRADIENT_REFERENCES} levels`);
  }
  return chain;
}

/**
 * Reads a gradient element; percentages of the view box are used for defaults in user space. What it does
 * not set itself it inherits along its references: the units, the spread method and the transform from any
 * gradient, the coordinates from gradients of its own kind, and the stops from the first one that has any.
 */
function readGradient(el: Element, size: { width: number; height: number }, ids: Map<string, Element>): Gradient {
  const chain = gradientChain(el, ids);
  /** The value of an attribute any gradient of the chain may give, read once where it stands. */
  const common = <T>(name: string, read: (value: string) => T): T | undefined => {
    const source = chain.find((g) => g.attrs.has(name));
    return source && parsedAttribute(source, name, () => read(source.attrs.get(name)!));
  };
  const units = common('gradientUnits', (v) => v.trim()) ?? 'objectBoundingBox';
  if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse') refuse(`gradientUnits ${shown(units)} is not supported`);
  const spread = common('spreadMethod', (v) => v.trim()) ?? 'pad';
  if (spread !== 'pad') refuse(`spreadMethod ${shown(spread)} is not supported`);
  const boundingBox = units === 'objectBoundingBox';
  const diagonal = Math.sqrt((size.width ** 2 + size.height ** 2) / 2);
  const coordinate = (name: string, fallback: number): number => {
    const source = chain.find((g) => g.name === el.name && g.attrs.has(name));
    if (source === undefined) return fallback;
    return parsedAttribute(source, `${name} ${boundingBox}`, () => {
      const { n, unit } = parseNumber(source.attrs.get(name)!, boundingBox ? ['%', 'px'] : ['px']);
      return unit === '%' ? n / 100 : n;
    });
  };
  const kind = el.name === 'linearGradient' ? 'linear' : 'radial';
  let values: number[];
  if (kind === 'linear') {
    values = [coordinate('x1', 0), coordinate('y1', 0), coordinate('x2', boundingBox ? 1 : size.width), coordinate('y2', 0)];
  } else {
    const cx = coordinate('cx', boundingBox ? 0.5 : size.width / 2);
    const cy = coordinate('cy', boundingBox ? 0.5 : size.height / 2);
    const r = coordinate('r', boundingBox ? 0.5 : diagonal / 2);
    values = [cx, cy, r, coordinate('fx', cx), coordinate('fy', cy)];
  }
  // The first gradient of the chain with stops of its own; each gradient's stops are read once.
  let stops: Gradient['stops'] = [];
  for (const g of chain) {
    const own = stopsOf(g);
    if (own) {
      stops = own;
      break;
    }
  }
  return { kind, boundingBox, values, transform: common('gradientTransform', parseTransform) ?? IDENTITY, stops };
}

/** A stop of a paint: the opacity only where it is below 1. */
const paintStop = ({ offset, color, opacity }: Gradient['stops'][number]): { offset: number; color: string; opacity?: number } =>
  opacity < 1 ? { offset, color, opacity } : { offset, color };

/**
 * The paint for a shape with the outline `outline` (in its own coordinates), and the opacity a plain colour
 * taken from a stop carries; `undefined` paints nothing.
 */
function gradientPaint(gradient: Gradient, outline: PathCommand[]): { paint: Paint; alpha: number } | undefined {
  const { stops } = gradient;
  if (stops.length === 0) return undefined;
  const lastStop = stops[stops.length - 1]!;
  const solid = { paint: lastStop.color, alpha: lastStop.opacity };
  if (stops.length === 1) return solid;
  let transform = gradient.transform;
  if (gradient.boundingBox) {
    const box = boundsOf(outline);
    if (!box || box.maxX - box.minX <= 0 || box.maxY - box.minY <= 0) return undefined;
    transform = multiply([box.maxX - box.minX, 0, 0, box.maxY - box.minY, box.minX, box.minY], transform);
  }
  const full = [...stops];
  if (full[0]!.offset > 0) full.unshift({ ...full[0]!, offset: 0 });
  if (full[full.length - 1]!.offset < 1) full.push({ ...lastStop, offset: 1 });
  const v = gradient.values;
  if (gradient.kind === 'linear') {
    if (v[0] === v[2] && v[1] === v[3]) return solid;
    return { paint: { gradient: 'linear', coords: v.slice(0, 4), transform, stops: full.map(paintStop) }, alpha: 1 };
  }
  const [cx, cy, r, fx0, fy0] = v as [number, number, number, number, number];
  if (r <= 0) return solid;
  // A focal point outside the circle is moved onto it (just inside, so the shading stays well formed).
  let [fx, fy] = [fx0, fy0];
  const distance = Math.hypot(fx - cx, fy - cy);
  if (distance > r * 0.999) [fx, fy] = [cx + ((fx - cx) * r * 0.999) / distance, cy + ((fy - cy) * r * 0.999) / distance];
  return { paint: { gradient: 'radial', coords: [fx, fy, 0, cx, cy, r], transform, stops: full.map(paintStop) }, alpha: 1 };
}

// ---------------------------------------------------------------------------------------------------------
// use and symbol

/** A checked `use` element: what it draws and where. */
interface Use {
  target: Element;
  x: number;
  y: number;
}

/** What a `use` may draw: a shape, a group or a symbol, never the root or the element itself. */
function readUse(el: Element, ids: Map<string, Element>): Use {
  const id = hrefOf(el);
  if (id === undefined) return refuse('use without a reference is not supported');
  const target = ids.get(id);
  if (!target) return refuse(`reference #${shown(id)} not found`);
  // They size the viewport of a symbol; on a use of anything else they have no effect.
  if (target.name === 'symbol' && (el.attrs.has('width') || el.attrs.has('height'))) {
    refuse('width and height on a use of a symbol are not supported');
  }
  if (target.name === 'svg') refuse('use of the root element is not supported');
  if (!SHAPES.has(target.name) && target.name !== 'g' && target.name !== 'symbol') refuse(`use of <${target.name}> is not supported`);
  const length = (name: string): number => {
    const v = el.attrs.get(name);
    return v === undefined ? 0 : parseLength(v);
  };
  return { target, x: length('x'), y: length('y') };
}

/** Refuses the settings of a symbol that would give it a viewport of its own. */
function checkSymbol(el: Element): void {
  if (el.attrs.has('viewBox')) refuse('symbol with a viewBox is not supported');
  if (el.attrs.has('preserveAspectRatio')) refuse('symbol with preserveAspectRatio is not supported');
  for (const name of ['x', 'y', 'width', 'height', 'refX', 'refY']) {
    if (el.attrs.has(name)) refuse(`${name} on symbol is not supported`);
  }
  if (el.attrs.has('transform')) refuse('transform on symbol is not supported');
}

/**
 * Checks the `use` elements before anything is expanded: no cycle, no nesting deeper than `MAX_USE_DEPTH`,
 * and at most `MAX_ELEMENTS` elements once every `use` is replaced by what it draws (a use of a group of
 * 1,000 elements counts 1,000 more) and every masked element by its mask's content as well.
 */
function checkExpansion(root: Element, uses: Map<Element, Use>, ids: Map<string, Element>, checkpoint: () => void): void {
  /**
   * Per element: elements once expanded, then on the deepest path below it the `use` levels, the mask
   * references and the elements nested in one another, itself included.
   */
  type Part = { size: number; depth: number; masks: number; nested: number };
  const done = new Map<Element, Part>();
  const open = new Set<Element>();
  const tooDeep = (): never => refuse(`nested deeper than ${MAX_EXPANDED_DEPTH} levels once use elements are expanded`);
  // Every step down is checked before it is taken, so the recursion is never deeper than
  // `MAX_EXPANDED_DEPTH` elements, whatever the references.
  const visit = (el: Element, level: number, masked: number, outer: number): Part => {
    if (outer + 1 > MAX_EXPANDED_DEPTH) tooDeep();
    const known = done.get(el);
    if (known) {
      if (level + known.depth > MAX_USE_DEPTH) refuse(`use elements nested deeper than ${MAX_USE_DEPTH} levels`);
      if (masked + known.masks > 1) refuse('mask inside a mask is not supported');
      if (outer + known.nested > MAX_EXPANDED_DEPTH) tooDeep();
      return known;
    }
    if (open.has(el)) return refuse('use elements form a cycle');
    open.add(el);
    checkpoint();
    let size = 1;
    let depth = 0;
    let masks = 0;
    let nested = 1;
    const add = (part: Part, uses: number, mask: number): void => {
      size += part.size;
      depth = Math.max(depth, part.depth + uses);
      masks = Math.max(masks, part.masks + mask);
      nested = Math.max(nested, part.nested + 1);
      if (size > MAX_ELEMENTS) refuse(`more than ${MAX_ELEMENTS} elements after use elements are expanded`);
    };
    const use = uses.get(el);
    if (use) {
      if (level + 1 > MAX_USE_DEPTH) refuse(`use elements nested deeper than ${MAX_USE_DEPTH} levels`);
      add(visit(use.target, level + 1, masked, outer + 1), 1, 0);
    }
    // The content of a mask is drawn again for every element that uses it; no path crosses two masks.
    const mask = el.props?.mask;
    if (mask !== undefined) {
      const target = ids.get(mask)!;
      // A mask reached again while its own content is being counted draws its own masked element.
      if (masked + 1 > 1 || open.has(target)) refuse('mask inside a mask is not supported');
      add(visit(target, level, masked + 1, outer + 1), 0, 1);
    }
    for (const child of el.children) add(visit(child, level, masked, outer + 1), 0, 0);
    open.delete(el);
    const result = { size, depth, masks, nested };
    done.set(el, result);
    return result;
  };
  visit(root, 0, 0, 0);
}

/**
 * Refuses a mask inside the content of a mask: no element that a mask draws, directly, deeper or through
 * `use`, may have a mask of its own. Every mask element is checked, used or not. This also rules out every
 * cycle through masks. Containers that are never drawn where they stand are not followed, except through
 * `use`; a cycle of `use` elements is refused by `checkExpansion`.
 */
function checkMaskContent(masks: Iterable<Element>, uses: Map<Element, Use>, checkpoint: () => void): void {
  // Without recursion: every element is visited at most once, so neither a long chain of references nor a
  // cycle can make the walk deep or long.
  const seen = new Set<Element>();
  const pending: Element[] = [];
  const reach = (el: Element): void => {
    if (!seen.has(el)) {
      seen.add(el);
      pending.push(el);
    }
  };
  for (const mask of masks) for (const child of mask.children) if (!NOT_DRAWN.has(child.name)) reach(child);
  for (let el = pending.pop(); el !== undefined; el = pending.pop()) {
    checkpoint();
    if (el.props!.mask !== undefined) refuse('mask inside a mask is not supported');
    const use = uses.get(el);
    if (use) reach(use.target);
    for (const child of el.children) if (!NOT_DRAWN.has(child.name)) reach(child);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Drawing

/** A clip path in drawing coordinates. */
interface Clip {
  commands: PathCommand[];
  rule: 'nonzero' | 'evenodd';
}

interface Inherited {
  fill: PaintSpec;
  stroke: PaintSpec;
  strokeWidth: number;
  fillRule: 'nonzero' | 'evenodd';
  clipRule: 'nonzero' | 'evenodd';
  cap: 'butt' | 'round' | 'square';
  join: 'miter' | 'round' | 'bevel';
  miterLimit: number;
  visible: boolean;
  fillOpacity: number;
  strokeOpacity: number;
  color: string;
}

const INITIAL: Inherited = {
  fill: { color: '#000000' },
  stroke: { none: true },
  strokeWidth: 1,
  fillRule: 'nonzero',
  clipRule: 'nonzero',
  cap: 'butt',
  join: 'miter',
  miterLimit: 4,
  visible: true,
  fillOpacity: 1,
  strokeOpacity: 1,
  color: '#000000',
};

const inherit = (outer: Inherited, p: Props): Inherited => ({
  fill: p.fill ?? outer.fill,
  stroke: p.stroke ?? outer.stroke,
  strokeWidth: p.strokeWidth ?? outer.strokeWidth,
  fillRule: p.fillRule ?? outer.fillRule,
  clipRule: p.clipRule ?? outer.clipRule,
  cap: p.cap ?? outer.cap,
  join: p.join ?? outer.join,
  miterLimit: p.miterLimit ?? outer.miterLimit,
  visible: p.visible ?? outer.visible,
  fillOpacity: p.fillOpacity ?? outer.fillOpacity,
  strokeOpacity: p.strokeOpacity ?? outer.strokeOpacity,
  color: p.color ?? outer.color,
});

function read(data: Uint8Array, checkpoint: () => void): SvgDrawing {
  if (data.length > MAX_BYTES) refuse('larger than 512 KB');
  if ((data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0xff && data[1] === 0xfe)) refuse('UTF-16 is not supported');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return refuse('not valid UTF-8');
  }

  const ids = new Map<string, Element>();
  const { root, sheets } = parseTree(text, ids, checkpoint);

  // Size: the view box, or else width and height.
  let size: { width: number; height: number };
  let origin: Matrix = IDENTITY;
  const viewBox = root.attrs.get('viewBox');
  if (viewBox !== undefined) {
    const values = parseList(viewBox);
    if (!values || values.length !== 4) return refuse('invalid viewBox');
    size = { width: values[2]!, height: values[3]! };
    origin = [1, 0, 0, 1, -values[0]!, -values[1]!];
  } else {
    const [w, h] = [root.attrs.get('width'), root.attrs.get('height')];
    if (w === undefined || h === undefined) return refuse('the SVG has no size');
    size = { width: parseLength(w), height: parseLength(h) };
  }
  if (!(size.width > 0 && size.height > 0)) refuse('the SVG size must be positive');
  // Placed into an image block of at most 14,400 points, a drawing in this range is scaled by at most
  // 1,440,000; what that scale makes of its transforms is checked where it is placed (`layoutImage`).
  const inSize = (n: number): boolean => n >= MIN_SIZE && n <= MAX_SIZE;
  if (!inSize(size.width) || !inSize(size.height)) refuse(`the SVG width and height must each be from ${MIN_SIZE} to ${MAX_SIZE}`);

  // The style sheets, every declaration checked against the property table whether it matches or not.
  const styles = new StyleIndex();
  let rules = 0;
  for (const sheet of sheets) {
    for (const rule of parseStyleSheet(sheet, rules, checkpoint)) {
      rules += 1;
      styles.add(rule, ({ name, value }) => checkDeclaration(name, value, ids));
    }
  }

  // Every element is checked, drawn or not: its properties, references and, for gradients, clip paths, use
  // and symbol, their settings.
  const gradients = new Map<Element, Gradient>();
  const gradientElements: Element[] = [];
  const parsedValues = new Map<string, Map<string, unknown>>();
  const uses = new Map<Element, Use>();
  const maskSettings = new Map<Element, MaskSettings>();
  /** The ancestors of each mask element, from the root: its content inherits their properties. */
  const maskAncestors = new Map<Element, Element[]>();
  const ancestors: Element[] = [];
  const prepare = (el: Element, inClipPath: boolean, outerColor: string): void => {
    checkpoint();
    el.props = readProps(el, ids, styles, parsedValues);
    if (el.props.mask !== undefined) {
      if (inClipPath) refuse('mask inside a clipPath is not supported');
      if (el.name === 'mask') refuse('mask on a mask element is not supported');
      if (!MASKABLE.has(el.name)) refuse(`mask on <${el.name}> is not supported`);
    }
    if (el.name === 'mask') {
      // A mask is drawn in the user space of the element it masks: nothing of its own may move, clip or fade it.
      if (el.attrs.has('transform')) refuse('transform on mask is not supported');
      if (el.props.clip !== undefined) refuse('clip-path on mask is not supported');
      if ((el.props.opacity ?? 1) < 1) refuse('opacity on mask is not supported');
      maskSettings.set(el, readMaskSettings(el.attrs, parseNumber));
      maskAncestors.set(el, [...ancestors]);
    }
    const color = el.props.color ?? outerColor;
    // A stop's currentColor is the colour where the stop stands.
    if (el.props.stopColor === CURRENT) el.props.stopColor = color;
    if (inClipPath && el.props.clip !== undefined) refuse('clip-path inside a clipPath is not supported');
    if (el.name === 'clipPath' && el.props.clip !== undefined) refuse('clip-path on a clipPath is not supported');
    if (el.name === 'clipPath') {
      const units = el.attrs.get('clipPathUnits')?.trim() ?? 'userSpaceOnUse';
      if (units !== 'userSpaceOnUse') refuse(`clipPathUnits ${shown(units)} is not supported`);
    }
    if (el.name === 'use') uses.set(el, readUse(el, ids));
    if (el.name === 'symbol') checkSymbol(el);
    ancestors.push(el);
    for (const child of el.children) prepare(child, inClipPath || el.name === 'clipPath', color);
    ancestors.pop();
    if (el.name === 'linearGradient' || el.name === 'radialGradient') gradientElements.push(el);
  };
  prepare(root, false, INITIAL.color);
  // Gradients once every element is prepared: a gradient may inherit the stops of one later in the file.
  for (const el of gradientElements) gradients.set(el, readGradient(el, size, ids));
  // The depth and cycles of references first: no walk over references starts before they are bounded.
  checkExpansion(root, uses, ids, checkpoint);
  checkMaskContent(maskSettings.keys(), uses, checkpoint);

  let segments = 0;
  const spend = (n: number): void => {
    segments += n;
    if (segments > MAX_SEGMENTS) refuse('the drawing is too complex');
  };

  /** The clip path `id` in drawing coordinates for an element whose coordinates `m` maps there; `null` clips everything. */
  const clipOf = (id: string, m: Matrix): Clip | null => {
    const el = ids.get(id)!;
    const base = checkMatrix(multiply(m, el.props!.transform));
    const parts: Clip[] = [];
    for (const child of el.children) {
      // Every child visited counts, so a clip path used many times cannot make unbounded work.
      spend(1);
      checkpoint();
      const props = child.props!;
      // A use inside a clip path draws a shape: the use's transform and x and y, then the shape's own.
      const use = uses.get(child);
      const shape = use?.target ?? child;
      const own = shape.props!;
      if (use && !SHAPES.has(shape.name)) refuse(`use of <${shape.name}> inside a clipPath is not supported`);
      if (use && own.clip !== undefined) refuse('clip-path inside a clipPath is not supported');
      if (use && own.mask !== undefined) refuse('mask inside a clipPath is not supported');
      if (!SHAPES.has(shape.name) || !props.displayed || !own.displayed || (own.visible ?? props.visible) === false) continue;
      const outline = outlineOf(shape);
      if (!outline) continue;
      spend(outline.length);
      const rule = own.clipRule ?? (use ? props.clipRule : undefined) ?? el.props!.clipRule ?? 'nonzero';
      const placed = use ? multiply(multiply(props.transform, [1, 0, 0, 1, use.x, use.y]), own.transform) : own.transform;
      parts.push({ commands: transformPath(outline, checkMatrix(multiply(base, placed))), rule });
    }
    if (parts.length === 0) return null;
    if (parts.length === 1) return parts[0]!;
    if (parts.some((part) => part.rule === 'evenodd')) refuse('clip-rule evenodd with several clip shapes is not supported');
    return { commands: parts.flatMap((part) => part.commands), rule: 'nonzero' };
  };

  let stopsUsed = 0;
  const paint = (spec: PaintSpec, outline: PathCommand[], color: string): { paint: Paint; alpha: number } | undefined => {
    if ('none' in spec) return undefined;
    if ('color' in spec) return { paint: spec.color === CURRENT ? color : spec.color, alpha: 1 };
    const result = gradientPaint(gradients.get(ids.get(spec.ref)!)!, outline);
    // Every use carries its own copy of the stops into the item and the PDF, so each use is charged.
    if (result && typeof result.paint === 'object') {
      spend(result.paint.stops.length);
      stopsUsed += result.paint.stops.length;
      if (stopsUsed > MAX_STOPS_USED) refuse('the drawing uses too many gradient stops');
    }
    return result;
  };

  /** The segments the writer writes for each path: its outline, and its clip paths unless it shares them. */
  const costs = new WeakMap<PathShape, { outline: number; clip: number; commands: PathCommand[] }>();
  /** How deep transparency groups are nested inside each group, the group itself counted. */
  const nesting = new WeakMap<GroupShape, number>();
  let groups = 0;

  /**
   * Adds what an element with `opacity` below 1 drew (`inner`) to `out`. A single path with only a fill or
   * only a stroke takes the opacity into that paint; anything else becomes a transparency group, so that
   * where its shapes overlap the result is not darker.
   */
  const close = (opacity: number, inner: Shape[], out: Shape[]): void => {
    if (inner.length === 0) return;
    const only = inner[0]!;
    if (inner.length === 1 && only.kind === 'path' && (only.fill === undefined) !== (only.stroke === undefined)) {
      if (only.fill !== undefined) only.fillOpacity = (only.fillOpacity ?? 1) * opacity;
      else only.strokeOpacity = (only.strokeOpacity ?? 1) * opacity;
      out.push(only);
      return;
    }
    const depth = 1 + depthOf(inner);
    if (depth > MAX_GROUP_DEPTH) refuse(`transparency groups nested deeper than ${MAX_GROUP_DEPTH} levels`);
    groups += 1;
    if (groups > MAX_GROUPS) refuse(`more than ${MAX_GROUPS} transparency groups`);
    const group: GroupShape = { kind: 'group', opacity, items: inner };
    nesting.set(group, depth);
    out.push(group);
  };

  const depthOf = (list: Shape[]): number => list.reduce((n, shape) => Math.max(n, shape.kind === 'group' ? nesting.get(shape)! : 0), 0);

  /** The segments of the paths in `list`, groups included, as `draw` counted their outlines. */
  const outlineCost = (list: Shape[]): number =>
    list.reduce((n, shape) => n + (shape.kind === 'group' ? outlineCost(shape.items) : costs.get(shape)!.outline), 0);

  let maskUses = 0;
  const maskStyles = new Map<Element, Inherited>();
  /** What the content of a mask inherits: the properties of the mask element and its ancestors. */
  const maskStyle = (mask: Element): Inherited => {
    let style = maskStyles.get(mask);
    if (!style) {
      style = INITIAL;
      for (const ancestor of maskAncestors.get(mask)!) style = inherit(style, ancestor.props!);
      style = inherit(style, mask.props!);
      maskStyles.set(mask, style);
    }
    return style;
  };

  /**
   * Adds what the element `el` drew (`inner`) through the mask `mask` to `out`, as one transparency group
   * with `opacity`. The content is drawn in the element's user space `m`, clipped to the mask's region; a
   * mask that draws nothing hides the element.
   */
  const applyMask = (el: Element, mask: Element, m: Matrix, opacity: number, inner: Shape[], out: Shape[]): void => {
    if (inner.length === 0) return;
    const settings = maskSettings.get(mask)!;
    let box: Bounds | null = null;
    if (settings.boundingBox) {
      if (SHAPES.has(el.name)) {
        // A shape's box in its own coordinates, its user space: computed once per element.
        box = boundsOf(outlineOf(el)!);
      } else {
        // A group's box from the outlines it drew, in its user space: charged first, like drawing them.
        const inverse = invert(m);
        if (inverse) {
          spend(outlineCost(inner));
          box = drawnBounds(inner, inverse, (shape) => costs.get(shape)!.commands, checkpoint);
        }
      }
    }
    const [x, y, w, h] = maskRegion(settings, box, size);
    const region: Clip = { commands: transformPath(rect(inRange(x), inRange(y), inRange(w), inRange(h), 0, 0), m), rule: 'nonzero' };
    const items: Shape[] = [];
    const style = maskStyle(mask);
    for (const child of mask.children) walk(child, m, style, [region], items);
    if (items.length === 0) return;
    const type = mask.props!.maskType ?? 'luminance';
    if (type === 'luminance') toLuminance(items, checkpoint);
    const depth = 1 + Math.max(depthOf(inner), depthOf(items));
    if (depth > MAX_GROUP_DEPTH) refuse(`transparency groups nested deeper than ${MAX_GROUP_DEPTH} levels`);
    groups += 1;
    if (groups > MAX_GROUPS) refuse(`more than ${MAX_GROUPS} transparency groups`);
    const group: GroupShape = { kind: 'group', opacity, items: inner, mask: { type, items } };
    nesting.set(group, depth);
    out.push(group);
  };

  const draw = (el: Element, m: Matrix, style: Inherited, clips: Clip[], opacity: number, out: Shape[]): void => {
    const outline = outlineOf(el);
    if (!outline || !style.visible) return;
    let fillOpacity = style.fillOpacity;
    let strokeOpacity = style.strokeOpacity;
    const filled = el.name === 'line' || fillOpacity <= 0 ? undefined : paint(style.fill, outline, style.color);
    const stroked = style.strokeWidth > 0 && strokeOpacity > 0 ? paint(style.stroke, outline, style.color) : undefined;
    fillOpacity *= filled?.alpha ?? 1;
    strokeOpacity *= stroked?.alpha ?? 1;
    const fill = filled !== undefined && fillOpacity > 0 ? filled.paint : undefined;
    const strokePaint = stroked !== undefined && strokeOpacity > 0 ? stroked.paint : undefined;
    if (fill === undefined && strokePaint === undefined) return;
    const inverse = invert(m);
    // A transform that flattens the shape leaves nothing visible.
    if (!inverse) return;
    const clipLength = clips.reduce((n, clip) => n + clip.commands.length, 0);
    spend(outline.length + clipLength);
    const clip = clips.map(({ commands, rule }) => {
      const local = transformPath(commands, inverse);
      for (const c of local) for (const v of c.points) inRange(v);
      return { d: formatPath(local), rule };
    });
    let stroke: PathStroke | undefined;
    if (strokePaint !== undefined) {
      stroke = {
        width: style.strokeWidth,
        color: strokePaint,
        ...(style.cap !== 'butt' ? { cap: style.cap } : {}),
        ...(style.join !== 'miter' ? { join: style.join } : {}),
        miterLimit: style.miterLimit,
      };
    }
    // The shape's own opacity: into the one paint it has, or a group around both.
    const grouped = opacity < 1 && fill !== undefined && stroke !== undefined;
    if (opacity < 1 && !grouped) {
      if (fill !== undefined) fillOpacity *= opacity;
      else strokeOpacity *= opacity;
    }
    const item: PathShape = {
      kind: 'path',
      d: formatPath(outline),
      transform: m,
      ...(fill !== undefined ? { fill } : {}),
      ...(style.fillRule === 'evenodd' ? { fillRule: 'evenodd' as const } : {}),
      ...(stroke ? { stroke } : {}),
      clip,
      ...(fill !== undefined && fillOpacity < 1 ? { fillOpacity } : {}),
      ...(stroke !== undefined && strokeOpacity < 1 ? { strokeOpacity } : {}),
    };
    costs.set(item, { outline: outline.length, clip: clipLength, commands: outline });
    if (grouped) close(opacity, [item], out);
    else out.push(item);
  };

  /** Draws an element; `viaUse` when a `use` draws it, where a symbol is drawn and its display ignored. */
  const walk = (el: Element, outerMatrix: Matrix, outerStyle: Inherited, outerClips: Clip[], out: Shape[], viaUse = false): void => {
    checkpoint();
    const props = el.props!;
    const symbol = viaUse && el.name === 'symbol';
    if (!symbol && (!props.displayed || NOT_DRAWN.has(el.name))) return;
    const opacity = props.opacity ?? 1;
    if (opacity <= 0) return;
    const use = uses.get(el);
    // On a use, x and y move the element after its own transform (SVG 2): its content, and its clip path
    // and mask with it.
    const own = checkMatrix(multiply(outerMatrix, props.transform));
    const m = use ? checkMatrix(multiply(own, [1, 0, 0, 1, use.x, use.y])) : own;
    const style = inherit(outerStyle, props);
    let clips = outerClips;
    if (symbol && props.overflow !== 'visible' && props.overflow !== 'auto') {
      // A symbol has a viewport of the drawing's size where the use puts it, and clips to it unless its
      // overflow is visible.
      spend(5);
      clips = [...clips, { commands: transformPath(rect(0, 0, size.width, size.height, 0, 0), m), rule: 'nonzero' }];
    }
    if (props.clip !== undefined) {
      const clip = clipOf(props.clip, m);
      if (!clip) return;
      clips = [...clips, clip];
    }
    const mask = props.mask !== undefined ? ids.get(props.mask)! : undefined;
    if (mask) {
      maskUses += 1;
      if (maskUses > MAX_MASK_USES) refuse(`more than ${MAX_MASK_USES} mask uses`);
    }
    if (SHAPES.has(el.name)) {
      if (!mask) {
        draw(el, m, style, clips, opacity, out);
        return;
      }
      // The shape's own opacity goes into the shape (or a group of it), the mask around it.
      const shape: Shape[] = [];
      draw(el, m, style, clips, opacity, shape);
      applyMask(el, mask, m, 1, shape, out);
      return;
    }
    const inner: Shape[] = opacity < 1 || mask ? [] : out;
    if (use) {
      walk(use.target, m, style, clips, inner, true);
    } else {
      for (const child of el.children) walk(child, m, style, clips, inner);
    }
    if (mask) applyMask(el, mask, m, opacity, inner, out);
    else if (opacity < 1) close(opacity, inner, out);
  };

  const viewport: Clip = {
    commands: rect(0, 0, size.width, size.height, 0, 0),
    rule: 'nonzero',
  };
  const shapes: Shape[] = [];
  walk(root, origin, INITIAL, [viewport], shapes);

  /** The segments one placement writes, counted as the writer counts them (see `SvgDrawing.segments`). */
  const written = (list: Shape[]): number => {
    let n = 0;
    list.forEach((shape, k) => {
      if (shape.kind === 'group') {
        n += written(shape.items) + (shape.mask ? written(shape.mask.items) : 0);
        return;
      }
      const cost = costs.get(shape)!;
      const previous = list[k - 1];
      n += cost.outline + (previous?.kind === 'path' && sameClip(previous, shape) ? 0 : cost.clip);
    });
    return n;
  };
  return {
    width: size.width,
    height: size.height,
    items: shapes.map((shape) => ({ ...shape, artifact: 'layout' as const })),
    segments: written(shapes),
  };
}
