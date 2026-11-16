import { describe, expect, it } from 'vitest';
import { printRun } from '../../test/fixtures.ts';
import { runFileTitle } from './runPlate.ts';
import { runTitle } from './useOpenRuns.ts';

const ONE_OFF = '00000000-0000-4000-8000-0000000f0001';
const oneOff = (path: string) =>
  printRun({ versionId: null, plate: null, uploadId: ONE_OFF, uploadKept: true, path });

describe('the title of a run', () => {
  it('is the plate’s name for a plate', () => {
    expect(runTitle(printRun())).toBe('Laser mice');
  });

  it('is a one-off file’s name without its folder and .gcode', () => {
    expect(runTitle(oneOff('One-off/Keychain cat.gcode'))).toBe('Keychain cat');
  });

  it('drops .bgcode from a one-off file too', () => {
    expect(runTitle(oneOff('One-off/Keychain cat.bgcode'))).toBe('Keychain cat');
    expect(runFileTitle(oneOff('One-off/Keychain cat.BGCODE'))).toBe('Keychain cat');
  });

  it('keeps the whole name of a printer’s own file', () => {
    const own = printRun({ versionId: null, plate: null, path: 'tests/calibration-cube.gcode' });
    expect(runTitle(own)).toBe('calibration-cube.gcode');
  });

  it('is null for a run that names neither', () => {
    expect(runTitle(printRun({ plate: null, path: null }))).toBeNull();
  });
});
