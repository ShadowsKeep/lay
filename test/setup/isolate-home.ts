/**
 * Every test file gets its own home folder and LAY_HOME in a temp folder, so that no test can write
 * into the real ~/.lay (lay's default output folder) or read the real home's configuration.
 */
import { randomBytes } from 'node:crypto';
import { realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const realHome = os.homedir();
// Not created here: whatever writes into it makes it, and a test file that is skipped (its afterAll never
// runs) leaves nothing behind.
const home = path.join(realpathSync.native(os.tmpdir()), `lay-test-home-${randomBytes(6).toString('hex')}`);

process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.LAY_HOME = path.join(home, '.lay');

// git starts a detached clean-up after a commit. It writes into .git while a test is checking that nothing did.
process.env.GIT_CONFIG_PARAMETERS = "'maintenance.auto=false' 'gc.auto=0'";

if (os.homedir() === realHome) throw new Error('tests must not run against the real home folder');

afterAll(() => {
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // a watcher or server from the test file may still hold it; it is a temp folder
  }
});
