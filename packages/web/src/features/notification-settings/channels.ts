import { CHAT_CHANNELS, type ChatChannel } from '@plastic-barrel/core';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, useApi } from '../../app/api.ts';

/** The chat channels whose bot runs, in the usual order: the columns of a routing table. */
function runningChannelsQuery(api: Api) {
  return queryOptions({
    queryKey: ['notification-settings', 'channels'],
    queryFn: async (): Promise<ChatChannel[]> => {
      const running = await Promise.all(
        CHAT_CHANNELS.map(async (channel) => {
          const { data } = await api.GET('/api/channel-links/{channel}/bot', {
            params: { path: { channel } },
          });
          return data?.username != null;
        }),
      );
      return CHAT_CHANNELS.filter((_, index) => running[index]);
    },
  });
}

export function useRunningChannels() {
  return useQuery(runningChannelsQuery(useApi()));
}

/** A channel's name as its app calls itself. */
export const CHANNEL_NAMES: Record<ChatChannel, string> = {
  telegram: 'Telegram',
  'google-chat': 'Google Chat',
};
