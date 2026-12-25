/** Copying from a row of a menu, which is gone by the time it is known whether that worked. */
import { say } from './commands';
import { copyText } from './components/CopyButton';

export async function copy(text: string): Promise<void> {
  if (!(await copyText(text))) say('Could not copy: this window may not use the clipboard.', 5000);
}
