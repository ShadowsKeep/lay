import { add, multiply } from '../lib/math';
import { secret } from '../lib/math';
import { helper } from './helpers';
import { thing } from '~/nope/thing';
import leftPad from 'left-pad-x';
import chalkish from 'chalkish';
import { paint } from 'chalkish/colors';
import type { Typed } from 'fake-typed';
import { readFileSync } from 'node:fs';
import { libFn } from '@broken/lib';
import { util } from '@broken/lib/utils';
import { nothing } from '@broken/lib/missing';
import logo from './logo.png';
import { platform } from '../lib/platform';
import { UserService } from '../models/user';

export function run(input: Typed): number {
  notDefined();
  const svc = new UserService();
  svc.fetchUsr('x');
  return add(1) + add(1, 'two');
}

export const count = 5;
count();

export function more(): unknown {
  const svc = new UserService();
  return [svc.nonexistent, multiply, secret, helper, thing, leftPad, chalkish, paint, readFileSync, libFn(), util, nothing, logo, platform];
}
