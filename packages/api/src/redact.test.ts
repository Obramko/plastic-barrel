import { describe, expect, it } from 'vitest';
import { hidePeople, Redactor } from './redact.ts';

const KEY = Buffer.from('a key for tests only, thirty-two');

function clean(value: unknown): unknown {
  return new Redactor(KEY).clean(value);
}

describe('Redactor: keys', () => {
  it('replaces the values of keys that name a secret, at any depth and in arrays', () => {
    expect(
      clean({
        password: 'whiskers',
        apiKey: 'moonraker-key-of-mittens',
        api_key: 'x',
        'x-api-key': 'y',
        token: 'z',
        githubToken: 'ghp_x',
        authorization: 'Basic abc',
        cookie: 'pb_session=abc',
        secret: 's',
        nested: { deeper: [{ spoolmanPassword: 'p', name: 'Mittens' }] },
      }),
    ).toEqual({
      password: '[redacted]',
      apiKey: '[redacted]',
      api_key: '[redacted]',
      'x-api-key': '[redacted]',
      token: '[redacted]',
      githubToken: '[redacted]',
      authorization: '[redacted]',
      cookie: '[redacted]',
      secret: '[redacted]',
      nested: { deeper: [{ spoolmanPassword: '[redacted]', name: 'Mittens' }] },
    });
  });

  it('keeps keys that only contain a secret word inside another', () => {
    expect(clean({ kioskSessionDays: 30, tokens: 2, sessionId: 'u-1', passes: 3 })).toEqual({
      kioskSessionDays: 30,
      tokens: 2,
      sessionId: 'u-1',
      passes: 3,
    });
  });

  it('hashes chat ids: one chat keeps one hash, the id cannot be read back', () => {
    const redactor = new Redactor(KEY);
    const first = redactor.clean({ chatId: 123456789 }) as { chatId: string };
    const again = redactor.clean({ chat_id: '123456789' }) as { chat_id: string };
    const other = redactor.clean({ chatId: 987654321 }) as { chatId: string };
    expect(first.chatId).toMatch(/^chat:[0-9a-f]{10}$/);
    expect(again.chat_id).toBe(first.chatId);
    expect(other.chatId).not.toBe(first.chatId);
    expect(first.chatId).not.toContain('123456789');
    const elsewhere = new Redactor(Buffer.from('another key for tests, thirty-2!'));
    expect((elsewhere.clean({ chatId: 123456789 }) as { chatId: string }).chatId).not.toBe(
      first.chatId,
    );
  });
});

describe('Redactor: strings', () => {
  it('replaces access tokens, bot tokens and bearer values', () => {
    expect(clean('token pb_AbCdEf0123456789xyz in a message')).toBe(
      'token pb_[redacted] in a message',
    );
    expect(clean('bot 1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw broke')).toBe(
      'bot [redacted] broke',
    );
    expect(clean('Authorization: Bearer abc.def-ghi')).toBe('Authorization: Bearer [redacted]');
  });

  it('removes the password of a URL and secret query values', () => {
    expect(clean('http://tom:whiskers@spoolman.cat:7912/api')).toBe(
      'http://tom:[redacted]@spoolman.cat:7912/api',
    );
    expect(clean('/websocket?token=abc&x=1&api_key=k&apikey=k2&access_token=t&password=p')).toBe(
      '/websocket?token=[redacted]&x=1&api_key=[redacted]&apikey=[redacted]&access_token=[redacted]&password=[redacted]',
    );
  });

  it('hides kiosk pairing and link codes in paths', () => {
    expect(clean('POST /api/kiosk/pairings/K7M2QX/approve')).toBe(
      'POST /api/kiosk/pairings/[code]/approve',
    );
    expect(clean('/api/channel-links/codes/ABCD1234')).toBe('/api/channel-links/codes/[code]');
    expect(clean('/start ABCD1234')).toBe('/start [code]');
  });

  it('cuts long strings and long arrays', () => {
    const long = 'm'.repeat(5000);
    const cut = clean(long) as string;
    expect(cut.length).toBeLessThan(1100);
    expect(cut).toMatch(/…\[cut 4000 characters\]$/);
    const list = clean(Array.from({ length: 150 }, (_, index) => index)) as unknown[];
    expect(list).toHaveLength(101);
    expect(list[100]).toBe('…[50 more]');
  });
});

describe('Redactor: shapes', () => {
  it('turns errors into plain objects without losing the message', () => {
    const error = Object.assign(new Error('connect ECONNREFUSED 10.0.0.7:7125'), {
      code: 'ECONNREFUSED',
    });
    const out = clean({ err: error }) as { err: Record<string, unknown> };
    expect(out.err.type).toBe('Error');
    expect(out.err.message).toBe('connect ECONNREFUSED 10.0.0.7:7125');
    expect(out.err.code).toBe('ECONNREFUSED');
    expect(typeof out.err.stack).toBe('string');
  });

  it('survives cycles and depth', () => {
    const loop: Record<string, unknown> = { name: 'Socks' };
    loop.self = loop;
    expect(clean(loop)).toEqual({ name: 'Socks', self: '[cycle]' });
    let deep: Record<string, unknown> = { end: true };
    for (let i = 0; i < 20; i++) deep = { inner: deep };
    expect(JSON.stringify(clean(deep))).toContain('[too deep]');
  });

  it('writes dates as ISO strings and drops functions', () => {
    expect(clean({ at: new Date(Date.UTC(2026, 10, 15, 9, 0)), fn: () => 1 })).toEqual({
      at: '2026-11-15T09:00:00.000Z',
    });
  });
});

describe('hidePeople', () => {
  const known = [
    { text: 'Mittens', as: 'printer 3f2a9c10' },
    { text: 'Tiger', as: 'printer 77aa0b12' },
    { text: 'tom', as: 'user 0c1d2e3f' },
  ];

  it('replaces printer and user names, IP addresses and URL hosts in every string', () => {
    expect(
      hidePeople(
        {
          msg: 'Mittens at http://10.0.0.7:7125 lost; Tiger fine',
          baseUrl: 'http://mittens.cat:7125',
          remoteAddress: '192.168.1.20',
          host: 'kiosk.cat',
          actor: 'tom',
          v6: 'from [fd00::7]:7125',
          list: ['Mittens'],
        },
        known,
      ),
    ).toEqual({
      msg: 'printer 3f2a9c10 at http://[address]:7125 lost; printer 77aa0b12 fine',
      baseUrl: '[address]',
      remoteAddress: '[address]',
      host: '[address]',
      actor: 'user 0c1d2e3f',
      v6: 'from [address]:7125',
      list: ['printer 3f2a9c10'],
    });
  });

  it('matches whole words only, so a name inside another word stays', () => {
    expect(hidePeople({ msg: 'atomic tomato' }, known)).toEqual({ msg: 'atomic tomato' });
  });

  it('leaves versions and times alone', () => {
    expect(hidePeople({ msg: 'v0.12.3 at 2026-11-15T09:00:00.000Z' }, known)).toEqual({
      msg: 'v0.12.3 at 2026-11-15T09:00:00.000Z',
    });
  });
});
