/** One `lay serve --watch` per folder, on VS Code's own Node, started when something asks for its address. */
import { mkdirSync } from 'node:fs';
import type { Readable } from 'node:stream';
import type { OpenRequest } from '../../src/model/api.js';

export interface ServeChild {
  stdin: { end(): void; on?(event: 'error', cb: () => void): unknown };
  stdout: Readable;
  stderr: Readable;
  kill(): void;
  /** `close`, not `exit`: what lay said last has been read by then. */
  on(event: 'close', cb: (code: number | null) => void): unknown;
  on(event: 'error', cb: (error: Error) => void): unknown;
}

export type Spawn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdio: 'pipe'; windowsHide: boolean }) => ServeChild;

export interface LayServersOptions {
  /** VS Code's own binary, run as Node. */
  execPath: string;
  /** The bundled dist/cli.js. */
  cli: string;
  /** Where lay runs from: never the project, so nothing in it is picked up. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  spawn: Spawn;
  onLine(folder: string, line: string): void;
  /** lay stopped without being asked to. */
  onStop(folder: string, reason: string): void;
}

const READY = /^lay \S+ · serving .* at (http:\/\/\S+)/;
const OPEN = /^open in the editor: (\{.*\})$/;
/** lay reports progress on stderr too: only these lines say why it stopped. */
const ERROR_LINE = /^(lay: |[A-Za-z]*Error\b|FATAL)/;
// V8's own message, and what lay says when its reading thread is stopped for memory (src/analyze/threaded.ts)
export const OUT_OF_MEMORY = /heap out of memory|reached heap limit|used more than the \d+ MB it may use/i;
/** Advice that cannot help here: VS Code's Node caps the heap whatever the setting says. */
const RAISE_CEILING = /,? or raise the ceiling with the LAY_MAX_MEMORY_MB setting/;
const TOO_BIG = 'This project is too big for VS Code’s Node. Run it with: npm install -g @shadowskeep/lay';
const REASON_LINES = 6;
const STOP_MS = 5000;

/** The file that the page asked for, in the line that `lay serve` prints when LAY_HOST is vscode. */
export function openAsked(line: string): OpenRequest | undefined {
  const asked = OPEN.exec(line)?.[1];
  try {
    return asked ? (JSON.parse(asked) as OpenRequest) : undefined;
  } catch {
    return undefined;
  }
}

export function servingUrl(line: string): string | undefined {
  return READY.exec(line)?.[1];
}

interface Running {
  url: Promise<string>;
  stop(): Promise<void>;
}

export class LayServers {
  private readonly running = new Map<string, Running>();
  private readonly reasons = new Map<string, string>();
  private readonly stopping = new Map<string, Promise<void>>();
  private disposed = false;

  constructor(private readonly options: LayServersOptions) {}

  /** Starts once per folder; rejects with the reason if lay stops before it serves. */
  url(folder: string): Promise<string> {
    if (this.disposed) return Promise.reject(new Error('lay is closing'));
    // two at once would read the project twice, and the old one still holds the port
    const leaving = this.stopping.get(folder);
    if (leaving) return leaving.then(() => this.url(folder));
    let running = this.running.get(folder);
    if (!running) {
      try {
        running = this.start(folder);
      } catch (error) {
        return Promise.reject(error);
      }
      this.running.set(folder, running);
      this.reasons.delete(folder);
    }
    return running.url;
  }

  /** Why the folder's lay stopped by itself, until it is started again. */
  stopped(folder: string): string | undefined {
    return this.reasons.get(folder);
  }

  async restart(folder: string): Promise<string> {
    await this.stop(folder);
    return this.url(folder);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.stopping.values(), ...[...this.running.keys()].map((folder) => this.stop(folder))]);
  }

  private stop(folder: string): Promise<void> {
    const running = this.running.get(folder);
    if (!running) return this.stopping.get(folder) ?? Promise.resolve();
    this.running.delete(folder);
    // cleared before anyone waiting on it goes on
    const gone = running.stop().finally(() => this.stopping.delete(folder));
    this.stopping.set(folder, gone);
    return gone;
  }

  private start(folder: string): Running {
    const { execPath, cli, cwd, env, spawn, onLine, onStop } = this.options;
    mkdirSync(cwd, { recursive: true });
    const child = spawn(execPath, [cli, 'serve', folder, '--watch'], {
      cwd,
      // UV_THREADPOOL_SIZE: so many files open at once (manyAtOnce in src/analyze/ahead.ts)
      env: { ...env, UV_THREADPOOL_SIZE: env.UV_THREADPOOL_SIZE || '16', ELECTRON_RUN_AS_NODE: '1', LAY_EXIT_WITH_PARENT: '1', LAY_NO_RESPAWN: '1', LAY_HOST: 'vscode' },
      stdio: 'pipe',
      windowsHide: true,
    });

    let asked = false;
    let ended = false;
    let outOfMemory = false;
    const errors: string[] = [];
    let ready: (url: string) => void;
    let failed: (error: Error) => void;
    let closed: () => void;
    const url = new Promise<string>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    url.catch(() => {}); // whoever asked handles it; a restart may leave nobody asking
    const gone = new Promise<void>((resolve) => (closed = resolve));

    const read = (stream: Readable, keep: boolean): void => {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (text: string) => {
        const lines = (rest + text).split(/\r?\n/);
        rest = lines.pop()!;
        for (const line of lines) {
          onLine(folder, line);
          if (keep) {
            // the heap message comes before a long native stack trace, so note it as it passes
            outOfMemory ||= OUT_OF_MEMORY.test(line);
            if (ERROR_LINE.test(line)) errors.push(line);
            if (errors.length > REASON_LINES) errors.shift();
          }
          const address = servingUrl(line);
          if (address) ready(address);
        }
      });
    };
    read(child.stdout, false);
    read(child.stderr, true);
    child.stdin.on?.('error', () => {});

    const end = (fallback: string): void => {
      if (ended) return;
      ended = true;
      const said = errors.join('\n') || fallback;
      const reason = outOfMemory ? `${said.replace(RAISE_CEILING, '')}\n${TOO_BIG}` : said;
      if (this.running.get(folder) === running) this.running.delete(folder);
      failed(new Error(reason));
      closed();
      if (!asked) {
        this.reasons.set(folder, reason);
        onStop(folder, reason);
      }
    };
    child.on('close', (code) => end(`lay stopped (exit code ${code})`));
    child.on('error', (error) => end(error.message));

    const running: Running = {
      url,
      stop: async () => {
        asked = true;
        child.stdin.end();
        const timer = setTimeout(() => child.kill(), STOP_MS);
        await gone;
        clearTimeout(timer);
      },
    };
    return running;
  }
}
