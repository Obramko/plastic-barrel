/**
 * Printer quirks the farm knows (F213 design 7.2): things one kind of printer does that the farm has
 * to know about. A quirk is on only because a person ticked its setting on a model, a profile or a
 * printer; the farm never turns one on because it finds a macro or a variable of a known name. A
 * quirk can carry sections for `plastic-barrel.cfg`; those go only to a printer whose config passes
 * the quirk's checks, so a quirk ticked for the wrong model never stops Klipper from starting.
 */
import type { SettingKey } from '../settings.ts';
import type { MergedKlipperConfig } from './overrides.ts';
import type { KlipperSection } from './text.ts';

/** The on/off setting of a quirk. */
export type QuirkSetting = Extract<SettingKey, `quirk${string}`>;

/** The group a quirk shows in: a vendor and series, a device, a home-made add-on. */
export type QuirkGroup = 'creality-k1';

/** An option of a stock section that must read as one of `values` before the farm overrides it. */
export interface StockOption {
  section: string;
  option: string;
  /** The texts it may have, each compared with its lines trimmed. */
  values: readonly string[];
}

export interface PrinterQuirk {
  id: string;
  setting: QuirkSetting;
  group: QuirkGroup;
  /** The sections the quirk changes; the printer's config must have each of them. */
  needs: readonly string[];
  /** Stock options that must read as expected, so an override drops nothing a firmware added. */
  stock: readonly StockOption[];
  /** What the quirk writes into the farm's file; none for a quirk that only changes the farm. */
  sections: readonly KlipperSection[];
}

function section(name: string, options: Record<string, string>): KlipperSection {
  return {
    name,
    options: Object.entries(options).map(([option, value]) => ({
      name: option,
      value,
      multiline: value.includes('\n'),
    })),
  };
}

/**
 * The stock macros of a Creality K1-series printer that prepare a print from its screen (F139), as
 * its `gcode_macro.cfg` has them: `PRINT_PREPARED` marks the preparation for the next `START_PRINT`,
 * whose `prepare` variable then skips the homing, the nozzle wipe and the bed mesh.
 */
export const K1_PREPARATION_MACROS = {
  startPrintPrepare: '0',
  printPrepared:
    'SET_GCODE_VARIABLE MACRO=START_PRINT VARIABLE=prepare VALUE=1\n{action_respond_info("print prepared")}',
  printPrepareClear: 'SET_GCODE_VARIABLE MACRO=START_PRINT VARIABLE=prepare VALUE=0',
} as const;

/** The delayed G-code that forgets a preparation no print used (F213 design 7.10). */
export const FORGET_PREPARATION = '_PB_FORGET_PREPARATION';

/** How long after a preparation Klipper forgets it, in seconds. */
export const FORGET_PREPARATION_S = 180;

/** `PRINT_PREPARED` as the farm overrides it: the stock lines, then the timer that forgets. */
const PRINT_PREPARED_WITH_TIMER = `${K1_PREPARATION_MACROS.printPrepared}\nUPDATE_DELAYED_GCODE ID=${FORGET_PREPARATION} DURATION=${FORGET_PREPARATION_S}`;

/** The quirks in the order the file holds them. */
export const PRINTER_QUIRKS: readonly PrinterQuirk[] = [
  {
    // A K1-series printer with Helper Script drives its mainboard fan (PB2) from the hotend fan's
    // multi_pin and from Helper Script's soc_fan. The hotend fan switches it off as the nozzle cools
    // and soc_fan never switches it back on, so at the next start the screen's fan check sees it
    // stopped and pauses the print. PB2 goes to soc_fan alone, which runs it from 30 °C, and the
    // check waits one second instead of its default.
    id: 'boardFan',
    setting: 'quirkBoardFan',
    group: 'creality-k1',
    needs: ['multi_pin heater_fans', 'temperature_fan soc_fan', 'fan_feedback'],
    stock: [],
    sections: [
      section('multi_pin heater_fans', { pins: 'nozzle_mcu:PB5' }),
      section('temperature_fan soc_fan', { target_temp: '30.0' }),
      section('fan_feedback', { print_delay_time: '1', current_delay_time: '1' }),
    ],
  },
  {
    // A K1-series screen prepares every file a person starts on it, "Cleared" and "Cleared, repeat"
    // included: it heats and wipes, and PRINT_PREPARED sets START_PRINT's `prepare` to 1 so the
    // next START_PRINT skips its homing, wipe and bed mesh. With the quirk the farm starts its next
    // print over that heat (F139, P6h), and Klipper forgets a preparation no print used after three minutes, even with the farm down or
    // a print started elsewhere (F213 design 7.10).
    id: 'screenPrepares',
    setting: 'quirkScreenPrepares',
    group: 'creality-k1',
    needs: [
      'gcode_macro START_PRINT',
      'gcode_macro PRINT_PREPARED',
      'gcode_macro PRINT_PREPARE_CLEAR',
    ],
    stock: [
      {
        section: 'gcode_macro START_PRINT',
        option: 'variable_prepare',
        values: [K1_PREPARATION_MACROS.startPrintPrepare],
      },
      {
        section: 'gcode_macro PRINT_PREPARED',
        option: 'gcode',
        values: [K1_PREPARATION_MACROS.printPrepared, PRINT_PREPARED_WITH_TIMER],
      },
      {
        section: 'gcode_macro PRINT_PREPARE_CLEAR',
        option: 'gcode',
        values: [K1_PREPARATION_MACROS.printPrepareClear],
      },
    ],
    sections: [
      section('gcode_macro PRINT_PREPARED', { gcode: `\n${PRINT_PREPARED_WITH_TIMER}` }),
      section(`delayed_gcode ${FORGET_PREPARATION}`, { gcode: '\nPRINT_PREPARE_CLEAR' }),
    ],
  },
];

/** The quirk with this setting. */
export function quirkOf(setting: QuirkSetting): PrinterQuirk | undefined {
  return PRINTER_QUIRKS.find((quirk) => quirk.setting === setting);
}

/** A quirk's sections as Klipper config text; a multi-line value goes on indented lines. */
export function quirkConfigText(quirk: PrinterQuirk): string {
  return quirk.sections
    .map((part) => {
      const options = part.options.map((option) =>
        option.multiline
          ? `${option.name}:${option.value
              .split('\n')
              .map((line, index) => (index === 0 ? (line === '' ? '' : ` ${line}`) : `\n  ${line}`))
              .join('')}\n`
          : `${option.name}: ${option.value}\n`,
      );
      return `[${part.name}]\n${options.join('')}`;
    })
    .join('\n');
}

/** A quirk that is on but whose sections wait for what the printer's config lacks. */
export interface HeldBackQuirk {
  quirk: PrinterQuirk;
  /** The sections it lacks. */
  missing: string[];
  /** The stock macros or sections whose option reads otherwise than the quirk expects. */
  differs: string[];
}

/** Lines trimmed and blank ones dropped, so indentation does not count. */
function lines(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * The quirks that are on and carry sections, split by whether the printer's merged config passes
 * their checks: every section they change is there and every stock option reads as expected.
 */
export function quirksFor(
  isOn: (setting: QuirkSetting) => boolean,
  config: MergedKlipperConfig,
  quirks: readonly PrinterQuirk[] = PRINTER_QUIRKS,
): { applied: PrinterQuirk[]; heldBack: HeldBackQuirk[] } {
  const byName = new Map(
    Object.entries(config).map(([name, options]) => [name.trim().toLowerCase(), options]),
  );
  const applied: PrinterQuirk[] = [];
  const heldBack: HeldBackQuirk[] = [];
  for (const quirk of quirks) {
    if (!isOn(quirk.setting) || quirk.sections.length === 0) continue;
    const missing = quirk.needs.filter((name) => !byName.has(name.toLowerCase()));
    const differs: string[] = [];
    for (const stock of quirk.stock) {
      const options = byName.get(stock.section.toLowerCase());
      if (options === undefined) continue;
      const value = options[stock.option];
      const reads = typeof value === 'string' ? lines(value) : null;
      if (reads === null || !stock.values.some((expected) => lines(expected) === reads)) {
        if (!differs.includes(stock.section)) differs.push(stock.section);
      }
    }
    if (missing.length === 0 && differs.length === 0) applied.push(quirk);
    else heldBack.push({ quirk, missing, differs });
  }
  return { applied, heldBack };
}
