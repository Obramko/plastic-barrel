import type { Heartbeat } from '@plastic-barrel/channel-kit';
import type { Transformer } from 'grammy';

/**
 * Beats `telegram` each time a long poll for updates answers: the bot still polls and Telegram
 * still takes its token. Telegram answers a long poll within 30 seconds even when nothing happened.
 */
export function pollingBeats(heartbeat: Pick<Heartbeat, 'beat'>): Transformer {
  return async (prev, method, payload, signal) => {
    const result = await prev(method, payload, signal);
    if (method === 'getUpdates' && result.ok) heartbeat.beat('telegram');
    return result;
  };
}
