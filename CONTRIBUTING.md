# Contributing to Inkvero PDF renderer

Thanks for your interest. Bug reports, documentation fixes and code are all welcome. Before 1.0 the API is not settled yet, so please open an issue to discuss a feature before sending a pull request for it.

By taking part you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md). Security problems are not reported in issues: see [SECURITY.md](SECURITY.md).

## Setup

```sh
git clone https://github.com/Inkvero/pdf-renderer
cd pdf-renderer
npm ci
```

Use Node `>=22` (`.nvmrc` pins 26). The library is one package at the repository root:

```
src/       the library
test/      tests (vitest)
examples/  example documents, also rendered by the tests
docs/      the reference documentation
scripts/   release tooling, the fixture hash script and the timing script
```

## Before opening a pull request

```sh
npm run typecheck
npm run lint
npm test
npm run test:release   # the release script's unit tests
npm run build
```

CI runs the same commands on Node 22 and 26, then renders the fixtures and the examples with `node scripts/print-hashes.mjs` on both, and on the Node.js packages of Alpine Linux and Fedora in containers, and requires the same SHA-256 from each.

Many tests check the written PDFs with independent tools:

- [veraPDF](https://verapdf.org/) validates PDF/A-2a. The tests run it with Docker, so Docker must be installed and running. The image is pinned by digest in `test/support/verapdf-image.txt`; pull it once with `docker pull "$(cat test/support/verapdf-image.txt)"`.
- [Poppler](https://poppler.freedesktop.org/) (`pdfinfo`, `pdftotext`, `pdffonts`, `pdftoppm`) reads the text, fonts and pages back and rasterises pages, for example to read QR codes again. Install it with your package manager (`brew install poppler`, `apt-get install poppler-utils`).

When a tool is missing on your machine, the checks that need it are skipped: veraPDF and the font check with a warning, after which the test goes on; an assertion on extracted text, word positions, the structure tree or a read-back QR code skips the rest of its test, which the test run reports as skipped. In CI (when the `CI` environment variable is set) a missing tool fails the test instead. Before you rely on a local run for a change to the writer or the layout, install both.

`npm run examples -- <directory>` writes the example PDFs, so you can look at them in a viewer.

- Everything is TypeScript with `strict` on.
- Add or update a test for the behaviour you change.
- A change to the published package needs a changeset (`npx changeset`, see [.changeset/README.md](.changeset/README.md)).

## Dependencies

A new runtime dependency needs a reason in the pull request description and a licence compatible with Apache-2.0, and an entry in [NOTICE](NOTICE) if its licence asks for attribution. A dependency must never fetch anything from the network at run time.

The same applies to bundled assets such as fonts and test fixtures: only material we are allowed to redistribute, with its licence.

## Licence and file headers

This project is licensed under the [Apache License 2.0](LICENSE). By submitting a contribution you agree that it is licensed under the same terms (section 5 of the licence); there is no separate contributor licence agreement.

New source files start with this short header:

```ts
// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
```

Use the year the file was created, and keep the header of an existing file as it is. Code copied or adapted from another project keeps that project's copyright notice and licence; say so in the pull request.

## Commits and pull requests

- Keep a pull request to one topic. Small pull requests are reviewed faster.
- Write commit messages in the imperative ("Fix wrapping of long words"), with a short body when the reason is not obvious.
- Link the issue the pull request resolves (`Resolves #123`).

## Reporting bugs

Use the [bug report form](https://github.com/Inkvero/pdf-renderer/issues/new/choose). The most useful reports include the version, the Node.js version and operating system, and the smallest document description and code that reproduces the problem.
