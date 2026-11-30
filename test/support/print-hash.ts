// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Renders the basic fixture from the sources and prints its sha256. Run by the determinism test in a new process.
import { render } from '../../src/index.ts';
import { basicFixture } from './fixtures.ts';

const { document, fonts } = basicFixture();
console.log((await render(document, { fonts })).sha256);
