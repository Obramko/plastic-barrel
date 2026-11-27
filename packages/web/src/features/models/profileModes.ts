import { useLingui } from '@lingui/react/macro';
import type { PrinterProfile } from '../../app/api.ts';

type Mode = PrinterProfile['mode'];

const ORDER: readonly Mode[] = ['single', 'copy', 'mirror'];

/** The words for a profile's mode (IDEX spec 10.1), translated while rendering. */
export function useModeNames(): Record<Mode, string> {
  const { t } = useLingui();
  return {
    single: t({ context: 'printer mode', message: 'Single' }),
    copy: t({ context: 'printer mode', message: 'Copy' }),
    mirror: t({ context: 'printer mode', message: 'Mirror' }),
  };
}

/** The nozzle a profile is for: its variant, or its diameters without one. */
function nozzleOf(profile: PrinterProfile): string {
  return profile.variant ?? profile.nozzleDiameters.join(' + ');
}

/** The profiles by nozzle, and within one nozzle single first, then copy and mirror. */
export function byNozzleAndMode(profiles: readonly PrinterProfile[]): PrinterProfile[] {
  return [...profiles].sort(
    (a, b) =>
      nozzleOf(a).localeCompare(nozzleOf(b), undefined, { numeric: true }) ||
      ORDER.indexOf(a.mode) - ORDER.indexOf(b.mode) ||
      a.name.localeCompare(b.name),
  );
}

/**
 * The modes of each nozzle that has a copy or mirror profile, such as "0.4 nozzle: Single, Copy,
 * Mirror"; nothing for a model without modes.
 */
export function useModeLines(profiles: readonly PrinterProfile[]): string[] {
  const { t } = useLingui();
  const names = useModeNames();
  const groups = new Map<string, Set<Mode>>();
  for (const profile of byNozzleAndMode(profiles)) {
    const nozzle = nozzleOf(profile);
    const modes = groups.get(nozzle) ?? new Set<Mode>();
    modes.add(profile.mode);
    groups.set(nozzle, modes);
  }
  return [...groups].flatMap(([nozzle, modes]) => {
    if (![...modes].some((mode) => mode !== 'single')) return [];
    const list = ORDER.filter((mode) => modes.has(mode))
      .map((mode) => names[mode])
      .join(', ');
    return [t`${nozzle} nozzle: ${list}`];
  });
}
