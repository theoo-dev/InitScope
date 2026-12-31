import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: [
      'tests/package/**/*.test.ts',
      'tests/packaging/**/*.test.ts',
      'tests/launcher/**/*.test.ts',
      'tests/release/**/*.test.ts',
    ],
  },
});
