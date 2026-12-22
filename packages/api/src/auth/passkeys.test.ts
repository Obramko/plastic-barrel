import { describe, expect, it } from 'vitest';
import { passkeyHost } from './passkeys.ts';

describe('passkeyHost', () => {
  it('takes the host name of an https address, and localhost', () => {
    expect(passkeyHost('https://farm.catfarm.example')).toEqual({
      host: 'farm.catfarm.example',
      origin: 'https://farm.catfarm.example',
    });
    expect(passkeyHost('https://farm.catfarm.example:8443/farm')).toEqual({
      host: 'farm.catfarm.example',
      origin: 'https://farm.catfarm.example:8443',
    });
    expect(passkeyHost('http://localhost:8080')).toEqual({
      host: 'localhost',
      origin: 'http://localhost:8080',
    });
  });

  it('says why passkeys cannot work elsewhere', () => {
    expect(passkeyHost('')).toBe('no_address');
    expect(passkeyHost('http://farm.catfarm.example')).toBe('not_https');
    expect(passkeyHost('https://192.0.2.10')).toBe('ip_address');
    expect(passkeyHost('http://192.0.2.10:8080')).toBe('ip_address');
    expect(passkeyHost('https://[2001:db8::1]')).toBe('ip_address');
  });
});
