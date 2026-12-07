// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { RefusedFeature } from './errors.ts';

/**
 * Why an SVG is refused; the reader turns it into `ASSET_INVALID` for the asset. `feature` names the kind of
 * SVG feature behind the refusal, only for filters, live text and blend modes.
 */
export class Refused extends Error {
  readonly reason: string;
  readonly feature: RefusedFeature | undefined;

  constructor(reason: string, feature?: RefusedFeature) {
    super(reason);
    this.reason = reason;
    this.feature = feature;
  }
}

export const refuse = (reason: string, feature?: RefusedFeature): never => {
  throw new Refused(reason, feature);
};

const TEXT_ELEMENTS = new Set(['text', 'tspan', 'textPath', 'tref']);

/** The feature an element outside the subset belongs to: `filter` for `filter` and every `fe*` primitive, `text` for text elements. */
export const elementFeature = (name: string): RefusedFeature | undefined => {
  if (name === 'filter' || /^fe[A-Z]/.test(name)) return 'filter';
  if (TEXT_ELEMENTS.has(name)) return 'text';
  return undefined;
};

/** The feature of a property refused at a value other than its initial one. */
export const propertyFeature = (name: string): RefusedFeature | undefined => {
  if (name === 'filter') return 'filter';
  if (name === 'mix-blend-mode') return 'blend-mode';
  return undefined;
};

/** The longest piece of the input a reason repeats; a longer one is cut and ends with an ellipsis. */
const SHOWN = 64;

/** A piece of the input as a reason repeats it: as it is, or its first 64 characters and an ellipsis. */
export const shown = (text: string): string => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);
