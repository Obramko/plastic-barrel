import { describe, expect, it } from 'vitest';
import { COMMAND_IDS, commandOf } from './commands.ts';

describe('commandOf', () => {
  it('reads a slash command the console lists, by its id', () => {
    expect(
      commandOf({
        text: '/link 7KQ2M9XC',
        argumentText: ' 7KQ2M9XC',
        slashCommand: { commandId: String(COMMAND_IDS.link) },
      }),
    ).toEqual({ name: 'link', args: '7KQ2M9XC' });
  });

  it('reads a typed command the console does not list, as plain text', () => {
    expect(commandOf({ text: '/Unlink', argumentText: '/Unlink' })).toEqual({
      name: 'unlink',
      args: '',
    });
    expect(
      commandOf({ text: '@Cat farm /staying 23:00', argumentText: ' /staying 23:00' }),
    ).toEqual({ name: 'staying', args: '23:00' });
  });

  it('is null for plain text and for an unknown command id', () => {
    expect(commandOf({ text: 'hello', argumentText: 'hello' })).toBeNull();
    expect(commandOf({ text: '/x', slashCommand: { commandId: '99' } })).toBeNull();
    expect(commandOf(undefined)).toBeNull();
  });

  it('gives every Telegram command a fixed id', () => {
    expect(Object.keys(COMMAND_IDS).sort()).toEqual(
      [
        'break',
        'busy',
        'coming',
        'confirm',
        'dropby',
        'free',
        'help',
        'leaving',
        'link',
        'quiet',
        'skip',
        'staying',
        'status',
        'unlink',
      ].sort(),
    );
    expect(new Set(Object.values(COMMAND_IDS)).size).toBe(14);
  });
});
