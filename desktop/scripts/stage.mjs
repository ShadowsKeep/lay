// Copy what `lay serve` needs at run time into the app's resources.
// LAY_ROOT is the lay folder; by default the folder that holds desktop/.
import { cp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const lay = path.resolve(process.env.LAY_ROOT ?? path.join(desktop, '..'));
const out = path.join(desktop, 'src-tauri', 'resources', 'lay');

for (const needed of ['dist/cli.js', 'dist/ui/index.html']) {
  try {
    await stat(path.join(lay, needed));
  } catch {
    console.error(`stage: ${path.join(lay, needed)} is missing. Run "npm run build" in ${lay} first.`);
    process.exit(1);
  }
}

await rm(out, { recursive: true, force: true });
// The two runtime dependencies of lay, whole, with their licence files.
for (const part of ['package.json', 'dist', 'node_modules/typescript', 'node_modules/yaml']) {
  await cp(path.join(lay, part), path.join(out, part), { recursive: true, dereference: true });
}
console.log(`staged lay from ${lay}`);
