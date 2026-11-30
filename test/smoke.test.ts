// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { version } from '../src/index.ts';

describe('package', () => {
  it('exports its version', () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
