import { describe, expect, it } from 'vitest';
import type { ChatMessage } from './chat-types.ts';
import { ChatOutbox, HeldInQuietHours, visitOutbox } from './outbox.ts';

/** A stand-in for the Chat API that keeps what it was asked to do. */
function fakeApi() {
  const calls: Array<{ call: 'create' | 'patch'; name: string; message: ChatMessage }> = [];
  let next = 0;
  return {
    calls,
    api: {
      create: async (space: string, message: ChatMessage) => {
        const name = `${space}/messages/client-${++next}`;
        calls.push({ call: 'create' as const, name, message });
        return { ...message, name };
      },
      patch: async (name: string, message: ChatMessage) => {
        calls.push({ call: 'patch' as const, name, message });
        return message;
      },
    },
  };
}

const SPACE = 'spaces/AAAAwhiskers';
const MESSAGE = `${SPACE}/messages/client-reminder`;

describe('ChatOutbox', () => {
  it('turns an edit of the pressed message into the update and sends other edits', async () => {
    const { api, calls } = fakeApi();
    const outbox = new ChatOutbox({ chat: api });
    const { result, update } = await outbox.pressed(SPACE, MESSAGE, async () => {
      await outbox.edit(SPACE, MESSAGE, { text: 'Whiskers is on the way', cardsV2: [] });
      await outbox.edit(SPACE, `${SPACE}/messages/other`, { text: 'Luna: print finished' });
      return 'pressed';
    });
    expect(result).toBe('pressed');
    expect(update).toEqual({ text: 'Whiskers is on the way', cardsV2: [] });
    expect(calls.map((call) => [call.call, call.name])).toEqual([
      ['patch', `${SPACE}/messages/other`],
    ]);
  });

  it('sends the update through the API when the answer would come too late', async () => {
    const { api, calls } = fakeApi();
    const outbox = new ChatOutbox({ chat: api });
    let finish = () => {};
    const { result, update } = await outbox.pressed(
      SPACE,
      MESSAGE,
      async () => {
        await outbox.edit(SPACE, MESSAGE, { text: 'first' });
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        await outbox.edit(SPACE, MESSAGE, { text: 'second' });
      },
      20,
    );
    expect([result, update]).toEqual([null, null]);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.map((call) => call.message.text)).toEqual(['first', 'second']);
  });

  it('holds what goes out in quiet hours unless it must ring, but never an answer', async () => {
    const { api, calls } = fakeApi();
    const outbox = new ChatOutbox({ chat: api, holds: async () => true });
    await expect(outbox.send(SPACE, { text: 'Luna: print finished' })).rejects.toBeInstanceOf(
      HeldInQuietHours,
    );
    await outbox.send(SPACE, { text: 'Tiger: hotend heater fault' }, true);
    await outbox.reply(SPACE, { text: 'Printers: idle 3' });
    expect(calls.map((call) => call.message.text)).toEqual([
      'Tiger: hotend heater fault',
      'Printers: idle 3',
    ]);
  });

  it('sends a visit message as a new message with its button on a card', async () => {
    const { api, calls } = fakeApi();
    const outbox = new ChatOutbox({ chat: api });
    const visits = visitOutbox(outbox, { delete: async () => undefined });
    expect(visits.sendsSilently?.({} as never)).toBe(false);
    const name = await visits.send(
      SPACE,
      'Time to go: Tiger (1 printer)',
      [[{ text: 'I’m going', data: 'pb:v:g:0b0f1e2a-1111-4222-8333-444455556666' }]],
      true,
    );
    expect(name).toBe(`${SPACE}/messages/client-1`);
    expect(calls[0]?.message.text).toBe('Time to go: Tiger (1 printer)');
    expect(calls[0]?.message.cardsV2?.[0]?.card.sections[0]?.widgets).toEqual([
      {
        buttonList: {
          buttons: [
            {
              text: 'I’m going',
              onClick: {
                action: {
                  function: 'pb',
                  parameters: [
                    { key: 'data', value: 'pb:v:g:0b0f1e2a-1111-4222-8333-444455556666' },
                  ],
                },
              },
            },
          ],
        },
      },
    ]);
  });
});
