/** Connect Claude Code: install lay's plugin, or enable it, after the person agrees. Never starts a scan. */

export const PLUGIN = 'lay@shadowskeep-lay';

const INSTALL = [
  ['plugin', 'marketplace', 'add', 'ShadowsKeep/lay'],
  ['plugin', 'install', PLUGIN],
];
const ENABLE = [['plugin', 'enable', PLUGIN]];
const NODE = 'Node 22.12 or newer';

export interface ConnectDeps {
  /** Full path, looked up on PATH only. */
  find(name: 'claude' | 'node' | 'npx' | 'git'): string | undefined;
  /** The Claude inside the Claude Code extension. */
  bundled(): string | undefined;
  run(program: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  confirm(commands: string[]): Promise<boolean>;
}

export type ConnectResult =
  | { kind: 'noClaude'; commands: string[] }
  | { kind: 'missing'; what: string[] }
  | { kind: 'already' | 'enabled' | 'installed' | 'cancelled' }
  | { kind: 'failed'; command: string; output: string };

const shown = (args: string[]): string => ['claude', ...args].join(' ');

export async function connectClaude(deps: ConnectDeps): Promise<ConnectResult> {
  const claude = deps.find('claude') ?? deps.bundled();
  if (!claude) return { kind: 'noClaude', commands: INSTALL.map(shown) };

  const run = async (program: string, args: string[]) =>
    deps.run(program, args).catch((error: unknown) => ({ code: 1, stdout: '', stderr: (error as Error).message }));

  // what the plugin itself needs to start lay
  const missing: string[] = [];
  const node = deps.find('node');
  if (!node || !recentEnough((await run(node, ['--version'])).stdout)) missing.push(NODE);
  if (!deps.find('npx')) missing.push('npx');
  if (!deps.find('git')) missing.push('git');
  if (missing.length) return { kind: 'missing', what: missing };

  const installed = plugins((await run(claude, ['plugin', 'list', '--json'])).stdout);
  const enabled = installed.filter((p) => p.enabled === true);
  if (enabled.length) {
    // enabled, but Claude may still be unable to load it
    const broken = enabled.every((p) => Array.isArray(p.errors) && p.errors.length > 0);
    if (!broken) return { kind: 'already' };
    return { kind: 'failed', command: shown(['plugin', 'list', '--json']), output: `lay’s plugin does not load: ${String((enabled[0]!.errors as unknown[])[0])}` };
  }
  const disabled = installed.some((p) => p.enabled === false);
  const commands = disabled ? ENABLE : INSTALL;

  if (!(await deps.confirm(commands.map(shown)))) return { kind: 'cancelled' };
  for (const args of commands) {
    const done = await run(claude, args);
    if (done.code !== 0) return { kind: 'failed', command: shown(args), output: (done.stderr || done.stdout).trim() };
  }
  return { kind: disabled ? 'enabled' : 'installed' };
}

function recentEnough(version: string): boolean {
  const [major = 0, minor = 0] = (/^v(\d+)\.(\d+)/.exec(version.trim())?.slice(1) ?? []).map(Number);
  return major > 22 || (major === 22 && minor >= 12);
}

/** The entries for lay's plugin in `claude plugin list --json`; none if it cannot be read. */
function plugins(json: string): { enabled?: unknown; errors?: unknown }[] {
  try {
    const list: unknown = JSON.parse(json);
    return Array.isArray(list) ? list.filter((p): p is { id: string; enabled?: unknown; errors?: unknown } => p?.id === PLUGIN) : [];
  } catch {
    return [];
  }
}

/** Node will not start a .cmd or .bat by itself: those go through cmd.exe. The arguments are lay's own. */
export function runnable(program: string, args: string[], platform: NodeJS.Platform, env: NodeJS.ProcessEnv): { file: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(program)) return { file: program, args };
  return {
    file: `${env.SystemRoot ?? 'C:\\Windows'}\\System32\\cmd.exe`,
    // /s takes the outer quotes off, leaving the quoted path and the arguments
    args: ['/d', '/s', '/c', `""${program}" ${args.join(' ')}"`],
    windowsVerbatimArguments: true,
  };
}
