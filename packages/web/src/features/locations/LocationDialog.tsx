import { TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { CameraAccess, GroupPick } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import {
  LOCATIONS_KEY,
  type LocationView,
  locationSettingsQuery,
  POWER_SOURCES_KEY,
  powerSourcesQuery,
} from '../../app/locations.ts';
import { refreshPrinterSettings } from '../../app/ownSettings.ts';
import { PLACES_KEY, PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { CameraAccessField } from '../settings/CameraAccessField.tsx';
import { GroupPickField } from '../settings/GroupPickField.tsx';
import { SettingLevels } from '../settings/SettingLevels.tsx';
import { SpoolRunoutFields, type SpoolRunoutValues } from '../settings/SpoolRunoutFields.tsx';
import { bounds, useSettingTexts } from '../settings/texts.ts';

/** The id the power source select uses for "no source". */
export const NO_SOURCE = 'none';

function LocationForm({
  editing,
  farmZone,
  onDone,
}: {
  editing: LocationView | null;
  farmZone: string;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow(60 * 60 * 1000);
  const sources = (useQuery(powerSourcesQuery(api)).data ?? []).filter(
    (source) => editing !== null && source.locationId === editing.id,
  );
  const [name, setName] = useState(editing?.name ?? '');
  const [follow, setFollow] = useState((editing?.timeZone ?? null) === null);
  const [zone, setZone] = useState(editing?.timeZone ?? farmZone);
  const [source, setSource] = useState(editing?.powerSourceId ?? NO_SOURCE);
  // The location's own settings, such as the camera access (spec 4.9.6).
  const settings = locationSettingsQuery(api, editing?.id ?? 'new');
  const levels = useQuery({ ...settings, enabled: editing !== null }).data;
  const own = levels?.cameraAccess;
  const [access, setAccess] = useState<CameraAccess | null | undefined>(undefined);
  // How long a cleared printer here waits for its visit (spec 7.3a); empty follows the farm.
  const together = levels?.chooseTogetherMin;
  const [togetherMin, setTogetherMin] = useState<number | null | undefined>(undefined);
  const picks = levels?.groupPick;
  const [pick, setPick] = useState<GroupPick | null | undefined>(undefined);
  // How people hear of a spool that will run out (spool runout warning design).
  const notice = levels?.spoolRunoutNotice;
  const away = levels?.spoolRunoutAway;
  const [runout, setRunout] = useState<Partial<SpoolRunoutValues>>({});
  const texts = useSettingTexts();
  const value = together === undefined ? '' : texts.minutes(together.farm);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    await Promise.all(
      [LOCATIONS_KEY, POWER_SOURCES_KEY, PLACES_KEY, VISIT_KEY].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
    await queryClient.invalidateQueries({ queryKey: PRINTERS_KEY, exact: true });
  }

  async function save() {
    setPending(true);
    setError(null);
    const timeZone = follow ? null : zone;
    try {
      const { data, error: refused } =
        editing === null
          ? await api.POST('/api/locations', { body: { name: name.trim(), timeZone } })
          : await api.PUT('/api/locations/{id}', {
              params: { path: { id: editing.id } },
              body: {
                name: name.trim(),
                timeZone,
                powerSourceId: source === NO_SOURCE ? null : source,
              },
            });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not take the location.`);
        return;
      }
      const changes = {
        ...(own !== undefined && access !== undefined && access !== own.location
          ? { cameraAccess: access }
          : {}),
        ...(together !== undefined && togetherMin !== undefined && togetherMin !== together.location
          ? { chooseTogetherMin: togetherMin }
          : {}),
        ...(picks !== undefined && pick !== undefined && pick !== picks.location
          ? { groupPick: pick }
          : {}),
        ...(runout.spoolRunoutNotice !== undefined && runout.spoolRunoutNotice !== notice?.location
          ? { spoolRunoutNotice: runout.spoolRunoutNotice }
          : {}),
        ...(runout.spoolRunoutAway !== undefined && runout.spoolRunoutAway !== away?.location
          ? { spoolRunoutAway: runout.spoolRunoutAway }
          : {}),
      };
      if (editing !== null && Object.keys(changes).length > 0) {
        const { data: taken, error: settingRefused } = await api.PUT(
          '/api/settings/location/{id}',
          { params: { path: { id: editing.id } }, body: changes },
        );
        if (taken === undefined) {
          setError(errorMessage(settingRefused) ?? t`The server did not take the location.`);
          return;
        }
        await queryClient.invalidateQueries({ queryKey: settings.queryKey });
        // A printer there may follow the location's values.
        await refreshPrinterSettings(queryClient);
      }
      await refresh();
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  async function remove(location: LocationView) {
    setPending(true);
    setError(null);
    try {
      const { response, error: refused } = await api.DELETE('/api/locations/{id}', {
        params: { path: { id: location.id } },
      });
      if (!response.ok) {
        setError(errorMessage(refused) ?? t`The location was not deleted.`);
        return;
      }
      await refresh();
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
        validate={(value) => (value.trim() === '' ? t`Give the location a name.` : null)}
      />
      <div className="flex flex-col gap-1">
        <Checkbox isSelected={follow} onChange={setFollow}>
          <Trans>Follow the farm’s time zone ({farmZone})</Trans>
        </Checkbox>
        {!follow && (
          <TimeZoneField
            label={t`Time zone`}
            value={zone}
            onChange={setZone}
            now={now}
            description={t`Working hours, schedules and visits of this location run on this clock.`}
          />
        )}
      </div>
      {editing !== null && (
        <Select
          label={t`Power source`}
          layout="stacked"
          value={source}
          onChange={setSource}
          options={[
            { id: NO_SOURCE, label: t`No source` },
            ...sources.map((entry) => ({ id: entry.id, label: entry.name })),
          ]}
          description={
            sources.length === 0
              ? t`This location has no power sources yet; add them on the Power tab.`
              : t`Used by every place and printer here that has no source of its own.`
          }
        />
      )}
      {editing !== null && together !== undefined && (
        <NumberField
          label={texts.chooseTogetherLabel}
          labelAside={<SettingLevels setting="chooseTogetherMin" editing="location" />}
          value={togetherMin === undefined ? together.location : togetherMin}
          onChange={(value: number | null) => setTogetherMin(value)}
          placeholder={String(together.farm)}
          {...bounds('chooseTogetherMin')}
          incrementLabel={t`A minute more`}
          decrementLabel={t`A minute less`}
          description={`${t`Empty uses the farm value: ${value}.`} ${texts.chooseTogetherHelp}`}
        />
      )}
      {editing !== null && picks !== undefined && (
        <GroupPickField
          editing="location"
          value={pick === undefined ? picks.location : pick}
          inherited={{ value: picks.farm, from: 'farm' }}
          onChange={setPick}
        />
      )}
      {editing !== null && notice !== undefined && away !== undefined && (
        <SpoolRunoutFields
          editing="location"
          values={{
            spoolRunoutNotice: notice.location,
            spoolRunoutAway: away.location,
            ...runout,
          }}
          farm={{ spoolRunoutNotice: notice.farm, spoolRunoutAway: away.farm }}
          onNotice={(value) => setRunout({ ...runout, spoolRunoutNotice: value })}
          onAway={(value) => setRunout({ ...runout, spoolRunoutAway: value })}
        />
      )}
      {editing !== null && own !== undefined && (
        <CameraAccessField
          editing="location"
          value={access === undefined ? own.location : access}
          inherited={{ value: own.farm, from: 'farm' }}
          onChange={setAccess}
        />
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        {editing !== null && !editing.isDefault && (
          <Button variant="danger" isDisabled={pending} onPress={() => void remove(editing)}>
            <TrashCan size={16} aria-hidden="true" />
            <Trans>Delete</Trans>
          </Button>
        )}
        <span className="grow" />
        <Button variant="quiet" onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          {editing === null ? <Trans>Add location</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Form>
  );
}

export interface LocationDialogProps {
  /** The location to change, `new` to add one, or null while closed. */
  target: LocationView | 'new' | null;
  farmZone: string;
  onClose: () => void;
}

/** Adds a location, or renames it, gives it its own time zone and power source, or deletes it. */
export function LocationDialog({ target, farmZone, onClose }: LocationDialogProps) {
  const { t } = useLingui();
  return (
    <Modal
      title={target === 'new' ? t`Add location` : t`Edit location`}
      isOpen={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {target !== null && (
        <LocationForm
          editing={target === 'new' ? null : target}
          farmZone={farmZone}
          onDone={onClose}
        />
      )}
    </Modal>
  );
}
