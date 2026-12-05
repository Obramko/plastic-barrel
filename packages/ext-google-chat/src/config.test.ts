import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { describe, expect, it } from 'vitest';
import { EventAddress, loadConfig } from './config.ts';

const base = {
  PB_API_URL: 'http://127.0.0.1:18080/',
  PB_API_TOKEN: 'pb_laser-mouse',
};

describe('loadConfig', () => {
  it('applies defaults and trims the API address', () => {
    expect(loadConfig(base)).toEqual({
      apiUrl: 'http://127.0.0.1:18080',
      apiToken: 'pb_laser-mouse',
      port: 8090,
      chatApiRoot: 'https://chat.googleapis.com',
      certsUrl: null,
      fakeToken: null,
    });
  });

  it('takes a token for a fake Chat API, and only for one', () => {
    const fake = { ...base, GOOGLE_CHAT_API_ROOT: 'http://127.0.0.1:18091' };
    expect(loadConfig({ ...fake, GOOGLE_CHAT_FAKE_TOKEN: 'fake-whiskers' }).fakeToken).toBe(
      'fake-whiskers',
    );
    const run = () => loadConfig({ ...base, GOOGLE_CHAT_FAKE_TOKEN: 'fake-whiskers' });
    expect(run).toThrow(/GOOGLE_CHAT_FAKE_TOKEN works only with GOOGLE_CHAT_API_ROOT/);
    expect(run).not.toThrow(/fake-whiskers/);
  });

  it('reads the port and the roots that stand in for Google locally', () => {
    const config = loadConfig({
      ...base,
      PB_GOOGLE_CHAT_PORT: '18090',
      GOOGLE_CHAT_API_ROOT: 'http://127.0.0.1:18091/',
      GOOGLE_CHAT_CERTS_URL: 'http://127.0.0.1:18091/oauth2/v1/certs',
    });
    expect(config.port).toBe(18090);
    expect(config.chatApiRoot).toBe('http://127.0.0.1:18091');
    expect(config.certsUrl).toBe('http://127.0.0.1:18091/oauth2/v1/certs');
  });

  it('reports every problem together and points at the setup', () => {
    const run = () =>
      loadConfig({ PB_GOOGLE_CHAT_PORT: 'whiskers', GOOGLE_CHAT_API_ROOT: 'chat.example.com' });
    expect(run).toThrow(
      /PB_API_URL is not set[\s\S]*PB_API_TOKEN is not set[\s\S]*PB_GOOGLE_CHAT_PORT[\s\S]*GOOGLE_CHAT_API_ROOT/,
    );
    expect(run).toThrow(/channels\.link, channels\.credentials/);
    expect(run).toThrow(/"Set up Google" at \/docs\/getting-started\/google/);
    expect(run).toThrow(/CONTRIBUTING\.md/);
  });

  it('never repeats a malformed token', () => {
    expect(() => loadConfig({ ...base, PB_API_TOKEN: 'scratching-post' })).not.toThrow(
      /scratching-post/,
    );
  });
});

/** A client whose `GET /api/settings` answers with the public addresses in `answers`, in turn. */
function settings(answers: string[]) {
  let calls = 0;
  const fetch = async () => {
    const publicUrl = answers[Math.min(calls, answers.length - 1)] ?? '';
    calls++;
    return new Response(JSON.stringify({ farm: { publicUrl } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  return {
    client: createPlasticBarrelClient('http://farm.test', { token: 'pb_cat', fetch }),
    calls: () => calls,
  };
}

describe('EventAddress', () => {
  it("is the farm's public address with the events path, read again after the cache time", async () => {
    const { client, calls } = settings([
      'https://farm.catfarm.example',
      'https://catfarm.example/farm',
    ]);
    let ms = 0;
    const address = new EventAddress(client, 60_000, () => ms);
    expect(await address.eventsUrl()).toBe('https://farm.catfarm.example/ext/google-chat/events');
    expect(await address.publicUrl()).toBe('https://farm.catfarm.example');
    expect(calls()).toBe(1);
    ms = 60_001;
    expect(await address.eventsUrl()).toBe('https://catfarm.example/farm/ext/google-chat/events');
    expect(calls()).toBe(2);
  });

  it('is null while the farm has no public address', async () => {
    const { client } = settings(['']);
    const address = new EventAddress(client, 60_000, () => 0);
    expect(await address.eventsUrl()).toBeNull();
    expect(await address.publicUrl()).toBeNull();
  });
});
