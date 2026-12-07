// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// CSS for the SVG reader: the declarations of a `style` attribute, and style sheets in a fixed form. A
// sheet holds rules only, each with a comma list of simple selectors (`*`, a type, `.class` or `#id`) and
// declarations. Everything else is refused. The scanners are hand-written and run once over the text, which
// the reader has already bounded in size.

import { refuse, shown } from './svg-refusal.ts';

export const MAX_STYLE_RULES = 2_000;
export const MAX_SELECTORS = 64;
export const MAX_DECLARATIONS = 64;

export interface Declaration {
  /** In lower case. */
  name: string;
  /** Trimmed, comments removed. */
  value: string;
}

export type Selector = { kind: 'universal' } | { kind: 'type' | 'class' | 'id'; name: string };

export interface Rule {
  selectors: Selector[];
  declarations: Declaration[];
}

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

/**
 * The text without its comments. A comment inside a quoted string is part of the string; a string or a
 * comment that is not closed refuses with `invalid`.
 */
function stripComments(text: string, invalid: string): string {
  if (!text.includes('/*')) return text;
  let out = '';
  let from = 0;
  let quote = '';
  for (let at = 0; at < text.length; at += 1) {
    const c = text[at]!;
    if (quote !== '') {
      if (c === '\\') at += 1;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '/' && text[at + 1] === '*') {
      const end = text.indexOf('*/', at + 2);
      if (end < 0) return refuse(invalid);
      out += `${text.slice(from, at)} `;
      at = end + 1;
      from = end + 2;
    }
  }
  if (quote !== '') return refuse(invalid);
  return out + text.slice(from);
}

const PROPERTY_NAME = /^(?:--[\w\u0080-￿-]*|-?[a-z_][a-z0-9_-]*)$/;
const IMPORTANT = /!\s*important\s*$/i;

/**
 * Splits declarations at `;` outside strings and parentheses. Names are put in lower case; an empty
 * declaration is skipped. `invalid` is the reason for a malformed declaration.
 */
function splitDeclarations(text: string, invalid: string): Declaration[] {
  const out: Declaration[] = [];
  let start = 0;
  let quote = '';
  let depth = 0;
  const take = (end: number): void => {
    const part = text.slice(start, end);
    start = end + 1;
    if (part.trim() === '') return;
    const colon = part.indexOf(':');
    if (colon <= 0) refuse(invalid);
    const name = part.slice(0, colon).trim().toLowerCase();
    if (!PROPERTY_NAME.test(name)) refuse(invalid);
    const value = part.slice(colon + 1).trim();
    if (IMPORTANT.test(value)) refuse('!important is not supported');
    out.push({ name, value });
  };
  for (let at = 0; at < text.length; at += 1) {
    const c = text[at]!;
    if (quote !== '') {
      if (c === '\\') at += 1;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '(') {
      depth += 1;
    } else if (c === ')') {
      depth -= 1;
      if (depth < 0) refuse(invalid);
    } else if (c === ';' && depth === 0) {
      take(at);
    } else if (c === '{' || c === '}') {
      refuse(invalid);
    }
  }
  if (quote !== '' || depth !== 0) refuse(invalid);
  take(text.length);
  return out;
}

/** The declarations of a `style` attribute. */
export function parseStyleAttribute(value: string): Declaration[] {
  return splitDeclarations(stripComments(value, 'invalid style attribute'), 'invalid style attribute');
}

const INVALID_SHEET = 'invalid style sheet';
const IDENT = /^-?[A-Za-z_\u0080-￿][\w\u0080-￿-]*$/;

/** One selector of a comma list, trimmed and not empty. */
function readSelector(text: string): Selector {
  if (text === '*') return { kind: 'universal' };
  if (text.includes('[')) return refuse('attribute selectors are not supported');
  if (text.includes(':')) return refuse('pseudo-classes and pseudo-elements are not supported');
  for (const c of text) if (isSpace(c) || c === '>' || c === '+' || c === '~') return refuse('selector combinators are not supported');
  const first = text[0]!;
  const kind = first === '.' ? 'class' : first === '#' ? 'id' : 'type';
  const name = kind === 'type' ? text : text.slice(1);
  if (IDENT.test(name)) return { kind, name };
  // A sequence of simple selectors such as `g.a`, `.a.b` or `*#b`.
  const parts = text.split(/(?=[.#])/);
  const simple = parts.every((part, k) => (k === 0 && (part === '*' || IDENT.test(part))) || ((part[0] === '.' || part[0] === '#') && IDENT.test(part.slice(1))));
  return refuse(parts.length > 1 && simple ? 'compound selectors are not supported' : INVALID_SHEET);
}

/**
 * The rules of a style sheet. `count` is the number of rules read before this sheet (of earlier sheets);
 * `checkpoint` is called for every rule.
 */
export function parseStyleSheet(raw: string, count: number, checkpoint: () => void): Rule[] {
  const text = stripComments(raw, INVALID_SHEET);
  const rules: Rule[] = [];
  let at = 0;
  for (;;) {
    while (at < text.length && isSpace(text[at]!)) at += 1;
    if (at >= text.length) break;
    checkpoint();
    if (text[at] === '@') {
      let end = at + 1;
      while (end < text.length && /[\w-]/.test(text[end]!)) end += 1;
      return refuse(`@-rule ${shown(text.slice(at, end))} is not supported`);
    }
    const open = text.indexOf('{', at);
    if (open < 0) return refuse(INVALID_SHEET);
    const head = text.slice(at, open);
    if (head.includes('}') || head.includes(';')) return refuse(INVALID_SHEET);
    // The block ends at the first `}` outside strings; a `{` inside it is refused by the declaration scanner.
    let close = -1;
    let quote = '';
    for (let k = open + 1; k < text.length; k += 1) {
      const c = text[k]!;
      if (quote !== '') {
        if (c === '\\') k += 1;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '}') {
        close = k;
        break;
      }
    }
    if (close < 0) return refuse(INVALID_SHEET);
    if (count + rules.length + 1 > MAX_STYLE_RULES) return refuse(`more than ${MAX_STYLE_RULES} style rules`);
    const parts = head.split(',');
    if (parts.length > MAX_SELECTORS) return refuse(`a style rule has more than ${MAX_SELECTORS} selectors`);
    const selectors = parts.map((part) => {
      const trimmed = part.trim();
      return trimmed === '' ? refuse(INVALID_SHEET) : readSelector(trimmed);
    });
    const declarations = splitDeclarations(text.slice(open + 1, close), INVALID_SHEET);
    if (declarations.length > MAX_DECLARATIONS) return refuse(`a style rule has more than ${MAX_DECLARATIONS} declarations`);
    rules.push({ selectors, declarations });
    at = close + 1;
  }
  return rules;
}

/** A declared value and the position of its declaration among all the declarations of the style sheets. */
interface Entry {
  value: string;
  order: number;
}

type Declared = Map<string, Entry>;

/**
 * The declarations of the style sheets by selector, the last one of each property kept. `classes` is the
 * longest class list an element may have.
 */
export class StyleIndex {
  private readonly universal: Declared = new Map();
  private readonly types = new Map<string, Declared>();
  private readonly classes = new Map<string, Declared>();
  private readonly ids = new Map<string, Declared>();
  private order = 0;
  private empty = true;

  /** Adds a rule's declarations of the properties `keep` lets through, in document order. */
  add(rule: Rule, keep: (declaration: Declaration) => boolean): void {
    const kept = rule.declarations.filter(keep);
    for (const selector of rule.selectors) {
      let target: Declared;
      if (selector.kind === 'universal') {
        target = this.universal;
      } else {
        const by = selector.kind === 'type' ? this.types : selector.kind === 'class' ? this.classes : this.ids;
        target = by.get(selector.name) ?? new Map();
        by.set(selector.name, target);
      }
      kept.forEach(({ name, value }, k) => {
        target.set(name, { value, order: this.order + k });
        this.empty = false;
      });
    }
    this.order += rule.declarations.length;
  }

  /**
   * The values the style sheets give an element, by property: from the selectors of the highest
   * specificity that match (id, then class, then type, then `*`), and among those from the last declaration.
   */
  match(type: string, id: string | undefined, classes: string[]): Map<string, string> {
    const out = new Map<string, string>();
    if (this.empty) return out;
    const level = (maps: (Declared | undefined)[]): void => {
      const best = new Map<string, Entry>();
      for (const map of maps) {
        if (!map) continue;
        for (const [name, entry] of map) {
          const known = best.get(name);
          if (!known || entry.order > known.order) best.set(name, entry);
        }
      }
      for (const [name, entry] of best) out.set(name, entry.value);
    };
    level([this.universal]);
    level([this.types.get(type)]);
    level(classes.map((name) => this.classes.get(name)));
    if (id !== undefined) level([this.ids.get(id)]);
    return out;
  }
}
