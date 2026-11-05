import {
  Add,
  Edit,
  Flash,
  Grid,
  Location as LocationIcon,
  Printer,
  TrashCan,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import {
  type LocationView,
  locationsQuery,
  POWER_SOURCES_KEY,
  type PowerSourceView,
  powerSourcesQuery,
} from '../../app/locations.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';

function Chip({ icon: Icon, children }: { icon: typeof Grid; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-rule px-2.5 py-1 text-meta">
      <Icon size={12} aria-hidden="true" className="text-muted" />
      {children}
    </span>
  );
}

function SourceCard({
  source,
  location,
  manage,
  onEdit,
}: {
  source: PowerSourceView;
  location: LocationView | undefined;
  manage: boolean;
  onEdit: () => void;
}) {
  const { i18n, t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [refused, setRefused] = useState<string | null>(null);
  const name = source.name;
  const capacity = source.capacity;
  const heating = source.heating;
  const count = source.drawing.length;
  const names = new Intl.ListFormat(i18n.locale, { type: 'unit', style: 'short' }).format(
    source.drawing.map((printer) => printer.name),
  );
  const titleId = `source-${source.id}`;
  const locationName = location?.name ?? '';

  async function remove() {
    setRefused(null);
    try {
      const { response, error } = await api.DELETE('/api/power-sources/{id}', {
        params: { path: { id: source.id } },
      });
      if (response.status === 409) {
        setRefused(
          t({
            message: plural(count, {
              one: 'Not deleted: # printer uses this source. Give it another source first, on its place or on the printer.',
              other:
                'Not deleted: # printers use this source. Give them another source first, on their place or on the printers.',
            }),
          }),
        );
        return;
      }
      if (!response.ok && response.status !== 404) {
        setRefused(errorMessage(error) ?? t`The source was not deleted.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: POWER_SOURCES_KEY });
    } catch {
      setRefused(t`Could not reach the server. Try again in a moment.`);
    }
  }

  const row =
    'grid grid-cols-1 gap-x-4 gap-y-1 border-rule border-t px-4 py-3 desk:grid-cols-[9.5rem_minmax(0,1fr)]';
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col rounded-surface border border-rule bg-surface"
    >
      <div className="flex items-start gap-3 px-4 py-3">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-control bg-ground text-brass"
        >
          <Flash size={16} />
        </span>
        <div className="flex min-w-0 grow flex-col">
          <h4 id={titleId} className="m-0 font-semibold text-label">
            {name}
          </h4>
          <span className="text-meta text-muted">
            <Trans>Capacity: {capacity} start-cost units</Trans>
          </span>
        </div>
        {manage && (
          <div className="flex shrink-0">
            <Button variant="quiet" aria-label={t`Edit ${name}`} onPress={onEdit}>
              <Edit size={16} aria-hidden="true" />
              <span aria-hidden="true">
                <Trans>Edit</Trans>
              </span>
            </Button>
            <Button
              variant="quietDanger"
              size="icon"
              aria-label={t`Delete ${name}`}
              onPress={() => void remove()}
            >
              <TrashCan size={16} aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      <div className={row}>
        <span className="text-muted">
          <Trans>Heating now</Trans>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          {Array.from({ length: Math.min(capacity, 24) }, (_, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: the squares are units, in order
              key={index}
              aria-hidden="true"
              className={`size-5 rounded-sm ${index < heating ? 'bg-busy' : 'border border-control-edge border-dashed'}`}
            />
          ))}
          <span className="ml-1">
            <Trans>
              {heating} of {capacity}
            </Trans>
          </span>
        </span>
      </div>
      <div className={row}>
        <span className="text-muted">
          <Trans>Serves</Trans>
        </span>
        <span className="flex flex-col gap-1.5">
          <span className="flex flex-wrap gap-1.5">
            {source.serves.location && (
              <Chip icon={LocationIcon}>
                <Trans>{locationName}: places without their own source</Trans>
              </Chip>
            )}
            {source.serves.places.map((place) => (
              <Chip key={place.id} icon={Grid}>
                {place.name}
              </Chip>
            ))}
            {source.serves.printers.map((printer) => (
              <Chip key={printer.id} icon={Printer}>
                {printer.name}
              </Chip>
            ))}
            {!source.serves.location &&
              source.serves.places.length === 0 &&
              source.serves.printers.length === 0 && (
                <span className="text-muted">
                  <Trans>Nothing yet. Set it on the location, a place or a printer.</Trans>
                </span>
              )}
          </span>
          {count > 0 && (
            <span className="text-meta text-muted">
              {t({
                message: plural(count, {
                  one: `# printer: ${names}`,
                  other: `# printers: ${names}`,
                }),
              })}
            </span>
          )}
        </span>
      </div>
      {refused !== null && (
        <div className="px-4 pb-3">
          <p
            role="alert"
            className="m-0 flex items-start gap-2 rounded-control border border-err/60 bg-[color-mix(in_srgb,var(--color-err)_10%,var(--color-ground))] px-3 py-2"
          >
            <WarningAlt size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-err" />
            {refused}
          </p>
        </div>
      )}
    </section>
  );
}

function SourceForm({
  editing,
  locations,
  onDone,
}: {
  editing: PowerSourceView | null;
  locations: LocationView[];
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(editing?.name ?? '');
  const [locationId, setLocationId] = useState(
    editing?.locationId ?? locations.find((location) => location.isDefault)?.id ?? '',
  );
  const [capacity, setCapacity] = useState(editing?.capacity ?? 1);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } =
        editing === null
          ? await api.POST('/api/power-sources', {
              body: { name: name.trim(), locationId, capacity },
            })
          : await api.PUT('/api/power-sources/{id}', {
              params: { path: { id: editing.id } },
              body: { name: name.trim(), capacity },
            });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the source.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: POWER_SOURCES_KEY });
      await queryClient.invalidateQueries({ queryKey: PRINTERS_KEY, exact: true });
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <TextField
        label={t`Name`}
        isRequired
        autoFocus
        maxLength={100}
        value={name}
        onChange={setName}
        description={t`As you call it, such as “Shelf inverter”.`}
        validate={(value) => (value.trim() === '' ? t`Give the source a name.` : null)}
      />
      {editing === null ? (
        <Select
          label={t`Location`}
          layout="stacked"
          value={locationId}
          onChange={setLocationId}
          options={locations.map((location) => ({ id: location.id, label: location.name }))}
          description={t`A source stays in its location; only printers there can use it.`}
        />
      ) : null}
      <NumberField
        label={t`Capacity, start-cost units`}
        value={capacity}
        onChange={setCapacity}
        minValue={1}
        maxValue={1000}
        incrementLabel={t`A unit more`}
        decrementLabel={t`A unit less`}
        description={t`How many units of start cost may heat at once. Most printers take 1.`}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="quiet" onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          {editing === null ? <Trans>Add power source</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Form>
  );
}

/**
 * Farm settings > Power (plan Task 6.1): every location's power sources, how much of each heats now
 * and what it serves, set on the location, a place or single printers. A printer takes power from
 * its own source, else its place's, else its location's.
 */
export function PowerSourcesPanel() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const manage = me != null && can(me, 'power.manage');
  const sources = useQuery(powerSourcesQuery(api));
  const locations = useQuery(locationsQuery(api)).data ?? [];
  const [dialog, setDialog] = useState<PowerSourceView | 'new' | null>(null);

  return (
    <div className="flex max-w-[52rem] flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            A source limits how many printers heat their beds at once. Each printer takes its start
            cost while it heats; the scheduler staggers starts so a source is never overloaded.
          </Trans>
        </p>
        {manage && (
          <Button onPress={() => setDialog('new')}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add power source</Trans>
          </Button>
        )}
      </div>
      <Alert tone="info">
        <Trans>
          A printer takes power from its own source, else from its place’s, else from its
          location’s. Set the source on the location, the place or the printer.
        </Trans>
      </Alert>
      {sources.data === undefined ? (
        <p role={sources.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {sources.isError ? (
            <Trans>Could not load the power sources.</Trans>
          ) : (
            <Trans>Loading the power sources…</Trans>
          )}
        </p>
      ) : (
        locations.map((location) => {
          const own = (sources.data ?? []).filter((source) => source.locationId === location.id);
          return (
            <section key={location.id} aria-label={location.name} className="flex flex-col gap-3">
              <h3 className="m-0 flex items-center gap-2 font-semibold text-label">
                <LocationIcon size={16} aria-hidden="true" className="text-brass" />
                {location.name}
              </h3>
              {own.length === 0 ? (
                <p className="m-0 text-muted">
                  <Trans>No power sources here: the printers have no limit.</Trans>
                </p>
              ) : (
                own.map((source) => (
                  <SourceCard
                    key={source.id}
                    source={source}
                    location={location}
                    manage={manage}
                    onEdit={() => setDialog(source)}
                  />
                ))
              )}
            </section>
          );
        })
      )}
      <Modal
        title={dialog === 'new' ? t`Add power source` : t`Edit power source`}
        isOpen={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {dialog !== null && (
          <SourceForm
            editing={dialog === 'new' ? null : dialog}
            locations={locations}
            onDone={() => setDialog(null)}
          />
        )}
      </Modal>
    </div>
  );
}
