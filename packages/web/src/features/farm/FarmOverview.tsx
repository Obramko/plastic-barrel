import {
  CarouselHorizontal,
  Edit,
  OverflowMenuVertical,
  PauseOutline,
  PlayOutline,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { lazy, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useHold } from '../../app/hold.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import { PageHeader } from '../../app/PageHeader.tsx';
import { isForbidden, placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { LazyDialog } from '../../ui/LazyDialog.tsx';
import { Select } from '../../ui/Select.tsx';
import { ArchiveLink } from '../archive/ArchiveLink.tsx';
import { archivePrintersQuery } from '../archive/queries.ts';
import { OverrunWarnings } from '../blocks/BlockBanner.tsx';
import { useOpenRuns } from '../printing/useOpenRuns.ts';
import { attentionList } from './attention.ts';
import { useFarmDisplay, useSaveMyDisplay } from './display.ts';
import { ListSearchContext } from './farmOrder.ts';
import { NeedsYou } from './NeedsYou.tsx';
import { NextVisit } from './NextVisit.tsx';
import { NoPrinterAccess } from './NoPrinterAccess.tsx';
import { Places } from './Places.tsx';
import { SchedulerSwitch } from './SchedulerSwitch.tsx';

const ALL = '';

/** The hold dialogs load when the farm menu first opens: few people set a hold. */
const loadHoldDialogs = () => import('./HoldDialog.tsx');
const HoldDialog = lazy(() => loadHoldDialogs().then((module) => ({ default: module.HoldDialog })));
const EndHoldDialog = lazy(() =>
  loadHoldDialogs().then((module) => ({ default: module.EndHoldDialog })),
);

function Summary({ printers }: { printers: PrinterView[] }) {
  const { t } = useLingui();
  const total = printers.length;
  const online = printers.filter((printer) => printer.state !== 'offline').length;
  return (
    <span>
      {t({
        message: plural(total, {
          one: `# printer, ${online} online`,
          other: `# printers, ${online} online`,
        }),
      })}
    </span>
  );
}

const MENU_ITEM =
  'flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover';

/**
 * The page menu: setup and the clearing hold are used rarely, so they wait here rather than on the
 * page (review C5).
 */
function FarmMenu({ canManage, canHold }: { canManage: boolean; canHold: boolean }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const hold = useHold();
  const [dialog, setDialog] = useState<'hold' | 'end' | null>(null);
  return (
    <>
      <MenuTrigger
        onOpenChange={(open) => {
          if (open && canHold) loadHoldDialogs().catch(() => {});
        }}
      >
        <Button variant="quiet" size="icon" aria-label={t`Farm menu`}>
          <OverflowMenuVertical size={20} aria-hidden="true" />
        </Button>
        <Popover placement="bottom end" className="surface min-w-48 p-1 shadow-surface">
          <Menu
            className="outline-none"
            onAction={(key) => {
              if (key === 'edit') void navigate({ to: '/farm/edit' });
              else if (key === 'hold' || key === 'end') setDialog(key);
            }}
          >
            {canManage && (
              <MenuItem id="edit" textValue={t`Edit farm`} className={MENU_ITEM}>
                <Edit size={16} aria-hidden="true" className="text-muted" />
                <Trans>Edit farm</Trans>
              </MenuItem>
            )}
            {canHold && (
              <MenuItem
                id="hold"
                textValue={hold === null ? t`Hold clearing…` : t`Change the hold…`}
                className={MENU_ITEM}
              >
                <PauseOutline size={16} aria-hidden="true" className="text-muted" />
                {hold === null ? <Trans>Hold clearing…</Trans> : <Trans>Change the hold…</Trans>}
              </MenuItem>
            )}
            {canHold && hold !== null && (
              <MenuItem id="end" textValue={t`End hold`} className={MENU_ITEM}>
                <PlayOutline size={16} aria-hidden="true" className="text-muted" />
                <Trans>End hold</Trans>
              </MenuItem>
            )}
          </Menu>
        </Popover>
      </MenuTrigger>
      <LazyDialog
        isOpen={dialog === 'hold'}
        title={hold === null ? t`Hold clearing` : t`Change the hold`}
        onClose={() => setDialog(null)}
      >
        <HoldDialog hold={hold} isOpen={dialog === 'hold'} onClose={() => setDialog(null)} />
      </LazyDialog>
      <LazyDialog
        isOpen={dialog === 'end'}
        title={t`End the clearing hold?`}
        onClose={() => setDialog(null)}
      >
        <EndHoldDialog isOpen={dialog === 'end'} onClose={() => setDialog(null)} />
      </LazyDialog>
    </>
  );
}

/**
 * The farm at a glance (spec 7.4): first when to go to the printers next, then what needs you, then
 * the places with every printer where it stands. Nothing here sets the farm up; that lives behind "Edit farm".
 */
export interface FarmOverviewProps {
  /** The tag that narrows the places; the page keeps it in its address. */
  tag?: string | undefined;
  onTagChange?: (tag: string | undefined) => void;
}

export function FarmOverview({ tag = ALL, onTagChange }: FarmOverviewProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const canView = me != null && can(me, 'printers.view');
  const api = useApi();
  const printers = useQuery({ ...printersQuery(api), enabled: canView });
  const places = useQuery({ ...placesQuery(api), enabled: canView });
  // A list that cannot be read is the same as an empty one here: there is no link to show.
  const archived = useQuery({ ...archivePrintersQuery(api), enabled: canView }).data?.length ?? 0;
  const now = useNow();
  const openRuns = useOpenRuns();
  const atChange = new Set(
    [...openRuns].flatMap(([id, run]) => (run.pauseChange === null ? [] : [id])),
  );
  const settings = useSettings().data?.effective;
  const display = useFarmDisplay();
  const saveDisplay = useSaveMyDisplay();
  const canOperate = me != null && can(me, 'printers.operate');
  const canManage = me != null && can(me, 'printers.manage');
  const canHold = me != null && can(me, 'clearing.hold');

  const all = printers.data ?? [];
  const tags = [...new Set(all.flatMap((printer) => printer.tags))].sort();
  const activeTag = tags.includes(tag) ? tag : ALL;
  const shown = activeTag === ALL ? all : all.filter((printer) => printer.tags.includes(activeTag));
  if (!canView || isForbidden(printers.error)) {
    return (
      <>
        <PageHeader title={t`Farm`} />
        <NoPrinterAccess />
      </>
    );
  }

  // The tag narrows the places only: what needs you is never hidden behind a filter.
  const attention = attentionList(all, now, atChange);
  const placeList = places.data ?? [];

  return (
    <>
      <PageHeader
        title={t`Farm`}
        summary={printers.data === undefined ? null : <Summary printers={all} />}
        actions={
          // The scheduler switch first: a row of its own on a phone (scheduler switch spec 5.2).
          <div className="flex w-full flex-wrap items-start gap-2 desk:w-auto">
            <SchedulerSwitch />
            {(all.length > 0 || tags.length > 0 || canManage || canHold || archived > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                {tags.length > 0 && (
                  <Select
                    label={t`Tag`}
                    value={activeTag}
                    onChange={(next) => onTagChange?.(next === ALL ? undefined : next)}
                    options={[
                      { id: ALL, label: t`All printers` },
                      ...tags.map((name) => ({ id: name, label: name })),
                    ]}
                  />
                )}
                {all.length > 0 && (
                  <Link
                    to="/walk"
                    search={activeTag === ALL ? {} : { tag: activeTag }}
                    className={buttonClass('plain', 'md')}
                  >
                    <CarouselHorizontal size={16} aria-hidden="true" />
                    {t({ context: 'walk-through button', message: 'Walk-through' })}
                  </Link>
                )}
                {archived > 0 && <ArchiveLink count={archived} />}
                {(canManage || canHold) && <FarmMenu canManage={canManage} canHold={canHold} />}
              </div>
            )}
          </div>
        }
      />

      {printers.data === undefined ? (
        printers.isError ? (
          <p role="alert" className="m-0 text-muted">
            <Trans>Could not load the printers.</Trans>
          </p>
        ) : (
          <p role="status" className="m-0 text-muted">
            <Trans>Loading the printers…</Trans>
          </p>
        )
      ) : all.length === 0 ? (
        <section className="flex flex-col items-start gap-1">
          <h2 className="m-0 font-semibold text-label">
            <Trans>No printers yet</Trans>
          </h2>
          <p className="m-0 text-muted">
            {canManage ? (
              <Trans>
                Add a Klipper printer in{' '}
                <Link
                  to="/farm/edit"
                  className="text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
                >
                  Edit farm
                </Link>
                .
              </Trans>
            ) : (
              <Trans>Printers appear here once an administrator adds them.</Trans>
            )}
          </p>
        </section>
      ) : (
        <LastKnown innerClassName="flex flex-col gap-6">
          <OverrunWarnings />
          <NextVisit printers={all} now={now} />
          <NeedsYou
            items={attention}
            places={placeList}
            now={now}
            canOperate={canOperate}
            order={settings?.attentionGroupOrder}
            printers={all}
          />
          <ListSearchContext value={activeTag === ALL ? {} : { tag: activeTag }}>
            <Places
              printers={shown}
              places={placeList}
              now={now}
              needsYou={new Set(attention.map((item) => item.printer.id))}
              display={display}
              onStyleChange={(style) => saveDisplay(display.device, { style })}
              onSortChange={(sort) => saveDisplay(display.device, { sort })}
            />
          </ListSearchContext>
        </LastKnown>
      )}
    </>
  );
}
