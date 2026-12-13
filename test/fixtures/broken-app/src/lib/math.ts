export function add(a: number, b: number): number {
  return a + b;
}

function secret(): number {
  return 42;
}

export const answer = secret();
