import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { useApi } from '../../../app/api.ts';
import { locationsQuery } from '../../../app/locations.ts';
import { PageHeader } from '../../../app/PageHeader.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../../ui/pageTabs.ts';
import { SegmentedControl } from '../../../ui/SegmentedControl.tsx';
import { useQueueCatalog } from '../catalog.ts';
import type { Editing } from '../QueuesView.tsx';
import { locationQueuesQuery } from '../queries.ts';
import { RowDialog } from '../RowDialog.tsx';
import type { Preset } from './scale.ts';
import { TimeBars } from './TimeBars.tsx';
import { storedPreset, storePreset } from './viewMemory.ts';

/** The scale the bars show: one of the presets, or a zoom between them (null). */
function PresetSwitch({
  preset,
  onPreset,
}: {
  preset: Preset | null;
  onPreset: (preset: Preset) => void;
}) {
  const { t } = useLingui();
  return (
    <SegmentedControl
      label={t`Show`}
      labelHidden
      options={[
        { id: 'day', label: t({ message: 'Day', context: 'time bars' }) },
        { id: 'week', label: t`Week` },
        { id: 'month', label: t`Month` },
      ]}
      value={(preset ?? '') as Preset}
      onChange={onPreset}
    />
  );
}

/** The time bars of one location, with the dialog of a row opened from a plate. */
function LocationSchedule({
  locationId,
  preset,
  onPreset,
  onZoom,
}: {
  locationId: string;
  preset: Preset | null;
  onPreset: (preset: Preset) => void;
  onZoom: (preset: Preset | null) => void;
}) {
  const api = useApi();
  const catalog = useQueueCatalog();
  const queues = useQuery(locationQueuesQuery(api, locationId));
  const [editing, setEditing] = useState<Editing>(null);
  return (
    <>
      <PresetSwitch preset={preset} onPreset={onPreset} />
      <TimeBars
        locationId={locationId}
        preset={preset}
        onPreset={onZoom}
        onOpenRow={(queue, row) => setEditing({ queue, row })}
      />
      {editing !== null && (
        <RowDialog
          isOpen
          onClose={() => setEditing(null)}
          queue={editing.queue}
          queues={queues.data ?? [editing.queue]}
          row={editing.row}
          catalog={catalog}
        />
      )}
    </>
  );
}

/**
 * Calendar > Print schedule: what each printer of a location printed, prints and will print, as time
 * bars at Day, Week or Month (scheduler rethink spec 14.2). It left the Queues page for a page of
 * its own under the calendar (owner, 26 November).
 */
export function PrintSchedule() {
  const { t } = useLingui();
  const api = useApi();
  const locations = useQuery(locationsQuery(api));
  const [selected, setSelected] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset | null>(storedPreset);
  const onPreset = useCallback((next: Preset) => {
    storePreset(next);
    setPreset(next);
  }, []);
  const panel = (locationId: string) => (
    <LocationSchedule
      locationId={locationId}
      preset={preset}
      onPreset={onPreset}
      onZoom={setPreset}
    />
  );
  const list = locations.data ?? [];
  const current = selected ?? list[0]?.id ?? null;
  return (
    <>
      <PageHeader title={t`Print schedule`} />
      {locations.data === undefined ? (
        <p role={locations.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {locations.isError ? (
            <Trans>Could not load the locations.</Trans>
          ) : (
            <Trans>Loading the locations…</Trans>
          )}
        </p>
      ) : list.length === 1 && current !== null ? (
        <div className={PAGE_TAB_PANEL_CLASS}>{panel(current)}</div>
      ) : (
        <Tabs
          selectedKey={current ?? ''}
          onSelectionChange={(key) => setSelected(String(key))}
          className="flex min-w-0 flex-col gap-6"
        >
          <TabList aria-label={t`Locations`} className={PAGE_TAB_LIST_CLASS}>
            {list.map((location) => (
              <Tab key={location.id} id={location.id} className={PAGE_TAB_CLASS}>
                {location.name}
              </Tab>
            ))}
          </TabList>
          {list.map((location) => (
            <TabPanel key={location.id} id={location.id} className={PAGE_TAB_PANEL_CLASS}>
              {panel(location.id)}
            </TabPanel>
          ))}
        </Tabs>
      )}
    </>
  );
}
