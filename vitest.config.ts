import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // there is no `vscode` package: it exists only inside VS Code
  resolve: { alias: { vscode: fileURLToPath(new URL('./test/helpers/vscode-stub.ts', import.meta.url)) } },
  test: {
    include: ['test/**/*.test.ts', 'ui/src/**/*.test.ts'],
    exclude: ['test/fixtures/**', 'node_modules/**'],
    testTimeout: 60000,
    // HOME, USERPROFILE and LAY_HOME point at a temp folder: no test writes into the real home
    setupFiles: ['test/setup/isolate-home.ts'],
    // no test server is given a port fetch refuses to connect to
    globalSetup: ['test/setup/hold-blocked-ports.ts'],
  },
});
