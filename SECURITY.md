# Security policy

## Reporting a vulnerability

**Please do not report security problems in public issues, discussions or pull requests.**

Report them privately through GitHub: go to the repository's [Security tab](https://github.com/Inkvero/pdf-renderer/security) and choose **Report a vulnerability** ([direct link](https://github.com/Inkvero/pdf-renderer/security/advisories/new)). This opens a private security advisory that only the maintainers can see.

Please include:

- the package version, or the commit;
- the Node.js version and operating system;
- what an attacker can achieve, and the steps to reproduce it;
- if possible, a minimal input that demonstrates the problem.

We will acknowledge the report within a few working days, keep you informed while we investigate, and credit you in the advisory once a fix is released, unless you prefer not to be named.

## What the renderer protects against

The renderer treats the document, its fonts and its images as untrusted data: nothing in them is evaluated, assets cannot reach files or the network, and limits and an optional time limit bound the work of a render. A font file is read within bounds that follow from its size and from `maxInputBytes`, and a file outside them is refused; a damaged font that is accepted may still be drawn with wrong or missing glyphs. To also bound the memory of the whole process, run the renderer in a process or container of its own with a memory limit. It does not protect against a caller's own code, such as getters or proxies in the input. The details are in [docs/limits.md](docs/limits.md#security).

## Supported versions

Until 1.0, security fixes go into the latest published version only. After 1.0, the latest minor release of the current major version receives security fixes.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Older releases | No |
