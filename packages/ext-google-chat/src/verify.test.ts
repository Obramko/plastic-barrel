import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeChat } from './fake-chat.ts';
import { EventVerifier } from './verify.ts';

const AUDIENCE = 'https://farm.catfarm.example/ext/google-chat/events';

let google: FakeChat;
let verifier: EventVerifier;

beforeAll(async () => {
  google = await FakeChat.start();
  verifier = new EventVerifier({ certsUrl: google.certsUrl });
});

afterAll(async () => {
  await google?.stop();
});

const now = () => new Date();
const bearer = (token: string) => `Bearer ${token}`;

describe('EventVerifier', () => {
  it('accepts a token Google signed for the events address, from Chat, with a verified email', async () => {
    const result = await verifier.verify(bearer(google.signToken(AUDIENCE, now())), AUDIENCE);
    expect(result).toEqual({ ok: true });
  });

  it('accepts the issuer without the scheme too, as Google issues both', async () => {
    const token = google.signToken(AUDIENCE, now(), { iss: 'accounts.google.com' });
    expect(await verifier.verify(bearer(token), AUDIENCE)).toEqual({ ok: true });
  });

  it.each([
    ['another audience', { aud: 'https://catfarm.example/ext/google-chat/events' }, 'google'],
    ['another sender', { email: 'mittens@catfarm.example' }, 'google'],
    ['an unverified email', { email_verified: false }, 'google'],
    ['no email', { email: undefined }, 'google'],
    ['another issuer', { iss: 'https://cats.example' }, 'google'],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 3600 }, 'google'],
    ['a token from another key', {}, 'stranger'],
    ['an unsigned token', {}, 'none'],
  ] as const)('refuses %s and never repeats the token', async (_name, claims, signer) => {
    const token = google.signToken(AUDIENCE, now(), claims, signer);
    const result = await verifier.verify(bearer(token), AUDIENCE);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain(token.split('.')[1] ?? '');
  });

  it('refuses a request without a bearer token or with garbage', async () => {
    expect(await verifier.verify(undefined, AUDIENCE)).toEqual({
      ok: false,
      reason: 'no bearer token',
    });
    expect(await verifier.verify('Basic cat:wand', AUDIENCE)).toEqual({
      ok: false,
      reason: 'no bearer token',
    });
    const result = await verifier.verify(bearer('laser-mouse'), AUDIENCE);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('laser-mouse');
  });

  it('refuses everything while the farm has no public address', async () => {
    const result = await verifier.verify(bearer(google.signToken(AUDIENCE, now())), null);
    expect(result).toEqual({ ok: false, reason: "the farm's public address is not set" });
  });

  it('fetches the certificates once and keeps them as Google says', async () => {
    const before = google.certFetches;
    await verifier.verify(bearer(google.signToken(AUDIENCE, now())), AUDIENCE);
    await verifier.verify(bearer(google.signToken(AUDIENCE, now())), AUDIENCE);
    expect(google.certFetches - before).toBe(0);
  });
});
