import { Trans, useLingui } from '@lingui/react/macro';
import type { SpoolLabelSettings, SpoolTitle } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { printersQuery } from '../../app/printers.ts';
import { useSaveSettings } from '../../app/settings.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import { type LabelSpool, useSpoolLabelSettings } from '../spools/spoolLabel.ts';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';

/** The example with no spool loaded anywhere: a cat-toy filament, never a real one. */
const ILLUSTRATION: LabelSpool = {
  source: 'spoolman',
  id: '1378',
  filamentId: null,
  material: 'PETG',
  colour: 'C8322D',
  filamentName: 'Whiskers Red PETG',
  vendor: 'Meow Filaments',
  multiColourHexes: null,
  multiColourKind: null,
  comment: 'dried 12.12',
};
const ILLUSTRATION_LEFT = 728;

const on = (value: boolean) => (value ? 'on' : 'off');

/**
 * How the farm shows a spool everywhere (spool label design): what the label's first line says and
 * which fields its second line holds, with a spool loaded on a printer now as the example.
 */
export function SpoolDisplay() {
  const { t } = useLingui();
  const api = useApi();
  const save = useSaveSettings();
  const saved = useSpoolLabelSettings();
  const [draft, setDraft] = useState<SpoolLabelSettings>(saved);
  const [state, setState] = useState<SaveState>('idle');
  const titleId = useId();
  const loaded = useQuery(printersQuery(api)).data?.find(
    (printer) => printer.spool?.source === 'spoolman',
  )?.spool;
  const dirty = (Object.keys(draft) as Array<keyof SpoolLabelSettings>).some(
    (key) => draft[key] !== saved[key],
  );

  function change(changes: Partial<SpoolLabelSettings>) {
    setDraft((before) => ({ ...before, ...changes }));
    setState('idle');
  }

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(draft));
    setState(result);
    return result === 'saved';
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="m-0 font-semibold text-heading">
        <Trans>How to show a spool</Trans>
      </h2>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Every page and the chat bot show a spool the same way: its colour, a first line and a
          second line with the details.
        </Trans>
      </p>
      <SettingsForm
        label={t`How to show a spool`}
        submitLabel={t`Save`}
        state={state}
        isDirty={dirty}
        onSave={submit}
      >
        <SegmentedControl<SpoolTitle>
          label={t`First line`}
          layout="stacked"
          options={[
            { id: 'filament', label: t`Filament name` },
            { id: 'colourName', label: t`Farm colour name` },
          ]}
          value={draft.spoolTitle}
          onChange={(spoolTitle) => change({ spoolTitle })}
          description={t`The filament's name as Spoolman has it, such as “Whiskers Red PETG”, or the material with the colour name the farm gave the filament, such as “PETG, red”.`}
        />
        <fieldset className="m-0 flex flex-col border-0 p-0">
          <legend className="mb-1 p-0 font-semibold text-heading text-text">
            <Trans>Second line</Trans>
          </legend>
          <Checkbox
            isSelected={draft.spoolShowVendor === 'on'}
            onChange={(value) => change({ spoolShowVendor: on(value) })}
          >
            <Trans>Maker</Trans>
          </Checkbox>
          <Checkbox
            isSelected={draft.spoolShowNumber === 'on'}
            onChange={(value) => change({ spoolShowNumber: on(value) })}
          >
            <Trans>Spool number in Spoolman</Trans>
          </Checkbox>
          <Checkbox
            isSelected={draft.spoolShowComment === 'on'}
            onChange={(value) => change({ spoolShowComment: on(value) })}
          >
            <Trans>Spool comment from Spoolman</Trans>
          </Checkbox>
          <p className="m-0 text-meta text-muted">
            <Trans>How much is left is always shown.</Trans>
          </p>
        </fieldset>
        <div className="flex flex-col gap-2">
          <span className="font-medium text-meta text-muted">
            {loaded == null ? (
              <Trans>Example. No printer has a spool on now, so this one is made up.</Trans>
            ) : (
              <Trans>Example: a spool on a printer now</Trans>
            )}
          </span>
          <div className="rounded-control border border-rule p-3">
            <SpoolLabel
              spool={loaded ?? ILLUSTRATION}
              left={loaded == null ? ILLUSTRATION_LEFT : loaded.remainingG}
              settings={draft}
            />
          </div>
        </div>
      </SettingsForm>
    </section>
  );
}
