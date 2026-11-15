import { useLingui } from '@lingui/react/macro';
import { BED_SETTING_KEYS } from '@plastic-barrel/core';
import { useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { type FarmSettingsChanges, useSaveSettings } from '../../app/settings.ts';
import { BedLevelSettings } from './BedLevelSettings.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';

type FarmSettings = SettingsBody['farm'];

/** Farm settings, Maintenance: the farm's machine care settings, today the bed level check. */
export function FarmMaintenanceForm({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');

  const changes: Record<string, unknown> = {};
  for (const key of BED_SETTING_KEYS) {
    if (draft[key] !== farm[key]) changes[key] = draft[key];
  }

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes as FarmSettingsChanges));
    setState(result);
    return result === 'saved';
  }

  return (
    <SettingsForm
      label={t`Maintenance settings`}
      submitLabel={t`Save maintenance settings`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={submit}
    >
      <BedLevelSettings
        level="farm"
        values={draft}
        inherited={null}
        onChange={(key, value) => {
          // The farm has no level above to follow, so a value is never empty here.
          if (value === null) return;
          setDraft((previous) => ({ ...previous, [key]: value }));
          setState('idle');
        }}
      />
    </SettingsForm>
  );
}
