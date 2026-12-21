import { defineConfig, type UserConfig } from 'tsdown';

// One ES module entry for Node. Declarations are emitted with Oxc and bundled into one index.d.ts.
const config: UserConfig = defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  dts: { generator: 'oxc' },
  sourcemap: false,
  clean: true,
  // The published build has no counting mode (`src/font-limits.ts`).
  define: { __FONT_COUNTS__: 'false' },
});

export default config;
