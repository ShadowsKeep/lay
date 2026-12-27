/**
 * The one thing the server runs: `lay scan`, as a child of the same node, without a shell. It reads the
 * project and writes lay's own output folder. `--local-packs` is never passed, so no project code runs.
 */
import { spawn } from 'node:child_process';
import { manyAtOnce } from '../analyze/ahead.js';
import { ToolError } from './projects.js';

/** A folder with 35,000 files takes half an hour. This only ends one that hangs: the AI tool can cancel it at any time. */
const SCAN_TIMEOUT_MS = 60 * 60_000;
const MAX_STDOUT = 8 * 1024 * 1024;

export interface ScanRun {
  cliPath: string;
  /** Flags for node itself. */
  execArgv: readonly string[];
  env: NodeJS.ProcessEnv;
  /** What follows "scan". */
  args: readonly string[];
  signal: AbortSignal;
  /** Each progress line the scan prints. */
  onLine?: (line: string) => void;
}

/** Resolves with what `lay scan --json` printed. */
export function runScan(run: ScanRun): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (run.signal.aborted) {
      reject(new ToolError('cancelled'));
      return;
    }
    // LAY_NO_RESPAWN: no grandchild that would outlive a cancelled scan
    const child = spawn(process.execPath, [...run.execArgv, run.cliPath, 'scan', ...run.args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...run.env, ...manyAtOnce(run.env), LAY_NO_RESPAWN: '1' },
      windowsHide: true,
    });
    let stdout = '';
    let tail = '';
    let partial = '';
    let timedOut = false;
    const stop = (): void => {
      child.kill();
    };
    run.signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, SCAN_TIMEOUT_MS);
    timer.unref();

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (stdout.length < MAX_STDOUT) stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-4000);
      const lines = (partial + chunk).split('\n');
      partial = lines.pop()!.slice(-1000);
      for (const line of lines) if (line.trim()) run.onLine?.(line.trim());
    });
    const finish = (): void => {
      clearTimeout(timer);
      run.signal.removeEventListener('abort', stop);
    };
    child.on('error', (err) => {
      finish();
      reject(new ToolError(`lay scan could not start: ${err.message}`));
    });
    child.on('close', (code) => {
      finish();
      if (run.signal.aborted) return reject(new ToolError('cancelled'));
      if (timedOut) return reject(new ToolError('lay scan took too long and was stopped; run it in a terminal'));
      if (code !== 0) {
        const lines = tail.split('\n').map((l) => l.trim()).filter(Boolean);
        const said = lines.find((l) => l.startsWith('lay:')) ?? lines.at(-1) ?? `exit code ${code}`;
        return reject(new ToolError(`lay scan failed: ${said.replace(/^lay:\s*/, '')}`));
      }
      try {
        resolve(JSON.parse(stdout) as Record<string, unknown>);
      } catch {
        reject(new ToolError('lay scan finished but printed no readable result'));
      }
    });
  });
}
