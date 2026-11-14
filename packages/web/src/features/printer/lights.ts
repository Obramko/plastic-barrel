import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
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

/**
 * Why a light is not ok, as one sentence in the app language; null when there is no reason. A code
 * this web does not know yet reads like `failed`. The device's message is shown as it came.
 */
export function lightReasonText(reason: LightView['reason'], i18n: I18n): string | null {
  if (reason === null) return null;
  switch (reason.code) {
    case 'not_found': {
      const name = reason.detail;
      return name === null
        ? i18n._(msg`Not found on this printer`)
        : i18n._(msg`${name} not found on this printer`);
    }
    default: {
      const detail = reason.detail;
      return detail === null
        ? i18n._(msg`The last attempt failed`)
        : i18n._(msg`The last attempt failed: ${detail}`);
    }
  }
}
