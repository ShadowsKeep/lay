import { a } from './cycleA';

export function b(n: number): number {
  return n <= 0 ? 1 : a(n - 1);
}
