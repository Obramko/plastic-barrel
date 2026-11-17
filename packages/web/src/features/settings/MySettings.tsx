import { Reset } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type ClosedMessages, USER_SETTING_KEYS, type UserSettingKey } from '@plastic-barrel/core';
import { type ReactNode, useId, useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { AUTONYMS, LanguageSwitch } from '../../app/LanguageSwitch.tsx';
import { type MySettingsChanges, useSaveSettings, useSettings } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { useZoneList, zoneLabel } from '../../ui/timeZones.ts';
import { useIdleWords } from './LightSettingsFields.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { bounds, useSettingTexts } from './texts.ts';

type Effective = SettingsBody['effective'];
/** A personal value per setting; null follows the farm. */
type Draft = { [K in UserSettingKey]: Effective[K] | null };
/** The ranges of seconds a person sets: clearing a plate and changing a spool. */
type RangeKey = 'clearMinS' | 'clearMaxS' | 'spoolChangeMinS' | 'spoolChangeMaxS';
type SetDraft = <K extends UserSettingKey>(key: K, value: Draft[K]) => void;

const GENERAL_KEYS: UserSettingKey[] = ['language', 'timeZone'];
const LIGHT_KEYS: UserSettingKey[] = ['lightAuto', 'lightIdleMin', 'visitLights'];
const NOTIFICATION_KEYS: UserSettingKey[] = [
  'notificationGroupS',
  'closedMessages',
  'visitNoticeDelayMin',
  'wakeOnFailure',
  'printFinishedInChat',
];
const VISIT_KEYS: UserSettingKey[] = [
  'visitToleranceMin',
  'visitIntervalMin',
  'visitIdleAllowance',
  'visitCostMin',
  'clearMinS',
  'clearMaxS',
  'spoolChangeMinS',
  'spoolChangeMaxS',
];

function draftOf(mine: SettingsBody['mine']): Draft {
  return Object.fromEntries(USER_SETTING_KEYS.map((key) => [key, mine[key] ?? null])) as Draft;
}

/** One personal setting: its control, where its value comes from and a way back to the farm's. */
export function Personal({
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

/**
 * Some of the person's own settings with one save button. Only what changed among `keys` is sent,
 * so each tab of the account page saves on its own.
 */
function PersonalForm({
  settings,
  keys,
  label,
  fields,
}: {
  settings: SettingsBody;
  keys: UserSettingKey[];
  label: string;
  fields: (draft: Draft, set: SetDraft) => ReactNode;
}) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const { mine } = settings;
  const [draft, setDraft] = useState<Draft>(() => draftOf(mine));
  const [state, setState] = useState<SaveState>('idle');

  const set: SetDraft = (key, value) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  };

  const stored = draftOf(mine);
  const changed = keys.filter((key) => draft[key] !== stored[key]);

  async function submit(): Promise<boolean> {
    const changes: Record<string, unknown> = {};
    for (const key of changed) changes[key] = draft[key];
    setState('pending');
    const result = await runSave(() => save.mine(changes as MySettingsChanges));
    setState(result);
    return result === 'saved';
  }

  return (
    <SettingsForm
      label={label}
      submitLabel={t`Save my settings`}
      state={state}
      isDirty={changed.length > 0}
      onSave={submit}
    >
      {fields(draft, set)}
    </SettingsForm>
  );
}

interface FieldsProps {
  settings: SettingsBody;
  draft: Draft;
  set: SetDraft;
}

function GeneralFields({ settings, draft, set }: FieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const now = useNow(60 * 60 * 1000);
  // The farm's zone shows under its current name once the zone list is here.
  useZoneList();
  const { farm } = settings;
  return (
    <>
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
            labelAside={<SettingLevels setting="language" editing="user" />}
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
            labelAside={<SettingLevels setting="timeZone" editing="user" />}
          />
        )}
      />
    </>
  );
}

function VisitFields({ settings, draft, set }: FieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const { farm, mine, effective } = settings;
  const minutes = (count: number) => texts.minutes(count);
  /**
   * A farm change can leave one end of a person's clearing range outside their own other end; the
   * server then moves it (spec 9.4a). Says so, for the stored values, until the person saves.
   */
  const moved = (key: RangeKey) => {
    const applied = effective[key];
    const value = texts.seconds(applied);
    return applied === (mine[key] ?? farm[key])
      ? null
      : t`${value} applies to you, to fit your own clearing time.`;
  };
  const clearing = (key: RangeKey, label: string, help: string, reset: string) => {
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
    <>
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
            labelAside={<SettingLevels setting="visitToleranceMin" editing="user" />}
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
            labelAside={<SettingLevels setting="visitIntervalMin" editing="user" />}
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
            labelAside={<SettingLevels setting="visitIdleAllowance" editing="user" />}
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
      <Personal
        own={draft.visitCostMin !== null}
        farmValue={minutes(farm.visitCostMin)}
        resetLabel={t`Use the farm’s worth of a visit`}
        onReset={() => set('visitCostMin', null)}
        control={(source) => (
          <NumberField
            label={texts.visitCostLabel}
            value={draft.visitCostMin ?? farm.visitCostMin}
            onChange={(value) => set('visitCostMin', value)}
            {...bounds('visitCostMin')}
            labelAside={<SettingLevels setting="visitCostMin" editing="user" />}
            incrementLabel={t`A minute more`}
            decrementLabel={t`A minute less`}
            description={
              <>
                <span>{texts.visitCostHelp}</span>
                <span>{source}</span>
              </>
            }
          />
        )}
      />
      <FieldGroup
        legend={texts.clearingLabel}
        description={texts.clearingHelp}
        legendAside={<SettingLevels setting="clearMinS" editing="user" />}
      >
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
      <FieldGroup
        legend={t`Time to change a spool`}
        description={t`How long you take to swap a spool, from the quickest to the slowest; the scheduler plans a runout around it.`}
        legendAside={<SettingLevels setting="spoolChangeMinS" editing="user" />}
      >
        {clearing(
          'spoolChangeMinS',
          t`Quickest (seconds)`,
          t`The quickest you change a spool.`,
          t`Use the farm’s quickest spool change`,
        )}
        {clearing(
          'spoolChangeMaxS',
          t`Slowest (seconds)`,
          t`The slowest you change a spool.`,
          t`Use the farm’s slowest spool change`,
        )}
      </FieldGroup>
    </>
  );
}

function NotificationFields({ settings, draft, set }: FieldsProps) {
  const { t, i18n } = useLingui();
  const texts = useSettingTexts();
  const wakeHelpId = useId();
  const finishedHelpId = useId();
  const { farm } = settings;
  const closedOptions: SegmentedOption<ClosedMessages>[] = [
    { id: 'leave', label: texts.closedLeave },
    { id: 'mark', label: texts.closedMark },
  ];
  const farmChoice = closedOptions.find((option) => option.id === farm.closedMessages)?.label ?? '';
  return (
    <>
      <Personal
        own={draft.notificationGroupS !== null}
        farmValue={texts.seconds(farm.notificationGroupS)}
        resetLabel={t`Use the farm’s grouping window`}
        onReset={() => set('notificationGroupS', null)}
        control={(source) => (
          <NumberField
            label={texts.groupLabel}
            value={draft.notificationGroupS ?? farm.notificationGroupS}
            onChange={(value) => set('notificationGroupS', value)}
            {...bounds('notificationGroupS')}
            labelAside={<SettingLevels setting="notificationGroupS" editing="user" />}
            incrementLabel={t`A second more`}
            decrementLabel={t`A second less`}
            description={
              <>
                <span>{texts.groupHelp}</span>
                <span>{source}</span>
              </>
            }
          />
        )}
      />
      <Personal
        own={draft.closedMessages !== null}
        farmValue={farmChoice.toLocaleLowerCase(i18n.locale)}
        resetLabel={t`Use the farm’s choice for sent messages`}
        onReset={() => set('closedMessages', null)}
        control={(source) => (
          <SegmentedControl
            label={texts.closedLabel}
            layout="stacked"
            value={draft.closedMessages ?? farm.closedMessages}
            onChange={(choice) => set('closedMessages', choice)}
            options={closedOptions}
            description={`${texts.closedHelp} ${source}`}
            labelAside={<SettingLevels setting="closedMessages" editing="user" />}
          />
        )}
      />
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Switch
            isSelected={draft.wakeOnFailure === 'on'}
            onChange={(on) => set('wakeOnFailure', on ? 'on' : null)}
            aria-describedby={wakeHelpId}
          >
            {t`Wake me when a print stops at night`}
          </Switch>
          <SettingLevels setting="wakeOnFailure" editing="user" />
        </div>
        <p id={wakeHelpId} className="m-0 max-w-prose text-meta text-muted">
          {t`While nobody is at the farm, a paused, failed or lost print waits for the morning. On, it comes to your chats at once, with a sound.`}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Switch
            isSelected={draft.printFinishedInChat === 'on'}
            onChange={(on) => set('printFinishedInChat', on ? 'on' : null)}
            aria-describedby={finishedHelpId}
          >
            {texts.printFinishedLabel}
          </Switch>
          <SettingLevels setting="printFinishedInChat" editing="user" />
        </div>
        <p id={finishedHelpId} className="m-0 max-w-prose text-meta text-muted">
          {texts.printFinishedHelp}
        </p>
      </div>
      <Personal
        own={draft.visitNoticeDelayMin !== null}
        farmValue={
          farm.visitNoticeDelayMin === 0 ? texts.noticeOff : texts.minutes(farm.visitNoticeDelayMin)
        }
        resetLabel={t`Use the farm’s message delay`}
        onReset={() => set('visitNoticeDelayMin', null)}
        control={(source) => (
          <NumberField
            label={texts.noticeLabel}
            value={draft.visitNoticeDelayMin ?? farm.visitNoticeDelayMin}
            onChange={(value) => set('visitNoticeDelayMin', value)}
            {...bounds('visitNoticeDelayMin')}
            labelAside={<SettingLevels setting="visitNoticeDelayMin" editing="user" />}
            incrementLabel={t`A minute more`}
            decrementLabel={t`A minute less`}
            description={
              <>
                <span>{texts.noticeHelp}</span>
                <span>{source}</span>
              </>
            }
          />
        )}
      />
    </>
  );
}

function LightFields({ settings, draft, set }: FieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const idle = useIdleWords();
  const { farm } = settings;
  const farmAuto = farm.lightAuto === 'on' ? t`on` : t`off`;
  const idleValue = draft.lightIdleMin ?? farm.lightIdleMin;
  return (
    <>
      <Personal
        own={draft.lightAuto !== null}
        farmValue={farmAuto}
        resetLabel={t`Use the farm’s auto light`}
        onReset={() => set('lightAuto', null)}
        control={(source) => (
          <SegmentedControl
            label={t`Auto light`}
            layout="stacked"
            value={draft.lightAuto ?? farm.lightAuto}
            onChange={(next) => set('lightAuto', next)}
            options={[
              { id: 'on', label: t`On` },
              { id: 'off', label: t`Off` },
            ]}
            description={t`Switches a camera’s light on while you look at it. Your choice also wins over a printer’s. ${source}`}
            labelAside={<SettingLevels setting="lightAuto" editing="user" />}
          />
        )}
      />
      <Personal
        own={draft.lightIdleMin !== null}
        farmValue={idle.word(farm.lightIdleMin)}
        resetLabel={t`Use the farm’s idle limit`}
        onReset={() => set('lightIdleMin', null)}
        control={(source) => (
          <Select
            label={t`Idle limit`}
            layout="stacked"
            value={String(idleValue)}
            onChange={(next) => set('lightIdleMin', Number(next))}
            options={idle.options(idleValue)}
            labelAside={<SettingLevels setting="lightIdleMin" editing="user" />}
            description={
              <>
                <span>
                  {t`How long without a touch or key press before your screen lets go of the light. Never keeps it on while you look.`}
                </span>
                <span>{source}</span>
              </>
            }
          />
        )}
      />
      <Personal
        own={draft.visitLights !== null}
        farmValue={farm.visitLights === 'on' ? t`on` : t`off`}
        resetLabel={t`Use the farm’s choice for visit lights`}
        onReset={() => set('visitLights', null)}
        control={(source) => (
          <SegmentedControl
            label={texts.visitLightsLabel}
            layout="stacked"
            value={draft.visitLights ?? farm.visitLights}
            onChange={(next) => set('visitLights', next)}
            options={[
              { id: 'on', label: texts.on },
              { id: 'off', label: texts.off },
            ]}
            description={t`${texts.visitLightsHelp} Your choice counts while you are the one on the way. ${source}`}
            labelAside={<SettingLevels setting="visitLights" editing="user" />}
          />
        )}
      />
    </>
  );
}

/** Waits for the settings, then shows them; a failed load says so. */
export function WithSettings({ children }: { children: (settings: SettingsBody) => ReactNode }) {
  const settings = useSettings();
  if (settings.data !== undefined) return children(settings.data);
  return (
    <p role={settings.isError ? 'alert' : 'status'} className="m-0 text-muted">
      {settings.isError ? (
        <Trans>Could not load the settings.</Trans>
      ) : (
        <Trans>Loading the settings…</Trans>
      )}
    </p>
  );
}

/**
 * The person's own language and time zone. Each shows the farm's value; an override can go back to
 * it, and from then on follows whatever the farm sets (spec 9.4a).
 */
export function MyGeneralSettings() {
  const { t } = useLingui();
  return (
    <WithSettings>
      {(settings) => (
        <PersonalForm
          settings={settings}
          keys={GENERAL_KEYS}
          label={t`General settings`}
          fields={(draft, set) => <GeneralFields settings={settings} draft={draft} set={set} />}
        />
      )}
    </WithSettings>
  );
}

/** The person's own visit planning: tolerance, interval, idle allowance and clearing time (9.4a). */
export function MyVisitSettings() {
  const { t } = useLingui();
  return (
    <WithSettings>
      {(settings) => (
        <PersonalForm
          settings={settings}
          keys={VISIT_KEYS}
          label={t`Visit settings`}
          fields={(draft, set) => <VisitFields settings={settings} draft={draft} set={set} />}
        />
      )}
    </WithSettings>
  );
}

/**
 * The person's own camera light settings: whether looking turns the light on, and how long they may
 * sit idle before their screen lets go of it. Each shows the farm's value it overrides.
 */
export function MyLightSettings() {
  const { t } = useLingui();
  return (
    <WithSettings>
      {(settings) => (
        <PersonalForm
          settings={settings}
          keys={LIGHT_KEYS}
          label={t`Light settings`}
          fields={(draft, set) => <LightFields settings={settings} draft={draft} set={set} />}
        />
      )}
    </WithSettings>
  );
}

/**
 * The person's own notification settings: how long their chat collects notifications into one
 * message, and what a channel does with messages it already sent once their notification closes.
 * Each shows the farm's value it overrides.
 */
export function MyNotificationSettings() {
  const { t } = useLingui();
  return (
    <WithSettings>
      {(settings) => (
        <PersonalForm
          settings={settings}
          keys={NOTIFICATION_KEYS}
          label={t`Notification settings`}
          fields={(draft, set) => (
            <NotificationFields settings={settings} draft={draft} set={set} />
          )}
        />
      )}
    </WithSettings>
  );
}
