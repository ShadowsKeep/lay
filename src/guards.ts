/**
 * Guards against lay overloading the computer it runs on.
 *
 * - memoryCeilingMb: how much memory lay may use while it reads the code (see ThreadedAnalyzer, which watches it).
 * - lowerPriority: lay reads the code at a priority below normal, so the other programs stay fast.
 *
 * The limit on how many source files one scan reads is in src/analyze/incremental.ts ("maxFiles").
 */
import * as os from 'node:os';

const MB = 1024 * 1024;

/** The least a computer is allowed to give lay by default, so a small computer can still scan a small project. */
const LEAST_DEFAULT_MB = 1536;
/** The least LAY_MAX_MEMORY_MB can ask for: below this not even a small project can be read. */
const LEAST_ASKED_MB = 256;

export interface MemoryInput {
  env: NodeJS.ProcessEnv;
  /** os.totalmem(). */
  totalMemBytes: number;
  /** process.constrainedMemory() (a container's limit; 0 or absent = none). */
  constrainedMemBytes?: number;
}

/**
 * The memory lay may use while it reads the code, in MB: half of this computer's (or of the container's, when
 * that is lower), and at least 1.5 GB. LAY_MAX_MEMORY_MB sets it to a number of your own (256 or more).
 */
export function memoryCeilingMb(input: MemoryInput): number {
  const asked = input.env.LAY_MAX_MEMORY_MB?.trim();
  if (asked) {
    const mb = Number(asked);
    if (Number.isFinite(mb) && mb > 0) return Math.max(LEAST_ASKED_MB, Math.floor(mb));
  }
  let mem = input.totalMemBytes;
  if (input.constrainedMemBytes && input.constrainedMemBytes > 0 && input.constrainedMemBytes < mem) mem = input.constrainedMemBytes;
  return Math.max(LEAST_DEFAULT_MB, Math.floor((0.5 * mem) / MB));
}

/** What is wrong with LAY_MAX_MEMORY_MB, as a line for the person who set it. Undefined when it is used as it is. */
export function memorySettingProblem(env: NodeJS.ProcessEnv): string | undefined {
  const asked = env.LAY_MAX_MEMORY_MB?.trim();
  if (!asked) return undefined;
  const mb = Number(asked);
  if (!Number.isFinite(mb) || mb <= 0) return `LAY_MAX_MEMORY_MB=${JSON.stringify(asked)} is not a number of megabytes, so lay does not use it`;
  if (mb < LEAST_ASKED_MB) return `LAY_MAX_MEMORY_MB=${asked} is too little to read any project, so lay uses ${LEAST_ASKED_MB}`;
  return undefined;
}

export interface PriorityInput {
  env: NodeJS.ProcessEnv;
  /** Test hook: os.setPriority. */
  setPriority?: (pid: number, priority: number) => void;
}

/**
 * Ask the system to run this process below normal priority. LAY_PRIORITY=normal leaves it alone. True when it was
 * lowered; a system that refuses is not an error, lay just runs as it is.
 */
export function lowerPriority(input: PriorityInput): boolean {
  if (input.env.LAY_PRIORITY?.trim().toLowerCase() === 'normal') return false;
  try {
    (input.setPriority ?? os.setPriority)(0, os.constants.priority.PRIORITY_BELOW_NORMAL);
    return true;
  } catch {
    return false;
  }
}
