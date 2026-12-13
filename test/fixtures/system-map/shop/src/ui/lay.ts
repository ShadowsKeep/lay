/** Not a map: a layout helper that happens to be called lay.ts. */
export function lay(items: readonly number[], width: number): number[][] {
  return items.map((item) => [item, width]);
}
