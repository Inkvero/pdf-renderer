// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * A character of a script of its own: anything but Common (digits, punctuation, spaces, symbols), Inherited
 * (combining marks) and Unknown (unassigned and private-use code points). The shaper picks a script from the first
 * such character of a text, and takes the font's default script for a text without one.
 */
const OWN_SCRIPT = /[^\p{Script=Common}\p{Script=Inherited}\p{Script=Unknown}]/u;

/**
 * Whether `text` has no character of a script of its own, so that the shaper, left to itself, would shape it under
 * the font's default script.
 * @internal
 */
export const hasNoScript = (text: string): boolean => !OWN_SCRIPT.test(text);
