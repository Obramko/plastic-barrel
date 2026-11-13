import { Trans, useLingui } from '@lingui/react/macro';
import { useId, useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { useSaveSettings } from '../../app/settings.ts';
import { Switch } from '../../ui/Switch.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';

/**
 * The farm setting `spoolAutoArchive` (spec 4.5.15): whether a spool that leaves a printer with
 * nothing left on it is archived in Spoolman by the farm.
 */
export function SpoolArchiveForm({ farm }: { farm: SettingsBody['farm'] }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [on, setOn] = useState(farm.spoolAutoArchive === 'on');
  const [state, setState] = useState<SaveState>('idle');
  const dirty = on !== (farm.spoolAutoArchive === 'on');
  const titleId = useId();

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm({ spoolAutoArchive: on ? 'on' : 'off' }));
    setState(result);
    return result === 'saved';
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="m-0 font-semibold text-heading">
        <Trans>Empty spools</Trans>
      </h2>
      <SettingsForm
        label={t`Empty spools`}
        submitLabel={t`Save`}
        state={state}
        isDirty={dirty}
        onSave={submit}
      >
        <div className="flex flex-col gap-1">
          <Switch
            isSelected={on}
            onChange={(value) => {
              setOn(value);
              setState('idle');
            }}
            aria-describedby="spool-archive-help"
          >
            <Trans>Archive an empty spool when it is replaced</Trans>
          </Switch>
          <p id="spool-archive-help" className="m-0 max-w-prose text-meta text-muted">
            <Trans>
              When a spool leaves a printer and Spoolman shows 0 g left on it, the farm archives it
              in Spoolman and notes it in the printer log. For example, you load a new spool and the
              old one, at 0 g, leaves the spool lists. A spool still on another printer is left
              alone. Spoolman tends to count more than was used, so a spool it shows as empty may
              still hold a little filament.
            </Trans>
          </p>
        </div>
      </SettingsForm>
    </section>
  );
}
