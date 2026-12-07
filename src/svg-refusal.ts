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
