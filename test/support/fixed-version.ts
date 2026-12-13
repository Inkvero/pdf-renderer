// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Every test renders as one fixed version. A PDF names the version that wrote it, and the length of that name
// moves the offsets of the cross-reference table and the length of the XMP metadata, so the bytes pinned in the
// tests would change with a release whose version is longer or shorter (0.10.0 after 0.9.0), although nothing
// in the document did. The fixed version has the five characters the pins were taken with. The real version is
// checked in smoke.test.ts.

vi.mock('../../src/version.ts', () => ({ version: '0.0.0', renderer: 'inkvero-pdf-renderer 0.0.0 a-2a' }));
