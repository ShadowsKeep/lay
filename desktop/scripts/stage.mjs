// Copy what `lay serve` needs at run time into the app's resources.
// LAY_ROOT is the lay folder; by default the folder that holds desktop/.
import { cp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const lay = path.resolve(process.env.LAY_ROOT ?? path.join(desktop, '..'));
const out = path.join(desktop, 'src-tauri', 'resources', 'lay');

for (const needed of ['dist/cli.js', 'dist/ui/index.html', 'skills/lay/SKILL.md']) {
  try {
    await stat(path.join(lay, needed));
  } catch {
    console.error(`stage: ${path.join(lay, needed)} is missing. Run "npm run build" in ${lay} first.`);
    process.exit(1);
  }
}

await rm(out, { recursive: true, force: true });
// lay, the skill the app can save for AI tools, and lay's two runtime dependencies, whole, with their licences.
for (const part of ['package.json', 'dist', 'skills', 'node_modules/typescript', 'node_modules/yaml']) {
  await cp(path.join(lay, part), path.join(out, part), { recursive: true, dereference: true });
}
console.log(`staged lay from ${lay}`);
