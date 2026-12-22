import { Add, ChevronRight } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { useQueueCatalog } from './catalog.ts';
import { QueueDialog } from './QueueDialog.tsx';
import { QueueSection } from './QueueSection.tsx';
import { type Editing, moveQueue } from './QueuesView.tsx';
import { printerQueuesQuery, QUEUES_KEY, type Queue } from './queries.ts';
import { useConditionsLine, useQueueName } from './queueText.ts';
import { RowDialog } from './RowDialog.tsx';

/** "Looks here first", "second" and so on: the place of a queue in the printer's walk. */
function useWalkLabel(): (place: number) => string {
  const { t } = useLingui();
  return (place) => {
    switch (place) {
      case 1:
        return t`Looks here first`;
      case 2:
        return t`Looks here second`;
      case 3:
        return t`Looks here third`;
      case 4:
        return t`Looks here fourth`;
      case 5:
        return t`Looks here fifth`;
      case 6:
        return t`Looks here sixth`;
      default:
        return t`Looks here at place ${place}`;
    }
  };
}

/**
 * A printer's Queues tab (scheduler rethink spec 4.5, 14.1; owner 24 November): its own queues in
 * full and its location's as one line each, in the order the printer walks them, with the switch
 * "Only its own queues". Whoever starts prints on the printer lays out its own queues.
 */
export function PrinterQueuesTab({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const now = useNow(60_000);
  const catalog = useQueueCatalog();
  const walk = useQuery(printerQueuesQuery(api, printer.id));
  const name = useQueueName();
  const conditions = useConditionsLine();
  const walkLabel = useWalkLabel();
  const [editing, setEditing] = useState<Editing>(null);
  const [changing, setChanging] = useState<Queue | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canStructure = me != null && (can(me, 'queues.manage') || can(me, 'prints.start'));
  const canRows = me != null && (can(me, 'queues.rows') || can(me, 'prints.start'));

  if (walk.data === undefined) {
    return (
      <p role={walk.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {walk.isError ? (
          <Trans>Could not load the queues.</Trans>
        ) : (
          <Trans>Loading the queues…</Trans>
        )}
      </p>
    );
  }
  const { own, location, ownOnly } = walk.data;
  const [ownManual, ...ownOthers] = own;
  const [locationManual, ...locationOthers] = location;
  const owner = { kind: 'printer' as const, id: printer.id };

  async function setOwnOnly(on: boolean) {
    setError(null);
    const { error: failure } = await api.PUT('/api/printers/{id}/own-queues-only', {
      params: { path: { id: printer.id } },
      body: { on },
    });
    if (failure !== undefined) setError(errorMessage(failure) ?? t`The switch did not change.`);
    await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
  }

  let place = 0;
  const ownSection = (queue: Queue, index: number, list: Queue[]) => {
    place += 1;
    return (
      <QueueSection
        key={queue.id}
        queue={queue}
        catalog={catalog}
        now={now}
        canStructure={canStructure}
        canRows={canRows}
        label={<span className="text-meta text-muted">{walkLabel(place)}</span>}
        first={index === 0}
        last={index === list.length - 1}
        onAddPrint={() => setEditing({ queue, row: null })}
        onEditRow={(row) => setEditing({ queue, row })}
        onCopyRow={(copyOf) => setEditing({ queue, row: null, copyOf })}
        onChangeQueue={() => setChanging(queue)}
        onMoveQueue={(way) =>
          void moveQueue(api, own, queue, way).then(() =>
            queryClient.invalidateQueries({ queryKey: QUEUES_KEY }),
          )
        }
      />
    );
  };
  const locationLine = (queue: Queue) => {
    if (!ownOnly) place += 1;
    const rows = queue.rows.filter((row) => !row.done).length;
    return (
      <Link
        key={queue.id}
        to="/queues"
        className={`flex min-h-11 items-center gap-3 border-rule border-t py-3 text-text no-underline hover:bg-surface-hover ${ownOnly ? 'opacity-60' : ''}`}
      >
        <span className="flex min-w-0 grow flex-col gap-0.5">
          <span className="text-meta text-muted">
            {ownOnly ? t`Skipped: only its own queues` : walkLabel(place)}
          </span>
          <span className="font-medium text-label">
            {name(queue)} <span className="font-normal text-muted">· {printer.location.name}</span>
          </span>
          <span className="text-muted">
            {[
              conditions(queue) ?? t`No conditions`,
              plural(rows, { one: '# row', other: '# rows' }),
            ].join(' · ')}
          </span>
        </span>
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
      </Link>
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex max-w-prose flex-col gap-1">
          <Switch
            isSelected={ownOnly}
            isDisabled={!canStructure}
            onChange={(on) => void setOwnOnly(on)}
          >
            <Trans>Only its own queues</Trans>
          </Switch>
          <span className="text-meta text-muted">
            {ownOnly
              ? t`${printer.name} takes nothing from the queues of ${printer.location.name}.`
              : t`${printer.name} looks at its own queues and at those of ${printer.location.name}, in the order below.`}
          </span>
        </div>
        {canStructure && (
          <Button onPress={() => setChanging('new')}>
            <Add size={16} aria-hidden="true" />
            <Trans>New queue</Trans>
          </Button>
        )}
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
      {ownManual !== undefined && ownSection(ownManual, 0, [ownManual])}
      {locationManual !== undefined && (
        <section className="flex flex-col">{locationLine(locationManual)}</section>
      )}
      {ownOthers.map((queue, index) => ownSection(queue, index, ownOthers))}
      {locationOthers.length > 0 && (
        <section className="flex flex-col">{locationOthers.map(locationLine)}</section>
      )}
      {editing !== null && (
        <RowDialog
          isOpen
          onClose={() => setEditing(null)}
          queue={editing.queue}
          queues={own}
          row={editing.row}
          {...(editing.copyOf === undefined ? {} : { copyOf: editing.copyOf })}
          catalog={catalog}
        />
      )}
      {changing !== null && (
        <QueueDialog
          isOpen
          onClose={() => setChanging(null)}
          queue={changing === 'new' ? null : changing}
          owner={owner}
        />
      )}
    </>
  );
}
