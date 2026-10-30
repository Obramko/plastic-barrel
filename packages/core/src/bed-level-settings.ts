import { DEFAULT_MEASUREMENT_COMMAND, parseMeasurementCommand } from './bed-command.ts';
import { type BedLimits, resolveBedLimits } from './bed-level.ts';
import type { Settings } from './settings.ts';

/** The settings of the bed level check (bed level spec 7.3), all set along the catalog scale. */
export type BedSettingKey =
  | 'bedCheck'
  | 'bedAutoMeasure'
  | 'bedLimitMm'
  | 'bedQuickLimitMm'
  | 'bedIntervalDays'
  | 'bedForceDays'
  | 'bedTempC'
  | 'bedNoPlateTempC'
  | 'bedSoakHeightMm'
  | 'bedSoakMin'
  | 'bedNozzleTempC'
  | 'bedCommand';

export const BED_SETTING_KEYS: readonly BedSettingKey[] = [
  'bedCheck',
  'bedAutoMeasure',
  'bedLimitMm',
  'bedQuickLimitMm',
  'bedIntervalDays',
  'bedForceDays',
  'bedTempC',
  'bedNoPlateTempC',
  'bedSoakHeightMm',
  'bedSoakMin',
  'bedNozzleTempC',
  'bedCommand',
];

/** What applies to one printer's bed level check, with the "0 means unset" values turned into null. */
export interface BedLevelSettings {
  checkOn: boolean;
  /** Automatic measurement exists only while the check is on (bed level spec 5.1). */
  autoOn: boolean;
  limits: BedLimits;
  intervalDays: number;
  /** Null when no controlled measurement is forced. */
  forceDays: number | null;
  /** Null when the measurement takes the temperature of the next plate. */
  tempC: number | null;
  noPlateTempC: number;
  soakHeightMm: number;
  soakMin: number;
  /** Null when the nozzle stays cold. */
  nozzleTempC: number | null;
  /** The lines of the measurement command. */
  command: string[];
}

export function bedLevelSettingsOf(values: Pick<Settings, BedSettingKey>): BedLevelSettings {
  const checkOn = values.bedCheck === 'on';
  const parsed = parseMeasurementCommand(values.bedCommand);
  // Stored values are validated on the way in, so the fallback is only a safety net.
  const command = parsed.ok ? parsed.lines : parseDefaultCommand();
  return {
    checkOn,
    autoOn: checkOn && values.bedAutoMeasure === 'on',
    limits: resolveBedLimits(values),
    intervalDays: values.bedIntervalDays,
    forceDays: values.bedForceDays > 0 ? values.bedForceDays : null,
    tempC: values.bedTempC > 0 ? values.bedTempC : null,
    noPlateTempC: values.bedNoPlateTempC,
    soakHeightMm: values.bedSoakHeightMm,
    soakMin: values.bedSoakMin,
    nozzleTempC: values.bedNozzleTempC > 0 ? values.bedNozzleTempC : null,
    command,
  };
}

function parseDefaultCommand(): string[] {
  const parsed = parseMeasurementCommand(DEFAULT_MEASUREMENT_COMMAND);
  return parsed.ok ? parsed.lines : [DEFAULT_MEASUREMENT_COMMAND];
}
