import { describe, expect, it } from 'vitest';
import { LANGUAGES } from '../settings.ts';
import { recogniseStop, STOP_CAUSES, type StopCause } from './cause.ts';
import { stopText } from './texts.ts';

const stop = (cause: StopCause, subject: string | null = null) => ({ cause, subject, line: '' });

describe('stopText', () => {
  it.each(LANGUAGES.flatMap((language) => STOP_CAUSES.map((cause) => [language, cause] as const)))(
    'explains in %s: %s',
    (language, cause) => {
      const text = stopText(stop(cause), [], language);
      expect(text.what).not.toBe('');
      expect(text.checks.length).toBeGreaterThanOrEqual(1);
      expect(text.checks.length).toBeLessThanOrEqual(3);
      expect([text.what, ...text.checks].join(' ')).not.toMatch(
        /FIRMWARE_RESTART|MCU|webhooks|undefined/,
      );
    },
  );

  it('names what the message names', () => {
    const heater = (name: string, language: 'en' | 'uk' = 'en') =>
      stopText(
        recogniseStop(`Heater ${name} not heating at expected rate`) ?? stop('board_lost'),
        [],
        language,
      ).what;
    expect(heater('heater_bed')).toBe('The bed is not warming up as fast as it should.');
    expect(heater('extruder')).toBe('The nozzle is not warming up as fast as it should.');
    expect(heater('chamber')).toBe('The heater “chamber” is not warming up as fast as it should.');
    expect(heater('heater_bed', 'uk')).toBe('Стіл нагрівається повільніше, ніж мав би.');
    expect(stopText(stop('no_trigger', 'probe'), [], 'en').what).toContain('probe');
    expect(stopText(stop('no_trigger', 'z'), [], 'en').what).toContain('Z');
    expect(stopText(stop('driver_silent', 'stepper_y'), [], 'en').what).toContain('stepper_y');
  });

  it('names the printers that stopped together, only where power can be the cause', () => {
    const together = (names: string[], cause: StopCause = 'board_lost') =>
      stopText(stop(cause), names, 'en').together;
    expect(together(['Tiger'])).toBe(
      'Tiger stopped at the same moment, so start with the power they share.',
    );
    expect(together(['Tiger', 'Luna'])).toBe(
      'Tiger, Luna stopped at the same moment, so start with the power they share.',
    );
    expect(together([])).toBeNull();
    expect(together(['Tiger'], 'emergency_stop')).toBeNull();
    expect(stopText(stop('board_lost'), ['Tiger'], 'uk').together).toContain('Tiger');
  });
});
