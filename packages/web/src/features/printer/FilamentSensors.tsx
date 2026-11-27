import { CheckmarkOutline, CircleDash, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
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
          return (
            // Klipper allows one sensor per name across both kinds, so the name is a key.
            <li key={sensor.name} className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 break-all">{sensor.name}</span>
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
 * Where the farm's `plastic-barrel.cfg` stands while the printer's runout length needs it (F213
 * design 3.4): the line `printer.cfg` lacks, or the restart Klipper needs. The restart itself is the
 * header's "Restart after the print"; the farm never restarts a printer by itself.
 */
function FarmConfigNote({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const config = printer.farmConfig ?? null;
  if (config === null || (!config.needed && config.state !== 'restart_needed')) return null;
  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-rule pt-3 text-body">
      {config.state === 'not_included' && (
        <>
          <StatusMark
            icon={WarningAlt}
            tone="text-check"
            label={t`The printer does not print on after a runout yet.`}
            truncate={false}
          />
          <p className="m-0 text-muted">
            {t`Add this line once, at the very end of printer.cfg, before the SAVE_CONFIG block, and restart Klipper:`}
          </p>
          <code className="mono [overflow-wrap:anywhere]">[include plastic-barrel.cfg]</code>
        </>
      )}
      {config.state === 'restart_needed' && (
        <StatusMark
          icon={WarningAlt}
          tone="text-check"
          label={t`plastic-barrel.cfg changed. Restart Klipper to apply it: Restart after the print, in the menu at the top.`}
          truncate={false}
        />
      )}
      {config.state === 'up_to_date' && (
        <StatusMark
          icon={CheckmarkOutline}
          tone="text-done"
          label={t`Prints on after a runout, then pauses.`}
          truncate={false}
        />
      )}
      {config.leftAlone.map((name) => (
        <p key={name} className="m-0 text-muted">
          {t`${name} runs G-code of its own on a runout; the length does not apply to it.`}
        </p>
      ))}
    </div>
  );
}
