/**
 * Model persistence (docs/DESIGN.md "src/store/index.ts" and "Scale").
 *
 * The model lives in `<outDir>/model.ndjson` (default outDir: a folder outside the project, see outdir.ts):
 *   line 1   header JSON: every Model field except entities/relations/issues, plus "format":"lay-ndjson-1"
 *   then     one JSON object per line, tagged: {"t":"e",...entity}, {"t":"r",...relation}, {"t":"i",...issue}
 *            in model order.
 * It is written with a stream and read with readline, so no single giant string is ever built
 * (a 13k-file model is ~300 MB+ of JSON, near V8's max string length). Writes are atomic
 * (temp file + rename) so a reader never sees a half-written model while `lay serve --watch`
 * rewrites it. A legacy v0.1 `model.json` is still loaded when no model.ndjson exists.
 *
 * Also reads the optional `<root>/lay.rules.json` (parsing lives in src/query/rules.ts).
 */
import { createReadStream, createWriteStream, promises as fsp } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { Entity, Issue, Model, Relation } from '../model/types.js';
import { normalizeModelInPlace } from '../query/normalize.js';
import { RULES_FILE, type RulesConfig, parseRules } from '../query/rules.js';
import { assertPlainFile, assertUnmoved, ensureDir } from './outdir.js';

export { defaultOutDir } from './outdir.js';

export const MODEL_FILE = 'model.ndjson';
/** v0.1 single-document model file; read when no model.ndjson exists, never written. */
export const LEGACY_MODEL_FILE = 'model.json';
/** Header marker of the NDJSON store format. */
export const MODEL_FORMAT = 'lay-ndjson-1';

/** Flush the write buffer once it holds about this many characters. */
const WRITE_CHUNK = 1 << 16;

/** Absolute path of the model file inside an out dir. */
export function modelPath(outDir: string): string {
  return path.join(path.resolve(outDir), MODEL_FILE);
}

/** Absolute path of the legacy (v0.1) model file inside an out dir. */
export function legacyModelPath(outDir: string): string {
  return path.join(path.resolve(outDir), LEGACY_MODEL_FILE);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** rename() that retries the transient EPERM/EBUSY/EACCES Windows throws when a reader holds the target open. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  const transient = new Set(['EPERM', 'EBUSY', 'EACCES']);
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!transient.has(code) || attempt >= 8) throw err;
      await sleep(25 * (attempt + 1));
    }
  }
}

/** Header object: every Model field except the three record arrays, format marker first. */
function headerOf(model: Model): Record<string, unknown> {
  const { entities: _e, relations: _r, issues: _i, ...rest } = model as Model & Record<string, unknown>;
  return { format: MODEL_FORMAT, ...rest };
}

/** `{"t":"<tag>",...record}` without re-serializing anything but the record itself. */
function taggedLine(tag: 'e' | 'r' | 'i', record: object): string {
  const json = JSON.stringify(record);
  return json === '{}' ? `{"t":"${tag}"}\n` : `{"t":"${tag}",${json.slice(1)}\n`;
}

/**
 * Write `<outDir>/model.ndjson` atomically (streamed: one JSON.stringify per record, never one for
 * the whole model). A folder created here also gets a ".gitignore" containing "*". Returns the model
 * file path. Whether outDir is a place lay may write is the caller's check (outdir.ts).
 */
export async function saveModel(outDir: string, model: Model): Promise<string> {
  const dir = path.resolve(outDir);
  assertUnmoved(dir);
  await ensureDir(dir);
  const target = path.join(dir, MODEL_FILE);
  assertPlainFile(target);
  const tmp = path.join(dir, `.${MODEL_FILE}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  // "wx": never write into something that is already there.
  const ws = createWriteStream(tmp, { encoding: 'utf8', flags: 'wx' });
  let streamError: Error | undefined;
  ws.on('error', (err) => {
    streamError = err;
  });
  let buf = '';
  const flush = async (): Promise<void> => {
    if (streamError) throw streamError;
    if (!buf) return;
    const chunk = buf;
    buf = '';
    if (!ws.write(chunk)) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = (): void => {
          ws.off('error', onError);
          resolve();
        };
        const onError = (err: Error): void => {
          ws.off('drain', onDrain);
          reject(err);
        };
        ws.once('drain', onDrain);
        ws.once('error', onError);
      });
    }
  };
  const push = async (line: string): Promise<void> => {
    buf += line;
    if (buf.length >= WRITE_CHUNK) await flush();
  };
  try {
    await push(`${JSON.stringify(headerOf(model))}\n`);
    for (const e of model.entities ?? []) await push(taggedLine('e', e));
    for (const r of model.relations ?? []) await push(taggedLine('r', r));
    for (const i of (model as Partial<Model>).issues ?? []) await push(taggedLine('i', i));
    await flush();
    await new Promise<void>((resolve, reject) => {
      if (streamError) {
        reject(streamError);
        return;
      }
      ws.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    if (streamError) throw streamError;
    await renameWithRetry(tmp, target);
  } catch (err) {
    // wait for the close: a file that is still being opened would appear after the rm
    await new Promise<void>((resolve) => {
      if (ws.closed) return resolve();
      ws.once('close', () => resolve());
      ws.destroy();
    });
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  return target;
}

function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function checkVersion(version: unknown, file: string): void {
  if (typeof version === 'number' && version !== 1) {
    throw new Error(`unsupported model version ${version} in ${file} (expected 1): rescan with this lay version`);
  }
}

/** Read an NDJSON model with readline. Undefined when the file does not exist. */
async function loadNdjson(file: string): Promise<Model | undefined> {
  try {
    await fsp.access(file);
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw err;
  }
  const input = createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let header: Record<string, unknown> | undefined;
  const entities: Entity[] = [];
  const relations: Relation[] = [];
  const issues: Issue[] = [];
  let lineNo = 0;
  try {
    for await (let line of rl) {
      lineNo++;
      if (lineNo === 1 && line.charCodeAt(0) === 0xfeff) line = line.slice(1);
      if (line.trim() === '') continue;
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch (err) {
        throw new Error(`invalid model file ${file}: line ${lineNo}: ${(err as Error).message}`);
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`invalid model file ${file}: line ${lineNo}: not a JSON object`);
      if (!header) {
        const h = obj as Record<string, unknown>;
        if (h.format !== MODEL_FORMAT) {
          throw new Error(`invalid model file ${file}: not a lay model (expected a "format":"${MODEL_FORMAT}" header on line 1)`);
        }
        checkVersion(h.version, file);
        header = h;
        continue;
      }
      const { t, ...rest } = obj as { t?: unknown } & Record<string, unknown>;
      if (t === 'e') entities.push(rest as unknown as Entity);
      else if (t === 'r') relations.push(rest as unknown as Relation);
      else if (t === 'i') issues.push(rest as unknown as Issue);
      // Unknown tags come from a newer writer: ignored (forward compatible).
    }
  } finally {
    rl.close();
    input.destroy();
  }
  if (!header) throw new Error(`invalid model file ${file}: empty file`);
  const { format: _format, ...fields } = header;
  const model = { ...fields, entities, relations, issues } as unknown as Model;
  return normalizeModelInPlace(model);
}

/** Read a legacy (v0.1) single-document model.json. Undefined when the file does not exist. */
async function loadLegacy(file: string): Promise<Model | undefined> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw err;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid model file ${file}: ${(err as Error).message}`);
  }
  const m = data as Partial<Model> | null;
  if (!m || typeof m !== 'object' || Array.isArray(m) || !Array.isArray(m.entities) || !Array.isArray(m.relations)) {
    throw new Error(`invalid model file ${file}: not a lay model (missing entities/relations)`);
  }
  checkVersion(m.version, file);
  return normalizeModelInPlace(m as Model);
}

/**
 * Read `<outDir>/model.ndjson`, or the legacy `<outDir>/model.json` when no ndjson exists.
 * Returns undefined when neither exists; throws a message naming the file when it exists but is
 * not a lay model. Missing v0.2 fields get defaults (issues [], typecheck off, dependencies installed).
 */
export async function loadModel(outDir: string): Promise<Model | undefined> {
  const nd = await loadNdjson(modelPath(outDir));
  if (nd) return nd;
  return loadLegacy(legacyModelPath(outDir));
}

/** Path of the model file that loadModel would read (ndjson, else legacy json), or undefined. */
export async function existingModelPath(outDir: string): Promise<string | undefined> {
  for (const p of [modelPath(outDir), legacyModelPath(outDir)]) {
    try {
      await fsp.access(p);
      return p;
    } catch {
      /* next */
    }
  }
  return undefined;
}

/**
 * Read `<root>/lay.rules.json`. Undefined when there is no such file; problems (unreadable file,
 * invalid JSON, bad rules) are reported in `errors`, never thrown.
 */
export async function loadRules(root: string): Promise<RulesConfig | undefined> {
  const file = path.join(path.resolve(root), RULES_FILE);
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (isMissing(err)) return undefined;
    return { rules: [], errors: [`${RULES_FILE}: cannot read: ${(err as Error).message}`], incomplete: true };
  }
  return parseRules(text, RULES_FILE);
}
