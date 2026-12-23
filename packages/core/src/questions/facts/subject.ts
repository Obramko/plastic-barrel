import type { PrinterLogCondition } from '../../health.ts';
import { hidePrivate } from '../../stops/log-end.ts';
import { cutLines, type FactContext, hidden, lasting, line, moment, OUTCOMES } from './common.ts';

/** Characters of the farm's own log of a printer in a question about it. */
const PRINTER_LOG_MAX = 3000;

/** What a printer said, on one line; cleaned before it is cut, so no half of an address stays. */
const said = (text: string, hide: readonly string[]) =>
  line(hidePrivate(line(text, Number.POSITIVE_INFINITY), hide));

/** The events of a printer's log whose subject is no person; a warning's never is. */
const ABOUT_THINGS: ReadonlySet<string> = new Set<PrinterLogCondition>([
  'config_changed',
  'config_unread',
  'file_deleted',
  'needs_check',
  'paused',
  'spool_archived',
  'spool_corrected',
]);

/** What the text needs of an entry of `GET /api/printers/{id}/log`. */
export interface PrinterLogFacts {
  condition: string;
  subject: string | null;
  message: string | null;
  /** `info` is an event; anything else is a warning. */
  severity?: string;
  raisedAt: string;
  clearedAt: string | null;
  failed: boolean;
}

/** Whether an entry's subject may be a person; one this list does not know yet may. */
const mayBePerson = ({ condition, severity }: PrinterLogFacts) =>
  !ABOUT_THINGS.has(condition) && (severity === undefined || severity === 'info');

/**
 * What the farm logged of a printer, newest first. Light commands stay out, since only some people
 * may read what the device said. `hide` names what must not leave the farm, such as people. The log
 * keeps a login as it was then, which `hide` may not know, so a reader without people is told no
 * subject that may be one.
 */
export function printerLogText(
  entries: readonly PrinterLogFacts[],
  ctx: FactContext,
  hide: readonly string[],
): string {
  const lines = entries
    .filter(({ condition }) => condition !== 'light_command')
    .map((entry) => {
      const { condition, subject, message, raisedAt, clearedAt, failed } = entry;
      const ms = clearedAt === null ? 0 : Date.parse(clearedAt) - Date.parse(raisedAt);
      const time =
        clearedAt === null
          ? `since ${moment(raisedAt, ctx)}`
          : `${moment(raisedAt, ctx)}${ms < 60_000 ? '' : `, for ${lasting(ms)}`}`;
      const about =
        subject === null || (hidden(ctx, 'people') && mayBePerson(entry))
          ? ''
          : `, ${said(subject, hide)}`;
      const words = message === null ? '' : `: ${said(message, hide)}`;
      const refused = failed ? ' (the printer refused it)' : '';
      return `- ${time}: ${condition.replaceAll('_', ' ')}${about}${words}${refused}`;
    });
  if (lines.length === 0) return 'Nothing was logged.';
  return cutLines([], lines, ctx.search, PRINTER_LOG_MAX);
}

/** The slicer settings that matter for how a print turns out, of OrcaSlicer's and PrusaSlicer's names. */
const QUALITY_SETTINGS = [
  'filament_type',
  'nozzle_diameter',
  'layer_height',
  'initial_layer_print_height',
  'first_layer_height',
  'line_width',
  'wall_loops',
  'perimeters',
  'nozzle_temperature_initial_layer',
  'nozzle_temperature',
  'first_layer_temperature',
  'temperature',
  'hot_plate_temp_initial_layer',
  'hot_plate_temp',
  'first_layer_bed_temperature',
  'bed_temperature',
  'initial_layer_speed',
  'first_layer_speed',
  'outer_wall_speed',
  'inner_wall_speed',
  'sparse_infill_speed',
  'internal_solid_infill_speed',
  'top_surface_speed',
  'external_perimeter_speed',
  'perimeter_speed',
  'infill_speed',
  'solid_infill_speed',
  'top_solid_infill_speed',
  'filament_max_volumetric_speed',
  'filament_flow_ratio',
  'extrusion_multiplier',
  'enable_pressure_advance',
  'pressure_advance',
  'filament_retraction_length',
  'retraction_length',
  'retract_length',
  'z_hop',
  'sparse_infill_density',
  'sparse_infill_pattern',
  'fill_density',
  'fill_pattern',
  'close_fan_the_first_x_layers',
  'disable_fan_first_layers',
  'fan_min_speed',
  'fan_max_speed',
  'min_fan_speed',
  'max_fan_speed',
  'enable_support',
  'support_material',
  'brim_type',
  'brim_width',
];

/** What is known of one print, from the routes that show it and the run's record. */
export interface PrintDetails {
  /** `GET /api/print-runs/{id}`. */
  run: {
    plate: { name: string; versionNumber: number } | null;
    path: string | null;
    state: string;
    outcome: string | null;
    reason: string | null;
    reachedAt: Readonly<Record<string, string>>;
    createdAt: string;
    yields: Readonly<Record<string, number>>;
    rejects: Readonly<Record<string, number>>;
    spoolChanges: readonly unknown[];
    slots: readonly { manual: { material: string; colour: string } | null }[];
  };
  printedS: number | null;
  /** Seconds at each nozzle target, by tool number and °C. */
  nozzleTargets: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** `GET /api/plate-versions/{id}/settings`; null when not known. */
  settings: {
    slicer: { name: string | null; version: string | null } | null;
    profiles: { print: { name: string | null }; filaments: { name: string | null }[] } | null;
    settings: readonly { key: string; value: string }[] | null;
  } | null;
  partNames: ReadonlyMap<string, string>;
}

function heat({ nozzleTargets }: PrintDetails): string[] {
  const tools = Object.entries(nozzleTargets).flatMap(([tool, targets]) => {
    const held = Object.entries(targets)
      .filter(([target, seconds]) => Number(target) > 0 && seconds >= 30)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([target, seconds]) => `${target} °C for ${lasting(seconds * 1000)}`);
    return held.length === 0 ? [] : [{ tool: Number(tool) + 1, held: held.join(', ') }];
  });
  return tools.map(
    ({ tool, held }) =>
      `${tools.length === 1 ? 'The nozzle' : `Nozzle ${tool}`} was set to ${held}.`,
  );
}

function sliced({ settings }: PrintDetails): string[] {
  if (settings === null) return [];
  const { slicer, profiles } = settings;
  const quoted = (name: string) => `"${line(name, 80)}"`;
  const filaments = (profiles?.filaments ?? []).flatMap(({ name }) => name ?? []);
  const parts = [
    ...(slicer?.name == null ? [] : [`with ${slicer.name} ${slicer.version ?? ''}`.trim()]),
    ...(profiles?.print.name == null ? [] : [`print profile ${quoted(profiles.print.name)}`]),
    ...(filaments.length === 0 ? [] : [`filament profile ${filaments.map(quoted).join(', ')}`]),
  ];
  const values = new Map((settings.settings ?? []).map(({ key, value }) => [key, value]));
  const kept = QUALITY_SETTINGS.flatMap((key) => {
    const value = values.get(key);
    return value === undefined || value === '' ? [] : [`${key} ${line(value, 60)}`];
  });
  return [
    ...(parts.length === 0 ? [] : [`Sliced ${parts.join(', ')}.`]),
    ...(kept.length === 0 ? [] : [`Slicer settings: ${kept.join('; ')}`]),
  ];
}

/** One print: what it was, how it went and what it was sliced with. No order and no customer. */
export function printDetailsText(
  print: PrintDetails,
  ctx: FactContext,
  hide: readonly string[],
): string {
  const { run, printedS, partNames } = print;
  const start = run.reachedAt.printing ?? run.createdAt;
  const end = run.reachedAt.ended;
  const reason = run.reason === null ? '' : `: ${said(run.reason, hide)}`;
  const outcome = OUTCOMES[run.outcome ?? ''] ?? 'ended';
  const manual = run.slots.flatMap(({ manual }) =>
    manual === null ? [] : [`${line(manual.material, 40)}, ${line(manual.colour, 40)}`],
  );
  const changes = run.spoolChanges.length;
  const spools = [
    ...(manual.length === 0 ? [] : [`Filament loaded by hand: ${manual.join('; ')}.`]),
    ...(changes === 0
      ? []
      : [`The spool was changed ${changes} ${changes === 1 ? 'time' : 'times'}.`]),
  ];
  const rejects = Object.entries(run.rejects)
    .filter(([, count]) => count > 0)
    .map(
      ([partId, count]) =>
        `${count} of ${run.yields[partId] ?? count} × ${partNames.get(partId) ?? 'a part'}`,
    );
  return [
    run.plate === null
      ? 'A file without a plate.'
      : `Plate "${line(run.plate.name, 120)}", version ${run.plate.versionNumber}.`,
    `Started ${moment(start, ctx)}, ${
      end === undefined
        ? 'it has not ended yet.'
        : `${outcome} ${moment(end, ctx)} after ${lasting(Date.parse(end) - Date.parse(start))}${reason}`
    }`,
    ...(printedS === null ? [] : [`It printed for ${lasting(printedS * 1000)}, pauses left out.`]),
    ...(spools.length === 0 ? [] : [spools.join(' ')]),
    ...heat(print),
    ...(rejects.length === 0 ? [] : [`Rejected: ${rejects.join(', ')}.`]),
    ...sliced(print),
  ].join('\n');
}
