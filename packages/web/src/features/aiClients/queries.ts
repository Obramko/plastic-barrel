import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';
import { useSettings } from '../../app/settings.ts';

export type AiClients =
  paths['/api/ai-clients']['get']['responses'][200]['content']['application/json'];
export type AiClient = AiClients['connections'][number];
/** A part of the farm a client may see, such as its orders. */
export type Part = AiClients['parts'][number];

export const AI_CLIENTS_KEY = ['ai-clients'] as const;

/** Your AI clients, the address to connect one at and the parts you may let one see. */
export function aiClientsQuery(api: Api) {
  return queryOptions({
    queryKey: AI_CLIENTS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/ai-clients');
      if (data === undefined) throw new ApiError('GET /api/ai-clients', response.status);
      return data;
    },
  });
}

/** Whether the farm lets AI clients read it (`aiClientsFeature`); undefined until the settings arrive. */
export function useAiClientsFeature(): boolean | undefined {
  const settings = useSettings().data;
  return settings === undefined ? undefined : settings.effective.aiClientsFeature === 'on';
}
