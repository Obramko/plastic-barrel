import { ArrowLeft, SettingsAdjust } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import { placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useWatchPrinters } from '../../app/watch.ts';
import { Button } from '../../ui/Button.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { PrintActions } from '../control/PrintActions.tsx';
import { FilamentMarkButton } from '../farm/FilamentMark.tsx';
import { placeText } from '../farm/position.ts';
import { FilamentChangeLine } from '../filament-change/FilamentChangeLine.tsx';
import { Cameras } from '../printer/Cameras.tsx';
import { ModeSwitch } from '../printer/ModeSwitch.tsx';
import {
  HeatersPanel,
  NeedsCheckPanel,
  PlateClearPanel,
  PrintPanel,
  RecentEvents,
} from '../printer/panels.tsx';
import { SpoolCard } from '../printer/SpoolCard.tsx';
import { StrayHeatPanel } from '../printing/StrayHeat.tsx';

const ControlTab = lazy(() =>
  import('../control/ControlTab.tsx').then((module) => ({ default: module.ControlTab })),
);

export interface KioskPrinterProps {
  printerId: string;
  /** Goes back to the page the person came from. */
  onBack: () => void;
}

/**
 * One printer on a kiosk (kiosk design, section 8): Back, the name and place with what the filament
 * sensors see, the mode; the camera
 * and the heaters on the left; on the right what to do at the printer, the print and recent events.
 * No System tab and no settings.
 */
export function KioskPrinter({ printerId, onBack }: KioskPrinterProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const now = useNow();
  const printers = useQuery(printersQuery(api));
  // The kiosk's printer page shows the printer's temperatures as they change.
  useWatchPrinters({ live: [printerId] });
  const places = useQuery(placesQuery(api)).data ?? [];
  const printer = printers.data?.find((item) => item.id === printerId) ?? null;
  const canOperate = me != null && can(me, 'printers.operate');
  const canControl =
    me != null &&
    (['printers.control', 'printers.maintain'] as const).some((permission) => can(me, permission));
  const [controlling, setControlling] = useState(false);

  const back = (
    <Button size="lg" onPress={onBack}>
      <ArrowLeft size={20} aria-hidden />
      <Trans>Back</Trans>
    </Button>
  );
  if (printer === null) {
    return (
      <div className="flex flex-col items-start gap-4">
        {back}
        <p role={printers.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {printers.data === undefined && !printers.isError ? (
            <Trans>Loading the printer…</Trans>
          ) : (
            <Trans>This printer is not on this screen.</Trans>
          )}
        </p>
      </div>
    );
  }
  const where = placeText(printer.place, places);
  const name = printer.name;
  // The control panel takes the place of the printer screen (printer control spec 12.10).
  if (controlling && canControl) {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center gap-4">
          <Button size="lg" onPress={() => setControlling(false)}>
            <ArrowLeft size={20} aria-hidden />
            <Trans>To the printer</Trans>
          </Button>
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="m-0 font-semibold text-heading [overflow-wrap:anywhere]">
              <Trans>Control: {name}</Trans>
            </h1>
            {where !== null && <span className="text-muted">{where}</span>}
          </div>
          <PrintActions printer={printer} size="lg" />
        </div>
        <FilamentChangeLine printer={printer} size="lg" />
        <LastKnown>
          <Suspense
            fallback={
              <p role="status" className="m-0 text-muted">
                <Trans>Loading…</Trans>
              </p>
            }
          >
            <ControlTab printer={printer} withMacros={false} kiosk />
          </Suspense>
        </LastKnown>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        {back}
        {/* As wide as the name and the mark: a narrow screen wraps the controls, not the name. */}
        <div className="flex min-w-0 flex-auto items-center gap-2">
          <div className="flex min-w-0 flex-col">
            <h1 className="m-0 font-semibold text-heading [overflow-wrap:anywhere]">
              {printer.name}
            </h1>
            {where !== null && <span className="text-muted">{where}</span>}
          </div>
          <FilamentMarkButton printer={printer} />
        </div>
        <InGroupContext.Provider value={true}>
          <ModeSwitch printer={printer} canOperate={canOperate} />
        </InGroupContext.Provider>
        {canControl && (
          <Button size="lg" onPress={() => setControlling(true)}>
            <SettingsAdjust size={20} aria-hidden />
            <Trans>Control</Trans>
          </Button>
        )}
        <PrintActions printer={printer} size="lg" />
      </div>
      <FilamentChangeLine printer={printer} size="lg" />
      <LastKnown>
        {/* By the room of the kiosk's main area (its container, in rem at the kiosk's size): one
            column like a phone; from the desk width, the camera alone on the left, narrower, staying
            in sight while the right column scrolls, the heaters after what waits at the printer and
            before the events; from the wide width, the camera and the heaters on the left as drawn
            (kiosk design 8). */}
        <div className="grid items-start gap-6 @desk:grid-cols-[22rem_minmax(0,1fr)] @wide:grid-cols-[27.5rem_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-6 @wide:row-span-2 @desk:@max-wide:contents">
            <div className="min-w-0 @desk:@max-wide:sticky @desk:@max-wide:top-4 @desk:@max-wide:col-start-1 @desk:@max-wide:row-span-3 @desk:@max-wide:row-start-1">
              <Cameras printer={printer} />
            </div>
            <div className="min-w-0 @desk:@max-wide:col-start-2 @desk:@max-wide:row-start-2">
              <HeatersPanel printer={printer} />
            </div>
          </div>
          <section
            className="flex min-w-0 flex-col gap-6 @desk:col-start-2 @desk:@max-wide:row-start-1"
            aria-label={t`At the printer`}
          >
            <NeedsCheckPanel printer={printer} canOperate={canOperate} />
            <PlateClearPanel printer={printer} canOperate={canOperate} />
            <StrayHeatPanel printer={printer} />
            <PrintPanel printer={printer} now={now} />
            {canOperate && <SpoolCard printer={printer} canOperate={canOperate} />}
          </section>
          <div className="min-w-0 @desk:col-start-2 @desk:@max-wide:row-start-3">
            <RecentEvents printerId={printer.id} now={now} />
          </div>
        </div>
      </LastKnown>
    </div>
  );
}
