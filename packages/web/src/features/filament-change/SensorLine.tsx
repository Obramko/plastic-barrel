import { CheckmarkOutline, CircleDash, ConnectionSignalOff } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { sensorsOf } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';

/**
 * What the filament sensors of the head being changed see right now, so a person watches the filament
 * leave and arrive. No filament is no alarm here: half of the change it is what should be. Nothing for
 * a head without a sensor, or with one that only sees filament move, which is silent with no print.
 */
export function SensorLine({ printer, tool }: { printer: PrinterView; tool: number }) {
  const { t } = useLingui();
  const sensors = sensorsOf(printer, [tool]).filter(({ kind }) => kind === 'switch');
  if (sensors.length === 0) return null;
  const { connection, klippy } = printer.snapshot;
  const answers = connection === 'online' && klippy === 'ready';
  return (
    <div role="status" className="flex flex-col gap-1">
      {sensors.map(({ name, enabled, filamentDetected }) => {
        const look = !answers
          ? { icon: ConnectionSignalOff, tone: 'text-muted', label: t`No connection` }
          : !enabled
            ? { icon: CircleDash, tone: 'text-muted', label: t`Sensor off` }
            : filamentDetected
              ? { icon: CheckmarkOutline, tone: 'text-done', label: t`Filament present` }
              : { icon: CircleDash, tone: 'text-text', label: t`No filament` };
        return (
          <p key={name} className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-muted [overflow-wrap:anywhere]">
              {sensors.length === 1 ? <Trans>Filament sensor</Trans> : name}
            </span>
            <StatusMark {...look} truncate={false} />
          </p>
        );
      })}
    </div>
  );
}
