import { Archive, ArrowLeft, Play, Settings } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { type Place, type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LastKnown, STALE_LOOK, useIsStale } from '../../app/LastKnown.tsx';
import { imageUrl } from '../../app/models.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { isForbidden, placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { ArchiveDialog } from '../archive/ArchiveDialog.tsx';
import type { PrinterListSearch } from '../farm/farmOrder.ts';
import { NoPrinterAccess } from '../farm/NoPrinterAccess.tsx';
import { placeLine } from '../farm/position.ts';
import { useOfflineReason, useOutOfServiceLook, usePrinterLook } from '../farm/states.tsx';
import { PrinterFileBrowser } from '../files/PrinterFileBrowser.tsx';
import { PrintFlow } from '../printing/PrintFlow.tsx';
import { RunHistory } from '../printing/RunHistory.tsx';
import { RunStatus } from '../printing/RunStatus.tsx';
import type { OnceFile } from '../printing/StartDialog.tsx';
import { StrayHeatPanel } from '../printing/StrayHeat.tsx';
import { useOpenRuns, useRunStep } from '../printing/useOpenRuns.ts';
import { BedLevelPanel } from './BedLevelPanel.tsx';
import { Cameras } from './Cameras.tsx';
import { ConfigFilesPanel } from './ConfigFiles.tsx';
import { EmergencyStop } from './EmergencyStop.tsx';
import { FilamentSensorsPanel } from './FilamentSensors.tsx';
import { ActiveWarnings, HealthPanel } from './HealthPanel.tsx';
import { HostPanel } from './HostPanel.tsx';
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
import { SpoolCard } from './SpoolCard.tsx';
import { TemperaturePanel } from './TemperatureChart.tsx';

function StateLine({ printer, places }: { printer: PrinterView; places: Place[] }) {
  const stale = useIsStale();
  const now = useNow();
  const printerLook = usePrinterLook()(printer, now);
  const step = useRunStep()(printer);
  const atChange = useOpenRuns().get(printer.id)?.pauseChange != null;
  const look = atChange && step !== null ? step : printerLook;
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
      {printer.place !== null && (
        <span className="text-text">{placeLine(printer.place, places)}</span>
      )}
    </span>
  );
}

/**
 * One printer in full (spec 7.5): its state, the check and the plate it waits for, its mode, job,
 * heaters and filament sensors; its log, host and configuration files on a System tab.
 */
export interface PrinterDetailProps {
  printerId: string;
  /** The tab shown; the page keeps it in its address. Without it the detail keeps its own. */
  tab?: PrinterTab;
  onTabChange?: (tab: PrinterTab) => void;
  /** The context of the page it was opened from, for previous, next and the way back. */
  search?: PrinterListSearch;
}

export function PrinterDetail({ printerId, tab, onTabChange, search = {} }: PrinterDetailProps) {
  const { t } = useLingui();
  const [ownTab, setOwnTab] = useState<PrinterTab>('overview');
  const currentTab = tab ?? ownTab;
  const changeTab = onTabChange ?? setOwnTab;
  const api = useApi();
  const me = useMe().data;
  const now = useNow();
  const canOperate = me != null && can(me, 'printers.operate');
  const canManage = me != null && can(me, 'printers.manage');
  const canArchive = me != null && can(me, 'printers.archive');
  const canPrint = me != null && can(me, 'prints.start');
  const [archiving, setArchiving] = useState(false);
  const [printing, setPrinting] = useState<{ startWithFile?: OnceFile } | null>(null);
  const canSeeEvents = me != null && can(me, 'notifications.view');
  const canView = me != null && can(me, 'printers.view');
  const printers = useQuery({ ...printersQuery(api), enabled: canView });
  const printer = printers.data?.find((view) => view.id === printerId);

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
        <OtherPrinters
          printerId={printer.id}
          printers={printers.data ?? []}
          places={places}
          search={search}
          tab={currentTab}
        />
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
            summary={<StateLine printer={printer} places={places} />}
            actions={
              <div className="flex flex-col items-start gap-2 desk:items-end">
                <div className="flex flex-wrap items-center gap-2">
                  <EmergencyStop printer={printer} />
                  {canPrint && (
                    <Button variant="brass" onPress={() => setPrinting({})}>
                      <Play size={16} aria-hidden="true" />
                      <Trans>Print</Trans>
                    </Button>
                  )}
                  <ModeSwitch printer={printer} canOperate={canOperate} />
                </div>
                {canManage && (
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
                {canArchive && (
                  <Button variant="quiet" className="px-0" onPress={() => setArchiving(true)}>
                    <Archive size={16} aria-hidden="true" />
                    <Trans>Archive printer…</Trans>
                  </Button>
                )}
              </div>
            }
          />
        </div>
      </div>
      <KlipperRestart printer={printer} />
      {canArchive && (
        <ArchiveDialog
          printer={printer}
          from={undefined}
          isOpen={archiving}
          onClose={() => setArchiving(false)}
        />
      )}
      {canPrint && printing !== null && (
        <PrintFlow printerId={printer.id} onClose={() => setPrinting(null)} {...printing} />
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
          <Tab id="files" className={PAGE_TAB_CLASS}>
            <Trans>Files</Trans>
          </Tab>
          <Tab id="system" className={PAGE_TAB_CLASS}>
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
            <PrintPanel printer={printer} now={now} />
            <Cameras printer={printer} />
            <div className="grid items-start gap-6 desk:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-6">
                <SpoolCard printer={printer} canOperate={canOperate} />
                <HeatersPanel printer={printer} />
                <FilamentSensorsPanel printer={printer} />
              </div>
              {canSeeEvents && <RecentEvents printerId={printer.id} now={now} />}
            </div>
            <RunHistory printerId={printer.id} />
            <TemperaturePanel printer={printer} canOperate={canOperate} />
            <BedLevelPanel printer={printer} />
          </TabPanel>
          <TabPanel id="files" className={PAGE_TAB_PANEL_CLASS}>
            <PrinterFileBrowser
              printerId={printer.id}
              printerName={printer.name}
              mode="manage"
              {...(canPrint
                ? { onPrintOnce: (file: OnceFile) => setPrinting({ startWithFile: file }) }
                : {})}
            />
          </TabPanel>
          {/* What the printer's software and host say about themselves, seldom needed. */}
          <TabPanel id="system" className={PAGE_TAB_PANEL_CLASS}>
            <HealthPanel printer={printer} />
            <div className="grid items-start gap-6 desk:grid-cols-2">
              <HostPanel printerId={printer.id} />
              <ConfigFilesPanel printerId={printer.id} canManage={canManage} />
            </div>
          </TabPanel>
        </LastKnown>
      </Tabs>
    </>
  );
}
