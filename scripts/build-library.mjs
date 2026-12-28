/**
 * Bundles each library-src/<name>/ into library/<name>.mjs: one unminified file, so a person can read a
 * pack before allowing it. The built files are committed; a test rebuilds them and compares.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export async function buildPack(name) {
  const dir = join(ROOT, 'library-src', name);
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  const bundle = await rolldown({ input: join(dir, 'index.ts'), cwd: ROOT, platform: 'node', resolve: { extensionAlias: { '.js': ['.ts', '.js'] } } });
  const { output } = await bundle.generate({ format: 'esm', minify: false, codeSplitting: false });
  await bundle.close();
  // lay reads a pack's name and version from a literal in its default export, without running it
  const exported = /\nexport \{ (\w+) as default \};\s*$/;
  const code = output[0].code.replace(/\r\n/g, '\n');
  const match = exported.exec(code);
  if (!match) throw new Error(`${name}: the bundle does not end in a single default export`);
  const literal = ['name', 'version', 'description', 'requires'].filter((key) => meta[key] !== undefined).map((key) => `  ${key}: ${JSON.stringify(meta[key])}`);
  const header = `// Built from library-src/${name}/ by "npm run build:library". Edit the source, not this file.\n`;
  return `${header}${code.replace(exported, '')}\nexport default {\n  ...${match[1]},\n${literal.join(',\n')}\n};\n`;
}

export const packNames = () =>
  readdirSync(join(ROOT, 'library-src'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(ROOT, 'library-src', entry.name, 'meta.json')))
    .map((entry) => entry.name)
    .sort();

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(join(ROOT, 'library'), { recursive: true });
  for (const name of packNames()) {
    const code = await buildPack(name);
    writeFileSync(join(ROOT, 'library', `${name}.mjs`), code);
    console.log(`library/${name}.mjs  ${(Buffer.byteLength(code) / 1024).toFixed(0)} KB`);
  }
}
