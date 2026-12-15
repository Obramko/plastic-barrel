import type { Transformer } from 'grammy';
import { describe, expect, it } from 'vitest';
import { pollingBeats } from './heartbeat.ts';

type Prev = Parameters<Transformer>[0];

describe('the Telegram signal of the heartbeat', () => {
  it('beats when a long poll answers, not on other calls or a failed poll', async () => {
    const beats: string[] = [];
    const transform = pollingBeats({ beat: (signal) => beats.push(signal) });
    const ok = (async () => ({ ok: true, result: [] })) as unknown as Prev;
    const refused = (async () => ({
      ok: false,
      error_code: 401,
      description: 'Unauthorized',
    })) as unknown as Prev;
    const unreachable = (async () => {
      throw new Error('network down');
    }) as unknown as Prev;

    await transform(ok, 'getUpdates', { timeout: 30 });
    await transform(ok, 'sendMessage', { chat_id: 501, text: 'Mittens is free' });
    await transform(refused, 'getUpdates', { timeout: 30 });
    await expect(transform(unreachable, 'getUpdates', { timeout: 30 })).rejects.toThrow();
    expect(beats).toEqual(['telegram']);
  });
});
