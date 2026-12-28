import { Trans } from '@lingui/react/macro';
import type { fillRefusal } from './plan.ts';

/** Why a plate cannot be filled from, in words. */
export function FillRefusal({ reason }: { reason: NonNullable<ReturnType<typeof fillRefusal>> }) {
  switch (reason) {
    case 'no_project':
      return <Trans>This version has no slicer project.</Trans>;
    case 'unreadable':
      return <Trans>The farm cannot read this version’s project.</Trans>;
    case 'no_plate':
      return <Trans>This version’s plate was not found in its project.</Trans>;
  }
}
