// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// SVG files with long chains of references of every kind the reader follows, and the deepest drawing it
// accepts: the inputs that would make a recursive walk over references run out of stack.

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const svg = (body: string): string => `<svg ${NS} viewBox="0 0 10 10">${body}</svg>`;

/** A chain of `links` groups, each drawing the next through `use`, ending in a rect: `#a0` starts it. */
const groupChain = (links: number, element = 'g'): string => {
  let out = '';
  for (let k = 0; k < links; k += 1) out += `<${element} id="a${k}"><use href="#a${k + 1}"/></${element}>`;
  return `${out}<rect id="a${links}" width="1" height="1"/>`;
};

/** A chain of gradients, each inheriting from the next through `href`. */
const gradientChain = (links: number): string => {
  let out = '';
  for (let k = 0; k < links; k += 1) out += `<linearGradient id="a${k}" href="#a${k + 1}"/>`;
  return `${out}<linearGradient id="a${links}"><stop stop-color="red"/><stop offset="1"/></linearGradient>`;
};

export type ChainKind = 'use-g' | 'use-symbol' | 'mask-content' | 'clip-content' | 'gradient-href';
export const CHAIN_KINDS: ChainKind[] = ['use-g', 'use-symbol', 'mask-content', 'clip-content', 'gradient-href'];

/** A file with a chain of `links` references of `kind`, drawn from the root (`used`) or only defined. */
export function chain(kind: ChainKind, links: number, used: boolean): string {
  switch (kind) {
    case 'use-g':
      return svg(`<defs>${groupChain(links)}</defs>${used ? '<use href="#a0"/>' : ''}`);
    case 'use-symbol':
      return svg(`${groupChain(links, 'symbol')}${used ? '<use href="#a0"/>' : ''}`);
    case 'mask-content':
      return svg(`<defs>${groupChain(links)}</defs><mask id="m"><use href="#a0"/></mask>${used ? '<rect width="5" height="5" mask="url(#m)"/>' : ''}`);
    case 'clip-content':
      return svg(`<defs>${groupChain(links)}</defs><clipPath id="c"><use href="#a0"/></clipPath>${used ? '<rect width="5" height="5" clip-path="url(#c)"/>' : ''}`);
    default:
      return svg(`<defs>${gradientChain(links)}</defs>${used ? '<rect width="5" height="5" fill="url(#a0)"/>' : ''}`);
  }
}

/**
 * The deepest drawing the reader accepts: 128 elements nested in one another once `use` and the mask are
 * expanded, through all 8 `use` levels, the last inside a mask's content, with a clip path, opacity and a
 * gradient at the bottom. `extra` nests that many more.
 */
export function deepest(extra = 0): string {
  const nest = (n: number, inner: string): string => `${'<g>'.repeat(n)}${inner}${'</g>'.repeat(n)}`;
  let defs = `<linearGradient id="gr"><stop stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0.5"/></linearGradient><clipPath id="c"><rect width="9" height="9"/></clipPath>`;
  // l0 holds 13 groups, the opacity group and the leaf: 16 levels with l0 itself.
  defs += `<g id="l0">${nest(13 + extra, '<g opacity="0.5" clip-path="url(#c)"><rect width="5" height="5" fill="url(#gr)"/><circle r="2" fill="white"/></g>')}</g>`;
  // Each level: the group, 12 groups and the use: 14 levels.
  for (let k = 1; k < 8; k += 1) defs += `<g id="l${k}">${nest(12, `<use href="#l${k - 1}"/>`)}</g>`;
  // The root, 2 groups, the masked rect, its mask, 8 groups and the use: 14; then 7 levels of 14 and l0's 16.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs>${defs}</defs><mask id="m">${nest(8, '<use href="#l7"/>')}</mask>${nest(2, '<rect width="9" height="9" mask="url(#m)"/>')}</svg>`;
}
