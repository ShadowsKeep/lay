/** Plain words for the ripple page. Pure, so the honesty rules are tested: no invented purpose, no invented value. */
import type { AccessOp } from '../../../src/system/access-detail';
import type { How, WakeRow } from '../../../src/system/ripple';

/** The value written: what the code states, "decided at run time" when it does not, nothing when no field is named. */
export function valueText(c: { ops: AccessOp[]; values: string[]; valueUnknown: boolean }): string {
  const stated = c.values.map((v) => `'${v}'`).join(', ');
  if (stated) return c.valueUnknown ? `${stated}, or decided at run time` : stated;
  if (c.valueUnknown) return 'decided at run time';
  return c.ops.length > 0 && c.ops.every((o) => o === 'delete') ? 'record removed' : '';
}

/** The nearest comment in the code; with none, say so rather than make something up. */
export const whyText = (why: string[]): string => (why.length ? why.join(' / ') : 'no comment in code');

/** The operation, and the helpers it went through when it was not done in the function itself. */
export function opText(c: { ops: AccessOp[]; via: string[][] }): string {
  const op = c.ops.length ? c.ops.join(', ') : 'writes';
  const chains = c.via.filter((v) => v.length).map((v) => v.join(' > '));
  return chains.length ? `${op} (through ${chains.join(', ')})` : op;
}

export const howText = (how: How[]): string => how.join(', ');

/** What wakes a function, in words. */
export function wakeText(w: WakeRow): string {
  switch (w.kind) {
    case 'event':
      return w.onlyFields?.length ? `${w.text}, only when ${w.onlyFields.join(', ')} ${w.onlyFields.length === 1 ? 'changes' : 'change'}` : w.text;
    case 'cron':
      return w.words ? `${w.words} (${w.text})` : w.text;
    case 'route':
      return `a call to ${w.text}`;
    case 'install':
      return w.text;
    case 'sent':
      return `sent by ${w.text}`;
    case 'call':
      return `called by ${w.text}`;
  }
}
