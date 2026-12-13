// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The Unicode data fontkit picks a script by, which the letterless-script test compares with.
declare module 'unicode-properties' {
  export function getScript(codePoint: number): string;
}
