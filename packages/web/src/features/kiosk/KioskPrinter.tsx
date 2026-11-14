import { ArrowLeft } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import { placesQuery, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { placeText } from '../farm/position.ts';
import { Cameras } from '../printer/Cameras.tsx';
import { EmergencyStop } from '../printer/EmergencyStop.tsx';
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

export interface KioskPrinterProps {
  printerId: string;
  /** Goes back to the page the person came from. */
  onBack: () => void;
}

/**
 * One printer on a kiosk (kiosk design, section 8): Back, the name and place, the mode; the camera
 * and the heaters on the left; on the right what to do at the printer, the print and recent events.
 * No System tab and no settings.
 */
export function KioskPrinter({ printerId, onBack }: KioskPrinterProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const now = useNow();
  const printers = useQuery(printersQuery(api));
  const places = useQuery(placesQuery(api)).data ?? [];
  const printer = printers.data?.find((item) => item.id === printerId) ?? null;
  const canOperate = me != null && can(me, 'printers.operate');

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
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        {back}
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="m-0 font-semibold text-heading [overflow-wrap:anywhere]">
            {printer.name}
          </h1>
          {where !== null && <span className="text-muted">{where}</span>}
        </div>
        <InGroupContext.Provider value={true}>
          <ModeSwitch printer={printer} canOperate={canOperate} />
        </InGroupContext.Provider>
        {canOperate && <EmergencyStop printer={printer} size="lg" />}
      </div>
      <LastKnown>
        <div className="grid items-start gap-6 desk:grid-cols-[27.5rem_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-6">
            <Cameras printer={printer} />
            <HeatersPanel printer={printer} />
          </div>
          <section className="flex min-w-0 flex-col gap-6" aria-label={t`At the printer`}>
            <NeedsCheckPanel printer={printer} canOperate={canOperate} />
            <PlateClearPanel printer={printer} canOperate={canOperate} />
            <StrayHeatPanel printer={printer} />
            <PrintPanel printer={printer} now={now} />
            {canOperate && <SpoolCard printer={printer} canOperate={canOperate} />}
            <RecentEvents printerId={printer.id} now={now} />
          </section>
        </div>
      </LastKnown>
    </div>
  );
}
