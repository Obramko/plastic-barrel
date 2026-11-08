import { describe, expect, it } from 'vitest';
import { loadConfig, replacedVariableWarnings } from './config.ts';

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
      webUrl: null,
    });
  });

  it('reads the address people open the app at, without a trailing slash', () => {
    expect(loadConfig({ ...base, PB_WEB_URL: 'https://farm.example.cat/' }).webUrl).toBe(
      'https://farm.example.cat',
    );
    expect(() => loadConfig({ ...base, PB_WEB_URL: 'farm.example.cat' })).toThrow(
      /PB_WEB_URL must start with http:\/\/ or https:\/\//,
    );
  });

  it('lists every missing variable at once', () => {
    expect(() => loadConfig({})).toThrow(/TELEGRAM_BOT_TOKEN[\s\S]*PB_API_URL[\s\S]*PB_API_TOKEN/);
  });

  it('says what a missing variable holds and where the setup is described', () => {
    const run = () => loadConfig({ TELEGRAM_BOT_TOKEN: '123456:cat-wand-toy' });
    expect(run).toThrow(/PB_API_URL is not set: the server's address/);
    expect(run).toThrow(/PB_API_TOKEN is not set: an API token .*Access tokens/);
    expect(run).toThrow(/CONTRIBUTING\.md/);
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

  it('warns about a variable that a setting replaced, naming the setting', () => {
    expect(replacedVariableWarnings(base)).toEqual([]);
    expect(replacedVariableWarnings({ ...base, PB_TELEGRAM_GROUP_S: '30' })).toEqual([
      'PB_TELEGRAM_GROUP_S is no longer read: set the grouping window (notificationGroupS) ' +
        'in Farm settings instead',
    ]);
  });
});
