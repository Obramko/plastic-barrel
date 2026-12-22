import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError, type PrinterView } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import type { LabelSpool } from '../spools/spoolLabel.ts';

export type FilamentChange = NonNullable<PrinterView['filamentChange']>;

/** What to put in (`GET /api/printers/{id}/filament-change/suggestion`). */
export type FilamentSuggestion =
  paths['/api/printers/{id}/filament-change/suggestion']['get']['responses'][200]['content']['application/json'];

/** What to put in on the printer; `tool` null asks about the head that needs filament. */
export function filamentSuggestionQuery(api: Api, id: string, tool: number | null) {
  return queryOptions({
    queryKey: [...PRINTERS_KEY, id, 'filament-suggestion', tool],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/filament-change/suggestion', {
        params: { path: { id }, query: tool === null ? {} : { tool } },
      });
      if (data === undefined) throw new ApiError('GET filament suggestion', response.status);
      return data;
    },
    // A choice under way does not change under the person's hand.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
}

/** Whether the printer works on the change now, so nobody has to act. */
export function printerWorks({ step, failure }: Pick<FilamentChange, 'step' | 'failure'>): boolean {
  return failure === null && (step === 'unload' || step === 'load' || step === 'feed');
}

/** The spool of a change, made into what a label is drawn from. */
export function labelSpoolOfChange(spool: NonNullable<FilamentChange['spool']>): LabelSpool {
  return { ...spool, source: 'spoolman', colour: spool.colourHex ?? '' };
}
