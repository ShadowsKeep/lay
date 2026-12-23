import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: here,
  base: './',
  plugins: [preact()],
  build: {
    // Must stay dist/ui: emptyOutDir would otherwise wipe the Node build in dist/.
    outDir: fileURLToPath(new URL('../dist/ui', import.meta.url)),
    emptyOutDir: true,
    sourcemap: true,
    chunkSizeWarningLimit: 2500,
  },
  server: {
    port: 5177,
    proxy: { '/api': 'http://127.0.0.1:4777', '/vendor': 'http://127.0.0.1:4777' },
  },
});
