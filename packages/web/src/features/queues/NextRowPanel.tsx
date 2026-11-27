import { ChevronDown } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { PlatePicture } from '../printing/PlatePicture.tsx';
import { useNothingWhy, useStartWhy } from '../scheduler/decisionText.tsx';
import { useQueueCatalog } from './catalog.ts';
import { nextRowQuery, printerQueuesQuery, type Queue } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { rowTitle } from './RowLine.tsx';

const MENU_ITEM =
  'flex min-h-11 cursor-pointer flex-col justify-center rounded-control px-3 py-1.5 text-text outline-none data-[focused]:bg-surface-hover';

/**
 * "Next from the queues" on the Print tab (scheduler rethink spec 10.2, owner 24 November): the
 * plate the player would take, its row and what is left, its queue, when it ends and why, with
 * "Print" and "Another row". The player decides it as it would for the printer ready now, whether
 * or not the switch lets it start anything.
 */
export function NextRowPanel({
  printer,
  onStart,
}: {
  printer: PrinterView;
  /** Opens the start window for a row's plate. */
  onStart: (start: { rowId: string; plateId: string; versionId: string }) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const duration = useDuration();
  const queueName = useQueueName();
  const catalog = useQueueCatalog();
  const now = useNow();
  const startWhy = useStartWhy();
  const nothingWhy = useNothingWhy();
  const next = useQuery(nextRowQuery(api, printer.id));
  const walk = useQuery(printerQueuesQuery(api, printer.id));
  if (next.data === undefined || walk.data === undefined) return null;
  const queues = [...walk.data.own, ...walk.data.location];
  const queueOf = (id: string) => queues.find((queue) => queue.id === id);
  const where = (queue: Queue) =>
    `${queueName(queue)}, ${queue.owner.kind === 'location' ? printer.location.name : printer.name}`;
  const decision = next.data.decision;
  const start = decision?.start ?? null;
  const found =
    start === null
      ? null
      : {
          queueId: start.queue.id,
          rowId: start.rowId,
          plateId: start.plateId,
          versionId: start.versionId,
          endsAt: start.endsAt,
        };
  const others = queues.flatMap((queue) =>
    queue.rows
      .filter((row) => !row.done && row.id !== found?.rowId)
      .flatMap((row) => {
        const plate = row.plateIds
          .map((id) => catalog.plate(id))
          .find((candidate) => candidate?.profileId === printer.profileId);
        const versionId = catalog.plates
          .find((candidate) => candidate.id === plate?.id)
          ?.versions.filter((v) => v.hasFile && v.durationS !== null && v.bedTempC !== null)
          .sort((a, b) => b.number - a.number)[0]?.id;
        return plate === undefined || versionId === undefined
          ? []
          : [{ row, queue, plate, versionId }];
      }),
  );
  const reasons: Record<
    'empty' | 'no_fit' | 'conditions' | 'colour' | 'taken' | 'declined' | 'paused',
    string
  > = {
    empty: t`nothing to print`,
    no_fit: t`nothing fits ${printer.name}`,
    conditions: t`nothing passes its conditions now`,
    colour: t`no row takes the loaded spool`,
    taken: t`other printers took what it needed`,
    declined: t`its scheduler gave ${printer.name} nothing`,
    paused: t`paused`,
  };
  const passed = (decision?.passedOver ?? [])
    .map((entry) => {
      const queue = queueOf(entry.queue.id);
      return queue === undefined ? null : `${where(queue)}: ${reasons[entry.why]}`;
    })
    .filter((line) => line !== null);

  if (next.data.off) {
    return (
      <Section title={t`Next from the queues`} divider={false}>
        <p className="m-0 max-w-prose text-muted">
          <Trans>Auto starts are off, so no scheduler suggests a row.</Trans>
        </p>
      </Section>
    );
  }
  if (found === null) {
    return (
      <Section title={t`Next from the queues`} divider={false}>
        <p className="m-0 max-w-prose text-muted">
          {decision === null || passed.length === 0
            ? t`The queues of ${printer.name} are empty.`
            : nothingWhy(decision)}
        </p>
        <PassedList lines={passed} />
      </Section>
    );
  }
  const row = queueOf(found.queueId)?.rows.find((candidate) => candidate.id === found.rowId);
  const queue = queueOf(found.queueId);
  const plate = catalog.plate(found.plateId);
  const part = row === undefined ? undefined : Object.values(row.progress)[0];
  const ends = new Date(found.endsAt);
  const because = start === null ? '' : startWhy(start, now);
  const why =
    queue === undefined ? '' : t`${printer.name} takes it from ${where(queue)}: it ${because}.`;
  return (
    <Section title={t`Next from the queues`} divider={false}>
      <div className="flex flex-wrap items-center gap-4">
        <PlatePicture url={plate?.thumbnailUrl ?? null} className="size-20" />
        <span className="flex min-w-0 grow basis-72 flex-col gap-0.5">
          <span className="font-medium text-label">{plate?.name}</span>
          <span className="text-muted">
            {plate?.profileName}
            {plate?.printS != null && ` · ${duration(plate.printS)}`}
            {` · ${t`ends ≈ ${dates.time(ends)}`}`}
          </span>
          {row !== undefined && queue !== undefined && (
            <span className="text-muted">
              {t`Row «${rowTitle(row, catalog)}»`}
              {part !== undefined && ` · ${t`${part.left} left of ${part.target}`}`}
              {' · '}
              <Link
                to="/printers/$printerId"
                params={{ printerId: printer.id }}
                search={{ tab: 'queues' }}
                className="text-brass-hi"
              >
                {where(queue)}
              </Link>
            </span>
          )}
        </span>
        <span className="flex w-full gap-2 desk:w-auto">
          {printer.state === 'idle' && (
            <Button
              variant="brass"
              className="grow desk:grow-0"
              onPress={() =>
                onStart({ rowId: found.rowId, plateId: found.plateId, versionId: found.versionId })
              }
            >
              <Trans>Print</Trans>
            </Button>
          )}
          {printer.state === 'idle' && others.length > 0 && (
            <MenuTrigger>
              <Button className="grow desk:grow-0">
                <Trans>Another row</Trans>
                <ChevronDown size={16} aria-hidden="true" />
              </Button>
              <Popover placement="bottom end" className="surface min-w-64 p-1 shadow-surface">
                <Menu
                  className="outline-none"
                  onAction={(key) => {
                    const other = others.find((entry) => entry.row.id === key);
                    if (other !== undefined) {
                      onStart({
                        rowId: other.row.id,
                        plateId: other.plate.id,
                        versionId: other.versionId,
                      });
                    }
                  }}
                >
                  {others.map((other) => (
                    <MenuItem
                      key={other.row.id}
                      id={other.row.id}
                      textValue={rowTitle(other.row, catalog)}
                      className={MENU_ITEM}
                    >
                      <span>{rowTitle(other.row, catalog)}</span>
                      <span className="text-meta text-muted">
                        {`${where(other.queue)} · ${other.plate.name}`}
                      </span>
                    </MenuItem>
                  ))}
                </Menu>
              </Popover>
            </MenuTrigger>
          )}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <p className="m-0 max-w-prose text-muted">
          {why}
          {printer.state !== 'idle' && ` ${t`${printer.name} takes it once it is free.`}`}
        </p>
        <PassedList lines={passed} />
      </div>
    </Section>
  );
}

/** The queues passed over, one small line each, under the sentence (owner, 24 November). */
function PassedList({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-meta text-muted">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}
