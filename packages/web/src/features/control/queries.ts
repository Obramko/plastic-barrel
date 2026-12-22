import { useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';

/** What a printer takes now and what it offers (`GET /api/printers/{id}/control`). */
export type ControlView =
  paths['/api/printers/{id}/control']['get']['responses'][200]['content']['application/json'];
/** An action of `GET …/control`: the print actions, control, maintenance and macros. */
export type ControlActionName =
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'set_heater'
  | 'set_fan'
  | 'cool_down'
  | 'babystep'
  | 'move'
  | 'force_move'
  | 'home'
  | 'motors_off'
  | 'load_filament'
  | 'unload_filament'
  | 'cold_pull'
  | 'level'
  | 'bed_mesh'
  | 'screws_tilt'
  | 'save_config'
  | 'macro';
/** A macro of the printer's allow-list (`GET /api/printers/{id}/macros`). */
export type AllowedMacro =
  paths['/api/printers/{id}/macros']['get']['responses'][200]['content']['application/json'][number];

/** Under `['printers']`, so a new stream connection refreshes it along with the list. */
export function controlKey(id: string) {
  return [...PRINTERS_KEY, id, 'control'] as const;
}

export function macrosKey(id: string) {
  return [...PRINTERS_KEY, id, 'macros'] as const;
}

export function macroCandidatesKey(id: string) {
  return [...PRINTERS_KEY, id, 'macro-candidates'] as const;
}

/**
 * What the printer takes now. Fan speeds, the Z offset and the toolhead change without an event, so
 * the query asks again every few seconds while something shows it.
 */
export function controlQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: controlKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/control', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET printer control', response.status);
      return data;
    },
    refetchInterval: 5000,
  });
}

/** The macros a person may run on the printer, in the order of the allow-list. */
export function macrosQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: macrosKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/macros', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET printer macros', response.status);
      return data;
    },
  });
}

/** Every macro the printer lists that may go on its allow-list, for the settings. */
export function macroCandidatesQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: macroCandidatesKey(id),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/macro-candidates', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET macro candidates', response.status);
      return data;
    },
  });
}

/** The answer of a control request as openapi-fetch gives it. */
interface Answer {
  response: Response;
  error?: unknown;
}

/**
 * The text of a failed control request: the printer's own answer when it refused the command
 * (`command_failed` carries it in `error`), else the code's text.
 */
export function controlErrorText(error: unknown): string | null {
  if (typeof error === 'object' && error !== null) {
    const { code, error: answer } = error as { code?: unknown; error?: unknown };
    if ((code === 'command_failed' || code === 'resume_failed') && typeof answer === 'string') {
      return answer;
    }
  }
  return errorMessage(error);
}

/** What to say and do when no answer to a request came, so that nobody knows whether it was carried out. */
export interface Unanswered {
  text: string;
  onUnanswered?: (() => void) | undefined;
}

/**
 * Sends control requests for one printer, one at a time per key, and refreshes what the printer
 * shows afterwards. `pending` holds the key of the request under way; `error` the text of the last
 * failure, by key, until the next request with that key.
 */
export function useControlRequest(printerId: string) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const send = useCallback(
    async (
      key: string,
      request: (api: Api) => Promise<Answer>,
      unanswered?: Unanswered,
    ): Promise<boolean> => {
      const fail = (text: string | null) => {
        if (text === null) unanswered?.onUnanswered?.();
        const shown =
          text ?? unanswered?.text ?? t`The server did not answer. Try again in a moment.`;
        setErrors((current) => ({ ...current, [key]: shown }));
        return false;
      };
      setPending(key);
      setErrors((current) => {
        const { [key]: _, ...rest } = current;
        return rest;
      });
      try {
        const { response, error } = await request(api);
        if (response.ok) return true;
        return fail(controlErrorText(error));
      } catch {
        return fail(null);
      } finally {
        setPending(null);
        void queryClient.invalidateQueries({ queryKey: controlKey(printerId) });
        void queryClient.invalidateQueries({ queryKey: PRINTERS_KEY, exact: true });
      }
    },
    [api, queryClient, printerId, t],
  );

  return { send, pending, errors };
}
