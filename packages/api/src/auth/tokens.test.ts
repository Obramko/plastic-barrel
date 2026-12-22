import { describe, expect, it } from 'vitest';
import { hashToken, holdsToken, newToken } from './tokens.ts';

describe('tokens', () => {
  it('creates prefixed random tokens and hashes them', () => {
    const a = newToken();
    const b = newToken();
    expect(a.value).toMatch(/^pb_[A-Za-z0-9_-]{43}$/);
    expect(a.value).not.toBe(b.value);
    expect(a.hash).toBe(hashToken(a.value));
    expect(a.hash).not.toContain(a.value);
  });

  it('finds a token inside a text, whole or cut short', () => {
    const { value } = newToken();
    expect(holdsToken(value)).toBe(true);
    expect(holdsToken(`what is https://farm.example/reset-password#${value}?`)).toBe(true);
    expect(holdsToken(`my key ${value.slice(0, 20)}\n${value.slice(20)}`)).toBe(true);
    expect(holdsToken('is pb_cat_wand_handle_petg.gcode done, and what is a pb_ token?')).toBe(
      false,
    );
  });
});
