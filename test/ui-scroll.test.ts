import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../ui/src/frame/frame.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** What wins for `overflow` on an element with the class `name`, inside the parents that `selector` may name. */
function overflowOf(name: string): string | undefined {
  let best = { weight: -1, value: undefined as string | undefined };
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const value = /(?:^|[;\s])overflow(?:-y)?:\s*([^;]+)/.exec(body)?.[1].trim();
    if (!value) continue;
    for (const selector of selectors.split(',').map((s: string) => s.trim())) {
      if (!new RegExp(`(^|[\\s>])\\.${name}$`).test(selector)) continue;
      const weight = (selector.match(/[.:[]/g) ?? []).length;
      if (weight >= best.weight) best = { weight, value };
    }
  }
  return best.value;
}

describe('what is longer than its place can be scrolled', () => {
  // a rule for the corner of the box once won over the one that lets it scroll
  it.each(['code-details', 'panel-scroll'])('%s', (name) => {
    expect(overflowOf(name)).toMatch(/auto/);
  });
});
