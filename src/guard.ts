// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { RenderError } from './errors.ts';
import { isAborted } from './options.ts';

/** Checkpoints between two turns given to the event loop. */
const YIELD_EVERY = 50;

/**
 * The time limit and the abort signal of one render, checked at every checkpoint, and the points where
 * the render gives way to the rest of the process.
 */
export interface Guard {
  /** Throws `ABORTED` when the signal is aborted and `TIMEOUT` when the time limit has passed. */
  checkpoint(): void;
  /**
   * A turn of the event loop to await, then a checkpoint, once `YIELD_EVERY` checkpoints have passed since
   * the last turn; `undefined` before that, so a caller awaits nothing in between.
   */
  pause(): Promise<void> | undefined;
}

/** A macrotask, so that timers, I/O and other renders run before the render continues. */
const nextTurn = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof setImmediate === 'function') setImmediate(resolve);
    else setTimeout(resolve, 0);
  });

/**
 * A guard for a render that started at `started` (from `performance.now()`, a monotonic clock that never
 * reaches the output). Adds no timer and no listener: the signal and the clock are only read.
 */
export function createGuard(options: { signal?: AbortSignal; timeoutMs?: number; started: number }): Guard {
  const { signal, timeoutMs, started } = options;
  let count = 0;
  let lastTurn = 0;
  const checkpoint = (): void => {
    count += 1;
    if (signal && isAborted(signal)) throw new RenderError('ABORTED', 'the render was aborted');
    if (timeoutMs !== undefined && performance.now() - started > timeoutMs) {
      throw new RenderError('TIMEOUT', `the render took longer than ${timeoutMs} ms`, { timeoutMs });
    }
  };
  return {
    checkpoint,
    pause() {
      if (count - lastTurn < YIELD_EVERY) return undefined;
      lastTurn = count;
      return nextTurn().then(checkpoint);
    },
  };
}

/**
 * Runs the steps of a generator to the end and returns its result, awaiting `guard.pause()` at every step
 * it yields. The work between two steps stays synchronous.
 */
export async function drive<T>(steps: Generator<void, T, void>, guard: Guard): Promise<T> {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    const pause = guard.pause();
    if (pause) await pause;
  }
}

/** Runs the steps of a generator to the end without giving way. */
export function runSteps<T>(steps: Generator<void, T, void>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
