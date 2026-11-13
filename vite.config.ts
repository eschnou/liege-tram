import { defineConfig } from 'vitest/config';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Every dev/*.html page is a module sandbox; index.html is the real app. The sandboxes are served by the dev server
// and only built when DEV_PAGES=1 (the production deploy ships the app alone).
const devPages = Object.fromEntries(
  readdirSync(resolve(import.meta.dirname, 'dev'))
    .filter((f) => f.endsWith('.html'))
    .map((f) => [`dev-${f.replace('.html', '')}`, resolve(import.meta.dirname, 'dev', f)]),
);

export default defineConfig({
  server: { host: true },
  build: {
    target: 'es2023',
    rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html'), ...(process.env.DEV_PAGES === '1' ? devPages : {}) } },
  },
  test: { include: ['src/**/*.test.ts', 'tools/**/*.test.ts'], environment: 'node', testTimeout: 60_000 },
});
