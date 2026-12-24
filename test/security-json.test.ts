/** Lockfiles are JSON, sometimes with comments, and a finding points at a line in one. */
import { describe, expect, it } from 'vitest';
import { JsonError, parseJsonLines } from '../src/security/installed/json.js';

/** With ordinary objects, so that it can be compared. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** As big as a real one, with everything a string can hold. */
function lockfile(packages: number): string {
  const entries: Record<string, unknown> = { '': { name: 'app', dependencies: { a: '^1.0.0' } } };
  for (let i = 0; i < packages; i++) {
    entries[`node_modules/package-${i}`] = {
      version: `1.${i}.0`,
      resolved: `https://registry.npmjs.org/package-${i}/-/package-${i}-1.${i}.0.tgz`,
      integrity: `sha512-${'x'.repeat(86)}==`,
      ...(i % 3 === 0 && { dev: true, funding: { url: 'https://example.invalid/é"\\\n\u2028' } }),
      engines: { node: '>= 0.8' },
      dependencies: { [`package-${i + 1}`]: '^1.0.0' },
      list: [1, -2.5e10, null, true, [], {}, 'x'],
    };
  }
  return JSON.stringify({ name: 'app', lockfileVersion: 3, requires: true, packages: entries }, null, 2);
}

describe('reading JSON', () => {
  it('gives the same value as JSON.parse', () => {
    const text = lockfile(500);
    expect(plain(parseJsonLines(text).value)).toEqual(JSON.parse(text));
    for (const small of ['1', '-0.5e-3', '"a"', 'null', 'true', '[]', '{}', ' [ 1 , 2 ] ', '{"a":{"b":[{"c":1}]}}', '"\\u00e9\\"\\\\\\/\\n"', '\ufeff{"a":1}', '{"a":1,"a":2}']) {
      expect(plain(parseJsonLines(small).value)).toEqual(JSON.parse(small.replace('\ufeff', '')));
    }
  });

  it('reads comments and commas at the end, as in bun.lock', () => {
    const text = '// first\n{\n  "a": ["x", { "b": 1, }, ], /* two\n lines */ "url": "https://example.invalid/, }", \n}\n// last';
    expect(plain(parseJsonLines(text).value)).toEqual({ a: ['x', { b: 1 }], url: 'https://example.invalid/, }' });
  });

  it('knows the line of the key that holds an object or a list', () => {
    const { value, lineOf } = parseJsonLines('{\n  "text": "a\\nb",\r\n  "one": {\n    "two":\n      [1]\n  },\n  "list": [\n    {\n      "name": "x"\n    }\n  ]\n}') as { value: any; lineOf: (o: object) => number };
    expect([lineOf(value), lineOf(value.one), lineOf(value.one.two), lineOf(value.list)]).toEqual([1, 3, 4, 7]);
  });

  it('gives an object in a list the line of its first key, which is where its name is', () => {
    const { value, lineOf } = parseJsonLines('{\n  "packages": [\n    {\n      "name": "a"\n    },\n    {\n      "name": "b"\n    },\n    {}\n  ]\n}') as { value: any; lineOf: (o: object) => number };
    expect(value.packages.map(lineOf)).toEqual([4, 7, 9]);
  });

  it('takes the names every object has for ordinary keys', () => {
    const { value } = parseJsonLines('{"__proto__":{"version":"1.0.0"},"constructor":{"version":"2.0.0"},"toString":1}') as { value: Record<string, any> };
    expect(Object.keys(value)).toEqual(['__proto__', 'constructor', 'toString']);
    expect(value.__proto__.version).toBe('1.0.0');
    expect((parseJsonLines('{}').value as Record<string, unknown>).toString).toBeUndefined();
    expect(({} as Record<string, unknown>).version).toBeUndefined();
  });

  it('reads 10 MB in a few seconds', () => {
    const text = lockfile(22_000);
    expect(text.length).toBeGreaterThan(10_000_000);
    const from = performance.now();
    const { value, lineOf } = parseJsonLines(text) as { value: any; lineOf: (o: object) => number };
    expect(lineOf(value.packages['node_modules/package-21999'])).toBeGreaterThan(300_000);
    expect(performance.now() - from).toBeLessThan(5000);
  });
});

describe('text that is no JSON', () => {
  it.each([
    ['', 1],
    ['{', 1],
    ['{\n  "a": 1\n  "b": 2\n}', 3],
    ['{\n\n  a: 1 }', 3],
    ['[1, 2', 1],
    ['[,]', 1],
    ['{"a" 1}', 1],
    ['{"a":}', 1],
    ['nul', 1],
    ['01', 1],
    ['1.', 1],
    ['"a\nb"', 1],
    ['"abc', 1],
    ['"\\x"', 1],
    ['{} {}', 1],
    ['{}\n\n]', 3],
    ['/* open', 1],
    ['{"a": undefined}', 1],
  ])('%j gives the line %i', (text, line) => {
    const failure = (() => {
      try {
        parseJsonLines(text);
      } catch (err) {
        return err;
      }
      return undefined;
    })();
    expect(failure).toBeInstanceOf(JsonError);
    expect((failure as JsonError).line).toBe(line);
  });

  it('is what 201 levels are, and the message quotes nothing of the text', () => {
    expect(() => parseJsonLines('['.repeat(200) + ']'.repeat(200))).not.toThrow();
    expect(() => parseJsonLines('['.repeat(201) + ']'.repeat(201))).toThrow(JsonError);
    expect(() => parseJsonLines('['.repeat(5_000_000))).toThrow(JsonError);
    expect(() => parseJsonLines('{"_authToken": secret-1234}')).toThrow(/^(?!.*secret).*$/);
  });
});
