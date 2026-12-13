import { describe, expect, it } from '@jest/globals';
import slugify, { formatName } from './format';
import { Role } from '@/models/types';

describe('format', () => {
  it('slugifies', () => {
    expect(slugify('Hello World')).toBe('hello-world');
  });
  it('formats names', () => {
    expect(formatName({ id: '1', createdAt: new Date(0), name: 'Ann', email: 'a@x.io', role: Role.Member })).toContain('Ann');
  });
});
