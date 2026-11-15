import { useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { EXCEPTIONS_KEY } from '../../app/locations.ts';
import { VISIT_FORECAST_KEY } from '../../app/visits.ts';

/** An exception of a person (`userId`) or of the staffed hours (`userId: null`) on a date. */
export interface ExceptionWrite {
  locationId: string;
  userId: string | null;
  date: string;
  kind: 'off' | 'present';
  from?: string;
  to?: string;
  latest?: string;
  instead?: boolean;
}

/**
 * Writes a day's exception through the routes that exist (presence calendar spec 10.4), then fetches
 * the calendar, the weeks and the visit forecast again (spec 9.7).
 */
export function useDayChange() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    await Promise.all(
      [['schedules'], ['presence'], EXCEPTIONS_KEY, VISIT_FORECAST_KEY].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  }

  async function run(write: () => Promise<{ ok: boolean; error?: unknown }>): Promise<boolean> {
    setPending(true);
    setError(null);
    try {
      const result = await write();
      if (!result.ok) {
        setError(errorMessage(result.error) ?? t`The server did not take the change.`);
        return false;
      }
      await refresh();
      return true;
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(false);
    }
  }

  return {
    pending,
    error,
    clearError: () => setError(null),
    set: (body: ExceptionWrite) =>
      run(async () => {
        const { data, error: refused } = await api.POST('/api/schedules/exceptions', { body });
        return { ok: data !== undefined, error: refused };
      }),
    remove: (id: string) =>
      run(async () => {
        const { response, error: refused } = await api.DELETE('/api/schedules/exceptions/{id}', {
          params: { path: { id } },
        });
        return { ok: response.ok, error: refused };
      }),
  };
}

export type DayChange = ReturnType<typeof useDayChange>;
