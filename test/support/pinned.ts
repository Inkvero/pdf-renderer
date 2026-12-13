// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { renderer } from '../../src/version.ts';

/** The `/ID` entry of a trailer: the file identifier, which follows from the bytes and so from the version. */
const FILE_ID = /\/ID \[<[0-9a-f]{32}> <[0-9a-f]{32}>\]/;

/** A PDF as text, with the renderer named without its version and the file identifier left empty. */
export const unnamedText = (pdf: Uint8Array): string =>
  Buffer.from(pdf).toString('latin1').replaceAll(renderer, 'inkvero-pdf-renderer').replace(FILE_ID, '/ID []');

/**
 * The sha256 of a PDF without what names the version that wrote it (the producer and the file identifier), to
 * pin the bytes of a document across releases. The pinned bytes hold only while the version string keeps its
 * length: a longer one, such as 0.10.0, moves the offsets of the cross-reference table and the length of the
 * XMP metadata. The tests therefore render as one fixed version of five characters (fixed-version.ts).
 */
export const pinnedHash = (pdf: Uint8Array): string => createHash('sha256').update(unnamedText(pdf), 'latin1').digest('hex');
