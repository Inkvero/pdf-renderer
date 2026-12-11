// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The deflate every compressed byte of a PDF comes from: pako, pinned to one exact version, never the zlib
// of the Node.js build that runs the render. Node.js builds that link the system's zlib (or zlib-ng)
// compress differently from the official builds, and a Node.js release may change its bundled zlib; the
// bytes of a PDF would follow. pako 3.0.3 at these settings gives exactly the bytes of the zlib the
// official Node.js builds bundle, so documents written before it was used keep their bytes. A change of
// the pinned version can change the bytes of every document, and is made only on purpose.

import { Deflate, Z_FINISH, Z_NO_FLUSH, Z_SYNC_FLUSH, deflate as pakoDeflate } from 'pako';

/** `data` as one zlib stream (header, deflate data, Adler-32), at `level`; zlib's default level is 6. */
export const deflate = (data: Uint8Array, level = 6): Uint8Array => pakoDeflate(data, { level });

/**
 * Bytes given to the deflate between two checkpoints, see `deflatePieces`: about 11 ms of work at level 6 on
 * the slowest data measured (two-valued pixels), and up to 90 ms on a heavily loaded machine.
 */
export const PIECE_BYTES = 64 * 1024;

/**
 * `data` as one zlib stream at level 6, the bytes `deflate(data)` gives, fed to the deflate in pieces of
 * `PIECE_BYTES` with `checkpoint` called after each, so that a time limit or an abort stops the work within
 * a piece. The pieces are pushed without a flush, which leaves the deflate's choices, and so the bytes, as
 * they are for one call. What `checkpoint` throws is passed on.
 */
export function deflatePieces(data: Uint8Array, checkpoint: () => void): Uint8Array {
  const deflater = new Deflate({ level: 6 });
  for (let at = 0; at < data.length; at += PIECE_BYTES) {
    deflater.push(data.subarray(at, at + PIECE_BYTES), Z_NO_FLUSH);
    checkpoint();
  }
  deflater.push(new Uint8Array(0), Z_FINISH);
  if (deflater.err) throw new Error(`deflate failed: ${deflater.msg}`);
  return deflater.result;
}

/**
 * `data` as raw deflate data without header or check value, ended with a sync flush (an empty stored block)
 * instead of a final block, so that further raw data can follow it in the same stream.
 */
export function deflateRawFlushed(data: Uint8Array, level: number): Uint8Array {
  const deflater = new Deflate({ level, raw: true });
  deflater.push(data, Z_SYNC_FLUSH);
  if (deflater.err) throw new Error(`deflate failed: ${deflater.msg}`);
  const { chunks } = deflater;
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
