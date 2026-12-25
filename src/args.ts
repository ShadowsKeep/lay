/** The options of a command: node:util parseArgs, with a mistake said in lay's own words. */
import { type ParseArgsConfig, parseArgs } from 'node:util';

/** What is wrong, in one line. Node's own text goes on about "positional arguments" and quotes. */
function reason(err: unknown): string | undefined {
  const { code, message = '' } = (err ?? {}) as { code?: unknown; message?: string };
  if (typeof code !== 'string' || !code.startsWith('ERR_PARSE_ARGS')) return undefined;
  const quoted = /'([^']*)'/.exec(message)?.[1] ?? '';
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') return `unknown option ${quoted}`;
  if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') return `unexpected argument "${quoted}"`;
  // "-o, --out <value>" and "--json"
  const option = /--[\w-]+/.exec(quoted)?.[0] ?? quoted;
  return /does not take an argument/.test(message) ? `${option} takes no value` : `${option} needs a value`;
}

/** parseArgs that throws lay's words. `help`: the command that prints the options. */
export function readArgs<T extends ParseArgsConfig>(config: T, help = 'lay help'): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs(config);
  } catch (err) {
    const why = reason(err);
    throw why === undefined ? err : new Error(`${why} (run "${help}")`, { cause: err });
  }
}
