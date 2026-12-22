import { CheckmarkOutline, CircleDash, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { sensorHead } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { Panel } from './panels.tsx';

type FilamentSensor = PrinterView['snapshot']['filamentSensors'][number];

function useSensorLook() {
  const { t } = useLingui();
  return (sensor: FilamentSensor) =>
    !sensor.enabled
      ? // An off sensor's reading says nothing (spec 4.10.7); only that it is off is shown.
        { label: t`Sensor off`, icon: CircleDash, tone: 'text-muted' }
      : sensor.filamentDetected
        ? { label: t`Filament present`, icon: CheckmarkOutline, tone: 'text-done' }
        : sensor.kind === 'motion'
          ? { label: t`Filament not moving`, icon: WarningAlt, tone: 'text-check' }
          : { label: t`No filament`, icon: WarningAlt, tone: 'text-check' };
}

/**
 * Whether each filament sensor of the printer sees filament (spec 4.5.10). A printer without
 * sensors shows nothing.
 */
export function FilamentSensorsPanel({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const look = useSensorLook();
  const sensors = printer.snapshot.filamentSensors;
  if (sensors.length === 0) return null;
  return (
    <Panel title={sensors.length === 1 ? t`Filament sensor` : t`Filament sensors`}>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {sensors.map((sensor) => {
          const { label, icon, tone } = look(sensor);
          const head = sensorHead(printer, sensor.name);
          return (
            // Klipper allows one sensor per name across both kinds, so the name is a key.
            <li key={sensor.name} className="flex items-baseline justify-between gap-4">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 break-all">{sensor.name}</span>
                {head !== null && <span className="text-muted">{`T${head}`}</span>}
              </span>
              <StatusMark icon={icon} tone={tone} label={label} truncate={false} />
            </li>
          );
        })}
      </ul>
      <FarmConfigNote printer={printer} />
    </Panel>
  );
}

/**
 * The switch sensors a runout length does not apply to, as they run G-code of their own (F213 design
 * 4.3). Where the farm's file stands shows in the Klipper config panel.
 */
function FarmConfigNote({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const config = printer.farmConfig ?? null;
  const runout = (config?.items ?? []).some((item) => item.kind === 'runout');
  if (config === null || !runout || config.leftAlone.length === 0) return null;
  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-rule pt-3 text-body">
      {config.leftAlone.map((name) => (
        <p key={name} className="m-0 text-muted">
          {t`${name} runs G-code of its own on a runout; the length does not apply to it.`}
        </p>
      ))}
    </div>
  );
}
