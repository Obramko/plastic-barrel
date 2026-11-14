import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, type Place, type PrinterView, useApi } from '../../app/api.ts';
import { locationsQuery, powerSourcesQuery } from '../../app/locations.ts';
import {
  placeSettingsKey,
  refreshPrinterSettings,
  type SwapValues,
  swapChanges,
  swapInherited,
  swapValues,
} from '../../app/swapSettings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { SwapSettingsGroup } from '../settings/SwapSettingsFields.tsx';
import { type PlaceFields, useFarmChanges } from './farmChanges.ts';

/** The largest grid a place may have, as the API allows. */
export const MAX_PLACE_SIZE = 20;

/** The id the power source select uses for "follow the location". */
const FOLLOW = 'follow';

export type PlaceDialogTarget = { kind: 'add' } | { kind: 'edit'; place: Place };

/** "Rack", "Table", "Floor": how a place is drawn. */
export function usePlaceKindNames(): Record<Place['kind'], string> {
  const { t } = useLingui();
  return { rack: t`Rack`, table: t`Table`, floor: t`Floor` };
}

function PlaceForm({
  target,
  printers,
  onDone,
}: {
  target: PlaceDialogTarget;
  printers: PrinterView[];
  onDone: () => void;
}) {
  const { t } = useLingui();
  const changes = useFarmChanges();
  const kinds = usePlaceKindNames();
  const editing = target.kind === 'edit' ? target.place : null;
  const [name, setName] = useState(editing?.name ?? '');
  const [kind, setKind] = useState<Place['kind']>(editing?.kind ?? 'rack');
  const [rows, setRows] = useState(editing?.rows ?? 1);
  const [columns, setColumns] = useState(editing?.columns ?? 1);
  const api = useApi();
  const queryClient = useQueryClient();
  const locations = useQuery(locationsQuery(api)).data ?? [];
  const sources = useQuery(powerSourcesQuery(api)).data ?? [];
  const [chosenLocation, setLocation] = useState<string | null>(editing?.locationId ?? null);
  const locationId = chosenLocation ?? locations.find((location) => location.isDefault)?.id ?? null;
  const [source, setSource] = useState(editing?.powerSourceId ?? FOLLOW);
  const here = sources.filter((entry) => entry.locationId === locationId);
  const followed = here.find(
    (entry) => entry.id === locations.find((location) => location.id === locationId)?.powerSourceId,
  );
  // How the scheduler chooses the plate for the place's printers (ADR 0013); a new place has none.
  const levels = useQuery({
    queryKey: placeSettingsKey(editing?.id ?? 'new'),
    enabled: editing !== null,
    queryFn: async () => {
      const { data } = await api.GET('/api/settings/place/{id}', {
        params: { path: { id: editing?.id ?? '' } },
      });
      if (data === undefined) throw new Error('GET place settings');
      return data;
    },
  }).data;
  const storedSwap = levels === undefined ? undefined : swapValues(levels, 'place');
  // Only what the person changed; the rest keeps following what the server holds.
  const [swapDraft, setSwapDraft] = useState<Partial<SwapValues>>({});
  const settings =
    storedSwap === undefined ? {} : swapChanges({ ...storedSwap, ...swapDraft }, storedSwap);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded] = useState(() => ({ name, kind, rows, columns, chosenLocation, source }));
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty:
      differs({ name, kind, rows, columns, chosenLocation, source }, loaded) ||
      Object.keys(settings).length > 0,
    onSave: save,
    formRef,
  });

  /** Stores the place's own plate choice; resolves to a message when the server refused it. */
  async function saveSettings(place: Place): Promise<string | null> {
    try {
      const { data, error: refused } = await api.PUT('/api/settings/place/{id}', {
        params: { path: { id: place.id } },
        body: settings,
      });
      if (data === undefined) {
        return errorMessage(refused) ?? t`The server did not accept the place. Check the fields.`;
      }
      queryClient.setQueryData(placeSettingsKey(place.id), data);
      setSwapDraft({});
      // The printers in the place may follow its values.
      await refreshPrinterSettings(queryClient);
      return null;
    } catch {
      return t`Could not reach the server. Try again in a moment.`;
    }
  }

  /** Adds or changes the place; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
    setPending(true);
    setError(null);
    const fields: PlaceFields = {
      name: name.trim(),
      kind,
      rows,
      columns,
      ...(locationId === null || locationId === editing?.locationId ? {} : { locationId }),
      // Without a source to pick the field is not shown, and a place keeps none.
      ...(here.length === 0 && editing?.powerSourceId == null
        ? {}
        : {
            powerSourceId:
              source === FOLLOW || !here.some((entry) => entry.id === source) ? null : source,
          }),
    };
    let problem =
      editing === null
        ? await changes.createPlace(fields)
        : await changes.updatePlace(editing, fields, printers);
    if (problem === null && editing !== null && Object.keys(settings).length > 0) {
      problem = await saveSettings(editing);
    }
    setPending(false);
    if (problem !== null) setError(problem);
    return problem === null;
  }

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save().then((saved) => saved && onDone());
        }}
      >
        <TextField
          label={t`Name`}
          name="name"
          isRequired
          autoFocus
          maxLength={100}
          value={name}
          onChange={setName}
          description={t`As you call it on the farm, such as "Window sill".`}
          validate={(value) => (value.trim() === '' ? t`Give the place a name.` : null)}
        />
        {locations.length > 0 && locationId !== null && (
          <Select
            label={t`Location`}
            layout="stacked"
            value={locationId}
            onChange={setLocation}
            options={locations.map((location) => ({ id: location.id, label: location.name }))}
            description={t`The place’s printers follow this location’s clock and people.`}
          />
        )}
        {here.length > 0 && (
          <Select
            label={t`Power source`}
            layout="stacked"
            value={here.some((entry) => entry.id === source) ? source : FOLLOW}
            onChange={setSource}
            options={[
              {
                id: FOLLOW,
                label:
                  followed === undefined
                    ? t`Follow the location: no source`
                    : t`Follow the location: ${followed.name}`,
              },
              ...here.map((entry) => ({ id: entry.id, label: entry.name })),
            ]}
            description={t`Set one here for a source that feeds only this place.`}
          />
        )}
        <SegmentedControl
          label={t`Kind`}
          layout="stacked"
          value={kind}
          onChange={setKind}
          options={(['rack', 'table', 'floor'] as const).map((id) => ({ id, label: kinds[id] }))}
        />
        <div className="flex flex-wrap gap-x-6 gap-y-4">
          <NumberField
            label={t`Rows`}
            value={rows}
            onChange={setRows}
            minValue={1}
            maxValue={MAX_PLACE_SIZE}
            incrementLabel={t`More rows`}
            decrementLabel={t`Fewer rows`}
          />
          <NumberField
            label={t`Columns`}
            value={columns}
            onChange={setColumns}
            minValue={1}
            maxValue={MAX_PLACE_SIZE}
            incrementLabel={t`More columns`}
            decrementLabel={t`Fewer columns`}
          />
        </div>
        {levels !== undefined && storedSwap !== undefined && (
          <SwapSettingsGroup
            level="place"
            values={{ ...storedSwap, ...swapDraft }}
            inherited={swapInherited(levels, 'place')}
            onChange={(key, value) => setSwapDraft((previous) => ({ ...previous, [key]: value }))}
          />
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onDone)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            {editing === null ? <Trans>Add place</Trans> : <Trans>Save</Trans>}
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

export interface PlaceDialogProps {
  target: PlaceDialogTarget | null;
  /** The farm’s printers, to name the ones a smaller place would leave out. */
  printers: PrinterView[];
  onClose: () => void;
}

/**
 * Adds a place, or renames, redraws and resizes one, and sets how the scheduler chooses the plate
 * for its printers.
 */
export function PlaceDialog({ target, printers, onClose }: PlaceDialogProps) {
  const { t } = useLingui();
  const name = target?.kind === 'edit' ? target.place.name : '';
  return (
    <Modal
      title={target?.kind === 'edit' ? t`Edit ${name}` : t`Add place`}
      isOpen={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {target !== null && <PlaceForm target={target} printers={printers} onDone={onClose} />}
    </Modal>
  );
}
