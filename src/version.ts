// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import pkg from '../package.json' with { type: 'json' };

/** The version of this package. */
export const version: string = pkg.version;

/** Names this renderer in results and as the PDF producer. */
export const renderer: string = `inkvero-pdf-renderer ${version} a-2a`;
