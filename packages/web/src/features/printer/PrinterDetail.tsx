import { ArrowLeft, Settings } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { lazy, Suspense, useDeferredValue, useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { type Place, type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LastKnown, STALE_LOOK, useIsStale } from '../../app/LastKnown.tsx';
import { imageUrl } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { isForbidden, placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useWatchPrinters } from '../../app/watch.ts';
import { LoadingModal } from '../../ui/LoadingModal.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { PrintActions } from '../control/PrintActions.tsx';
import { FilamentMarkButton } from '../farm/FilamentMark.tsx';
import type { PrinterListSearch } from '../farm/farmOrder.ts';
import { NextStarterLine } from '../farm/ModeMark.tsx';
import { NoPrinterAccess } from '../farm/NoPrinterAccess.tsx';
import { placeLine } from '../farm/position.ts';
import { useOfflineReason, useOutOfServiceLook, usePrinterLook } from '../farm/states.tsx';
import { FilamentChangeLine } from '../filament-change/FilamentChangeLine.tsx';
import { AskAi } from '../help/AskAi.tsx';
import type { PrintFlowProps } from '../printing/PrintFlow.tsx';
import { runTarget, TargetLink } from '../printing/RunLink.tsx';
import { RunStatus } from '../printing/RunStatus.tsx';
import type { OnceFile } from '../printing/StartDialog.tsx';
import { StrayHeatPanel } from '../printing/StrayHeat.tsx';
import { runTitle, useCurrentRun, useRunStep } from '../printing/useOpenRuns.ts';
import { PrinterQueuesTab } from '../queues/PrinterQueuesTab.tsx';
import { NextPrintPanel } from '../scheduler/NextPrintPanel.tsx';
import { decisionOf, useSchedulerDecisions } from '../scheduler/queries.ts';
import { ActiveWarnings } from './ActiveWarnings.tsx';
import { Cameras } from './Cameras.tsx';
import { FarmConfigPanel } from './FarmConfigPanel.tsx';
import { KlipperRestart } from './KlipperRestart.tsx';
import { ModeSwitch } from './ModeSwitch.tsx';
import { OtherPrinters } from './OtherPrinters.tsx';
import { PrinterSays } from './PrinterSays.tsx';
import {
  HeatersPanel,
  NeedsCheckPanel,
  PlateClearPanel,
  PrintPanel,
  RecentEvents,
} from './panels.tsx';
import type { PrinterTab } from './printerTabs.ts';
import { ArmedRestartNote } from './RestartAfterPrint.tsx';
import { SpoolCard } from './SpoolCard.tsx';
import { TemperaturePanel } from './TemperatureChart.tsx';

const loadPrintTab = () => import('./PrintTab.tsx');
const PrintTab = lazy(() => loadPrintTab().then((module) => ({ default: module.PrintTab })));

/** Starts loading the Print tab before it opens; on a failure the tab asks again when it opens. */
function preloadPrintTab() {
  loadPrintTab().catch(() => {});
}

const loadControlTab = () => import('../control/ControlTab.tsx');
const ControlTab = lazy(() => loadControlTab().then((module) => ({ default: module.ControlTab })));

/** Starts loading the Control tab before it opens; on a failure the tab asks again when it opens. */
function preloadControlTab() {
  loadControlTab().catch(() => {});
}

const loadConsoleTab = () => import('../console/ConsoleTab.tsx');
const ConsoleTab = lazy(() => loadConsoleTab().then((module) => ({ default: module.ConsoleTab })));

/** Starts loading the Console tab before it opens; on a failure the tab asks again when it opens. */
function preloadConsoleTab() {
  loadConsoleTab().catch(() => {});
}

const loadSystemTab = () => import('./SystemTab.tsx');
const SystemTab = lazy(() => loadSystemTab().then((module) => ({ default: module.SystemTab })));

/** Starts loading the System tab before it opens; on a failure the tab asks again when it opens. */
function preloadSystemTab() {
  loadSystemTab().catch(() => {});
}

/** The History and Files tabs and the start by hand load when first needed, off the overview. */
const PrinterFileBrowser = lazy(() =>
  import('../files/PrinterFileBrowser.tsx').then((module) => ({
    default: module.PrinterFileBrowser,
  })),
);
const RunHistory = lazy(() =>
  import('../printing/RunHistory.tsx').then((module) => ({ default: module.RunHistory })),
);
const SpoolHistory = lazy(() =>
  import('./SpoolHistory.tsx').then((module) => ({ default: module.SpoolHistory })),
);
const PrintFlow = lazy(() =>
  import('../printing/PrintFlow.tsx').then((module) => ({ default: module.PrintFlow })),
);

function TabLoading() {
  return (
    <p role="status" className="m-0 text-muted">
      <Trans>Loading…</Trans>
    </p>
  );
}

function StateLine({ printer, places }: { printer: PrinterView; places: Place[] }) {
  const stale = useIsStale();
  const now = useNow();
  const printerLook = usePrinterLook()(printer, now);
  // A start under way says its step, as the tile does, and what it prints; a start the scheduler
  // reserved says when it begins.
  const runStep = useRunStep()(printer);
  const step = runStep;
  const look = step ?? printerLook;
  const run = useCurrentRun()(printer);
  const printTitle = run === undefined ? null : runTitle(run);
  const broken = useOutOfServiceLook();
  const offlineReason = useOfflineReason()(printer);
  const detail =
    printer.state === 'offline'
      ? offlineReason
      : printer.state === 'error'
        ? // Klipper's reason can run to five lines; the first says what happened.
          (printer.snapshot.stateMessage?.split('\n')[0] ?? null)
        : null;
  return (
    <span
      data-stale={stale}
      className={`inline-flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 ${stale ? STALE_LOOK : ''}`}
    >
      {/* Broken first and loud; the technical state stays after it, for diagnosis. */}
      {printer.mode === 'out_of_service' && (
        <StatusMark
          icon={broken.icon}
          tone={broken.tone}
          label={broken.label}
          truncate={false}
          className="text-label"
        />
      )}
      <span className="inline-flex flex-wrap items-center gap-x-1.5">
        <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />
        {detail !== null && <span className="text-muted">({detail})</span>}
      </span>
      {printTitle !== null && run !== undefined && (
        <TargetLink
          target={runTarget(run)}
          className="relative before:absolute before:-inset-y-3 before:inset-x-0 before:content-['']"
        >
          {/* A file name has no spaces: without a break inside it, it widens the page on a phone. */}
          <span className="text-text wrap-anywhere">{printTitle}</span>
        </TargetLink>
      )}
      {printer.place !== null && (
        <span className="text-text">{placeLine(printer.place, places)}</span>
      )}
    </span>
  );
}

/**
 * One printer in full (spec 7.5): its state and what its filament sensors see, the check and the
 * plate it waits for, its mode, job and heaters; the prints from the manager on a History tab; its log, host,
 * configuration files and bed level on a System tab.
 */
export interface PrinterDetailProps {
  printerId: string;
  /** The tab shown; the page keeps it in its address. Without it the detail keeps its own. */
  tab?: PrinterTab;
  onTabChange?: (tab: PrinterTab) => void;
  /** The context of the page it was opened from, for previous, next and the way back. */
  search?: PrinterListSearch;
  /** The print the History tab opens at. */
  run?: string;
}

export function PrinterDetail({
  printerId,
  tab,
  onTabChange,
  search = {},
  run,
}: PrinterDetailProps) {
  const { t } = useLingui();
  const [ownTab, setOwnTab] = useState<PrinterTab>('overview');
  const currentTab = tab ?? ownTab;
  const changeTab = onTabChange ?? setOwnTab;
  const api = useApi();
  const me = useMe().data;
  const canView = me != null && can(me, 'printers.view');
  const printers = useQuery({ ...printersQuery(api), enabled: canView });
  // The page shows the printer's temperatures as they change.
  useWatchPrinters({ live: [printerId] });
  const printer = printers.data?.find((view) => view.id === printerId);
  // The first frame draws the head: the name, the state and what it prints. Everything below it
  // follows in a render a tap can interrupt. The router renders a page in one synchronous pass, and
  // the whole page in that pass kept a phone from showing anything for a third of a second.
  const bodyShown = useDeferredValue(true, false);
  const places = useQuery({ ...placesQuery(api), enabled: canView }).data ?? [];

  const back = (
    <Link
      to="/"
      search={search}
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-muted no-underline hover:text-text"
    >
      <ArrowLeft size={16} aria-hidden="true" />
      <Trans>Back to the farm</Trans>
    </Link>
  );

  if (!canView || isForbidden(printers.error)) {
    return (
      <>
        {back}
        <PageHeader title={t`Printer`} />
        <NoPrinterAccess />
      </>
    );
  }

  if (printer === undefined) {
    return (
      <>
        {back}
        <PageHeader title={t`Printer`} />
        <p role={printers.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {printers.data !== undefined ? (
            <Trans>There is no such printer.</Trans>
          ) : printers.isError ? (
            <Trans>Could not load the printers.</Trans>
          ) : (
            <Trans>Loading the printer…</Trans>
          )}
        </p>
      </>
    );
  }

  return (
    <>
      <div className="flex min-h-11 items-center justify-between gap-4">
        {back}
        {bodyShown && (
          <OtherPrinters
            printerId={printer.id}
            printers={printers.data ?? []}
            places={places}
            search={search}
            tab={currentTab}
          />
        )}
      </div>
      <div className="flex items-end gap-4">
        {printer.photo !== null && (
          <img
            src={imageUrl(printer.photo.id)}
            alt=""
            className="size-20 shrink-0 rounded-control border border-rule bg-surface object-contain desk:size-24"
          />
        )}
        <div className="min-w-0 grow">
          <PageHeader
            title={printer.name}
            mark={<FilamentMarkButton printer={printer} />}
            summary={<StateLine printer={printer} places={places} />}
          />
        </div>
      </div>
      {bodyShown && (
        <PrinterBody printer={printer} currentTab={currentTab} changeTab={changeTab} run={run} />
      )}
    </>
  );
}

interface PrinterBodyProps {
  printer: PrinterView;
  currentTab: PrinterTab;
  changeTab: (tab: PrinterTab) => void;
  run: string | undefined;
}

/** Everything below the head: the actions, the mode and the tabs. */
function PrinterBody({ printer, currentTab, changeTab, run }: PrinterBodyProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const now = useNow();
  const printerName = printer.name;
  const canOperate = me != null && can(me, 'printers.operate');
  const canManage = me != null && can(me, 'printers.manage');
  const canArchive = me != null && can(me, 'printers.archive');
  const canPrint = me != null && can(me, 'prints.start');
  const canSeeQueues = me != null && can(me, 'queues.view');
  const canSeeEvents = me != null && can(me, 'notifications.view');
  /** The Control tab is for people who may heat, move, maintain or run macros. */
  const canSeeControl =
    me != null &&
    (['printers.control', 'printers.maintain', 'printers.macros'] as const).some((permission) =>
      can(me, permission),
    );
  const canUseConsole = me != null && can(me, 'printers.console');
  /** A start by hand in a dialog: a file from the Files tab, or a plate the Print tab compared. */
  const [printing, setPrinting] = useState<Pick<
    PrintFlowProps,
    'startWithFile' | 'startWithVersion'
  > | null>(null);
  const decisions = useSchedulerDecisions();
  // While the scheduler is off, the print stands alone as before.
  const showNext = decisions.data?.mode !== 'off';

  return (
    <>
      {/*
        The print actions on the left, the mode on the right; stacked on a phone (printer control
        spec 12.1).
      */}
      <div className="flex flex-col gap-4 desk:flex-row desk:items-start desk:justify-between">
        <PrintActions
          printer={printer}
          {...(canPrint ? { onStart: () => changeTab('print') } : {})}
        />
        <div className="flex flex-col items-start gap-2 desk:items-end">
          <ModeSwitch printer={printer} canOperate={canOperate} fill />
          <NextStarterLine printer={printer} />
          <div className="flex flex-wrap items-center gap-x-2 empty:hidden desk:justify-end">
            <AskAi
              subject={{ type: 'printer', id: printer.id }}
              title={t`About ${printerName}`}
              printer={printer}
              quiet
              className="-ml-4 desk:ml-0 desk:last:-mr-4"
            />
            {(canManage || canArchive) && (
              <Link
                to="/printers/$printerId/settings"
                params={{ printerId: printer.id }}
                search={{ from: 'printer' }}
                className="inline-flex min-h-11 items-center gap-1.5 text-muted no-underline hover:text-text"
              >
                <Settings size={16} aria-hidden="true" />
                <Trans>Printer settings</Trans>
              </Link>
            )}
          </div>
        </div>
      </div>
      <FilamentChangeLine printer={printer} />
      <KlipperRestart printer={printer} />
      <ArmedRestartNote printer={printer} />
      {canPrint && printing !== null && (
        <Suspense
          fallback={<LoadingModal title={printer.name} onClose={() => setPrinting(null)} />}
        >
          <PrintFlow printerId={printer.id} onClose={() => setPrinting(null)} {...printing} />
        </Suspense>
      )}
      <Tabs
        selectedKey={currentTab}
        onSelectionChange={(key) =>
          changeTab(key === 'overview' ? 'overview' : (key as PrinterTab))
        }
        className="flex min-w-0 flex-col gap-6"
      >
        <TabList aria-label={t`Printer page`} className={PAGE_TAB_LIST_CLASS}>
          <Tab id="overview" className={PAGE_TAB_CLASS}>
            <Trans>Overview</Trans>
          </Tab>
          <Tab id="print" className={PAGE_TAB_CLASS} onHoverStart={preloadPrintTab}>
            <Trans context="a printer page tab">Print</Trans>
          </Tab>
          {canSeeQueues && (
            <Tab id="queues" className={PAGE_TAB_CLASS}>
              <Trans context="a printer page tab">Queues</Trans>
            </Tab>
          )}
          {canSeeControl && (
            <Tab id="control" className={PAGE_TAB_CLASS} onHoverStart={preloadControlTab}>
              <Trans context="a printer page tab">Control</Trans>
            </Tab>
          )}
          {canUseConsole && (
            <Tab id="console" className={PAGE_TAB_CLASS} onHoverStart={preloadConsoleTab}>
              <Trans context="a printer page tab">Console</Trans>
            </Tab>
          )}
          <Tab id="history" className={PAGE_TAB_CLASS}>
            <Trans>History</Trans>
          </Tab>
          <Tab id="files" className={PAGE_TAB_CLASS}>
            <Trans>Files</Trans>
          </Tab>
          <Tab id="system" className={PAGE_TAB_CLASS} onHoverStart={preloadSystemTab}>
            <Trans>System</Trans>
          </Tab>
        </TabList>
        <LastKnown>
          <TabPanel id="overview" className={PAGE_TAB_PANEL_CLASS}>
            <PrinterSays printer={printer} />
            <RunStatus printer={printer} />
            <ActiveWarnings printer={printer} />
            <NeedsCheckPanel printer={printer} canOperate={canOperate} />
            <PlateClearPanel printer={printer} canOperate={canOperate} />
            <StrayHeatPanel printer={printer} />
            {showNext ? (
              <div className="grid items-start gap-6 desk:grid-cols-2">
                <PrintPanel printer={printer} now={now} />
                <NextPrintPanel
                  printer={printer}
                  decision={decisionOf(decisions.data, printer.id)}
                  loading={decisions.isPending}
                  failed={decisions.isError}
                  onDetails={() => changeTab('print')}
                />
              </div>
            ) : (
              <PrintPanel printer={printer} now={now} />
            )}
            <Cameras printer={printer} />
            <div className="grid items-start gap-6 desk:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-6">
                <SpoolCard printer={printer} canOperate={canOperate} />
                <HeatersPanel printer={printer} />
                <FarmConfigPanel printer={printer} />
              </div>
              {canSeeEvents && <RecentEvents printerId={printer.id} now={now} />}
            </div>
            <TemperaturePanel printer={printer} canOperate={canOperate} />
          </TabPanel>
          {/* What the scheduler would print next and why, then the choice by hand. */}
          <TabPanel id="print" className={PAGE_TAB_PANEL_CLASS}>
            <Suspense fallback={<TabLoading />}>
              <PrintTab printer={printer} canPrint={canPrint} />
            </Suspense>
          </TabPanel>
          {canSeeQueues && (
            <TabPanel id="queues" className={PAGE_TAB_PANEL_CLASS}>
              <PrinterQueuesTab printer={printer} />
            </TabPanel>
          )}
          {/*
            What the printer printed, with the rejects to enter, and which spools stood on it; kept
            off the overview.
          */}
          {canSeeControl && (
            <TabPanel id="control" className={PAGE_TAB_PANEL_CLASS}>
              <Suspense fallback={<TabLoading />}>
                <ControlTab printer={printer} />
              </Suspense>
            </TabPanel>
          )}
          {canUseConsole && (
            <TabPanel id="console" className={PAGE_TAB_PANEL_CLASS}>
              <Suspense fallback={<TabLoading />}>
                <ConsoleTab printer={printer} />
              </Suspense>
            </TabPanel>
          )}
          <TabPanel id="history" className={PAGE_TAB_PANEL_CLASS}>
            <Suspense fallback={<TabLoading />}>
              <RunHistory printerId={printer.id} {...(run === undefined ? {} : { at: run })} />
              <SpoolHistory printerId={printer.id} />
            </Suspense>
          </TabPanel>
          <TabPanel id="files" className={PAGE_TAB_PANEL_CLASS}>
            <Suspense fallback={<TabLoading />}>
              <PrinterFileBrowser
                printerId={printer.id}
                printerName={printer.name}
                mode="manage"
                {...(canPrint
                  ? { onPrintOnce: (file: OnceFile) => setPrinting({ startWithFile: file }) }
                  : {})}
              />
            </Suspense>
          </TabPanel>
          {/* What the printer's software and host say about themselves, seldom needed. */}
          <TabPanel id="system" className={PAGE_TAB_PANEL_CLASS}>
            <Suspense fallback={<TabLoading />}>
              <SystemTab printer={printer} canManage={canManage} />
            </Suspense>
          </TabPanel>
        </LastKnown>
      </Tabs>
    </>
  );
}
