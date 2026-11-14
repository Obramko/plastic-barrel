import { describe, expect, it } from 'vitest';
import { markerLine } from './gcode-mark.ts';
import {
  actionFromConsole,
  confirmsStart,
  formatThumbnailList,
  macroName,
  macrosText,
  macroText,
  SERVICE_ACTIONS,
  serviceActionNamed,
  serviceFileCommands,
  serviceFileName,
  serviceThumbnailLabel,
  startConfirmMacroText,
} from './service-files.ts';

describe('formatThumbnailList', () => {
  it('writes sizes in the form a slicer does', () => {
    expect(
      formatThumbnailList([
        { width: 48, height: 48, format: 'PNG' },
        { width: 220, height: 124, format: 'QOI' },
      ]),
    ).toBe('48x48/PNG,220x124/QOI');
  });

  it('gives nothing for no sizes or a size the settings would refuse', () => {
    expect(formatThumbnailList([])).toBe('');
    expect(formatThumbnailList([{ width: 2000, height: 2000, format: 'PNG' }])).toBe('');
  });
});

describe('service file names', () => {
  it('are in the farm language', () => {
    expect(SERVICE_ACTIONS.map((action) => serviceFileName(action, 'en'))).toEqual([
      'Cleared.gcode',
      'Cleared, all rejected.gcode',
      'Cleared, some rejected.gcode',
      'Cleared, repeat.gcode',
      'Spool replaced.gcode',
      'Repair.gcode',
    ]);
    expect(SERVICE_ACTIONS.map((action) => serviceFileName(action, 'uk'))).toEqual([
      'Знято.gcode',
      'Усе в брак.gcode',
      'Частковий брак.gcode',
      'Знято, повтор.gcode',
      'Котушку замінено.gcode',
      'Ремонт.gcode',
    ]);
  });

  it('are transliterated for a printer that takes no UTF-8 in file names', () => {
    expect(SERVICE_ACTIONS.map((action) => serviceFileName(action, 'uk', false))).toEqual([
      'Zniato.gcode',
      'Use v brak.gcode',
      'Chastkovyi brak.gcode',
      'Zniato, povtor.gcode',
      'Kotushku zamineno.gcode',
      'Remont.gcode',
    ]);
    expect(serviceFileName('cleared_repeat', 'en', false)).toBe('Cleared, repeat.gcode');
  });

  it('are recognised in either language, with UTF-8 or transliterated', () => {
    expect(serviceActionNamed('Cleared, repeat.gcode')).toBe('cleared_repeat');
    expect(serviceActionNamed('Котушку замінено.gcode')).toBe('spool_replaced');
    expect(serviceActionNamed('Kotushku zamineno.gcode')).toBe('spool_replaced');
    expect(serviceActionNamed('Zniato.gcode')).toBe('cleared');
    expect(serviceActionNamed('Laser mouse.gcode')).toBeUndefined();
  });

  it('keep the labels of the thumbnails in the farm language', () => {
    expect(serviceThumbnailLabel('cleared_all_rejected', 'en')).toBe('All rejected');
    expect(serviceThumbnailLabel('cleared_some_rejected', 'uk')).toBe('Частковий брак');
    expect(serviceThumbnailLabel('repair', 'en')).toBe('Repair');
    expect(serviceThumbnailLabel('repair', 'uk')).toBe('Ремонт');
  });

  it('are all different, so no file replaces another', () => {
    for (const language of ['en', 'uk'] as const) {
      for (const utf8 of [true, false]) {
        const names = SERVICE_ACTIONS.map((action) => serviceFileName(action, language, utf8));
        expect(new Set(names).size).toBe(SERVICE_ACTIONS.length);
      }
    }
  });

  it('hold a comment and a dwell of one second (G4 takes milliseconds), after the thumbnails', () => {
    for (const action of SERVICE_ACTIONS) {
      const text = serviceFileCommands(action);
      expect(text.split('\n')[0]).toMatch(/^; plastic-barrel service file/);
      expect(text.trimEnd().endsWith('G4 P1000')).toBe(true);
    }
  });
});

describe('service macros', () => {
  it('are named PB_ and the action', () => {
    expect(SERVICE_ACTIONS.map(macroName)).toEqual([
      'PB_CLEARED',
      'PB_CLEARED_ALL_REJECTED',
      'PB_CLEARED_SOME_REJECTED',
      'PB_CLEARED_REPEAT',
      'PB_SPOOL_REPLACED',
      'PB_REPAIR',
    ]);
  });

  it('only write the console line of their action', () => {
    expect(macroText('cleared_repeat')).toBe(
      [
        '[gcode_macro PB_CLEARED_REPEAT]',
        'description: Tell the plastic-barrel manager: cleared repeat',
        'gcode:',
        '  {action_respond_info("action:plastic_barrel_cleared_repeat")}',
        '',
      ].join('\n'),
    );
    expect(macroText('repair')).toContain('[gcode_macro PB_REPAIR]');
    expect(macroText('repair')).toContain('{action_respond_info("action:plastic_barrel_repair")}');
    expect(macrosText().match(/\[gcode_macro /g)).toHaveLength(7);
    expect(macrosText()).toContain(startConfirmMacroText());
  });
});

describe('the start confirmation macro', () => {
  it('only writes its console line', () => {
    expect(startConfirmMacroText()).toBe(
      [
        '[gcode_macro PB_START_CONFIRM]',
        'description: Tell the plastic-barrel manager: start the plate that waits for a confirmation',
        'gcode:',
        '  {action_respond_info("action:plastic_barrel_start_confirm")}',
        '',
      ].join('\n'),
    );
  });

  it('is read from the console, and no service action is', () => {
    expect(confirmsStart('// action:plastic_barrel_start_confirm')).toBe(true);
    expect(confirmsStart('action:plastic_barrel_start_confirm ')).toBe(true);
    expect(confirmsStart('// action:plastic_barrel_start_confirmed')).toBe(false);
    expect(confirmsStart('// action:plastic_barrel_cleared')).toBe(false);
    expect(confirmsStart('PB_START_CONFIRM')).toBe(false);
    expect(actionFromConsole('// action:plastic_barrel_start_confirm')).toBeNull();
  });
});

describe('actionFromConsole', () => {
  it('reads the line each macro writes, with or without the slashes Klipper puts in front', () => {
    for (const action of SERVICE_ACTIONS) {
      expect(actionFromConsole(`// action:plastic_barrel_${action}`)).toBe(action);
      expect(actionFromConsole(`action:plastic_barrel_${action}`)).toBe(action);
    }
  });

  it('does not take a longer name for a shorter one', () => {
    expect(actionFromConsole('// action:plastic_barrel_cleared_repeat')).toBe('cleared_repeat');
    expect(actionFromConsole('// action:plastic_barrel_cleared_and_more')).toBeNull();
  });

  it('ignores the version marker, other lines and the command that makes the line', () => {
    const id = '4b8f3a52-0c3d-4c5e-9d39-6a1d6f0f2b11';
    expect(actionFromConsole(`// action:plastic_barrel_version ${id}`)).toBeNull();
    expect(actionFromConsole(markerLine(id))).toBeNull();
    expect(actionFromConsole('PB_CLEARED')).toBeNull();
    expect(actionFromConsole('RESPOND MSG="action:plastic_barrel_cleared"')).toBeNull();
    expect(actionFromConsole('// purr')).toBeNull();
  });
});
