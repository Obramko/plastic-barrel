import { I18nProvider } from '@lingui/react';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { i18n } from '../../i18n/i18n.ts';
import { useHeaterName } from './heaterName.ts';

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider i18n={i18n}>{children}</I18nProvider>
);
const name = () => renderHook(() => useHeaterName(), { wrapper }).result.current;

describe('useHeaterName', () => {
  it('tells the zones of a bed apart', () => {
    const heaterName = name();
    expect(heaterName({ id: 'heater_bed', kind: 'bed' })).toBe('Bed');
    expect(heaterName({ id: 'heater_generic heater_bed_outer', kind: 'bed' })).toBe(
      'Bed outer zone',
    );
    expect(heaterName({ id: 'heater_generic heater_bed2', kind: 'bed' })).toBe('Bed 2 zone');
  });

  it('names a nozzle, and any other heater as Klipper does', () => {
    const heaterName = name();
    expect(heaterName({ id: 'extruder', kind: 'extruder' })).toBe('Nozzle');
    expect(heaterName({ id: 'heater_generic catnip_dryer', kind: 'other' })).toBe(
      'heater_generic catnip_dryer',
    );
  });
});
