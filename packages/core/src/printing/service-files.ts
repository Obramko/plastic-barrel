/**
 * What a service file or macro tells the manager happened at a printer: a plate cleared with an
 * outcome, a spool replaced, or a printer sent to repair (M2c ruling R9, R10). The names are the
 * ones the farm raises on `serviceAction`.
 */
export const SERVICE_ACTIONS = [
  'cleared',
  'cleared_all_rejected',
  'cleared_some_rejected',
  'cleared_repeat',
  'spool_replaced',
  'repair',
] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

import { transliterate } from './transliterate.ts';

/** The farm languages a service file is named and labelled in. */
type ServiceLanguage = 'en' | 'uk';

const FILE_NAMES: Record<ServiceAction, Record<ServiceLanguage, string>> = {
  cleared: { en: 'Cleared', uk: 'Знято' },
  cleared_all_rejected: { en: 'Cleared, all rejected', uk: 'Усе в брак' },
  cleared_some_rejected: { en: 'Cleared, some rejected', uk: 'Частковий брак' },
  cleared_repeat: { en: 'Cleared, repeat', uk: 'Знято, повтор' },
  spool_replaced: { en: 'Spool replaced', uk: 'Котушку замінено' },
  repair: { en: 'Repair', uk: 'Ремонт' },
};

const THUMBNAIL_LABELS: Record<ServiceAction, Record<ServiceLanguage, string>> = {
  cleared: { en: 'Cleared', uk: 'Знято' },
  cleared_all_rejected: { en: 'All rejected', uk: 'Усе в брак' },
  cleared_some_rejected: { en: 'Some rejected', uk: 'Частковий брак' },
  cleared_repeat: { en: 'Cleared, repeat', uk: 'Знято, повтор' },
  spool_replaced: { en: 'Spool replaced', uk: 'Котушку замінено' },
  repair: { en: 'Repair', uk: 'Ремонт' },
};

/**
 * The name of a service file in the printer's `gcodes` root, in the farm's language, such as
 * `Cleared.gcode` or `Знято.gcode` (M2c spec 5.1). A printer without UTF-8 in file names gets it
 * transliterated, as it gets the paths of prints (M2b spec 3.1): `Zniato.gcode`.
 */
export function serviceFileName(
  action: ServiceAction,
  language: ServiceLanguage,
  utf8 = true,
): string {
  const name = `${FILE_NAMES[action][language]}.gcode`;
  return utf8 ? name : transliterate(name);
}

/**
 * The action of the service file with this name in the root of a printer's `gcodes`, in either
 * farm language and with or without UTF-8, or undefined for any other file. Only a name: whether
 * the manager put the file there is for the records to say.
 */
export function serviceActionNamed(path: string): ServiceAction | undefined {
  return SERVICE_ACTIONS.find((action) =>
    (['en', 'uk'] as const).some((language) =>
      [true, false].some((utf8) => serviceFileName(action, language, utf8) === path),
    ),
  );
}

/** The words under the glyph of a service file's thumbnail, in the farm's language (spec 5.4). */
export function serviceThumbnailLabel(action: ServiceAction, language: ServiceLanguage): string {
  return THUMBNAIL_LABELS[action][language];
}

/**
 * What a service file says about itself in a comment, and does: it dwells one second (`G4 P1000`:
 * Klipper's P is in milliseconds), so Moonraker has a job to report and the printer's screen shows
 * the thumbnail (M2c ruling R9). The thumbnails go before it.
 */
export function serviceFileCommands(action: ServiceAction): string {
  const what: Record<ServiceAction, string> = {
    cleared: 'tells the manager the plate is cleared',
    cleared_all_rejected: 'tells the manager the plate is cleared and every part on it is rejected',
    cleared_some_rejected:
      'tells the manager the plate is cleared and some parts on it are rejected',
    cleared_repeat: 'tells the manager the plate is cleared and asks it to print the plate again',
    spool_replaced: 'tells the manager a new, full spool of the same filament was put on',
    repair: 'puts the printer out of service; it comes back only from the app',
  };
  return `; plastic-barrel service file: printing it ${what[action]}.\n; It moves nothing and heats nothing.\nG4 P1000\n`;
}

/** The Klipper macro name of an action, such as `PB_CLEARED_REPEAT` (M2c ruling R10). */
export function macroName(action: ServiceAction): string {
  return `PB_${action.toUpperCase()}`;
}

/**
 * The text of one Klipper macro that only writes a line to the console, which the manager reads
 * (M2c ruling R10). It holds no secret and changes nothing on the printer.
 */
export function macroText(action: ServiceAction): string {
  return [
    `[gcode_macro ${macroName(action)}]`,
    `description: Tell the plastic-barrel manager: ${action.replaceAll('_', ' ')}`,
    'gcode:',
    `  {action_respond_info("action:plastic_barrel_${action}")}`,
    '',
  ].join('\n');
}

/**
 * The text of the macro that confirms the start the scheduler waits for on the printer (M3 plan
 * Task 7.6). It is no service action: no file stands for it, and it acts on nothing but the
 * reserved start. Whatever the start waits for, it confirms it for this print only.
 */
export function startConfirmMacroText(): string {
  return [
    '[gcode_macro PB_START_CONFIRM]',
    'description: Tell the plastic-barrel manager: start the plate that waits for a confirmation',
    'gcode:',
    '  {action_respond_info("action:plastic_barrel_start_confirm")}',
    '',
  ].join('\n');
}

/** The text of all the macros, for a person to copy into the printer's configuration. */
export function macrosText(): string {
  return [...SERVICE_ACTIONS.map(macroText), startConfirmMacroText()].join('\n');
}

const CONSOLE_ACTION = /^(?:\/\/\s*)?action:plastic_barrel_([a-z_]+)\s*$/;

/**
 * The action a console line reports (M2c ruling R10): the line a macro of `macroText` writes, with
 * or without Klipper's `//` in front. Null for any other line, the version marker included.
 */
export function actionFromConsole(line: string): ServiceAction | null {
  const name = CONSOLE_ACTION.exec(line.trim())?.[1];
  return SERVICE_ACTIONS.find((action) => action === name) ?? null;
}

/** Whether a console line is the one `PB_START_CONFIRM` writes, with or without Klipper's `//`. */
export function confirmsStart(line: string): boolean {
  return CONSOLE_ACTION.exec(line.trim())?.[1] === 'start_confirm';
}

/** One item of a thumbnail list: width, height and format, such as `32x32/PNG`. */
const THUMBNAIL_ITEM = /^([1-9][0-9]{0,3})x([1-9][0-9]{0,3})\/[A-Za-z0-9]+$/;

/** The largest side of a service thumbnail, in pixels. */
const THUMBNAIL_MAX_SIDE = 1024;

/**
 * Whether the text is a list of thumbnails in the form a slicer writes it: items of `WxH/FORMAT`
 * separated by commas, each side from 1 to 1024 pixels, as in `32x32/PNG,300x300/PNG`.
 */
export function checkThumbnailList(value: string): boolean {
  if (value === '') return false;
  return value.split(',').every((item) => {
    const match = THUMBNAIL_ITEM.exec(item);
    if (match === null) return false;
    return Number(match[1]) <= THUMBNAIL_MAX_SIDE && Number(match[2]) <= THUMBNAIL_MAX_SIDE;
  });
}

/**
 * A thumbnail list in the form a slicer writes it, such as `48x48/PNG,300x300/PNG`, from sizes
 * read out of a file. Empty when there are none or one is not a size the list allows.
 */
export function formatThumbnailList(
  sizes: ReadonlyArray<{ width: number; height: number; format: string }>,
): string {
  const value = sizes.map((size) => `${size.width}x${size.height}/${size.format}`).join(',');
  return checkThumbnailList(value) ? value : '';
}
