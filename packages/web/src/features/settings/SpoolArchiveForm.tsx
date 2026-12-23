import { Trans, useLingui } from '@lingui/react/macro';
import { useId, useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { useSaveSettings } from '../../app/settings.ts';
import { Switch } from '../../ui/Switch.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';

/**
 * What the farm does in Spoolman with a spool that leaves a printer: `spoolAutoArchive` (spec
 * 4.5.15) archives one with nothing left on it, `spoolWeightWrite` (corrected grams design) sets the
 * weight of any other to what is really left.
 */
export function SpoolArchiveForm({ farm }: { farm: SettingsBody['farm'] }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [on, setOn] = useState(farm.spoolAutoArchive === 'on');
  const [write, setWrite] = useState(farm.spoolWeightWrite === 'on');
  const [state, setState] = useState<SaveState>('idle');
  const dirty =
    on !== (farm.spoolAutoArchive === 'on') || write !== (farm.spoolWeightWrite === 'on');
  const titleId = useId();

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() =>
      save.farm({
        spoolAutoArchive: on ? 'on' : 'off',
        spoolWeightWrite: write ? 'on' : 'off',
      }),
    );
    setState(result);
    return result === 'saved';
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="m-0 font-semibold text-heading">
        <Trans>Spools taken off a printer</Trans>
      </h2>
      <SettingsForm
        label={t`Spools taken off a printer`}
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
              When a spool leaves a printer with nothing left on it, the farm archives it in
              Spoolman and notes it in the printer log. A spool that ran out during a print counts
              as empty even while a few grams still show on it. For example, a spool runs out, you
              load a new one, and the old one leaves the spool lists. A spool still on another
              printer is left alone.
            </Trans>
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Switch
            isSelected={write}
            onChange={(value) => {
              setWrite(value);
              setState('idle');
            }}
            aria-describedby="spool-weight-help"
          >
            <Trans>Correct the weight in Spoolman when a spool leaves a printer</Trans>
          </Switch>
          <p id="spool-weight-help" className="m-0 max-w-prose text-meta text-muted">
            <Trans>
              Spoolman counts every printer the same, but one takes a little more plastic than
              another. The farm shows what is really left either way. With this on it also writes
              that weight to Spoolman a minute after the spool leaves the printer, and notes it in
              the printer log. For example, 1501 g become 1496 g.
            </Trans>
          </p>
        </div>
      </SettingsForm>
    </section>
  );
}
