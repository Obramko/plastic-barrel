import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { useTimeText } from '../farm/time.ts';

/** Why a printer went to repair: the server's fixed list, in the order people see it. */
export const REPAIR_REASONS = [
  'clogged_nozzle',
  'adhesion',
  'extruder',
  'mechanical',
  'heating',
  'sensor_or_probe',
  'other',
] as const;

export type RepairReason = (typeof REPAIR_REASONS)[number];

const LABELS: Record<RepairReason, MessageDescriptor> = {
  clogged_nozzle: msg`Clogged nozzle`,
  adhesion: msg`Adhesion problem`,
  extruder: msg`Extruder problem`,
  mechanical: msg`Mechanical problem`,
  // Its own context: the printer state "Heating" reads «Гріється», the reason «Нагрів».
  heating: msg({ message: 'Heating', context: 'repair reason' }),
  sensor_or_probe: msg`Sensor or probe`,
  other: msg`Other`,
};

/** The label of a reason in the reader's language. */
export function useRepairReasonLabel(): (reason: RepairReason) => string {
  const { i18n } = useLingui();
  return (reason) => i18n._(LABELS[reason]);
}

/**
 * The line about a printer's repair (clear-to-repair spec 8, 9): "In repair: clogged nozzle · Murka,
 * 14:20" while it is out of service, "After repair: …" while it waits for the check after it, and
 * null otherwise. The note of "Other" stands for "other".
 */
export function useRepairLine(): (printer: PrinterView, now: Date) => string | null {
  const { t, i18n } = useLingui();
  const label = useRepairReasonLabel();
  const time = useTimeText();
  return (printer, now) => {
    const repair = printer.repair ?? null;
    if (repair === null) return null;
    const inRepair = printer.mode === 'out_of_service';
    const after = !inRepair && printer.needsCheck?.reason === 'left_out_of_service';
    if (!inRepair && !after) return null;
    const why = repair.reasons
      .map((reason) => (reason === 'other' && repair.note !== null ? repair.note : label(reason)))
      .map((text) => lowerFirst(text, i18n.locale))
      .join(', ');
    const when = time.clock(new Date(repair.since), now);
    const who = repair.name === null ? when : `${repair.name}, ${when}`;
    if (inRepair) return why === '' ? t`In repair · ${who}` : t`In repair: ${why} · ${who}`;
    return why === '' ? t`After repair · ${who}` : t`After repair: ${why} · ${who}`;
  };
}

/**
 * The text of a "sent to repair" notification (clear-to-repair spec 7): "In repair: clogged nozzle,
 * cracked fan duct · Murka", from its reason keys joined by commas, the note of "Other" and who sent
 * it. The notification shows its own time. A key from a newer server is left out.
 */
export function useRepairNoticeText(): (notice: {
  reason: string | null;
  note: string | null;
  by: string | null;
}) => string {
  const { t, i18n } = useLingui();
  const label = useRepairReasonLabel();
  return ({ reason, note, by }) => {
    const why = (reason ?? '')
      .split(',')
      .filter((key): key is RepairReason => (REPAIR_REASONS as readonly string[]).includes(key))
      .map((key) => (key === 'other' && note !== null && note !== '' ? note : label(key)))
      .map((text) => lowerFirst(text, i18n.locale))
      .join(', ');
    if (by === null || by === '') return why === '' ? t`In repair` : t`In repair: ${why}`;
    const who = by;
    return why === '' ? t`In repair · ${who}` : t`In repair: ${why} · ${who}`;
  };
}

function lowerFirst(text: string, locale: string): string {
  return text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);
}
