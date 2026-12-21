// Parts of fontkit 3.0.0 (https://github.com/foliojs/fontkit), Copyright (c) 2014-present Devon Govett, under the
// MIT License in LICENSE.txt beside this file: `AATMorxProcessor.processLigature`, line for line, changed for this
// library only to count the work it does: see README.md beside this file.
// The changes are Copyright 2026 The Inkvero Authors, under the Apache License 2.0 of this library.

import type { LayoutMeter } from './counted.ts';

/** What fontkit 3.0.0's ligature step of Apple's tables reads and changes on its processor. */
export interface AppleLigatureProcessor {
  font: { getGlyph(glyph: number, codePoints?: number[]): { id: number; codePoints: number[] } };
  glyphs: { id: number; codePoints: number[] }[];
  ligatureStack: number[];
  subtable: {
    table: {
      ligatureActions: { getItem(index: number): number };
      components: { getItem(index: number): number };
      ligatureList: { getItem(index: number): number };
    };
  };
}

const SET_COMPONENT = 32768;
const PERFORM_ACTION = 8192;
const LAST_MASK = 2147483648;
const STORE_MASK = 1073741824;
const OFFSET_MASK = 1073741823;

/**
 * fontkit 3.0.0's `AATMorxProcessor.processLigature`, counting into `meter`, inside its loop, the code points each step
 * of an action moves: those it puts in front and those already gathered, which move along.
 */
export function countedLigature(meter: LayoutMeter): (this: AppleLigatureProcessor, glyph: unknown, entry: { flags: number; action: number }, index: number) => void {
  return function processLigature(this: AppleLigatureProcessor, glyph, entry, index) {
    if (glyph === null) return;
    if (entry.flags & SET_COMPONENT) this.ligatureStack.push(index);
    if (entry.flags & PERFORM_ACTION) {
      let actions = this.subtable.table.ligatureActions;
      let components = this.subtable.table.components;
      let ligatureList = this.subtable.table.ligatureList;
      let actionIndex = entry.action;
      let last = false;
      let ligatureIndex = 0;
      let codePoints: number[] = [];
      let ligatureGlyphs: number[] = [];
      while (!last) {
        let componentGlyph = this.ligatureStack.pop()!;
        const parts = this.glyphs[componentGlyph]!.codePoints;
        meter.add(1 + codePoints.length + parts.length);
        codePoints.unshift(...parts);
        let action = actions.getItem(actionIndex++);
        last = !!(action & LAST_MASK);
        let store = !!(action & STORE_MASK);
        let offset = ((action & OFFSET_MASK) << 2) >> 2;
        offset += this.glyphs[componentGlyph]!.id;
        let component = components.getItem(offset);
        ligatureIndex += component;
        if (last || store) {
          let ligatureEntry = ligatureList.getItem(ligatureIndex);
          this.glyphs[componentGlyph] = this.font.getGlyph(ligatureEntry, codePoints);
          ligatureGlyphs.push(componentGlyph);
          ligatureIndex = 0;
          codePoints = [];
        } else this.glyphs[componentGlyph] = this.font.getGlyph(65535);
      }
      this.ligatureStack.push(...ligatureGlyphs);
    }
  };
}
