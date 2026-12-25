// Copy what `lay serve` needs at run time into the app's resources, with the licence notices.
// LAY_ROOT is the lay folder; by default the folder that holds desktop/.
import { cp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeNotices } from './notices.mjs';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const lay = path.resolve(process.env.LAY_ROOT ?? path.join(desktop, '..'));
const out = path.join(desktop, 'src-tauri', 'resources', 'lay');

for (const needed of ['dist/cli.js', 'dist/ui/index.html', 'desktop/out/start/index.html', 'skills/lay/SKILL.md'].map((file) => path.join(lay, file))) {
  try {
    await stat(needed);
  } catch {
    console.error(`stage: ${needed} is missing. Run "npm run build" in ${lay} first.`);
    process.exit(1);
  }
}

await rm(out, { recursive: true, force: true });
// lay, the skill the app can save for AI tools, the grammars and packs lay ships, the part that reports live
// traffic, and lay's runtime dependencies, whole, with their licences.
for (const part of ['package.json', 'dist', 'skills', 'grammars', 'library', 'packages/lay-map/runtime', 'node_modules/elkjs', 'node_modules/typescript', 'node_modules/yaml', 'node_modules/web-tree-sitter']) {
  await cp(path.join(lay, part), path.join(out, part), { recursive: true, dereference: true });
}
try {
  const { npm, rust, without } = writeNotices({ lay, out, manifest: path.join(desktop, 'src-tauri', 'Cargo.toml') });
  console.log(`licence notices for ${npm} npm and ${rust} Rust packages`);
  if (without.length) {
    const gap = `no licence text for: ${without.join(', ')}`;
    // a release build stops here; any other one only says so
    if (process.env.GITHUB_REF_TYPE === 'tag') throw new Error(gap);
    console.warn(gap);
  }
} catch (error) {
  // Without the folder `tauri build` stops too: no installer goes out without its notices
  await rm(out, { recursive: true, force: true });
  console.error(`stage: ${error.message}`);
  process.exit(1);
}
console.log(`staged lay from ${lay}`);
