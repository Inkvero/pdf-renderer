// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What the font library holds of a font's tables, counted where it is made, by what V8 keeps for it (`TABLE_SIZES`).
// Everything the font library decodes from a table comes out of one of four places, each met on the object itself:
//
// 1. the table as decoded (the guard's own `_decodeTable` calls `countTable`);
// 2. an item of a lazy list (restructure's `LazyArrayValue`), decoded the first time it is asked for: each list met gets
//    an own `get`;
// 3. an item of fontkit's unbounded list (`UnboundedArrayAccessor`, morx), the same way: an own `getItem`;
// 4. the value of a lazy pointer (an accessor restructure puts on a struct, decoded the first time it is read): each one
//    met gets an own accessor, which counts what the first read returns. The walk itself never reads one.
//
// What comes out is walked once and counted against the font's owner through the reader of its table, on the clock of
// the render that made it decode. Objects are sized by the restructure type that made them where it is known (the items
// of a lazy list, and what typed structs hold), read once a type, and by their own keys elsewhere.

import { TABLE_SIZES as S } from './font-limits.ts';
import { session, standAside, TableReader, tablesAside } from './font-reader.ts';
import { fingerprint } from './fonts.ts';
import { layerOf } from './list-layers.ts';

/**
 * The fingerprint (`fingerprint` in `fonts.ts`) of each function of restructure 3.0.2 and fontkit 3.0.0 whose behaviour
 * the sizes rest on: how a lazy list and an unbounded list keep their items, how a lazy pointer keeps its value, and how
 * a struct is set up and filled (its hidden fields). Each is checked once a process, where a size first rests on it. One
 * that is not this code makes the tables be counted high from then on, never low (`standAside`): every number and
 * position read of a table counted as well, and every item given by a list of other code counted unless it is the very object its door
 * counted before.
 * @internal
 */
export const TABLE_CODE: Readonly<Record<string, string>> = Object.freeze({
  'LazyArrayValue.get': '0d0c98d322037c:379',
  'UnboundedArrayAccessor.getItem': '101a4b9fa1a09e:288',
  'Pointer.lazyValue': '1e87478224b06b:206',
  'Struct._setup': '06f72696394087:327',
  'Struct._parseFields': '0b4cb61a26f956:516',
  'Struct.decode': '0b022d806df7f6:235',
  'VersionedStruct.decode': '07e7165cd936de:727',
});

/** Whether each function met is the one of `TABLE_CODE`, once a function. */
const known = new WeakMap<object, boolean>();
const isPinned = (name: string, fn: unknown): boolean => {
  if (typeof fn !== 'function') return false;
  let pinned = known.get(fn);
  if (pinned === undefined) {
    pinned = fingerprint(Function.prototype.toString.call(fn)) === TABLE_CODE[name];
    known.set(fn, pinned);
  }
  return pinned;
};

/** The class name of a restructure or fontkit type object. */
type Type = { constructor: { name: string }; fields?: Record<string, unknown>; process?: unknown; type?: unknown; versions?: Record<string, unknown>; options?: { lazy?: boolean } } | null | undefined;
interface LazyList extends Cache {
  items: unknown[];
  type: Type;
  ctx: unknown;
  stream: unknown;
  get(index: number): unknown;
}
interface UnboundedList extends Cache {
  _items: unknown[];
  type: Type;
  stream: unknown;
  getItem(index: number): unknown;
}

/** The slots the cache of a list is counted for; while it is a dictionary, −1 − the slots counted before it became one. */
const CAPACITY: unique symbol = Symbol('capacity');
/** The items the cache holds by index, and those it holds by another name. */
const COUNT: unique symbol = Symbol('count');
const NAMED: unique symbol = Symbol('named');
/** While the cache is a dictionary, or V8 may have made it one: its highest index (−1 − it once it may be a store again). */
const REACH: unique symbol = Symbol('reach');
/** The objects the list gave that its door counted, where the code of the list does not say that each is made once. */
const MET: unique symbol = Symbol('met');
/** The length of the list's cache when its door last looked, where the code of the list is not the pinned one. */
const LENGTH: unique symbol = Symbol('length');

/** What the model knows of the cache of a list. */
interface Cache {
  [CAPACITY]?: number;
  [COUNT]?: number;
  [NAMED]?: number;
  [REACH]?: number;
  [MET]?: WeakSet<object>;
  [LENGTH]?: number;
}

/** How the objects one struct type makes are sized: bytes, the keys holding more than numbers with their types, the keys of numbers that may not be small integers, and the keys of lazy pointers. */
interface Plan {
  bytes: number;
  keys: string[];
  types: Type[];
  fractions: string[];
  lazy: string[];
}

/** The slots of a dictionary of `entries` entries: a power of two at least 1.5 times as many. */
const dictionarySlots = (entries: number): number => (entries < 3 ? 4 : 2 ** (32 - Math.clz32(entries + (entries >> 1) - 1)));

/** A dictionary of `entries` fields. */
const dictionaryBytes = (entries: number): number => S.fieldDictionary + S.fieldDictionarySlot * dictionarySlots(entries);

/**
 * What V8 holds for an object of `fields` fields and `hidden` more the decoder hides on it (4 on a struct, 2 on a CFF
 * dict, none on one the font library builds itself): with many, its fields are stored one at a time by name and V8
 * keeps them in a dictionary.
 */
function structBytes(fields: number, hidden = 4): number {
  const all = fields + hidden;
  if (all >= S.manyFields) return dictionaryBytes(all);
  return S.struct + (fields > 0 ? S.structFields + S.slot * (fields + 2) : 0);
}

/**
 * What V8 holds for a decoded object with `lazy` lazy pointers among its `fields` (and `hidden` more): an accessor put on
 * an object makes it a dictionary, and each pointer keeps the getter the decoder made and the counting one put in its
 * place.
 */
function holderBytes(fields: number, hidden: number, lazy: number): number {
  const all = fields + hidden;
  let capacity = S.accessorDictionaryCapacity;
  while (capacity < all + (all >> 1)) capacity *= 2;
  return S.accessorDictionary + S.fieldDictionarySlot * capacity + S.lazyPointer * lazy;
}

/** Fields whose struct may hold a lazy pointer where no type tells it: those fontkit 3.0.0 makes lazily (the cmap subtable, the CFF charset and encoding). */
const LAZY_FIELDS: ReadonlySet<string> = new Set(['table', 'Encoding', 'charset']);
/** The fields of a value record of a positioning table. */
const VALUE_FIELDS: ReadonlySet<string> = new Set(['xPlacement', 'yPlacement', 'xAdvance', 'yAdvance', 'xPlaDevice', 'yPlaDevice', 'xAdvDevice', 'yAdvDevice']);

const checked = new WeakSet<object>();
const plans = new WeakMap<object, Plan | null>();
const versionPlans = new WeakMap<object, Map<unknown, Plan | null>>();

/** Whether the restructure classes a plan rests on are the pinned ones; met once each. */
function structCode(type: object): boolean {
  const proto = Object.getPrototypeOf(type) as Record<string, unknown> | null;
  if (proto === null) return false;
  let structProto: Record<string, unknown> | null = proto;
  while (structProto !== null && (structProto.constructor as { name?: string } | undefined)?.name !== 'Struct') structProto = Object.getPrototypeOf(structProto) as Record<string, unknown> | null;
  if (structProto === null) {
    standAside();
    return false;
  }
  let ok = isPinned('Struct._setup', structProto._setup) && isPinned('Struct._parseFields', structProto._parseFields) && isPinned('Struct.decode', structProto.decode);
  if (proto !== structProto) ok &&= isPinned('VersionedStruct.decode', proto.decode);
  // Another way of setting up a struct may give it more than it is sized for here.
  if (!ok) standAside();
  return ok;
}

/** The restructure number types whose values may lie outside the small integers V8 keeps in place. */
const WIDE_NUMBERS = new Set(['UInt32', 'Int32', 'Float', 'Double']);

/** The plan of the field sets given; null where the keys an object of it gets are not known from them alone. */
function planOfFields(fieldSets: readonly Record<string, unknown>[], extra: number): Plan | null {
  const plan: Plan = { bytes: 0, keys: [], types: [], fractions: [], lazy: [] };
  let count = extra;
  for (const fields of fieldSets) {
    for (const key in fields) {
      const field = fields[key] as Type | ((...args: unknown[]) => unknown);
      if (typeof field === 'function' || field === null || typeof field !== 'object') return null;
      const name = field.constructor.name;
      // A reserved field sets no key; an optional one, or one of a type not known here, may or may not.
      if (name === 'Reserved') continue;
      if (name === 'Optional') return null;
      count += 1;
      // A number of 32 bits, or with a fraction, may be one V8 keeps as an object of its own.
      if (name === 'NumberT' && !WIDE_NUMBERS.has(String(field.type))) continue;
      if (name === 'Fixed' || name === 'NumberT') {
        plan.fractions.push(key);
        continue;
      }
      if (name === 'Pointer' && field.options?.lazy === true) {
        plan.lazy.push(key);
        continue;
      }
      plan.keys.push(key);
      plan.types.push(name === 'Pointer' ? (field.type as Type) : field);
    }
  }
  plan.bytes = plan.lazy.length > 0 ? holderBytes(count, 4, plan.lazy.length) : structBytes(count);
  return plan;
}

/** The plan for an object made by `type`, or undefined where the type does not give one. */
function planOf(type: Type, value: object): Plan | null | undefined {
  if (type === null || type === undefined || typeof type !== 'object' || tablesAside()) return undefined;
  const name = type.constructor.name;
  // The code of each struct type is looked at when it is first met, whatever it gives.
  if ((name === 'Struct' || name === 'VersionedStruct') && !checked.has(type)) {
    checked.add(type);
    if (!structCode(type)) return undefined;
  }
  if (name === 'Struct') {
    let plan = plans.get(type);
    if (plan === undefined) {
      plan = type.process != null || type.fields === undefined ? null : planOfFields([type.fields], 0);
      plans.set(type, plan);
    }
    return plan;
  }
  if (name === 'VersionedStruct') {
    if (type.process != null || type.versions === undefined) return undefined;
    const version = (value as { version?: unknown }).version;
    let byVersion = versionPlans.get(type);
    if (byVersion === undefined) versionPlans.set(type, (byVersion = new Map()));
    let plan = byVersion.get(version);
    if (plan === undefined) {
      const fields = type.versions[version as string] as Type | Record<string, unknown> | undefined;
      const header = type.versions.header as Record<string, unknown> | undefined;
      plan =
        fields === undefined || fields === null || (fields as { constructor: { name: string } }).constructor.name === 'VersionedStruct'
          ? null
          : planOfFields(header ? [header, fields as Record<string, unknown>] : [fields as Record<string, unknown>], 1);
      byVersion.set(version, plan);
    }
    return plan;
  }
  return undefined;
}

/** What V8 holds for an array of `n` items pushed one by one into `[]`. */
function arrayBytes(n: number): number {
  if (n === 0) return S.emptyArray;
  let capacity = 0;
  while (capacity < n) capacity = Math.floor(1.5 * (capacity + 1)) + 16;
  return S.array + S.slot * capacity;
}

/** A key that names an item of an object, not a field: an index. */
const INDEX = /^(?:0|[1-9]\d{0,9})$/;

/** A holey store of `capacity` slots, and a dictionary of `entries` items. */
const storeBytes = (capacity: number): number => (capacity === 0 ? 0 : S.cache + S.slot * capacity);
const itemsBytes = (entries: number): number => S.dictionary + S.fieldDictionarySlot * dictionarySlots(entries);
/** The slots V8 makes when an item lands at `index`, past the store. */
const grown = (index: number): number => Math.floor(1.5 * (index + 1)) + 16;

/**
 * What the cache of a list grows by when an item is first stored at `index`, as V8 keeps arrays: a holey store, grown to
 * half again past the item; a dictionary once an item lands `cacheGap` past the store; and a store again once the
 * dictionary would save less than half of it. A large store that is nearly empty V8 makes a dictionary or not by the age
 * of the list: from then on (`REACH` set) it is counted as the larger of what the two may have become.
 */
function grow(cache: Cache, index: number): number {
  const count = cache[COUNT] ?? 0;
  const capacity = cache[CAPACITY] ?? 0;
  const reach = cache[REACH];
  cache[COUNT] = count + 1;
  if (capacity < 0) return growDictionary(cache, index, count, -1 - capacity, reach!);
  if (index < capacity && reach === undefined) return 0;
  if (index - capacity >= S.cacheGap) {
    cache[CAPACITY] = -1 - capacity;
    cache[REACH] = index;
    return Math.max(0, itemsBytes(count + 1) - storeBytes(capacity));
  }
  let next = index < capacity ? capacity : grown(index);
  if (reach !== undefined) {
    const highest = Math.max(reach < 0 ? -1 - reach : reach, index);
    // Once the dictionary may have become a store again, that store may have been grown at any item up to the highest.
    const again = reach < 0 || 6 * dictionarySlots(count) > highest;
    if (again) next = Math.max(next, grown(highest));
    cache[REACH] = again ? -1 - highest : highest;
  }
  let made = 0;
  if (reach === undefined && next > S.cacheSmall && 9 * dictionarySlots(count) <= next) {
    cache[REACH] = index;
    made = S.cacheAgain;
  }
  cache[CAPACITY] = next;
  return storeBytes(next) - storeBytes(capacity) + made;
}

/** `grow` while the cache is a dictionary of `count` items up to `reach`, a store of `before` slots counted until it became one. */
function growDictionary(cache: Cache, index: number, count: number, before: number, reach: number): number {
  const counted = Math.max(storeBytes(before), itemsBytes(count));
  const highest = Math.max(reach, index);
  if (6 * dictionarySlots(count) <= highest) {
    cache[REACH] = highest;
    return Math.max(0, itemsBytes(count + 1) - counted);
  }
  cache[CAPACITY] = highest + 1;
  cache[REACH] = undefined;
  return Math.max(0, storeBytes(highest + 1) + S.cacheAgain - counted);
}

/** The most names V8 keeps on an array before it keeps them in a dictionary. */
const FEW_NAMES = 19;

/**
 * What the cache of a list grows by when an item is first stored in it under `index`, whatever was asked for: an index,
 * or a name (one that is no number, or lies between two items).
 */
function stored(cache: Cache, index: unknown): number {
  const marks = cache[COUNT] === undefined && cache[NAMED] === undefined ? S.cacheMarks : 0;
  if (typeof index === 'number' ? Number.isInteger(index) && index >= 0 && index < 0xffffffff : INDEX.test(String(index)) && Number(index) < 0xffffffff) return marks + grow(cache, Number(index));
  const names = cache[NAMED] ?? 0;
  cache[NAMED] = names + 1;
  return marks + namesBytes(names + 1) - namesBytes(names) + stringBytes(String(index));
}

/** What an array holds to keep `names` items by name, without the names. */
const namesBytes = (names: number): number => (names === 0 ? 0 : Math.max(S.cacheName * (1 + Math.min(names, FEW_NAMES)), names > FEW_NAMES ? dictionaryBytes(names) : 0));

/**
 * What V8 holds for the items of an object stored at the indexes given, ascending (keys that are numbers, as the font
 * library's name table has them).
 */
function elementsBytes(indexes: readonly number[]): number {
  const cache: Cache = {};
  let bytes = 0;
  for (const index of indexes) bytes += grow(cache, index);
  return bytes;
}

const stringBytes = (text: string): number => (S.string + (/[\u0100-\uffff]/.test(text) ? 2 : 1) * text.length + 7) & ~7;

/** The objects a walk looks at between two reads of the clock. */
const WALK_CLOCK = 1_024;

/** Takes `steps` off the clock of the render the walk is for. */
function tick(stream: unknown, steps: number): void {
  if (stream instanceof TableReader) stream.holdTable(0, steps);
  else session().tick(steps);
}

/** What to charge a walk to: the reader of the table the value came from, else the render that runs. */
function charge(stream: unknown, bytes: number, steps: number): void {
  if (stream instanceof TableReader) stream.holdTable(bytes, steps);
  else session().hold(bytes);
}

let lazyGet: ((this: LazyList, index: number) => unknown) | undefined;
let lazyGetPinned = false;
let unboundedGetItem: ((this: UnboundedList, index: number) => unknown) | undefined;
let unboundedPinned = false;

/** Counts an item the pinned code of a list just gave for `index`, and what the cache grew by. `had`: it held the index before. */
function countItem(list: LazyList | UnboundedList, items: unknown[], index: number, had: boolean, value: unknown): void {
  // Only what the list keeps takes a slot: nothing outside the list does, and an item of none does.
  const room = !had && Object.hasOwn(items, index) ? stored(list, index) : 0;
  const walked = walk(value, list.type, list.stream);
  charge(list.stream, walked.bytes + room, walked.objects || 1);
}

/** Set once a list of other code was found to store more than it was asked for: what each keeps is then gone through at every item made. */
let storesMore = false;

/** The items a list keeps now: its code may put another array in place of the one it had. */
/** Where a list keeps its items: `items` for a lazy list, `_items` for an unbounded one. */
type ItemsKey = 'items' | '_items';
const itemsOf = (list: LazyList | UnboundedList, key: ItemsKey): unknown[] => (key === '_items' ? (list as UnboundedList)._items : (list as LazyList).items);

/**
 * Asks a list for `index` where the code it is read by is not the pinned one, and counts what it gives and keeps, read
 * from the list after its code ran, also where that failed. An object is counted unless it is the very one this door
 * counted before (`MET`, which keeps none of them, and is counted itself), whatever index it came from; asking for it
 * again is a step.
 */
function askOther(list: LazyList | UnboundedList, get: (this: never, index: number) => unknown, index: number, key: ItemsKey): unknown {
  const before = itemsOf(list, key);
  const had = before[index] !== undefined || Object.hasOwn(before, index);
  let value: unknown;
  try {
    value = get.call(list as never, index);
    return value;
  } finally {
    // An object counted before, kept where it was, and nothing more kept: a step.
    if (had && isObject(value) && list[MET]?.has(value) === true && itemsOf(list, key) === before && before.length === list[LENGTH]) {
      charge(list.stream, 0, 1);
    } else countOther(list, key, before, index, had, value);
  }
}

function countOther(list: LazyList | UnboundedList, key: ItemsKey, before: unknown[], index: number, had: boolean, value: unknown): void {
  const items = itemsOf(list, key);
  let bytes = items === before ? 0 : S.array + storeBytes(items.length);
  if (!had && Object.hasOwn(items, index)) bytes += stored(list, index);
  // What was stored past the index as well.
  const { length } = items;
  if (length !== list[LENGTH]) {
    list[LENGTH] = length;
    const capacity = list[CAPACITY] ?? 0;
    if (capacity < 0 ? length - 1 > (list[REACH] ?? 0) : length > capacity) bytes += stored(list, length - 1);
  }
  let objects = 1;
  const object = isObject(value);
  let given = object && list[MET]?.has(value) !== true;
  // Each time the cache has doubled, its items are numbered: more than were asked for are counted as they are found.
  if (given || !had) {
    bytes += numbered(list, items, value);
    objects += numberedObjects;
  }
  if (object) {
    if (given) bytes += meet(list, value) + (had ? S.foundSlot : 0);
  } else given = true;
  if (given) {
    const walked = walk(value, list.type, list.stream);
    bytes += walked.bytes;
    objects += walked.objects;
  }
  charge(list.stream, bytes, objects);
}

/** The objects `numbered` went through, the last time. */
let numberedObjects = 0;

/**
 * Numbers the items the cache of `list` holds each time it has doubled, and at every item made once a list was found to
 * store more than it was asked for; counts those found, but `value`: gives their bytes, their objects in `numberedObjects`.
 */
function numbered(list: LazyList | UnboundedList, items: unknown[], value: unknown): number {
  const counted = (list[COUNT] ?? 0) + (list[NAMED] ?? 0);
  numberedObjects = 0;
  if (!storesMore && (counted & (counted - 1)) !== 0) return 0;
  const keys = Object.keys(items);
  const more = keys.length - counted;
  numberedObjects = keys.length;
  if (more <= 0) return 0;
  storesMore = true;
  list[COUNT] = (list[COUNT] ?? 0) + more;
  let bytes = more * (S.foundSlot + S.heapNumber);
  for (const key of keys) {
    const item = (items as unknown as Record<string, unknown>)[key];
    if (item !== value && isObject(item) && list[MET]?.has(item) !== true) {
      const walked = walk(item, list.type, list.stream);
      bytes += meet(list, item) + walked.bytes;
      numberedObjects += walked.objects;
    }
  }
  return bytes;
}

const isObject = (value: unknown): value is object => (typeof value === 'object' ? value !== null : typeof value === 'function');

/** Notes that the door of `list` counts `value`; gives what the note takes. */
function meet(list: Cache, value: object): number {
  let met = list[MET];
  const first = met === undefined;
  if (met === undefined) list[MET] = met = new WeakSet();
  met.add(value);
  return S.metItem + (first ? S.metItems : 0);
}

/** Door 2: an item of a lazy list, counted when it is first decoded. */
function countedGet(this: LazyList, index: number): unknown {
  if (!lazyGetPinned) return askOther(this, lazyGet!, index, 'items');
  const have = this.items[index];
  if (have != null) return have;
  const had = have !== undefined || Object.hasOwn(this.items, index);
  const value = lazyGet!.call(this, index);
  countItem(this, this.items, index, had, value);
  return value;
}

/** Door 3: an item of an unbounded list (fontkit's morx tables), the same way. */
function countedGetItem(this: UnboundedList, index: number): unknown {
  if (!unboundedPinned) return askOther(this, unboundedGetItem!, index, '_items');
  const have = this._items[index];
  if (have != null) return have;
  const had = have !== undefined || Object.hasOwn(this._items, index);
  const value = unboundedGetItem!.call(this, index);
  countItem(this, this._items, index, had, value);
  return value;
}

/** The own accessors of door 4, so that one is never put on twice. */
const counting = new WeakSet<object>();

/** Door 4: the lazy pointer `key` of `holder`, if it is one, gets an own accessor counting what its first read returns. */
function lazyDoor(holder: object, key: string, stream: unknown): void {
  const property = Object.getOwnPropertyDescriptor(holder, key);
  const get = property?.get;
  if (get === undefined || counting.has(get)) return;
  // The pinned getter decodes once and keeps the value: what a later read returns is counted already. What another one
  // returns is counted unless it is the very value the last read returned (kept here, and counted).
  const pinned = isPinned('Pointer.lazyValue', get);
  let counted: unknown = counting;
  const own = function (this: unknown): unknown {
    const value: unknown = get.call(this);
    if (pinned && counted !== counting) return value;
    if (value === counted) charge(stream, 0, 1);
    else {
      counted = value;
      const walked = walk(value, undefined, stream);
      charge(stream, walked.bytes, walked.objects || 1);
    }
    return value;
  };
  counting.add(own);
  Object.defineProperty(holder, key, { get: own, enumerable: property!.enumerable, configurable: true });
}

/** A lazy or unbounded list: its door, once, and its own bytes; 0 when `value` is neither; −1 when it was met already. */
function list(value: object): number {
  const lazy = value as Partial<LazyList> & { base?: unknown };
  if (typeof lazy.get === 'function' && Array.isArray(lazy.items) && 'base' in lazy) {
    // The count of work may be on the list already: the door then goes under it.
    const over = layerOf(lazy.get);
    const get = over === undefined ? lazy.get : over.get;
    if (get === countedGet) return -1;
    if (lazyGet === undefined) {
      lazyGet = get as (this: LazyList, index: number) => unknown;
      lazyGetPinned = isPinned('LazyArrayValue.get', lazyGet);
      if (!lazyGetPinned) standAside();
    } else if (get !== lazyGet) {
      // A lazy list of other code than the one met first: its items are not counted at its door, so the tables are
      // counted high.
      standAside();
      return 0;
    }
    if (over === undefined) Object.defineProperty(lazy, 'get', { value: countedGet, configurable: true, writable: true });
    else over.get = countedGet as (index: number) => unknown;
    const context = lazy.ctx as object | null | undefined;
    const made = typeof context === 'object' && context !== null && Object.prototype.propertyIsEnumerable.call(context, '_startOffset');
    return S.lazyList + (made ? S.lazyContext : 0);
  }
  const unbounded = value as Partial<UnboundedList>;
  if (typeof unbounded.getItem === 'function' && Array.isArray(unbounded._items)) {
    if (unbounded.getItem === countedGetItem) return -1;
    if (unboundedGetItem === undefined) {
      unboundedGetItem = unbounded.getItem as (this: UnboundedList, index: number) => unknown;
      unboundedPinned = isPinned('UnboundedArrayAccessor.getItem', unboundedGetItem);
      if (!unboundedPinned) standAside();
    } else if (unbounded.getItem !== unboundedGetItem) {
      standAside();
      return 0;
    }
    Object.defineProperty(unbounded, 'getItem', { value: countedGetItem, configurable: true, writable: true });
    return S.lazyList;
  }
  return 0;
}

/** The walk's stacks and seen set, reused; a walk that starts inside another (a door reached while walking) takes its own. */
const shared = { values: [] as unknown[], types: [] as Type[], seen: new Set<object>(), busy: false };

/** The bytes of `root` and of all it holds that is not counted yet (a lazy item, pointer or list is counted at its door), and the objects walked. */
export function walk(root: unknown, rootType: Type, stream: unknown): { bytes: number; objects: number } {
  if (typeof root !== 'object' || root === null) return { bytes: scalarBytes(root), objects: 0 };
  const nested = shared.busy;
  const values = nested ? [] : shared.values;
  const types: Type[] = nested ? [] : shared.types;
  const seen = nested ? new Set<object>() : shared.seen;
  shared.busy = true;
  try {
    return walkFrom(root, rootType, stream, values, types, seen);
  } finally {
    seen.clear();
    if (!nested) {
      shared.busy = false;
      values.length = 0;
      types.length = 0;
    }
  }
}

function scalarBytes(value: unknown): number {
  if (typeof value === 'string') return stringBytes(value);
  if (typeof value === 'number') return Number.isInteger(value) && value <= 0x3fffffff && value >= -0x40000000 ? 0 : S.heapNumber;
  if (typeof value === 'function') return S.function;
  return 0;
}

function walkFrom(root: object, rootType: Type, stream: unknown, values: unknown[], types: Type[], seen: Set<object>): { bytes: number; objects: number } {
  let bytes = 0;
  let objects = 0;
  let top = 1;
  values[0] = root;
  types[0] = rootType;
  const push = (value: unknown, type: Type): void => {
    if (typeof value === 'object') {
      if (value !== null) {
        values[top] = value;
        types[top] = type;
        top += 1;
      }
    } else bytes += scalarBytes(value);
  };
  while (top > 0) {
    top -= 1;
    const value = values[top] as object;
    let type = types[top];
    values[top] = undefined;
    if (seen.has(value)) continue;
    seen.add(value);
    // The reader of a table, which a parsed CFF table keeps: counted with the font's file.
    if (value instanceof TableReader) continue;
    objects += 1;
    // The clock of the render, read as the walk goes: a table of many objects is stopped within its time limit.
    if (objects >= WALK_CLOCK) {
      tick(stream, objects);
      objects = 0;
    }
    // A pointer's value was made by the type it points to.
    while (type !== null && type !== undefined && type.constructor.name === 'Pointer') type = type.type as Type;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
      bytes += S.byteView;
      continue;
    }
    if (Array.isArray(value)) {
      const items = value as unknown[];
      bytes += arrayBytes(items.length) + (Object.prototype.hasOwnProperty.call(items, '_startOffset') ? S.arrayFields : 0);
      const itemType = type !== null && type !== undefined && type.constructor.name === 'ArrayT' && !tablesAside() ? (type.type as Type) : undefined;
      if (itemType !== null && itemType !== undefined) {
        const name = itemType.constructor.name;
        if (name === 'NumberT') {
          objects += items.length;
          continue;
        }
        // Items of a struct type of numbers only: its size each, none looked into.
        if (name === 'Struct' && items.length > 0) {
          const plan = planOf(itemType, items[0] as object);
          if (plan && plan.keys.length === 0 && plan.fractions.length === 0 && plan.lazy.length === 0) {
            bytes += plan.bytes * items.length;
            objects += items.length;
            continue;
          }
        }
      }
      for (let i = 0; i < items.length; i += 1) push(items[i], itemType);
      continue;
    }
    const own = list(value);
    if (own !== 0) {
      if (own > 0) bytes += own;
      continue;
    }
    const record = value as Record<string, unknown>;
    if (type !== null && type !== undefined && type.constructor.name === 'ValueRecord') {
      // fontkit's value record deletes a field it made: a dictionary. Its keys are those its format names.
      let fields = 0;
      for (const key in record) {
        fields += 1;
        push(record[key], undefined);
      }
      bytes += S.valueRecord + S.valueRecordField * fields;
      continue;
    }
    const plan = planOf(type, value);
    if (plan) {
      bytes += plan.bytes;
      for (const key of plan.fractions) bytes += scalarBytes(record[key]);
      for (const key of plan.lazy) lazyDoor(value, key, stream);
      const keys = plan.keys;
      for (let k = 0; k < keys.length; k += 1) push(record[keys[k]!], plan.types[k]);
      continue;
    }
    // Not known by its type: each own enumerable key once. A lazy pointer is never read here: it gets its door.
    let fields = 0;
    let valueFields = 0;
    let lazy = 0;
    // An object the font library builds itself takes its keys from the file: they are counted, and its items apart.
    const built = !('_startOffset' in record) && !('_currentOffset' in record);
    let keyBytes = 0;
    const indexes: number[] = [];
    for (const key in record) {
      if (built) {
        if (INDEX.test(key) && +key < 0xffffffff) {
          indexes.push(+key);
          push(record[key], undefined);
          continue;
        }
        keyBytes += stringBytes(key);
      }
      fields += 1;
      if (VALUE_FIELDS.has(key)) valueFields += 1;
      if (LAZY_FIELDS.has(key) && Object.getOwnPropertyDescriptor(record, key)?.get !== undefined) {
        lazyDoor(value, key, stream);
        lazy += 1;
        continue;
      }
      push(record[key], undefined);
    }
    const struct = '_startOffset' in record;
    if (struct && fields > 0 && valueFields === fields && !('rel' in record)) bytes += S.valueRecord + S.valueRecordField * fields;
    // A struct with no field and a parent: a value record of a format that names none, as far as can be told.
    else if (struct && fields === 0 && typeof (record as { parent?: unknown }).parent === 'object') bytes += S.valueRecord;
    else if (!struct && fields === 2 && 'offset' in record && 'length' in record) bytes += S.indexEntry;
    else if (lazy > 0) bytes += holderBytes(fields, '_currentOffset' in record ? 4 : struct ? 2 : 0, lazy);
    else bytes += structBytes(fields, '_currentOffset' in record ? 4 : struct ? 2 : 0);
    // Few keys are names in the font library's code, shared; many come from the file, each a string of its own.
    if (built) bytes += (fields >= S.manyFields ? keyBytes : 0) + elementsBytes(indexes);
  }
  return { bytes, objects };
}

/** Door 1: a table the font library just decoded, read through `reader`. */
export function countTable(tag: string, table: unknown, reader: TableReader | undefined): void {
  const walked = walk(table, undefined, reader);
  let bytes = walked.bytes;
  // morx: the state machine the font library keeps for each subtable it runs, made outside the table.
  if (tag === 'morx') {
    const chains = (table as { chains?: unknown } | null | undefined)?.chains;
    if (Array.isArray(chains)) for (const chain of chains) bytes += S.stateMachine * ((chain as { subtables?: unknown[] } | null)?.subtables?.length ?? 0);
  }
  // GSUB and GPOS: the map of features by tag the font library builds for the script it lays out, its keys from the file.
  if (tag === 'GSUB' || tag === 'GPOS') {
    const features = (table as { featureList?: unknown } | null | undefined)?.featureList;
    if (Array.isArray(features)) {
      const tags = new Set<string>();
      for (const record of features) {
        const name = (record as { tag?: unknown } | null)?.tag;
        if (typeof name === 'string') tags.add(name);
      }
      bytes += structBytes(tags.size, 0);
      if (tags.size >= S.manyFields) for (const name of tags) bytes += stringBytes(name);
    }
  }
  charge(reader, bytes, walked.objects);
}

/** The last run of each font object's layout engine, while it is kept: its bytes and the render they are counted on. */
const lastRuns = new WeakMap<object, { bytes: number; on: ReturnType<typeof session> }>();

/** Gives back the last run a font object's layout engine keeps, as its next run begins (it is let go then). */
export function endLastRun(font: object): void {
  const last = lastRuns.get(font);
  if (last === undefined) return;
  lastRuns.delete(font);
  if (last.on === session()) last.on.giveBack(last.bytes);
}

/** Counts a run of at most `glyphs` while it is laid out, on the render that lays it out; gives what it counted. */
export function holdRun(glyphs: number): number {
  const bytes = S.runGlyph * glyphs;
  session().hold(bytes);
  return bytes;
}

/** Counts the run of `glyphs` a font object's layout engine keeps until its next run. */
export function holdLastRun(font: object, glyphs: number): void {
  const bytes = S.runGlyph * glyphs;
  keepRun(font, bytes);
  session().hold(bytes);
}

/** Notes `bytes`, counted on the render that runs, as the last run of a font object's layout engine. */
export function keepRun(font: object, bytes: number): void {
  lastRuns.set(font, { bytes, on: session() });
}
