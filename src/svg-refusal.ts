// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/** Why an SVG is refused; the reader turns it into `ASSET_INVALID` for the asset. */
export class Refused extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export const refuse = (reason: string): never => {
  throw new Refused(reason);
};

/** The longest piece of the input a reason repeats; a longer one is cut and ends with an ellipsis. */
const SHOWN = 64;

/** A piece of the input as a reason repeats it: as it is, or its first 64 characters and an ellipsis. */
export const shown = (text: string): string => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);
