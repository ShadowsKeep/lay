import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { themeCss } from './theme/css';

const here = fileURLToPath(new URL('.', import.meta.url));

const TOKENS = fileURLToPath(new URL('./theme/tokens.json', import.meta.url));

/** `virtual:lay-theme.css`: the colours and sizes of tokens.json. Made while Vite builds, so no copy can be out of date. */
const theme = {
  name: 'lay-theme',
  resolveId: (id: string) => (id === 'virtual:lay-theme.css' ? '\0lay-theme.css' : undefined),
  load(this: { addWatchFile(file: string): void }, id: string) {
    if (id !== '\0lay-theme.css') return undefined;
    this.addWatchFile(TOKENS);
    return themeCss(JSON.parse(readFileSync(TOKENS, 'utf8')));
  },
};

const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** `--mode start` builds the first page of the desktop app, which is bundled with the app and not with lay. */
export default defineConfig(({ mode }) => ({
  root: mode === 'start' ? from('./start') : here,
  publicDir: from('./public'),
  base: './',
  plugins: [preact(), theme],
  build: {
    // Must stay dist/ui: emptyOutDir would otherwise wipe the Node build in dist/.
    outDir: from(mode === 'start' ? '../desktop/out/start' : '../dist/ui'),
    emptyOutDir: true,
    sourcemap: mode !== 'start',
    chunkSizeWarningLimit: 2500,
  },
  server: {
    port: 5177,
    proxy: { '/api': 'http://127.0.0.1:4777', '/vendor': 'http://127.0.0.1:4777' },
  },
}));
