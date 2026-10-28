import { Reset } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { UserSettingKey } from '@plastic-barrel/core';
import { type ReactNode, useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { AUTONYMS, LanguageSwitch } from '../../app/LanguageSwitch.tsx';
import { type MySettingsChanges, useSaveSettings, useSettings } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { zoneLabel } from '../../ui/timeZones.ts';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { bounds, useSettingTexts } from './texts.ts';

type Farm = SettingsBody['farm'];
/** A personal value per setting; null follows the farm. */
type Draft = { [K in UserSettingKey]: Farm[K] | null };

const KEYS: UserSettingKey[] = [
  'language',
  'timeZone',
  'visitToleranceMin',
  'visitIntervalMin',
  'visitIdleAllowance',
  'clearMinS',
  'clearMaxS',
];

function draftOf(mine: SettingsBody['mine']): Draft {
  return {
    language: mine.language ?? null,
    timeZone: mine.timeZone ?? null,
    visitToleranceMin: mine.visitToleranceMin ?? null,
    visitIntervalMin: mine.visitIntervalMin ?? null,
    visitIdleAllowance: mine.visitIdleAllowance ?? null,
    clearMinS: mine.clearMinS ?? null,
    clearMaxS: mine.clearMaxS ?? null,
  };
}

/** One personal setting: its control, where its value comes from and a way back to the farm's. */
function Personal({
  control,
  own,
  farmValue,
  resetLabel,
  onReset,
}: {
  control: (source: string) => ReactNode;
  own: boolean;
  farmValue: string;
  /** Names the setting on the button: "Use the farm’s time zone". */
  resetLabel: string;
  onReset: () => void;
}) {
  const { t } = useLingui();
  const source = own ? t`The farm’s value: ${farmValue}` : t`Follows the farm: ${farmValue}`;
  return (
    <div className="flex flex-col items-start gap-1">
      {control(source)}
      {own && (
        <Button variant="quiet" onPress={onReset} className="-ml-4">
          <Reset size={16} aria-hidden="true" />
          {resetLabel}
        </Button>
      )}
    </div>
  );
}

function MySettingsForm({ settings }: { settings: SettingsBody }) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const save = useSaveSettings();
  const now = useNow(60 * 60 * 1000);
  const { farm, mine, effective } = settings;
  const [draft, setDraft] = useState<Draft>(() => draftOf(mine));
  const [state, setState] = useState<SaveState>('idle');

  function set<K extends UserSettingKey>(key: K, value: Draft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }

  async function submit() {
    const stored = draftOf(mine);
    const changes: Record<string, unknown> = {};
    for (const key of KEYS) if (draft[key] !== stored[key]) changes[key] = draft[key];
    setState('pending');
    setState(await runSave(() => save.mine(changes as MySettingsChanges)));
  }

  const minutes = (count: number) => texts.minutes(count);
  /**
   * A farm change can leave one end of a person's clearing range outside their own other end; the
   * server then moves it (spec 9.4a). Says so, for the stored values, until the person saves.
   */
  const moved = (key: 'clearMinS' | 'clearMaxS') => {
    const applied = effective[key];
    const value = texts.seconds(applied);
    return applied === (mine[key] ?? farm[key])
      ? null
      : t`${value} applies to you, to fit your own clearing time.`;
  };
  const clearing = (key: 'clearMinS' | 'clearMaxS', label: string, help: string, reset: string) => {
    const note = moved(key);
    return (
      <Personal
        own={draft[key] !== null}
        farmValue={texts.seconds(farm[key])}
        resetLabel={reset}
        onReset={() => set(key, null)}
        control={(source) => (
          <NumberField
            label={label}
            value={draft[key] ?? (mine[key] === undefined ? effective[key] : farm[key])}
            onChange={(value) => set(key, value)}
            {...bounds(key)}
            incrementLabel={t`A second more`}
            decrementLabel={t`A second less`}
            description={
              <>
                <span>{help}</span>
                <span>{source}</span>
                {note !== null && <span>{note}</span>}
              </>
            }
          />
        )}
      />
    );
  };

  return (
    <SettingsForm
      label={t`My settings`}
      submitLabel={t`Save my settings`}
      state={state}
      onSubmit={() => void submit()}
    >
      <Personal
        own={draft.language !== null}
        farmValue={AUTONYMS[farm.language]}
        resetLabel={t`Use the farm’s language`}
        onReset={() => set('language', null)}
        control={(source) => (
          <LanguageSwitch
            value={draft.language ?? farm.language}
            onChange={(language) => set('language', language)}
            description={source}
          />
        )}
      />
      <Personal
        own={draft.timeZone !== null}
        farmValue={zoneLabel(farm.timeZone)}
        resetLabel={t`Use the farm’s time zone`}
        onReset={() => set('timeZone', null)}
        control={(source) => (
          <TimeZoneField
            label={texts.timeZoneLabel}
            value={draft.timeZone ?? farm.timeZone}
            onChange={(zone) => set('timeZone', zone)}
            now={now}
            description={source}
          />
        )}
      />
      <Personal
        own={draft.visitToleranceMin !== null}
        farmValue={minutes(farm.visitToleranceMin)}
        resetLabel={t`Use the farm’s visit tolerance`}
        onReset={() => set('visitToleranceMin', null)}
        control={(source) => (
          <NumberField
            label={texts.toleranceLabel}
            value={draft.visitToleranceMin ?? farm.visitToleranceMin}
            onChange={(value) => set('visitToleranceMin', value)}
            {...bounds('visitToleranceMin')}
            incrementLabel={t`A minute more`}
            decrementLabel={t`A minute less`}
            description={
              <>
                <span>{texts.toleranceHelp}</span>
                <span>{source}</span>
              </>
            }
          />
        )}
      />
      <Personal
        own={draft.visitIntervalMin !== null}
        farmValue={minutes(farm.visitIntervalMin)}
        resetLabel={t`Use the farm’s minimum interval`}
        onReset={() => set('visitIntervalMin', null)}
        control={(source) => (
          <NumberField
            label={texts.intervalLabel}
            value={draft.visitIntervalMin ?? farm.visitIntervalMin}
            onChange={(value) => set('visitIntervalMin', value)}
            {...bounds('visitIntervalMin')}
            incrementLabel={t`A minute more`}
            decrementLabel={t`A minute less`}
            description={
              <>
                <span>{texts.intervalHelp}</span>
                <span>{source}</span>
              </>
            }
          />
        )}
      />
      <Personal
        own={draft.visitIdleAllowance !== null}
        farmValue={texts.printers(farm.visitIdleAllowance)}
        resetLabel={t`Use the farm’s idle allowance`}
        onReset={() => set('visitIdleAllowance', null)}
        control={(source) => (
          <NumberField
            label={texts.idleLabel}
            value={draft.visitIdleAllowance ?? farm.visitIdleAllowance}
            onChange={(value) => set('visitIdleAllowance', value)}
            {...bounds('visitIdleAllowance')}
            incrementLabel={t`A printer more`}
            decrementLabel={t`A printer less`}
            description={
              <>
                <span>{texts.idleHelp}</span>
                <span>{source}</span>
              </>
            }
          />
        )}
      />
      <FieldGroup legend={texts.clearingLabel} description={texts.clearingHelp}>
        {clearing(
          'clearMinS',
          texts.clearMinLabel,
          texts.clearMinHelp,
          t`Use the farm’s shortest clearing time`,
        )}
        {clearing(
          'clearMaxS',
          texts.clearMaxLabel,
          texts.clearMaxHelp,
          t`Use the farm’s longest clearing time`,
        )}
      </FieldGroup>
    </SettingsForm>
  );
}

/**
 * The signed-in person's own settings. Each shows the farm's value; an override can go back to it,
 * and from then on follows whatever the farm sets (spec 9.4a).
 */
export function MySettings() {
  const { t } = useLingui();
  const settings = useSettings();
  return (
    <Section title={t`My settings`} divider={false}>
      {settings.data === undefined ? (
        <p role={settings.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {settings.isError ? (
            <Trans>Could not load the settings.</Trans>
          ) : (
            <Trans>Loading the settings…</Trans>
          )}
        </p>
      ) : (
        <MySettingsForm settings={settings.data} />
      )}
    </Section>
  );
}
