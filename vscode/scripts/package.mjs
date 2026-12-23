// Builds lay-<version>.vsix: the extension with a built lay and its runtime dependencies inside.
import { execSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const extension = path.join(root, 'vscode');
const lay = path.join(extension, 'lay');
const run = (command, cwd) => execSync(command, { cwd, stdio: 'inherit' });

for (const built of [path.join(root, 'dist'), lay, path.join(extension, 'out')]) rmSync(built, { recursive: true, force: true });
run('npm run build', root);
for (const item of ['dist', 'packages/lay-map/runtime', 'grammars', 'library', 'package.json', 'package-lock.json', 'LICENSE']) {
  cpSync(path.join(root, item), path.join(lay, item), { recursive: true });
}
run('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', lay);
run('npx tsc -p vscode/tsconfig.json', root);
run('npx vsce package --no-dependencies', extension);
