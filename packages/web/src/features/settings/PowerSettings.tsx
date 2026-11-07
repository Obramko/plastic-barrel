import { useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { type FarmSettingsChanges, useSaveSettings } from '../../app/settings.ts';
import { NumberField } from '../../ui/NumberField.tsx';
import { SectionList } from '../../ui/SectionList.tsx';
import { PowerSourcesPanel } from '../power/PowerSourcesPanel.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { bounds } from './texts.ts';

type FarmSettings = SettingsBody['farm'];
type Section = 'sources' | 'startCost';

/** The settings of the Power tab; the General form leaves them alone. */
export const POWER_TAB_KEYS = ['startCost'] as const;

/** Farm settings, Power: the power sources, and what a printer takes from one while it heats. */
export function PowerSettings({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [section, setSection] = useState<Section>('sources');
  const [startCost, setStartCost] = useState(farm.startCost);
  const [state, setState] = useState<SaveState>('idle');

  const changes: FarmSettingsChanges = startCost === farm.startCost ? {} : { startCost };

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes));
    setState(result);
    return result === 'saved';
  }

  return (
    <SectionList
      label={t`Parts of the power settings`}
      current={section}
      onChange={setSection}
      sections={[
        { id: 'sources', label: t`Power sources` },
        { id: 'startCost', label: t`Start cost` },
      ]}
    >
      {section === 'sources' && <PowerSourcesPanel />}
      {/* Stays mounted, so an unsaved value still asks before leaving the page. */}
      <div hidden={section !== 'startCost'}>
        <SettingsForm
          label={t`Power settings`}
          submitLabel={t`Save`}
          state={state}
          isDirty={Object.keys(changes).length > 0}
          onSave={submit}
        >
          <NumberField
            label={t`Start cost`}
            value={startCost}
            onChange={(value) => {
              setStartCost(value);
              setState('idle');
            }}
            {...bounds('startCost')}
            labelAside={<SettingLevels setting="startCost" editing="farm" />}
            incrementLabel={t`A unit more`}
            decrementLabel={t`A unit less`}
            description={t`How much of its power source a printer takes while its bed heats; a big printer may take 2.`}
          />
        </SettingsForm>
      </div>
    </SectionList>
  );
}
