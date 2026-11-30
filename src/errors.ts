// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

export type RenderErrorCode =
  | 'DOCUMENT_INVALID'
  | 'MISSING_GLYPH'
  | 'ASSET_INVALID'
  | 'LIMIT_EXCEEDED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'LAYOUT_IMPOSSIBLE';

/** The error thrown for every problem the renderer reports. */
export class RenderError extends Error {
  readonly code: RenderErrorCode;
  /** Extra context, for example `{ path: 'content[3].rows[0]' }` or `{ asset: 'logo' }`. */
  readonly details: Record<string, unknown>;

  constructor(code: RenderErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'RenderError';
    this.code = code;
    this.details = details;
  }
}
