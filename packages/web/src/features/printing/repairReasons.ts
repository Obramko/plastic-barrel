import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';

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
  heating: msg`Heating`,
  sensor_or_probe: msg`Sensor or probe`,
  other: msg`Other`,
};

/** The label of a reason in the reader's language. */
export function useRepairReasonLabel(): (reason: RepairReason) => string {
  const { i18n } = useLingui();
  return (reason) => i18n._(LABELS[reason]);
}
