import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError, type LightView } from '../../app/api.ts';
import { lightsKey } from '../../app/printers.ts';

/** The lights of one printer: its own and the shared ones that serve it. */
export function lightsQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: lightsKey(printerId),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/lights', {
        params: { path: { id: printerId } },
      });
      if (data === undefined) throw new ApiError('GET lights', response.status);
      return data;
    },
  });
}

/** The lights that shine for a camera: those that name it, and those that name no camera at all. */
export function lightsOfCamera(lights: readonly LightView[], camera: string): LightView[] {
  return lights.filter((light) => light.cameras.length === 0 || light.cameras.includes(camera));
}
