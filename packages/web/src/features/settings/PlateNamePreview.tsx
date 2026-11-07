import { Printer } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { plateNameDetails, plateNameProposals } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { modelsQuery, profilesQuery } from '../../app/models.ts';
import { DETAILS, type Detail, useDetailValues } from '../files/PlateNameChoice.tsx';
import { filamentProfilesQuery, partsQuery, platesQuery } from '../production/queries.ts';

/** How names come out for the real plates of up to two printer profiles. */
export function PlateNamePreview({ ticks }: { ticks: Record<Detail, boolean> }) {
  const api = useApi();
  const plates = useQuery(platesQuery(api)).data ?? [];
  const parts = useQuery(partsQuery(api)).data ?? [];
  const profiles = useQuery(profilesQuery(api)).data ?? [];
  const models = useQuery(modelsQuery(api)).data ?? [];
  const filaments = useQuery(filamentProfilesQuery(api)).data ?? [];
  const detailValues = useDetailValues();
  const shown = plates
    .filter((plate) => !plate.archived && plate.versions.length > 0)
    .filter(
      (plate, i, all) =>
        all.findIndex((other) => other.printerProfileId === plate.printerProfileId) === i,
    )
    .slice(0, 2);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 rounded-control border border-rule border-dashed p-3">
      <span className="font-semibold">
        <Trans>How it looks on a real plate</Trans>
      </span>
      {shown.map((plate) => {
        const newest = plate.versions.at(-1);
        const profile = profiles.find((entry) => entry.id === plate.printerProfileId);
        const yields = Object.entries(newest?.yields ?? {}).map(([id, count]) => ({
          name: parts.find((part) => part.id === id)?.name ?? '',
          count,
        }));
        const values = detailValues({
          model: models.find((model) => model.id === profile?.modelId)?.name ?? '',
          profile: profile?.name ?? '',
          nozzleDiameters: profile?.nozzleDiameters ?? [],
          nozzleType: profile?.nozzleType ?? null,
          materials: (newest?.slots ?? []).flatMap(
            (slot) =>
              filaments.find((entry) => entry.id === slot.filamentProfileId)?.material ?? [],
          ),
        });
        const base = plateNameProposals(yields, [], '')[0]?.name ?? plate.name;
        const details = DETAILS.filter((detail) => ticks[detail]).map((detail) => values[detail]);
        return (
          <div key={plate.id} className="flex items-start gap-2">
            <Printer size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
            <span className="flex min-w-0 flex-col">
              <span className="text-meta text-muted">{profile?.name}</span>
              <span className="break-words">{plateNameDetails(base, details)}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
