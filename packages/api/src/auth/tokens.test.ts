import { describe, expect, it } from 'vitest';
import { hashToken, newToken } from './tokens.ts';

describe('tokens', () => {
  it('creates prefixed random tokens and hashes them', () => {
    const a = newToken();
    const b = newToken();
    expect(a.value).toMatch(/^pb_[A-Za-z0-9_-]{43}$/);
    expect(a.value).not.toBe(b.value);
    expect(a.hash).toBe(hashToken(a.value));
    expect(a.hash).not.toContain(a.value);
  });
});
