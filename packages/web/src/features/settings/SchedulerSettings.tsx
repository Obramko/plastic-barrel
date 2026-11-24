import { useLingui } from '@lingui/react/macro';
import type { SchedulerModeSetting } from '@plastic-barrel/core';
import { useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { type FarmSettingsChanges, useSaveSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SectionList } from '../../ui/SectionList.tsx';
import { useSchedulerModeChanges } from '../scheduler/queries.ts';
import { SCHEDULER_TAB_KEYS } from './farmSettingsKeys.ts';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { bounds, useSettingTexts } from './texts.ts';

type FarmSettings = SettingsBody['farm'];

type Section = 'mode' | 'visits' | 'clearing' | 'start' | 'presence';

/**
 * Farm settings > Scheduler (plan Task 1.2): its mode first, then when it calls people, what it
 * counts for clearing and for a print start, and what it assumes about drop-ins and spools, each in
 * a section of its own on the left (README rule 1).
 * The block margin and "finished prints on blocked printers call people" live on
 * the Print blocks page.
 */
export function SchedulerSettings({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const save = useSaveSettings();
  const [section, setSection] = useState<Section>('mode');
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');

  function set<K extends keyof FarmSettings>(key: K, value: FarmSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }

  const changes: Record<string, unknown> = {};
  for (const key of SCHEDULER_TAB_KEYS) {
    if (draft[key] !== farm[key]) changes[key] = draft[key];
  }

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes as FarmSettingsChanges));
    setState(result);
    return result === 'saved';
  }

  const minute = { incrementLabel: t`A minute more`, decrementLabel: t`A minute less` };
  const levels = (key: Parameters<typeof SettingLevels>[0]['setting']) => (
    <SettingLevels setting={key} editing="farm" />
  );

  return (
    <SectionList
      label={t`Scheduler settings`}
      current={section}
      onChange={setSection}
      sections={[
        { id: 'mode', label: t`Mode` },
        { id: 'visits', label: t`Visits` },
        { id: 'clearing', label: t`Clearing` },
        { id: 'start', label: t`Print start` },
        { id: 'presence', label: t`Presence and spools` },
      ]}
    >
      <Alert tone="info">
        {t`The icons beside a name show where the setting can be changed, from the whole farm down to a printer or a person. A lower level overrides a higher one.`}
      </Alert>
      <SettingsForm
        label={t`Scheduler settings`}
        submitLabel={t`Save`}
        state={state}
        isDirty={Object.keys(changes).length > 0}
        onSave={submit}
        wide
      >
        {section === 'mode' && (
          <>
            <ChoiceCards<SchedulerModeSetting>
              label={t`Scheduler mode`}
              labelHidden
              value={draft.schedulerMode}
              onChange={(value) => set('schedulerMode', value)}
              options={[
                {
                  id: 'off',
                  label: t`Off`,
                  description: t`The scheduler decides nothing. People start every print.`,
                },
                {
                  id: 'player',
                  label: t`Simple player`,
                  description: t`Printers in auto take plates from their queues by themselves, as they are cleared.`,
                },
              ]}
            />
            <ModeChanges />
          </>
        )}
        {section === 'visits' && (
          <>
            <NumberField
              label={texts.toleranceLabel}
              labelAside={levels('visitToleranceMin')}
              value={draft.visitToleranceMin}
              onChange={(value) => set('visitToleranceMin', value)}
              {...bounds('visitToleranceMin')}
              {...minute}
              description={texts.toleranceHelp}
            />
            <NumberField
              label={texts.intervalLabel}
              labelAside={levels('visitIntervalMin')}
              value={draft.visitIntervalMin}
              onChange={(value) => set('visitIntervalMin', value)}
              {...bounds('visitIntervalMin')}
              {...minute}
              description={texts.intervalHelp}
            />
            <NumberField
              label={texts.idleLabel}
              labelAside={levels('visitIdleAllowance')}
              value={draft.visitIdleAllowance}
              onChange={(value) => set('visitIdleAllowance', value)}
              {...bounds('visitIdleAllowance')}
              incrementLabel={t`A printer more`}
              decrementLabel={t`A printer less`}
              description={texts.idleHelp}
            />
            <NumberField
              label={texts.onMyWayLabel}
              labelAside={levels('onMyWayTimeoutMin')}
              value={draft.onMyWayTimeoutMin}
              onChange={(value) => set('onMyWayTimeoutMin', value)}
              {...bounds('onMyWayTimeoutMin')}
              {...minute}
              description={texts.onMyWayHelp}
            />
          </>
        )}
        {section === 'clearing' && (
          <>
            <FieldGroup
              legend={texts.clearingLabel}
              description={texts.clearingHelp}
              legendAside={levels('clearMinS')}
            >
              <div className="grid gap-6 desk:grid-cols-2">
                <NumberField
                  label={texts.clearMinLabel}
                  value={draft.clearMinS}
                  onChange={(value) => set('clearMinS', value)}
                  {...bounds('clearMinS')}
                  incrementLabel={t`A second more`}
                  decrementLabel={t`A second less`}
                  description={texts.clearMinHelp}
                />
                <NumberField
                  label={texts.clearMaxLabel}
                  value={draft.clearMaxS}
                  onChange={(value) => set('clearMaxS', value)}
                  {...bounds('clearMaxS')}
                  incrementLabel={t`A second more`}
                  decrementLabel={t`A second less`}
                  description={texts.clearMaxHelp}
                />
              </div>
            </FieldGroup>
            <div className="grid gap-6 desk:grid-cols-2">
              <NumberField
                label={texts.coolingLabel}
                labelAside={levels('coolingMin')}
                value={draft.coolingMin}
                onChange={(value) => set('coolingMin', value)}
                {...bounds('coolingMin')}
                {...minute}
                description={texts.coolingHelp}
              />
            </div>
          </>
        )}
        {section === 'start' && (
          <div className="grid gap-6 desk:grid-cols-2">
            <NumberField
              label={t`Bed pre-heat time (minutes)`}
              labelAside={levels('preheatMin')}
              value={draft.preheatMin}
              onChange={(value) => set('preheatMin', value)}
              {...bounds('preheatMin')}
              {...minute}
              description={texts.scheduler.preheatMin}
            />
            <NumberField
              label={t`Start mesh time (minutes)`}
              labelAside={levels('startMeshMin')}
              value={draft.startMeshMin}
              onChange={(value) => set('startMeshMin', value)}
              {...bounds('startMeshMin')}
              {...minute}
              description={texts.scheduler.startMeshMin}
            />
          </div>
        )}
        {section === 'presence' && (
          <>
            <div className="grid gap-6 desk:grid-cols-2">
              <NumberField
                label={t`A drop-in lasts, min`}
                labelAside={levels('dropInMin')}
                value={draft.dropInMin}
                onChange={(value) => set('dropInMin', value)}
                {...bounds('dropInMin')}
                {...minute}
                description={t`When someone says “I’ll drop by” and not for how long.`}
              />
              <NumberField
                label={t`A new spool weighs, g`}
                labelAside={levels('fullSpoolG')}
                value={draft.fullSpoolG}
                onChange={(value) => set('fullSpoolG', value)}
                {...bounds('fullSpoolG')}
                incrementLabel={t`A gram more`}
                decrementLabel={t`A gram less`}
                description={t`Used after a swap when Spoolman does not say.`}
              />
              <NumberField
                label={t`Runout advice for idle printers up to, min`}
                labelAside={levels('runoutIdleMaxMin')}
                value={draft.runoutIdleMaxMin}
                onChange={(value) => set('runoutIdleMaxMin', value)}
                {...bounds('runoutIdleMaxMin')}
                {...minute}
                description={t`A printer that has stood idle longer after its spool ran out gets no more advice about it.`}
              />
            </div>
            <FieldGroup
              legend={t`Time to change a spool`}
              description={t`How long a person takes to swap a spool, from the quickest to the slowest; the scheduler plans a runout around it.`}
              legendAside={levels('spoolChangeMinS')}
            >
              <div className="grid gap-6 desk:grid-cols-2">
                <NumberField
                  label={t`Quickest (seconds)`}
                  value={draft.spoolChangeMinS}
                  onChange={(value) => set('spoolChangeMinS', value)}
                  {...bounds('spoolChangeMinS')}
                  incrementLabel={t`A second more`}
                  decrementLabel={t`A second less`}
                  description={texts.scheduler.spoolChangeMinS}
                />
                <NumberField
                  label={t`Slowest (seconds)`}
                  value={draft.spoolChangeMaxS}
                  onChange={(value) => set('spoolChangeMaxS', value)}
                  {...bounds('spoolChangeMaxS')}
                  incrementLabel={t`A second more`}
                  decrementLabel={t`A second less`}
                  description={texts.scheduler.spoolChangeMaxS}
                />
              </div>
            </FieldGroup>
          </>
        )}
      </SettingsForm>
    </SectionList>
  );
}

/** "Oct 26, 19:30 · tiger · Off → Simple player": the last changes of the mode, newest first (spec 7.2). */
function ModeChanges() {
  const { t } = useLingui();
  const dates = useDates();
  const changes = useSchedulerModeChanges(20);
  const names = { off: t`Off`, player: t`Simple player`, shadow: t`Shadow`, on: t`Auto` } as const;
  const heading = t`Recent changes of the mode`;
  if (changes.data === undefined) {
    return changes.isError ? (
      <p role="alert" className="m-0 text-muted">
        {t`Could not load the changes of the mode.`}
      </p>
    ) : (
      <p role="status" className="m-0 text-muted">
        {t`Loading the changes of the mode…`}
      </p>
    );
  }
  if (changes.data.length === 0) {
    return <p className="m-0 text-muted">{t`No change of the mode recorded yet.`}</p>;
  }
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="m-0 font-semibold text-label">{heading}</h3>
      <ul aria-label={heading} className="m-0 flex list-none flex-col gap-1 p-0 text-muted">
        {changes.data.map((change) => {
          const at = dates.format(new Date(change.at), {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          });
          return (
            <li key={`${change.at}/${change.by}/${change.to}`}>
              <span className="mono">{at}</span> · {change.by} · {names[change.from]} →{' '}
              {names[change.to]}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
