import { describe, expect, it } from 'vitest';
import { commandMenu, setChatMenus, setCommandMenus } from './commands.ts';

describe('setChatMenus', () => {
  it('gives every linked chat its own menu in the chat’s language', async () => {
    const calls: Array<{ chat: unknown; status: string | undefined; count: number }> = [];
    await setChatMenus(
      {
        setMyCommands: async (commands, other) => {
          calls.push({
            chat: other?.scope,
            status: commands.find((entry) => entry.command === 'status')?.description,
            count: commands.length,
          });
          return true;
        },
      },
      [
        { address: '42', chatKind: 'private', language: 'uk' },
        { address: '-7', chatKind: 'group', language: 'en' },
      ],
      { log: () => {} },
    );
    expect(calls).toEqual([
      { chat: { type: 'chat', chat_id: 42 }, status: 'Стан принтерів', count: 14 },
      { chat: { type: 'chat', chat_id: -7 }, status: 'Printer states', count: 6 },
    ]);
  });

  it('logs a chat it could not set and goes on with the next', async () => {
    const logged: string[] = [];
    const set: unknown[] = [];
    await setChatMenus(
      {
        setMyCommands: async (_commands, other) => {
          if ((other?.scope as { chat_id?: number } | undefined)?.chat_id === 42)
            throw new Error('chat not found');
          set.push(other?.scope);
          return true;
        },
      },
      [
        { address: '42', chatKind: 'private', language: 'uk' },
        { address: '43', chatKind: 'private', language: 'en' },
      ],
      { log: (message) => logged.push(message) },
    );
    expect(logged).toEqual(['could not set the command menu of a chat']);
    expect(set).toEqual([{ type: 'chat', chat_id: 43 }]);
  });
});

describe('commandMenu', () => {
  it('a private chat gets the status, presence, confirmation, quiet and link commands', () => {
    expect(commandMenu('en', 'private').map((entry) => entry.command)).toEqual([
      'status',
      'ask',
      'leaving',
      'break',
      'staying',
      'coming',
      'dropby',
      'skip',
      'confirm',
      'quiet',
      'password',
      'link',
      'unlink',
      'help',
    ]);
  });

  it('a group gets no presence commands, which work only in a private chat', () => {
    expect(commandMenu('en', 'group').map((entry) => entry.command)).toEqual([
      'status',
      'ask',
      'confirm',
      'link',
      'unlink',
      'help',
    ]);
  });

  it('describes each command in Ukrainian', () => {
    const status = commandMenu('uk', 'private').find((entry) => entry.command === 'status');
    expect(status?.description).toBe('Стан принтерів');
  });

  it('keeps every description within what Telegram accepts', () => {
    for (const language of ['en', 'uk'] as const) {
      for (const chat of ['private', 'group'] as const) {
        for (const { description } of commandMenu(language, chat)) {
          expect(description.length).toBeGreaterThanOrEqual(3);
          expect(description.length).toBeLessThanOrEqual(256);
        }
      }
    }
  });
});

describe('setCommandMenus', () => {
  it('sets English as the default and Ukrainian for Ukrainian apps, for private chats and groups', async () => {
    const calls: Array<{ commands: string[]; scope: string; language: string | undefined }> = [];
    await setCommandMenus(
      {
        setMyCommands: async (commands, other) => {
          calls.push({
            commands: commands.map((entry) => entry.command),
            scope: other?.scope?.type ?? 'default',
            language: other?.language_code,
          });
          return true;
        },
      },
      { log: () => {} },
    );
    expect(calls.map(({ scope, language }) => `${scope}/${language ?? '-'}`)).toEqual([
      'all_private_chats/-',
      'all_private_chats/uk',
      'all_group_chats/-',
      'all_group_chats/uk',
    ]);
    expect(calls[2]?.commands).toEqual(['status', 'ask', 'confirm', 'link', 'unlink', 'help']);
  });

  it('logs a refusal and goes on, since the bot works without a menu', async () => {
    const logged: string[] = [];
    await setCommandMenus(
      {
        setMyCommands: async () => {
          throw new Error('Too Many Requests');
        },
      },
      { log: (message) => logged.push(message) },
    );
    expect(logged).toEqual(['could not set the command menu']);
  });
});
