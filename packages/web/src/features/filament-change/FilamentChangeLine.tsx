import { InProgress, TouchInteraction } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Suspense, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { FilamentChangeDialog } from './LazyDialog.tsx';
import { type FilamentChange, printerWorks } from './queries.ts';

/** Where the change stands, as one sentence for whoever is not in the dialog. */
function useChangeText(): (change: FilamentChange) => string {
  const { t } = useLingui();
  return (change) => {
    if (printerWorks(change)) {
      return change.step === 'unload'
        ? t`Filament change: the printer unloads the old filament`
        : t`Filament change: the printer loads the new filament`;
    }
    switch (change.step) {
      case 'unload':
        return t`Filament change: the old filament did not unload`;
      case 'pull':
        return t`Filament change: pull the old filament out`;
      case 'insert':
        return t`Filament change: put the new filament in`;
      case 'load':
        return t`Filament change: the new filament did not load`;
      case 'done':
        return change.recorded
          ? t`Filament change: finish it`
          : t`Filament change: say what you put in`;
      default:
        return t`Filament change: see whether it runs clean`;
    }
  };
}

/**
 * A filament change under way, on the printer page and the kiosk under the head of the page: whose
 * move it is and, for those who may change filament, the way back in. Nothing without a change.
 */
export function FilamentChangeLine({
  printer,
  size = 'md',
}: {
  printer: PrinterView;
  /** `lg` for a kiosk, whose targets are larger. */
  size?: 'md' | 'lg';
}) {
  const me = useMe().data;
  const changeText = useChangeText();
  const [open, setOpen] = useState(false);
  const change = printer.filamentChange ?? null;
  if (change === null) return null;
  const mayChange = me != null && can(me, 'printers.maintain');
  const works = printerWorks(change);
  const Icon = works ? InProgress : TouchInteraction;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-control border border-rule px-3 py-2.5"
    >
      <span
        className={`flex min-w-0 items-center gap-2 font-medium ${works ? 'text-busy' : 'text-brass-hi'}`}
      >
        <Icon size={20} aria-hidden="true" className="shrink-0" />
        {changeText(change)}
      </span>
      {mayChange && (
        <Button variant={works ? 'plain' : 'brass'} size={size} onPress={() => setOpen(true)}>
          <Trans context="the filament change">Continue</Trans>
        </Button>
      )}
      {open && (
        <Suspense fallback={null}>
          <FilamentChangeDialog printer={printer} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
