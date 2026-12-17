# bidi-js 1.1.0 (copied source)

The JavaScript source of [bidi-js](https://github.com/lojjic/bidi-js) 1.1.0 by Jason Johnston, an
implementation of the Unicode Bidirectional Algorithm (UAX #9) with its data from Unicode 13.0.0, under the
MIT License (`LICENSE.txt` beside this file). This library uses it for the embedding levels of paragraphs with
right-to-left text, through `src/text/bidi-levels.ts`.

Taken from the npm package `bidi-js@1.1.0`
(`https://registry.npmjs.org/bidi-js/-/bidi-js-1.1.0.tgz`, integrity
`sha512-fX1Onk0tdVPC7obPWB5EbJ1z7NVhLq4m2xZLq2YXBkxzMXIGRpNMU88n0EPgWseKl12J7zXs7qrDxPK4sRs2fg==`, SHA-256 of the
`.tgz` `8a89fce4e2b00c5141929ecde8336e955901e8fa2c7f01c6b5c9732639dd4175`).

Copied byte for byte from the package's `src/` directory and its root, and unchanged except for
`embeddingLevels.js` (see below). The hashes are those of the files in the package:

| File | SHA-256 |
| --- | --- |
| `brackets.js` | `7d8f738e5f2846dda4bc8c0b37927f1f0612b63e493b47fd6dd0e92cce011442` |
| `charTypes.js` | `20fa32814428a127d0208d25fdce7b0deb4d2f35093902ffe3c296741dd9e331` |
| `embeddingLevels.js` | `4410f80ed0db244f11b2eb98c3304bec805f4a04025c6f5c9caf6b2c491e4a66` |
| `index.js` | `66ff278e0ed5bd7eb6980a2b4a651ee439006863cfa3157a331972b3f0231776` |
| `mirroring.js` | `552fb2bf9f042d994ff76bdf2200fa63bef460b3381a99d0e4fc6ea735db17f0` |
| `reordering.js` | `e1ca9fe5008caf4021f48c5cce5763970b72232c300219df996d2368803b8c1c` |
| `data/bidiBrackets.data.js` | `604ed2f6fa127fa157ab26ee5807983441def7534762560b80a829ca1c1e296c` |
| `data/bidiCharTypes.data.js` | `51a4ef34407e7b65592b1279457d9bbc8f97800d2b7a6df816aa8e0dde95a71c` |
| `data/bidiMirroring.data.js` | `7ad45798b2e3073c6564176faee6a683943553e3f57f9c299817c73c450f09d7` |
| `util/parseCharacterMap.js` | `c9cbba2103272afe4b810e9cf0e14e9eb24580ae1279ea47947e382962b6400a` |
| `LICENSE.txt` (from the package root) | `49d4d143fed599deb502a0fe6e02f49832f87e9a3a4cd0502e469596d50faa6d` |

`embeddingLevels.js` is modified for this library. As it is here, its SHA-256 is
`03f526a57f463e19ec3c6c81cf47a9ad8ac6c777417fe197390e0adb66e44442`. A line at its top says that it is modified, and
three rules are written differently in it, with the same levels for the base direction `ltr`, the only one this
library uses:

- Rule W2: one forward pass carries the last strong type, as the file does for rule W7.
- Rule N0: the canonical forms of a bracket are looked up where the bracket is read, not where it is compared.
- Rule L1: the levels before a separator are reset back to the separator before it, or to the start of the
  paragraph.

`test/bidi-levels.test.ts` compares the levels with a plain reference of the rules, for that direction.

Written for this library: this README and `index.d.ts` (the types of the two functions used). The copied files
are not linted (`.oxlintrc.json` ignores this directory). A new release of bidi-js is applied by copying its files
and making the three changes to `embeddingLevels.js` again; the tests of the Unicode conformance files
(`test/bidi-conformance.test.ts`) and `test/bidi-levels.test.ts` prove the result.
