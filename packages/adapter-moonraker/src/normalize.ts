import type {
  Capability,
  ConnectionState,
  HeaterReading,
  JobState,
  KlippyState,
  PrinterSnapshot,
} from '@plastic-barrel/core';

/** Klipper printer objects as Moonraker reports them: object name → field → value. */
export type ObjectState = Record<string, Record<string, unknown>>;

export interface SnapshotMeta {
  connection: ConnectionState;
  klippy: KlippyState | null;
  stateMessage: string | null;
  /** `max_power` per heater object from the printer config; missing means unknown. */
  heaterMaxPower: Record<string, number>;
  estimatedTotalS: number | null;
}

/** Status updates carry only changed fields, so they are merged field by field. */
export function mergeStatus(state: ObjectState, update: ObjectState): ObjectState {
  const merged: ObjectState = { ...state };
  for (const [name, fields] of Object.entries(update)) {
    merged[name] = { ...(state[name] ?? {}), ...fields };
  }
  return merged;
}

const JOB_STATES: ReadonlySet<string> = new Set([
  'standby',
  'printing',
  'paused',
  'complete',
  'cancelled',
  'error',
]);

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Bed heaters include extra bed zones defined as `heater_generic heater_bed*` (spec 4.10.2). */
export function heaterKind(objectName: string): HeaterReading['kind'] | null {
  if (objectName === 'heater_bed' || objectName.startsWith('heater_generic heater_bed')) {
    return 'bed';
  }
  if (/^extruder\d*$/.test(objectName)) {
    return 'extruder';
  }
  if (objectName.startsWith('heater_generic ')) {
    return 'other';
  }
  return null;
}

export function toSnapshot(status: ObjectState, meta: SnapshotMeta): PrinterSnapshot {
  const printStats = status.print_stats ?? {};
  const rawState = String(printStats.state ?? 'standby');
  const filename =
    typeof printStats.filename === 'string' && printStats.filename !== ''
      ? printStats.filename
      : null;
  const progress = num(status.virtual_sdcard?.progress) ?? num(status.display_status?.progress);

  const heaters: HeaterReading[] = [];
  for (const [id, fields] of Object.entries(status)) {
    const kind = heaterKind(id);
    if (kind === null) continue;
    const maxPower = meta.heaterMaxPower[id] ?? null;
    const rawPower = num(fields.power);
    heaters.push({
      id,
      kind,
      temperature: num(fields.temperature) ?? 0,
      target: num(fields.target) ?? 0,
      power:
        rawPower === null
          ? null
          : maxPower !== null && maxPower > 0
            ? rawPower / maxPower
            : rawPower,
      maxPower,
    });
  }

  return {
    connection: meta.connection,
    klippy: meta.klippy,
    stateMessage: meta.stateMessage,
    job: {
      state: (JOB_STATES.has(rawState) ? rawState : 'standby') as JobState,
      filename,
      progress,
      printDurationS: num(printStats.print_duration),
      estimatedTotalS: meta.estimatedTotalS,
    },
    heaters,
  };
}

/**
 * Capabilities from what the printer exposes: Klipper objects, Moonraker components and config
 * section names (some modules, such as `[respond]`, have no status object).
 */
export function capabilitiesFrom(
  objects: string[],
  components: string[],
  configSections: string[],
): Set<Capability> {
  const capabilities = new Set<Capability>(['status']);
  if (objects.some((name) => heaterKind(name) !== null)) capabilities.add('heater_power');
  if (objects.includes('exclude_object')) capabilities.add('exclude_object');
  if (objects.some((name) => name.startsWith('filament_switch_sensor ')))
    capabilities.add('filament_sensor');
  if (objects.some((name) => name.startsWith('filament_motion_sensor '))) {
    capabilities.add('filament_motion_sensor');
  }
  if (configSections.includes('respond')) capabilities.add('console_respond');
  if (components.includes('webcam')) capabilities.add('webcams');
  if (components.includes('spoolman')) capabilities.add('spoolman');
  return capabilities;
}
