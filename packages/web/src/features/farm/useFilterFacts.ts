import { useQuery } from '@tanstack/react-query';
import { type PrinterView, useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import { useStrayHeat } from '../printing/useOpenRuns.ts';
import { type FilterFacts, stateGroup } from './farmFilters.ts';
import { legendKey } from './status.ts';

/**
 * Each printer's model and state group as the filters read them, at `now`. The profiles load only
 * when `models` is on: a page whose address has no model filter does not need them.
 */
export function useFilterFacts(now: Date, models = true): FilterFacts {
  const api = useApi();
  const profiles = useQuery({ ...profilesQuery(api), enabled: models }).data ?? [];
  const stray = useStrayHeat();
  const modelOfProfile = new Map(profiles.map((profile) => [profile.id, profile.modelId]));
  return {
    modelOf: (printer: PrinterView) =>
      printer.profileId === null ? null : (modelOfProfile.get(printer.profileId) ?? null),
    groupOf: (printer: PrinterView) => stateGroup(legendKey(printer, now, stray(printer))),
  };
}
