import { OverflowMenuVertical, PauseOutline } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
import { Button } from '../../ui/Button.tsx';
import { SplitBar } from '../../ui/SplitBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { PrintTimeSource } from '../printing/PrintTimeSource.tsx';
import { Chip } from '../production/bits.tsx';
import { useEffectsText } from '../production/effects.ts';
import { OrderLate } from '../production/OrderLate.tsx';
import type { QueueCatalog } from './catalog.ts';
import { type Pause, usePauses } from './pauses.ts';
import { progressWhole } from './progress.ts';
import type { QueueRow } from './queries.ts';

/** What a row's menu does; `pause-part:<id>` pauses one of its parts across the farm. */
export type RowAction =
  | 'edit'
  | 'copy'
  | 'up'
  | 'down'
  | 'remove'
  | 'split'
  | 'add-elsewhere'
  | 'pause-row'
  | 'resume-row'
  | 'pause-product'
  | 'resume-product'
  | `pause-part:${string}`
  | `resume-part:${string}`;

const MENU_ITEM =
  'flex min-h-11 cursor-pointer items-center rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover desk:min-h-9';

/**
 * The progress of one part. A row outside orders shows what is left of its target, what is made and
 * what prints. A row from an order leads with the order's counter, its own share below; a capped one
 * leads with what its cap leaves (shared order counter spec 7.1, 7.2).
 */
export function RowPartProgress({
  partName,
  progress,
  named,
}: {
  partName: string;
  progress: QueueRow['progress'][string];
  named: boolean;
}) {
  const { t } = useLingui();
  const { left, made, printing, order } = progress;
  const name = named && <span className="font-normal text-muted">{partName}: </span>;
  if (order !== undefined && progress.target === null) {
    const needed = order.needed;
    return (
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="font-medium">
            {name}
            <Trans>
              <span className="mono">{left}</span> left{' '}
              <span className="font-normal text-muted">
                of the order’s <span className="mono">{needed}</span>
              </span>
            </Trans>
          </span>
          <MadePrinting made={order.made} printing={order.printing} />
        </div>
        <SplitBar
          made={order.made}
          printing={order.printing}
          target={needed}
          label={t`The order: ${order.made} made, ${order.printing} printing of ${needed}`}
        />
        <span className="text-meta text-muted">
          <Trans>
            From this queue: <span className="mono">{made}</span> made,{' '}
            <span className="mono">{printing}</span> printing
          </Trans>
        </span>
      </div>
    );
  }
  if (order !== undefined) {
    const cap = progressWhole(progress);
    return (
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="flex flex-wrap items-baseline gap-x-2 font-medium">
            <span>
              {name}
              <Trans>
                <span className="mono">{left}</span>{' '}
                <span className="font-normal text-muted">left from this queue</span>
              </Trans>
            </span>
            <span className="rounded-control border border-rule px-1.5 text-meta text-muted">
              <Trans>
                not more than <span className="mono">{cap}</span>
              </Trans>
            </span>
          </span>
          <MadePrinting made={made} printing={printing} here />
        </div>
        <SplitBar
          made={made}
          printing={printing}
          target={cap}
          label={t`${made} made, ${printing} printing of ${cap}`}
        />
        <span className="text-meta text-muted">
          <Trans>
            The order still needs <span className="mono">{order.left}</span> of{' '}
            <span className="mono">{order.needed}</span>
          </Trans>
        </span>
      </div>
    );
  }
  const target = progressWhole(progress);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="font-medium">
          {name}
          <Trans>
            <span className="mono">{left}</span> left{' '}
            <span className="font-normal text-muted">
              of <span className="mono">{target}</span>
            </span>
          </Trans>
        </span>
        <MadePrinting made={made} printing={printing} />
      </div>
      <SplitBar
        made={made}
        printing={printing}
        target={target}
        label={t`${made} made, ${printing} printing of ${target}`}
      />
    </div>
  );
}

/** "30 made · 10 printing", the printing part only while something prints. */
/** What is made and prints; `here` says it is this queue's share of an order (spec 7.2). */
function MadePrinting({
  made,
  printing,
  here = false,
}: {
  made: number;
  printing: number;
  here?: boolean;
}) {
  // ml-auto keeps it on the right when a long count line pushes it onto a line of its own.
  return (
    <span className="ml-auto text-meta text-muted">
      {here ? (
        <Trans>
          <span className="mono text-done">{made}</span> made here
        </Trans>
      ) : (
        <Trans>
          <span className="mono text-done">{made}</span> made
        </Trans>
      )}
      {printing > 0 && (
        <>
          {' · '}
          {here ? (
            <Trans>
              <span className="mono text-busy">{printing}</span> printing here
            </Trans>
          ) : (
            <Trans>
              <span className="mono text-busy">{printing}</span> printing
            </Trans>
          )}
        </>
      )}
    </span>
  );
}

/**
 * A row's plates in their order, each with its profile and print time; an archived one says so, and
 * `marked` names the plate a dialog is about.
 */
export function RowVariants({
  plateIds,
  catalog,
  marked,
}: {
  plateIds: string[];
  catalog: QueueCatalog;
  marked?: string;
}) {
  const { t } = useLingui();
  const duration = useDuration();
  return (
    <ol className="m-0 flex list-none flex-col gap-0.5 p-0 text-meta text-muted">
      {plateIds.map((plateId, index) => {
        const plate = catalog.plate(plateId);
        return (
          <li key={plateId} className="flex flex-wrap items-center gap-x-1.5">
            {plateIds.length > 1 && <span className="mono text-faint">{index + 1}.</span>}
            <span className="text-text">{plate?.name ?? t`A removed plate`}</span>
            {plate !== undefined && (
              <>
                <span className="whitespace-nowrap">· {plate.profileName}</span>
                {plate.printS !== null && (
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    · <span className="mono">{duration(plate.printS)}</span>
                    <PrintTimeSource
                      fromHistory={plate.fromHistory}
                      slicerS={null}
                      interactive={false}
                    />
                  </span>
                )}
                {plateId === marked ? (
                  <span className="font-medium text-brass-hi">· {t`this one`}</span>
                ) : (
                  plate.archived && <Chip>{t`Archived`}</Chip>
                )}
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** The parts a row makes, as its title. */
export function rowTitle(row: Pick<QueueRow, 'targets'>, catalog: QueueCatalog): string {
  return Object.keys(row.targets)
    .map((partId) => catalog.partName(partId))
    .join(', ');
}

/** The colour rules of a row as a short line: "Wand handle: red · matte (PLA)", or any colour. */
export function useRuleLine(): (row: Pick<QueueRow, 'rules'>, catalog: QueueCatalog) => string {
  const { t } = useLingui();
  const effectsText = useEffectsText();
  return (row, catalog) => {
    const lines = Object.entries(row.rules).flatMap(([partId, rules]) =>
      rules.map((rule) => {
        const role = catalog.roleName(partId, rule.roleId);
        const title =
          role === '' ? catalog.partName(partId) : `${catalog.partName(partId)}, ${role}`;
        const values =
          rule.mode === 'any'
            ? t`any`
            : rule.mode === 'named'
              ? rule.values.map((id) => catalog.namedName(id)).join(', ')
              : rule.mode === 'hex'
                ? rule.values.join(', ')
                : t`chosen filaments`;
        const materials = rule.materials === null ? '' : ` (${rule.materials.join(', ')})`;
        const effects = effectsText(rule.effects);
        return `${title}: ${values}${effects === '' ? '' : ` · ${effects}`}${materials}`;
      }),
    );
    return lines.length === 0 ? t`any colour of the plate’s material` : lines.join('; ');
  };
}

/**
 * One row of a queue (scheduler rethink spec 14.1): the parts it makes and its order, its plates in
 * their order, its colour rule and its progress per part, with its menu.
 */
export function RowLine({
  row,
  catalog,
  canChange,
  first,
  last,
  onAction,
}: {
  row: QueueRow;
  catalog: QueueCatalog;
  canChange: boolean;
  first: boolean;
  last: boolean;
  onAction: (action: RowAction) => void;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const pauseOf = usePauses();
  const pauseText = usePauseText();
  const rowPause = pauseOf('row', row.id);
  const productPause = pauseOf('product', row.productId);
  const partPauses = Object.keys(row.targets).flatMap((partId) => {
    const pause = pauseOf('part', partId);
    return pause === undefined ? [] : [{ partId, pause }];
  });
  const ruleLine = useRuleLine();
  const order = catalog.order(row.orderId);
  const parts = Object.keys(row.progress);
  return (
    <div className="flex items-start gap-1 py-3 desk:gap-3">
      <div className="flex min-w-0 grow flex-col gap-3 pt-2 desk:flex-row desk:gap-6">
        <div className="flex min-w-0 flex-col gap-1.5 desk:flex-1">
          <div className="flex flex-col gap-0.5">
            <span className="font-medium text-label">{rowTitle(row, catalog)}</span>
            {order !== undefined && (
              <span className="text-meta text-muted">
                <Trans>Order</Trans>{' '}
                <Link
                  to="/orders/$orderId"
                  params={{ orderId: order.id }}
                  className="text-brass-hi"
                >
                  {order.name}
                </Link>
                {order.deadline !== null &&
                  ` · ${t`due ${dates.format(new Date(order.deadline), { day: 'numeric', month: 'short' })}`}`}
              </span>
            )}
            {order !== undefined && <OrderLate orderId={order.id} />}
            {rowPause !== undefined && (
              <StatusMark
                icon={PauseOutline}
                tone="text-pause"
                truncate={false}
                label={pauseText(t`Row paused`, rowPause)}
                className="text-meta"
              />
            )}
            {partPauses.map(({ partId, pause }) => {
              const part = catalog.partName(partId);
              return (
                <StatusMark
                  key={partId}
                  icon={PauseOutline}
                  tone="text-pause"
                  truncate={false}
                  label={pauseText(t`${part} paused across the farm`, pause)}
                  className="text-meta"
                />
              );
            })}
            {productPause !== undefined && row.productId != null && (
              <StatusMark
                icon={PauseOutline}
                tone="text-pause"
                truncate={false}
                label={pauseText(
                  t`Product ${catalog.productName(row.productId)} paused across the farm`,
                  productPause,
                )}
                className="text-meta"
              />
            )}
            {order?.state === 'paused' && (
              <StatusMark
                icon={PauseOutline}
                tone="text-pause"
                truncate={false}
                label={t`Order paused: the row is skipped`}
                className="text-meta"
              />
            )}
          </div>
          <RowVariants plateIds={row.plateIds} catalog={catalog} />
        </div>
        <div className="desk:w-52 desk:shrink-0">
          <Chip wrap>{ruleLine(row, catalog)}</Chip>
        </div>
        <div className="flex flex-col gap-2 desk:w-72 desk:shrink-0">
          {parts.map((partId) => {
            const progress = row.progress[partId];
            return progress === undefined ? null : (
              <RowPartProgress
                key={partId}
                partName={catalog.partName(partId)}
                progress={progress}
                named={parts.length > 1}
              />
            );
          })}
        </div>
      </div>
      {canChange && (
        <MenuTrigger>
          <Button variant="quiet" size="icon" aria-label={t`Row actions`}>
            <OverflowMenuVertical size={16} aria-hidden="true" />
          </Button>
          <Popover placement="bottom end" className="surface min-w-48 p-1 shadow-surface">
            <Menu
              className="outline-none"
              onAction={(key) => onAction(key as RowAction)}
              disabledKeys={[...(first ? ['up'] : []), ...(last ? ['down'] : [])]}
            >
              <MenuItem id="edit" className={MENU_ITEM}>
                <Trans>Change</Trans>
              </MenuItem>
              <MenuItem id="copy" className={MENU_ITEM}>
                <Trans>Copy…</Trans>
              </MenuItem>
              <MenuItem id="up" className={`${MENU_ITEM} data-[disabled]:opacity-60`}>
                <Trans>Move up</Trans>
              </MenuItem>
              <MenuItem id="down" className={`${MENU_ITEM} data-[disabled]:opacity-60`}>
                <Trans>Move down</Trans>
              </MenuItem>
              {row.orderId === null ? (
                <MenuItem id="split" className={MENU_ITEM}>
                  <Trans>Split…</Trans>
                </MenuItem>
              ) : (
                <MenuItem id="add-elsewhere" className={MENU_ITEM}>
                  <Trans>Add to another queue…</Trans>
                </MenuItem>
              )}
              {rowPause === undefined ? (
                <MenuItem id="pause-row" className={MENU_ITEM}>
                  <Trans>Pause the row…</Trans>
                </MenuItem>
              ) : (
                <MenuItem id="resume-row" className={MENU_ITEM}>
                  <Trans>Resume the row</Trans>
                </MenuItem>
              )}
              {Object.keys(row.targets).map((partId) => {
                const part = catalog.partName(partId);
                const paused = pauseOf('part', partId) !== undefined;
                return (
                  <MenuItem
                    key={partId}
                    id={`${paused ? 'resume' : 'pause'}-part:${partId}`}
                    className={MENU_ITEM}
                  >
                    {paused ? t`Resume ${part} across the farm` : t`Pause ${part} across the farm…`}
                  </MenuItem>
                );
              })}
              {row.productId != null && (
                <MenuItem
                  id={productPause === undefined ? 'pause-product' : 'resume-product'}
                  className={MENU_ITEM}
                >
                  {productPause === undefined
                    ? t`Pause the product ${catalog.productName(row.productId)} across the farm…`
                    : t`Resume the product ${catalog.productName(row.productId)}`}
                </MenuItem>
              )}
              <MenuItem id="remove" className={`${MENU_ITEM} text-err`}>
                <Trans>Remove from the queue</Trans>
              </MenuItem>
            </Menu>
          </Popover>
        </MenuTrigger>
      )}
    </div>
  );
}

/** "Row paused until 10:00 · tiger", or with no end until someone resumes it. */
export function usePauseText(): (what: string, pause: Pause) => string {
  const { t } = useLingui();
  const dates = useDates();
  return (what, pause) => {
    const by = pause.by;
    if (pause.until === null) return t`${what} · ${by}`;
    const until = new Date(pause.until);
    const when =
      dates.day(until) === dates.day(new Date(pause.at))
        ? dates.time(until)
        : dates.format(until, {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          });
    return t`${what} until ${when} · ${by}`;
  };
}
