import { fileURLToPath } from 'node:url';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

const config: ViteUserConfig = defineConfig({
  // The examples import the package by its name; the tests run them against the source.
  resolve: { alias: { '@inkvero/pdf-renderer': fileURLToPath(new URL('./src/index.ts', import.meta.url)) } },
  test: {
    environment: 'node',
    globals: true,
    include: ['test/**/*.test.ts'],
    // Every test renders as one fixed version, so that pinned bytes do not move with a release.
    setupFiles: ['test/support/fixed-version.ts'],
  },
  // The tests run the source as a measuring build, with counting mode: the published build has none
  // (`test/counting-build.test.ts`).
  define: { __FONT_COUNTS__: 'true' },
});

export default config;
