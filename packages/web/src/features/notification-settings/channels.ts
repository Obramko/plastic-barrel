import { CHAT_CHANNELS, type ChatChannel, type NotifyChannel } from '@plastic-barrel/core';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, useApi } from '../../app/api.ts';
import { pushQuery } from '../push/devices.ts';

/** The chat channels whose bot runs, in the usual order. */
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

/**
 * The columns of a routing table: the running chat channels and push. The farm's defaults always have
 * push; a person's own table has it once they turned it on in some device.
 */
export function useRoutingChannels(personal: boolean): {
  data: NotifyChannel[] | undefined;
  isError: boolean;
} {
  const chats = useRunningChannels();
  const push = useQuery({ ...pushQuery(useApi()), enabled: personal });
  const waiting = chats.data === undefined || (personal && push.isPending);
  const withPush = !personal || (push.data?.devices.length ?? 0) > 0;
  return {
    data: waiting ? undefined : [...(chats.data ?? []), ...(withPush ? ['push' as const] : [])],
    isError: chats.isError,
  };
}

/** A channel's name as its app calls itself. */
export const CHANNEL_NAMES: Record<NotifyChannel, string> = {
  telegram: 'Telegram',
  'google-chat': 'Google Chat',
  push: 'Push',
};
