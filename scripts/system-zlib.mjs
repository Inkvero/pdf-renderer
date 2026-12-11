// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Prints the Node.js version and its zlib, and fails unless this Node.js links the system's zlib instead of
// the one official builds bundle. CI runs it before comparing hashes on a distribution's Node.js package:
// should the package move to the bundled zlib, the comparison would no longer test anything.
const shared = process.config.variables.node_shared_zlib;
console.log(`${process.version} zlib ${process.versions.zlib} shared ${shared}`);
if (shared !== true && shared !== 'true') {
  console.error('this Node.js does not link the system zlib');
  process.exit(1);
}
