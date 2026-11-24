import { Add, ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { locationsQuery } from '../../app/locations.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import type { Preset } from './bars/scale.ts';
import { TimeBars } from './bars/TimeBars.tsx';
import { type QueuesShow, storedShow, storeShow } from './bars/viewMemory.ts';
import { useQueueCatalog } from './catalog.ts';
import { QueueDialog } from './QueueDialog.tsx';
import { QueueSection } from './QueueSection.tsx';
import { locationQueuesQuery, QUEUES_KEY, type Queue, type QueueRow } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { RowDialog } from './RowDialog.tsx';

/** Moves a queue up or down among its owner's queues; Manual stays first. */
export async function moveQueue(
  api: ReturnType<typeof useApi>,
  queues: Queue[],
  queue: Queue,
  way: 'up' | 'down',
): Promise<void> {
  const movable = queues.filter((candidate) => candidate.preset !== 'manual').map((q) => q.id);
  const at = movable.indexOf(queue.id);
  const to = way === 'up' ? at - 1 : at + 1;
  if (at < 0 || to < 0 || to >= movable.length) return;
  const ids = [...movable];
  ids.splice(at, 1);
  ids.splice(to, 0, queue.id);
  await api.PUT('/api/queues/order', { body: { owner: queue.owner, ids } });
}

/** A row dialog's state: adding to a queue, or changing a row of it. */
export type Editing = { queue: Queue; row: QueueRow | null } | null;

/** What the Queues page shows: the list, or the bars at a preset or a zoom between them. */
interface Showing {
  view: 'list' | 'bars';
  preset: Preset | null;
}

/** The switch of the Queues page: List, Day, Week, Month (time bars, owner 24 November). */
function ShowSwitch({ showing, onShow }: { showing: Showing; onShow: (show: QueuesShow) => void }) {
  const { t } = useLingui();
  return (
    <SegmentedControl
      label={t`Show`}
      labelHidden
      options={[
        { id: 'list', label: t`List` },
        { id: 'day', label: t({ message: 'Day', context: 'time bars' }) },
        { id: 'week', label: t`Week` },
        { id: 'month', label: t`Month` },
      ]}
      value={(showing.view === 'list' ? 'list' : (showing.preset ?? '')) as QueuesShow}
      onChange={onShow}
    />
  );
}

/** The queues of one location, in order, with their dialogs (scheduler rethink spec 14.1). */
function LocationQueues({
  locationId,
  showing,
  onShow,
  onPreset,
}: {
  locationId: string;
  showing: Showing;
  onShow: (show: QueuesShow) => void;
  onPreset: (preset: Preset | null) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const now = useNow(60_000);
  const catalog = useQueueCatalog();
  const queues = useQuery(locationQueuesQuery(api, locationId));
  const printers = useQuery(printersQuery(api));
  const name = useQueueName();
  const [editing, setEditing] = useState<Editing>(null);
  const [changing, setChanging] = useState<Queue | null>(null);
  const canStructure = me != null && can(me, 'queues.manage');
  const canRows = me != null && can(me, 'queues.rows');

  if (queues.data === undefined) {
    return (
      <p role={queues.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {queues.isError ? (
          <Trans>Could not load the queues.</Trans>
        ) : (
          <Trans>Loading the queues…</Trans>
        )}
      </p>
    );
  }
  const list = queues.data;
  const own = (printers.data ?? []).filter((printer) => printer.location.id === locationId);
  const rowDialog = editing !== null && (
    <RowDialog
      isOpen
      onClose={() => setEditing(null)}
      queue={editing.queue}
      queues={list}
      row={editing.row}
      catalog={catalog}
    />
  );
  if (showing.view === 'bars') {
    return (
      <>
        <ShowSwitch showing={showing} onShow={onShow} />
        <TimeBars
          locationId={locationId}
          preset={showing.preset}
          onPreset={onPreset}
          onOpenRow={(queue, row) => setEditing({ queue, row })}
        />
        {rowDialog}
      </>
    );
  }
  return (
    <>
      <ShowSwitch showing={showing} onShow={onShow} />
      {list.map((queue, index) => (
        <QueueSection
          key={queue.id}
          queue={queue}
          catalog={catalog}
          now={now}
          canStructure={canStructure}
          canRows={canRows}
          first={index <= 1}
          last={index === list.length - 1}
          onAddPrint={() => setEditing({ queue, row: null })}
          onEditRow={(row) => setEditing({ queue, row })}
          onChangeQueue={() => setChanging(queue)}
          onMoveQueue={(way) =>
            void moveQueue(api, list, queue, way).then(() =>
              queryClient.invalidateQueries({ queryKey: QUEUES_KEY }),
            )
          }
        />
      ))}
      {own.length > 0 && (
        <section className="flex flex-col gap-4 border-rule border-t pt-6">
          <div className="flex flex-col gap-0.5">
            <h2 className="m-0 font-semibold text-heading">
              <Trans>Printers’ own queues</Trans>
            </h2>
            <span className="text-muted">
              <Trans>A printer looks at its own Manual queue first, then at this location’s.</Trans>
            </span>
          </div>
          <ul className="m-0 flex list-none flex-col p-0">
            {own.map((printer) => (
              <li key={printer.id} className="border-rule border-t first:border-t-0">
                <Link
                  to="/printers/$printerId"
                  params={{ printerId: printer.id }}
                  search={{ tab: 'queues' }}
                  className="flex min-h-11 items-center gap-3 py-2 text-text no-underline hover:bg-surface-hover"
                >
                  <span className="grow font-medium">{printer.name}</span>
                  <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {rowDialog}
      {changing !== null && (
        <QueueDialog
          isOpen
          onClose={() => setChanging(null)}
          queue={changing}
          owner={changing.owner}
        />
      )}
      <span className="sr-only">{t`${list.length} queues: ${list.map(name).join(', ')}`}</span>
    </>
  );
}

/**
 * Production > Queues: one tab per location with its queues (scheduler rethink spec 14.1). The
 * scheduler does not play them yet (stage 5); the start window offers their next row.
 */
export function QueuesView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const locations = useQuery(locationsQuery(api));
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [showing, setShowing] = useState<Showing>(() => {
    const stored = storedShow();
    return stored === 'list' ? { view: 'list', preset: null } : { view: 'bars', preset: stored };
  });
  const onShow = useCallback((show: QueuesShow) => {
    storeShow(show);
    setShowing(show === 'list' ? { view: 'list', preset: null } : { view: 'bars', preset: show });
  }, []);
  const onPreset = useCallback(
    (preset: Preset | null) => setShowing((current) => ({ ...current, preset })),
    [],
  );
  const panel = (locationId: string) => (
    <LocationQueues locationId={locationId} showing={showing} onShow={onShow} onPreset={onPreset} />
  );
  const list = locations.data ?? [];
  const current = selected ?? list[0]?.id ?? null;
  return (
    <>
      <PageHeader
        title={t`Queues`}
        summary={
          <span className="max-w-prose">
            <Trans>
              The scheduler is off: printers start by hand, and the start window offers the next
              row.
            </Trans>
          </span>
        }
        actions={
          me != null &&
          can(me, 'queues.manage') &&
          current !== null && (
            <Button onPress={() => setAdding(true)}>
              <Add size={16} aria-hidden="true" />
              <Trans>New queue</Trans>
            </Button>
          )
        }
      />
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
      {adding && current !== null && (
        <QueueDialog
          isOpen
          onClose={() => setAdding(false)}
          queue={null}
          owner={{ kind: 'location', id: current }}
        />
      )}
    </>
  );
}
