import { describe, expect, it } from 'vitest';
import { parseTrustedProxies, TrustedProxies } from './trusted-proxies.ts';

describe('parseTrustedProxies', () => {
  it('reads addresses, ranges and host names, and names what it cannot read', () => {
    expect(parseTrustedProxies('10.0.0.5, 172.20.0.0/16 ,fd00::/8, nginx,cat-tunnel')).toEqual({
      entries: ['10.0.0.5', '172.20.0.0/16', 'fd00::/8', 'nginx', 'cat-tunnel'],
      problems: [],
    });
    expect(parseTrustedProxies(undefined)).toEqual({ entries: [], problems: [] });
    expect(parseTrustedProxies('10.0.0.0/40,bad name,*').problems).toEqual([
      'PB_TRUSTED_PROXIES: 10.0.0.0/40 is not an address, a range or a host name',
      'PB_TRUSTED_PROXIES: bad name is not an address, a range or a host name',
      'PB_TRUSTED_PROXIES: * is not an address, a range or a host name',
    ]);
  });
});

describe('TrustedProxies', () => {
  it('trusts listed addresses and ranges, also in their IPv4-mapped form', () => {
    const proxies = new TrustedProxies(['10.0.0.5', '172.20.0.0/16', 'fd00::/8']);
    expect(proxies.trusts('10.0.0.5')).toBe(true);
    expect(proxies.trusts('::ffff:10.0.0.5')).toBe(true);
    expect(proxies.trusts('172.20.3.4')).toBe(true);
    expect(proxies.trusts('fd12::1')).toBe(true);
    expect(proxies.trusts('10.0.0.6')).toBe(false);
    expect(proxies.trusts('203.0.113.7')).toBe(false);
  });

  it('trusts the current addresses of host names after each refresh', async () => {
    const answers: Record<string, string[]> = { nginx: ['172.18.0.4'] };
    const proxies = new TrustedProxies(['nginx', 'cat-tunnel'], async (name) => {
      const found = answers[name];
      if (found === undefined) throw new Error(`no such host ${name}`);
      return found;
    });
    expect(proxies.trusts('172.18.0.4')).toBe(false);

    await proxies.refresh();
    expect(proxies.trusts('172.18.0.4')).toBe(true);
    expect(proxies.trusts('172.18.0.9')).toBe(false);

    // The tunnel came up, and nginx restarted with a new address.
    answers['cat-tunnel'] = ['172.18.0.9'];
    answers.nginx = ['172.18.0.5'];
    await proxies.refresh();
    expect(proxies.trusts('172.18.0.9')).toBe(true);
    expect(proxies.trusts('172.18.0.5')).toBe(true);
    expect(proxies.trusts('172.18.0.4')).toBe(false);
  });

  it('trusts nothing when nothing is listed', () => {
    const proxies = new TrustedProxies([]);
    expect(proxies.any).toBe(false);
    expect(proxies.trusts('127.0.0.1')).toBe(false);
  });
});

describe('TrustedProxies.clientAddress', () => {
  const proxies = new TrustedProxies(['10.0.0.5', '172.18.0.9']);
  const request = (ip: string, cf?: string | string[]) => ({
    ip,
    headers: cf === undefined ? {} : { 'cf-connecting-ip': cf },
  });

  it('takes CF-Connecting-IP only when every hop was a trusted proxy', () => {
    // The walk through X-Forwarded-For ended at a proxy: nobody named the client.
    expect(proxies.clientAddress(request('172.18.0.9', '203.0.113.7'))).toBe('203.0.113.7');
    expect(proxies.clientAddress(request('172.18.0.9', '2001:db8::7'))).toBe('2001:db8::7');
    // The walk found a client: a header it brought along is not believed.
    expect(proxies.clientAddress(request('198.51.100.4', '203.0.113.7'))).toBe('198.51.100.4');
  });

  it('keeps the address it has for a missing, repeated or malformed header', () => {
    expect(proxies.clientAddress(request('172.18.0.9'))).toBe('172.18.0.9');
    expect(proxies.clientAddress(request('172.18.0.9', 'tabby'))).toBe('172.18.0.9');
    expect(proxies.clientAddress(request('172.18.0.9', '203.0.113.7, 198.51.100.4'))).toBe(
      '172.18.0.9',
    );
    expect(proxies.clientAddress(request('172.18.0.9', ['203.0.113.7', '198.51.100.4']))).toBe(
      '172.18.0.9',
    );
  });
});
