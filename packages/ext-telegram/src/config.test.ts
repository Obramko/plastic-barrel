import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';

const base = {
  TELEGRAM_BOT_TOKEN: '123456:cat-wand-toy',
  PB_API_URL: 'http://127.0.0.1:18080/',
  PB_API_TOKEN: 'pb_laser-mouse',
};

describe('loadConfig', () => {
  it('applies defaults and trims the API address', () => {
    expect(loadConfig(base)).toEqual({
      botToken: '123456:cat-wand-toy',
      apiRoot: null,
      apiUrl: 'http://127.0.0.1:18080',
      apiToken: 'pb_laser-mouse',
      groupS: 30,
    });
  });

  it('lists every missing variable at once', () => {
    expect(() => loadConfig({})).toThrow(/TELEGRAM_BOT_TOKEN[\s\S]*PB_API_URL[\s\S]*PB_API_TOKEN/);
  });

  it('reads the group window within bounds', () => {
    expect(loadConfig({ ...base, PB_TELEGRAM_GROUP_S: '0' }).groupS).toBe(0);
    expect(loadConfig({ ...base, PB_TELEGRAM_GROUP_S: '600' }).groupS).toBe(600);
    expect(() => loadConfig({ ...base, PB_TELEGRAM_GROUP_S: '601' })).toThrow(/0-600/);
    expect(() => loadConfig({ ...base, PB_TELEGRAM_GROUP_S: 'soon' })).toThrow(/0-600/);
  });

  it('rejects malformed values without echoing the bot token', () => {
    const run = () =>
      loadConfig({
        TELEGRAM_BOT_TOKEN: 'scratching-post',
        PB_API_URL: 'ftp://farm',
        PB_API_TOKEN: 'laser-mouse',
      });
    expect(run).toThrow(/TELEGRAM_BOT_TOKEN[\s\S]*PB_API_URL[\s\S]*PB_API_TOKEN/);
    expect(run).not.toThrow(/scratching-post/);
  });
});
