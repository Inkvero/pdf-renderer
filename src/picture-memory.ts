// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What renders with `rememberPictures: true` keep of their PNG assets for later ones: for each file, found by the
// SHA-256 of its bytes, what `readPng` gave (its size and the file to embed) and the pixels the writer compressed
// while embedding it (colour and alpha). A later render takes them instead of reading, decoding and compressing the
// file again, and so writes the same bytes. A file is kept only once a render has read it and embedded it whole: a
// render stopped half way keeps nothing of the file it was on. With `maxImageResolution`, a file reduced to fewer
// pixels is embedded as its reduction instead: that is kept in the same way, by the key of the file and the size it
// was reduced to (`reducedKey`), within the same bounds.

import { registerMemory } from './memory.ts';

/** Files kept at most. */
export const MAX_KEPT_PICTURES = 8;
/** Bytes kept at most, in all: the files to embed, and their colour and alpha as compressed. */
export const MAX_KEPT_PICTURE_BYTES = 32_000_000;
/** A picture whose kept bytes (the file to embed, colour and alpha as compressed) are more than this is not kept. */
export const MAX_PICTURE_BYTES = 16_000_000;

/** What a render read of a PNG, and the pixels its embedding compressed. */
export interface KeptPicture {
  readonly width: number;
  readonly height: number;
  /** The file to embed, as `readPng` gave it: the file itself or its plain 8-bit rewrite. */
  readonly data: Uint8Array;
  /** The SHA-256 of `data`, by which the writer embeds each distinct file once. */
  readonly dataKey: string;
  /** The colour of the pixels as compressed while embedding, when the writer decoded and compressed them. */
  readonly colour?: Uint8Array;
  /** The alpha of the pixels as compressed while embedding, when the image has transparency. */
  readonly alpha?: Uint8Array;
}

interface Entry {
  picture: KeptPicture;
  bytes: number;
}

/** The key of the reduction of the file with SHA-256 `key` to `size`: never the SHA-256 of a file. */
export const reducedKey = (key: string, size: { width: number; height: number }): string => `${key} ${size.width}x${size.height}`;

const bytesOf = (picture: KeptPicture): number => picture.data.length + (picture.colour?.length ?? 0) + (picture.alpha?.length ?? 0);

/** The kept PNGs, by the SHA-256 of the file, the one used longest ago forgotten first. @internal */
export class PictureMemory {
  /** By key, the one used longest ago first. */
  readonly #kept = new Map<string, Entry>();
  #bytes = 0;
  #generation = 0;
  /** Files found by a render, and files a render embedded from what was kept, for tests. */
  hits: number = 0;
  reused: number = 0;

  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly maxFileBytes: number;

  constructor(maxFiles: number = MAX_KEPT_PICTURES, maxBytes: number = MAX_KEPT_PICTURE_BYTES, maxFileBytes: number = MAX_PICTURE_BYTES) {
    this.maxFiles = maxFiles;
    this.maxBytes = maxBytes;
    this.maxFileBytes = maxFileBytes;
  }

  /** What was kept of the file with SHA-256 `key`, now the one used last, or `undefined`. */
  find(key: string): KeptPicture | undefined {
    const entry = this.#kept.get(key);
    if (!entry) return undefined;
    this.hits += 1;
    this.#kept.delete(key);
    this.#kept.set(key, entry);
    return entry.picture;
  }

  /**
   * Keeps `picture` as what the file with SHA-256 `key` gives, unless it is over the bound for one file or the
   * memory was emptied since `generation` (what `generation` was when the render started). Forgets the files used
   * longest ago until the bounds hold. Whether it is kept.
   */
  keep(key: string, picture: KeptPicture, generation: number): boolean {
    if (generation !== this.#generation) return false;
    const bytes = bytesOf(picture);
    if (bytes > this.maxFileBytes || bytes > this.maxBytes || this.maxFiles < 1) return false;
    const before = this.#kept.get(key);
    if (before) {
      this.#kept.delete(key);
      this.#bytes -= before.bytes;
    }
    this.#kept.set(key, { picture, bytes });
    this.#bytes += bytes;
    for (const [oldest, gone] of this.#kept) {
      if (this.#kept.size <= this.maxFiles && this.#bytes <= this.maxBytes) break;
      this.#kept.delete(oldest);
      this.#bytes -= gone.bytes;
    }
    return true;
  }

  /** Counts the times the memory was emptied: a render keeps nothing once it differs from what it was at its start. */
  get generation(): number {
    return this.#generation;
  }

  /** Files kept. */
  get size(): number {
    return this.#kept.size;
  }

  /** Bytes kept: the files to embed, and their colour and alpha as compressed. */
  get bytes(): number {
    return this.#bytes;
  }

  /** The keys kept, the one used longest ago first, for tests. */
  keys(): string[] {
    return [...this.#kept.keys()];
  }

  /** Forgets every file, and starts counting again. */
  clear(): void {
    this.#kept.clear();
    this.#bytes = 0;
    this.#generation += 1;
    this.hits = 0;
    this.reused = 0;
  }
}

/** The picture memory renders with `rememberPictures: true` share. @internal */
export const pictureMemory: PictureMemory = new PictureMemory();
registerMemory('pictures', () => pictureMemory.clear());

/** What one render knows of a file to embed: its key, and what was kept of it, if it was found. */
interface Known {
  key: string;
  width: number;
  height: number;
  kept: KeptPicture | undefined;
}

/**
 * The picture memory as one render with `rememberPictures: true` uses it: the assets read find the files kept, and
 * the writer embeds those from what was kept and keeps the others once it has embedded them.
 */
export class PictureSession {
  readonly #memory: PictureMemory;
  readonly #generation: number;
  /** By the file to embed (the array the layout passes on to the writer), what the render knows of it. */
  readonly #known = new Map<Uint8Array, Known>();

  constructor(memory: PictureMemory = pictureMemory) {
    this.#memory = memory;
    this.#generation = memory.generation;
  }

  /** What was kept of the file with SHA-256 `key` (or of a reduction, by its `reducedKey`), or `undefined`; remembered for the writer. */
  find(key: string): KeptPicture | undefined {
    const kept = this.#memory.find(key);
    if (kept) this.#known.set(kept.data, { key, width: kept.width, height: kept.height, kept });
    return kept;
  }

  /**
   * Remembers, for the writer, that the file with SHA-256 `key` was read now and gave `png`; or, with a key of
   * `reducedKey`, that a file was reduced now and gave `png`.
   */
  read(key: string, png: { width: number; height: number; data: Uint8Array }): void {
    this.#known.set(png.data, { key, width: png.width, height: png.height, kept: undefined });
  }

  /** The key of the file whose file to embed is `data`, if the render read it or found it in the memory. */
  keyOf(data: Uint8Array): string | undefined {
    return this.#known.get(data)?.key;
  }

  /** What was kept of the file to embed `data`, if the assets (or the reduction of a file) found it in the memory. */
  kept(data: Uint8Array): KeptPicture | undefined {
    return this.#known.get(data)?.kept;
  }

  /** Keeps a file read by this render, once its embedding has ended, with the pixels it compressed. */
  embedded(data: Uint8Array, dataKey: string, pixels: { colour?: Uint8Array; alpha?: Uint8Array }): void {
    const known = this.#known.get(data);
    if (!known || known.kept) return;
    const picture: KeptPicture = {
      width: known.width,
      height: known.height,
      data,
      dataKey,
      ...(pixels.colour ? { colour: pixels.colour } : {}),
      ...(pixels.alpha ? { alpha: pixels.alpha } : {}),
    };
    this.#memory.keep(known.key, picture, this.#generation);
  }

  /** Counts an image embedded from what was kept. */
  reused(): void {
    this.#memory.reused += 1;
  }
}
