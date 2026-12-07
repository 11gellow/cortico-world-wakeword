import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * `cortico/*` resolves through the `cortico` devDependency. A `pnpm link`ed checkout lives outside
 * this directory, so it has to be allowed explicitly or vite reports its modules as missing.
 */
const FRAMEWORK_DIR = realpathSync(dirname(createRequire(import.meta.url).resolve('cortico/package.json')));

export default defineConfig({
  server: {
    fs: { allow: [fileURLToPath(new URL('./', import.meta.url)), FRAMEWORK_DIR] },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    env: { CORTICO_LANGUAGE: 'zh' },
    testTimeout: 20000,
    pool: 'forks',
  },
});
