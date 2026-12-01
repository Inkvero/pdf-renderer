// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Affine matrices and the path data of `path` items. That path data is always normalised: absolute `M x y`,
// `L x y`, `C x1 y1 x2 y2 x y` and `Z`, separated by single spaces.

/** `[a, b, c, d, e, f]`: maps (x, y) to (a x + c y + e, b x + d y + f). */
export type Matrix = [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` after `n`: the matrix that applies `n` first, then `m`. */
export const multiply = (m: readonly number[], n: readonly number[]): Matrix => {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = m;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = n;
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
};

/** The inverse of `m`, or `null` when it flattens the plane. */
export const invert = (m: readonly number[]): Matrix | null => {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
};

const apply = (m: readonly number[], x: number, y: number): [number, number] => [
  m[0]! * x + m[2]! * y + m[4]!,
  m[1]! * x + m[3]! * y + m[5]!,
];

/** One normalised command with its points as `x, y` pairs. */
export interface PathCommand {
  op: 'M' | 'L' | 'C' | 'Z';
  points: number[];
}

const ARITY = { M: 2, L: 2, C: 6, Z: 0 } as const;

/** Reads normalised path data back into commands. */
export function parsePath(d: string): PathCommand[] {
  const tokens = d === '' ? [] : d.split(' ');
  const out: PathCommand[] = [];
  let i = 0;
  while (i < tokens.length) {
    const op = tokens[i++] as PathCommand['op'];
    const n = ARITY[op];
    if (n === undefined) throw new Error(`internal error: path data is not normalised: ${d.slice(0, 40)}`);
    out.push({ op, points: tokens.slice(i, i + n).map(Number) });
    i += n;
  }
  return out;
}

/** Commands written as normalised path data. */
export const formatPath = (commands: PathCommand[]): string =>
  commands.map((c) => (c.points.length === 0 ? c.op : `${c.op} ${c.points.join(' ')}`)).join(' ');

/** The path with every point mapped through `m`: exact for lines and cubic curves. */
export const transformPath = (commands: PathCommand[], m: readonly number[]): PathCommand[] =>
  commands.map((c) => {
    const points: number[] = [];
    for (let k = 0; k < c.points.length; k += 2) points.push(...apply(m, c.points[k]!, c.points[k + 1]!));
    return { op: c.op, points };
  });

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Parameters in (0, 1) where one coordinate of a cubic curve has a turning point. */
function extrema(p0: number, p1: number, p2: number, p3: number): number[] {
  // The derivative is a t^2 + b t + c.
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      roots.push((-b + s) / (2 * a), (-b - s) / (2 * a));
    }
  }
  return roots.filter((t) => t > 1e-9 && t < 1 - 1e-9);
}

const bezier = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};

/**
 * The exact bounding box of what a path draws after `m`: segment ends and the turning points of curves,
 * never the control points. Moves that start nothing do not count. `null` for a path that draws nothing.
 */
export function pathBounds(d: string | PathCommand[], m: readonly number[]): Bounds | null {
  const commands = transformPath(typeof d === 'string' ? parsePath(d) : d, m);
  let box: Bounds | null = null;
  const add = (x: number, y: number): void => {
    if (!box) box = { minX: x, minY: y, maxX: x, maxY: y };
    else {
      box.minX = Math.min(box.minX, x);
      box.minY = Math.min(box.minY, y);
      box.maxX = Math.max(box.maxX, x);
      box.maxY = Math.max(box.maxY, y);
    }
  };
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  for (const { op, points: p } of commands) {
    if (op === 'M') {
      [x, y] = [p[0]!, p[1]!];
      [startX, startY] = [x, y];
    } else if (op === 'L') {
      add(x, y);
      [x, y] = [p[0]!, p[1]!];
      add(x, y);
    } else if (op === 'C') {
      add(x, y);
      add(p[4]!, p[5]!);
      for (const t of extrema(x, p[0]!, p[2]!, p[4]!)) add(bezier(x, p[0]!, p[2]!, p[4]!, t), bezier(y, p[1]!, p[3]!, p[5]!, t));
      for (const t of extrema(y, p[1]!, p[3]!, p[5]!)) add(bezier(x, p[0]!, p[2]!, p[4]!, t), bezier(y, p[1]!, p[3]!, p[5]!, t));
      [x, y] = [p[4]!, p[5]!];
    } else {
      [x, y] = [startX, startY];
    }
  }
  return box;
}
