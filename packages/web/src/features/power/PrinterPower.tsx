import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { locationsQuery, POWER_SOURCES_KEY, powerSourcesQuery } from '../../app/locations.ts';
import { PRINTERS_KEY, placesQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Section } from '../../ui/Section.tsx';
import { Select } from '../../ui/Select.tsx';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';

/** The id the source select uses for "follow the place, then the location". */
const FOLLOW = 'follow';

/**
 * A printer's power source (plan Task 6.1, README decision 3): its own, else its place's, else its
 * location's. Printers on one source heat their beds one after another, so the source is never
 * overloaded. The start cost is among the printer's own settings.
 */
export function PrinterPower({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'printers.manage');
  const sources = (useQuery(powerSourcesQuery(api)).data ?? []).filter(
    (source) => source.locationId === printer.location.id,
  );
  const places = useQuery(placesQuery(api)).data ?? [];
  const locations = useQuery(locationsQuery(api)).data ?? [];
  const own = printer.power?.from === 'printer' ? printer.power.sourceId : FOLLOW;
  const [source, setSource] = useState(own);
  const [state, setState] = useState<SaveState>('idle');

  const placeSource = places.find((place) => place.id === printer.place?.id)?.powerSourceId ?? null;
  const locationSource =
    locations.find((location) => location.id === printer.location.id)?.powerSourceId ?? null;
  // The server says what an empty source follows; with a source of its own it is worked out here.
  const inherited =
    printer.power !== null && printer.power.from !== 'printer'
      ? { name: printer.power.sourceName, from: printer.power.from }
      : (() => {
          const found = sources.find((entry) => entry.id === (placeSource ?? locationSource));
          return found === undefined
            ? null
            : { name: found.name, from: placeSource !== null ? 'place' : 'location' };
        })();
  const sourceName = inherited?.name ?? '';
  const followLabel =
    inherited === null
      ? t`No source: no limit`
      : inherited.from === 'place'
        ? t`Follow the place: ${sourceName}`
        : t`Follow the location: ${sourceName}`;
  const placeName = printer.place?.name ?? '';

  async function save(): Promise<boolean> {
    setState('pending');
    const result = await runSave(async () => {
      const { data, error } = await api.PATCH('/api/printers/{id}', {
        params: { path: { id: printer.id } },
        body: { powerSourceId: source === FOLLOW ? null : source },
      });
      if (data === undefined) return { ok: false, error: errorMessage(error) };
      await queryClient.invalidateQueries({ queryKey: PRINTERS_KEY });
      await queryClient.invalidateQueries({ queryKey: POWER_SOURCES_KEY });
      return { ok: true };
    });
    setState(result);
    return result === 'saved';
  }

  return (
    <Section title={<Trans>Power</Trans>}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Printers on one source heat their beds one after another so the source is never
          overloaded.
        </Trans>
      </p>
      {!manage ? (
        <p className="m-0">{printer.power?.sourceName ?? followLabel}</p>
      ) : sources.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>
            The printer’s location has no power sources, so the printer has no limit. Add them in
            Farm settings, on the Power tab.
          </Trans>
        </p>
      ) : (
        <SettingsForm
          label={t`Power`}
          submitLabel={t`Save`}
          state={state}
          isDirty={source !== own}
          onSave={save}
        >
          <Select
            label={t`Power source`}
            layout="stacked"
            value={source}
            onChange={(value) => {
              setSource(value);
              setState('idle');
            }}
            options={[
              { id: FOLLOW, label: followLabel },
              ...sources.map((entry) => ({ id: entry.id, label: entry.name })),
            ]}
            description={
              printer.place === null
                ? t`Empty follows the location. A source set here wins.`
                : t`Empty follows the place ${placeName}, then the location. A source set here wins.`
            }
          />
        </SettingsForm>
      )}
    </Section>
  );
}
