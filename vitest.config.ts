import { fileURLToPath } from 'node:url';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

/** The test files that count objects of a class left alive. */
const COUNTING = ['test/render-lets-go.test.ts', 'test/document-fonts.test.ts', 'test/rejected-error.test.ts'];

const config: ViteUserConfig = defineConfig({
  // The examples import the package by its name; the tests run them against the source.
  resolve: { alias: { '@inkvero/pdf-renderer': fileURLToPath(new URL('./src/index.ts', import.meta.url)) } },
  test: {
    environment: 'node',
    globals: true,
    // Every test renders as one fixed version, so that pinned bytes do not move with a release.
    setupFiles: ['test/support/fixed-version.ts'],
    projects: [
      { extends: true, test: { name: 'main', include: ['test/**/*.test.ts'], exclude: COUNTING } },
      // The tests that count the objects left alive run where the optimizing compiler works in the thread of the tests:
      // working beside them, it holds the objects it compiles code for until its job is installed. These flags take
      // effect only when the process starts.
      { extends: true, test: { name: 'counting', include: COUNTING, execArgv: ['--no-concurrent-recompilation', '--no-concurrent-osr'] } },
    ],
  },
  // The tests run the source as a measuring build, with counting mode: the published build has none
  // (`test/counting-build.test.ts`).
  define: { __FONT_COUNTS__: 'true' },
});

export default config;
