// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A lazy list of a table may have two methods of ours in place of its `get`: the one that counts the memory of its items
// (`table-memory.ts`) and, outside it, the one that counts the work of going through them (`text/shaping-meter.ts`).
// Each is known by what it is, never by the list having a `get` of its own, so each is put on once, in either order.

type Get = (index: number) => unknown;

/** Each `get` the count of work put on a list, with the `get` it calls. */
const layers = new WeakMap<Get, { get: Get }>();

/** Notes that `outer`, just made, is the count of work on a list, and calls `under.get`. */
export const layer = (outer: Get, under: { get: Get }): void => void layers.set(outer, under);

/** What the count of work on a list calls, if `get` is one. */
export const layerOf = (get: Get): { get: Get } | undefined => layers.get(get);
