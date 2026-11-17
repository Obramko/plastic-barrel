import { createPublicKey, createVerify } from 'node:crypto';
import { FakeClock } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import {
  type AccessTokenMinter,
  CHAT_BOT_SCOPE,
  CredentialsUnavailable,
  GoogleChatCredentials,
  googleTokenMinter,
  parseServiceAccountKey,
} from './channel-credentials.ts';
import { testKeyFile } from './test-service-account.ts';

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

describe('a service account key file', () => {
  it('gives its email and key', () => {
    const { text } = testKeyFile();
    const key = parseServiceAccountKey(text);
    expect(key).toMatchObject({ clientEmail: 'cat-bot@catfarm.example' });
  });

  it('is refused without quoting it when it is not one', () => {
    const { text } = testKeyFile();
    const file = JSON.parse(text);
    const cases = [
      'not json',
      '[]',
      JSON.stringify({ ...file, type: 'authorized_user' }),
      JSON.stringify({ ...file, client_email: undefined }),
      JSON.stringify({ ...file, private_key: 'catnip' }),
    ];
    for (const value of cases) {
      const answer = parseServiceAccountKey(value);
      expect(answer).toHaveProperty('refused');
      expect(JSON.stringify(answer)).not.toContain('PRIVATE KEY');
    }
  });
});

describe('the Google token minter', () => {
  it('signs a JWT for the Chat app’s scope and exchanges it for a token', async () => {
    const { text, publicKey } = testKeyFile();
    const key = parseServiceAccountKey(text);
    if ('refused' in key) throw new Error(key.refused);
    const asked: string[] = [];
    const fakeGoogle: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      asked.push(request.url);
      const assertion = new URLSearchParams(await request.text()).get('assertion') ?? '';
      const [header = '', claims = '', signature = ''] = assertion.split('.');
      const verifier = createVerify('RSA-SHA256');
      verifier.update(`${header}.${claims}`);
      const signed = verifier.verify(createPublicKey(publicKey), signature, 'base64url');
      const body = decode(claims);
      if (!signed || body.scope !== CHAT_BOT_SCOPE || body.iss !== key.clientEmail) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          access_token: 'cat-access-token',
          expires_in: 3600,
          token_type: 'Bearer',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const before = Date.now();
    const token = await googleTokenMinter({ fetch: fakeGoogle })(key);
    expect(asked).toEqual(['https://oauth2.googleapis.com/token']);
    expect(token.accessToken).toBe('cat-access-token');
    expect(token.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 3_590_000);
  });
});

describe('Google Chat credentials', () => {
  const clock = new FakeClock(new Date('2026-11-16T10:00:00Z'));

  function credentials(stored: { text: string | null }) {
    const minted: string[] = [];
    let n = 0;
    const mint: AccessTokenMinter = async (key) => {
      n += 1;
      minted.push(key.clientEmail);
      return {
        accessToken: `token-${n}`,
        expiresAt: new Date(clock.now().getTime() + 3_600_000),
      };
    };
    const service = new GoogleChatCredentials({
      secrets: { get: async () => stored.text },
      mint,
      clock,
    });
    return { service, minted };
  }

  it('says when there is no key', async () => {
    const { service } = credentials({ text: null });
    await expect(service.token()).rejects.toThrow(CredentialsUnavailable);
    await expect(service.token()).rejects.toMatchObject({ reason: 'not_configured' });
  });

  it('keeps a token until five minutes before it expires', async () => {
    const stored = { text: testKeyFile().text };
    const { service, minted } = credentials(stored);
    expect((await service.token()).accessToken).toBe('token-1');
    clock.advance(54 * 60_000);
    expect((await service.token()).accessToken).toBe('token-1');
    clock.advance(60_001);
    expect((await service.token()).accessToken).toBe('token-2');
    expect(minted).toHaveLength(2);
  });

  it('mints a new token at once for a replaced key', async () => {
    const stored = { text: testKeyFile().text };
    const { service } = credentials(stored);
    expect((await service.token()).accessToken).toBe('token-1');
    stored.text = testKeyFile('laser-mouse@catfarm.example').text;
    expect((await service.token()).accessToken).toBe('token-2');
  });

  it('says only that it failed when the service refuses', async () => {
    const { text } = testKeyFile();
    const service = new GoogleChatCredentials({
      secrets: { get: async () => text },
      mint: async (key) => {
        throw new Error(`refused ${key.privateKey}`);
      },
      clock,
    });
    const failure = await service.token().catch((error: unknown) => error);
    expect(failure).toMatchObject({ reason: 'refused' });
    expect(String((failure as Error).message)).not.toContain('PRIVATE KEY');
  });
});
