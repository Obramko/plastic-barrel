import { ChevronDown } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { PlatePicture } from '../printing/PlatePicture.tsx';
import { useQueueCatalog } from './catalog.ts';
import { nextRowQuery, printerQueuesQuery, type Queue } from './queries.ts';
import { useQueueName } from './queueText.ts';
import { rowTitle } from './RowLine.tsx';

const MENU_ITEM =
  'flex min-h-11 cursor-pointer flex-col justify-center rounded-control px-3 py-1.5 text-text outline-none data-[focused]:bg-surface-hover';

/**
 * "Next from the queues" on the Print tab (scheduler rethink spec 10.2, owner 24 November): the
 * plate the player would take, its row and what is left, its queue, when it ends and why, with
 * "Print" and "Another row". The player does not run yet (stage 4): this is the first fitting row.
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
  const next = useQuery(nextRowQuery(api, printer.id));
  const walk = useQuery(printerQueuesQuery(api, printer.id));
  if (next.data === undefined || walk.data === undefined) return null;
  const queues = [...walk.data.own, ...walk.data.location];
  const queueOf = (id: string) => queues.find((queue) => queue.id === id);
  const where = (queue: Queue) =>
    `${queueName(queue)}, ${queue.owner.kind === 'location' ? printer.location.name : printer.name}`;
  const found = next.data.next;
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
  const reasons: Record<'empty' | 'no_fit' | 'conditions', string> = {
    empty: t`nothing to print`,
    no_fit: t`nothing fits ${printer.name} and its spool`,
    conditions: t`nothing passes its conditions now`,
  };
  const passed = next.data.passedOver
    .map((entry) => {
      const queue = queueOf(entry.queueId);
      return queue === undefined ? null : `${where(queue)}: ${reasons[entry.why]}`;
    })
    .filter((line) => line !== null);

  if (found === null) {
    return (
      <Section title={t`Next from the queues`} divider={false}>
        <p className="m-0 max-w-prose text-muted">
          {passed.length === 0
            ? t`The queues of ${printer.name} are empty.`
            : t`Nothing in the queues fits ${printer.name} now. ${passed.join('. ')}.`}
        </p>
      </Section>
    );
  }
  const row = queueOf(found.queueId)?.rows.find((candidate) => candidate.id === found.rowId);
  const queue = queueOf(found.queueId);
  const plate = catalog.plate(found.plateId);
  const part = row === undefined ? undefined : Object.values(row.progress)[0];
  const ends = new Date(found.endsAt);
  const why =
    queue === undefined
      ? ''
      : passed.length === 0
        ? t`${printer.name} takes it from ${where(queue)}: the first row that fits.`
        : t`${printer.name} takes it from ${where(queue)}. ${passed.join('. ')}.`;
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
      <p className="m-0 max-w-prose text-muted">
        {why}
        {printer.state !== 'idle' && ` ${t`${printer.name} takes it once it is free.`}`}
      </p>
    </Section>
  );
}
