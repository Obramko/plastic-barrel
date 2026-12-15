import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeTelegram } from './fake-telegram.ts';
import { visitOutbox } from './reminders.ts';

const DINA = 501;

let telegram: FakeTelegram;
let bot: Bot;

beforeAll(async () => {
  telegram = await FakeTelegram.start();
  bot = new Bot('123:cat', {
    client: { apiRoot: telegram.apiRoot },
    botInfo: { id: 1, is_bot: true, first_name: 'Cat bot', username: 'cat_bot' } as never,
  });
});

afterAll(async () => {
  await telegram?.stop();
});

describe('the visit outbox in Telegram', () => {
  it('takes an edit to the text the message already shows as done', async () => {
    // After a restart the bot does not know what a kept message shows, so its first edit may
    // repeat it; Telegram refuses that as not modified, and the message already says the right thing.
    const outbox = visitOutbox(bot.api);
    const messageId = await outbox.send(
      String(DINA),
      'Good night, Dina. Luna prints till 23:40.',
      [],
      false,
    );

    await expect(
      outbox.edit(String(DINA), messageId, 'Good night, Dina. Luna prints till 23:40.', []),
    ).resolves.toBeUndefined();
    expect(telegram.edits).toEqual([]);
  });
});
