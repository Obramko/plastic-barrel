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
    });
  });

  it('lists every missing variable at once', () => {
    expect(() => loadConfig({})).toThrow(/TELEGRAM_BOT_TOKEN[\s\S]*PB_API_URL[\s\S]*PB_API_TOKEN/);
  });

  it('says what a missing variable holds and where the setup is described', () => {
    const run = () => loadConfig({ TELEGRAM_BOT_TOKEN: '123456:cat-wand-toy' });
    expect(run).toThrow(/PB_API_URL is not set: the server's address/);
    expect(run).toThrow(/PB_API_TOKEN is not set: an API token .*the Tokens tab of Your account/);
    expect(run).toThrow(/"Set up the Telegram bot" at \/docs\/getting-started\/telegram-bot/);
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

  it('warns that the server reads the public address now', () => {
    expect(replacedVariableWarnings({ ...base, PB_WEB_URL: '' })).toEqual([]);
    expect(
      replacedVariableWarnings({ ...base, PB_WEB_URL: 'https://farm.catfarm.example' }),
    ).toEqual([
      'PB_WEB_URL is no longer read by the bot: set it for the server; the bot takes the farm’s ' +
        'public address from the server',
    ]);
  });
});
