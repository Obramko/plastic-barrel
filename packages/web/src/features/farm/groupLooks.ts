import {
  type CarbonIconType,
  CheckmarkOutline,
  PauseOutline,
  Time,
  WarningAlt,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { AttentionGroup } from './attention.ts';

export interface GroupLook {
  label: string;
  icon: CarbonIconType;
  tone: string;
}

/** Each "Needs you" group's heading: what a person has to do, so the name is the call to action. */
export function useGroupLook(): Record<AttentionGroup, GroupLook> {
  const { t } = useLingui();
  return {
    check: { label: t`Check`, icon: WarningAlt, tone: 'text-check' },
    clear: { label: t`Clear the plate`, icon: CheckmarkOutline, tone: 'text-done' },
    load_filament: { label: t`Load filament`, icon: WarningAlt, tone: 'text-check' },
    paused: { label: t`Paused`, icon: PauseOutline, tone: 'text-pause' },
    overrun: { label: t`Past estimate`, icon: Time, tone: 'text-check' },
  };
}
